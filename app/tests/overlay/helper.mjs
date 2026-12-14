// fc-overlay (the helper) against the mock libopenvr and lavapipe, with this script playing Electron.
// Usage: node helper.mjs <dir with fc-overlay + mock libopenvr_api.so>
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { W, H, sleep, createShm, readLog, texCount, waitFor } from "./lib.mjs";

const bin = path.join(path.resolve(process.argv[2]), "fc-overlay");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-helper-"));
const results = [];
const test = (name, fn) => results.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

/** A listening socket (the Electron side) + a spawned helper. */
async function session(name, { env = {}, args = [], noServer = false, shm = true } = {}) {
    const dir = path.join(work, name);
    fs.mkdirSync(dir);
    const s = { dir, sock: path.join(dir, "s.sock"), shmPath: path.join(dir, "shm"), mock: path.join(dir, "mock.log"), events: path.join(dir, "events"),
        log: path.join(dir, "helper.log"), msgs: [], conn: null, out: "" };
    fs.writeFileSync(s.events, "");
    s.shm = shm ? createShm(s.shmPath) : null;
    if (!noServer) {
        s.server = net.createServer(c => {
            s.conn = c;
            let buf = "";
            c.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { s.msgs.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
            c.on("error", () => {});
        });
        await new Promise(r => s.server.listen(s.sock, r));
    }
    s.proc = spawn(bin, ["--socket", s.sock, "--shm", s.shmPath, "--log", s.log, ...args], {
        env: { ...process.env, OPENVR_MOCK_LOG: s.mock, OPENVR_MOCK_EVENTS: s.events, OPENVR_MOCK_TEXLOG: "1", FC_OVERLAY_DEBUG: "1", ...env }
    });
    s.proc.stdout.on("data", d => (s.out += d));
    s.proc.stderr.on("data", d => (s.out += d));
    s.exited = new Promise(r => s.proc.on("close", (code, sig) => r({ code, sig })));
    s.send = o => s.conn.write(typeof o === "string" ? o : JSON.stringify(o) + "\n");
    s.event = line => fs.appendFileSync(s.events, line + "\n");
    s.msg = async (pred, what, ms = 5000) => waitFor(() => s.msgs.find(pred), ms, what);
    s.mocklog = () => readLog(s.mock);
    s.close = async () => { try { s.conn?.destroy(); } catch {} try { s.proc.kill("SIGKILL"); } catch {} s.server?.close(); s.shm?.close(); };
    return s;
}
const DASH = 4096;  // first handle of the mock's dashboard overlay is 0x1000, its thumbnail 0x1001

test("startup: OpenVR overlay app, dashboard overlay 'Frame Cord', size, input method, thumbnail, hello", async () => {
    const s = await session("start");
    try {
        const hello = await s.msg(m => m.t === "hello", "hello");
        eq([hello.w, hello.h], [W, H], "hello size");
        await waitFor(() => s.mocklog().includes("TEX handle=4097 n=1 256x256"), 5000, "thumbnail texture");
        const m = s.mocklog();
        for (const [re, what] of [
            [/VR_InitInternal2 type=2$/m, "VRApplication_Overlay"],
            [/CreateDashboardOverlay key=framecord\.dashboard name=Frame Cord handle=4096 thumbnail=4097/, "dashboard overlay Frame Cord"],
            [/SetOverlayWidthInMeters handle=4096 width=1\.40/, "width 1.4 m"],
            [/SetOverlayInputMethod handle=4096 method=1/, "mouse input"],
            [/SetOverlayMouseScale handle=4096 scale=1280x800/, "mouse scale"],
            [/SetOverlayFlag handle=4096 flag=131072 on=1/, "smooth scroll"],
            [/SetOverlayTexture handle=4097 vulkan format=(37|44) size=256x256/, "thumbnail is a Vulkan texture"]
        ]) assert(re.test(m), what + "\n" + m);
        assert(!/^SetOverlayRaw/m.test(m), "SetOverlayRaw never called");
    } finally { await s.close(); }
});

test("frames: full frame, dirty rectangle, size and pixels; hidden stops uploads, shown resumes", async () => {
    const s = await session("frames");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.shm.fill(0, 0xff112233);
        s.send(s.shm.publish(0));
        await waitFor(() => texCount(s.mocklog(), DASH) >= 1, 5000, "first texture");
        assert(/TEX handle=4096 n=1 1280x800/.test(s.mocklog()), "texture is 1280x800");
        await waitFor(() => /frame n=1 slot=0 rect=0,0 1280x800 px00=ff112233 center=ff112233/.test(s.out), 3000, "full frame in debug log");
        // not visible yet and a texture exists: the next frame must not be uploaded
        s.shm.fill(1, 0xff445566);
        s.send(s.shm.publish(1));
        await sleep(400);
        eq(texCount(s.mocklog(), DASH), 1, "no upload while hidden");
        // shown: the pending frame goes up (its dirty rectangle is the whole frame)
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible 1");
        await waitFor(() => texCount(s.mocklog(), DASH) >= 2, 5000, "upload after shown");
        assert(/frame n=2 slot=1 rect=0,0 1280x800 px00=ff445566 center=ff445566/.test(s.out), "pending frame uploaded:\n" + s.out);
        // dirty rectangle around the center only: staging keeps the rest, rect is in the log
        s.shm.fill(0, 0xff778899);  // the whole slot changes, but only the rectangle is announced...
        s.shm.fill(0, 0xff112233, [0, 0, 100, 100]);  // ...so pixels outside it must keep their old value in the image
        s.send(s.shm.publish(0, [600, 380, 80, 40]));
        await waitFor(() => /frame n=3 slot=0 rect=600,380 80x40 px00=ff445566 center=ff778899/.test(s.out), 5000, "partial upload keeps the old pixels outside the rect:\n" + s.out);
        // hidden through an event
        s.event("hidden");
        await s.msg(m => m.t === "visible" && m.v === 0, "visible 0");
        const n = texCount(s.mocklog(), DASH);
        s.shm.fill(1, 0xff000000);
        s.send(s.shm.publish(1));
        await sleep(400);
        eq(texCount(s.mocklog(), DASH), n, "no uploads after hidden");
        s.event("shown");
        await waitFor(() => texCount(s.mocklog(), DASH) > n, 5000, "upload after shown again");
    } finally { await s.close(); }
});

test("input: mouse move (y flipped), down/up with button, smooth scroll, coalesced moves", async () => {
    const s = await session("input");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        s.event("move 10 10");
        s.event("move 640 450");
        s.event("down 640 450 1");
        s.event("up 640 450 1");
        s.event("down 100 700 2");
        s.event("scroll 0.25 -1.5");
        await s.msg(m => m.t === "scroll", "scroll");
        const ms = s.msgs.filter(m => m.t === "mouse" || m.t === "scroll");
        const down = ms.find(m => m.k === "down" && m.b === 1);
        eq([down.x, down.y], [640, 350], "mouse down at flipped y (800-450)");
        const up = ms.find(m => m.k === "up");
        eq([up.x, up.y, up.b], [640, 350, 1], "mouse up");
        const right = ms.find(m => m.k === "down" && m.b === 2);
        eq([right.x, right.y], [100, 100], "right button down, y flipped");
        const mv = ms.filter(m => m.k === "move");
        assert(mv.length >= 1 && mv.every(m => m.y === 790 || m.y === 350), "moves are flipped: " + JSON.stringify(mv));
        const sc = ms.find(m => m.t === "scroll");
        eq([sc.dx, sc.dy], [0.25, -1.5], "scroll deltas");
        // order: the last move before the down is the one at 640,350
        const iDown = ms.indexOf(down), iMove = ms.map(m => m.k).lastIndexOf("move", iDown);
        eq([ms[iMove].x, ms[iMove].y], [640, 350], "move flushed before the click");
    } finally { await s.close(); }
});

test("socket close: clean exit 0 with the safe shutdown order, no SetOverlayRaw", async () => {
    const s = await session("close");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.conn.destroy();
        const r = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
        eq(r, { code: 0, sig: null }, "exit");
        const m = s.mocklog();
        const at = re => { const i = m.search(re); assert(i >= 0, "missing " + re + "\n" + m); return i; };
        const hide = at(/^HideOverlay handle=4096/m), clr = at(/^ClearOverlayTexture handle=4096/m), des = at(/^DestroyOverlay handle=4096/m), shut = at(/^VR_ShutdownInternal/m);
        assert(hide < clr && clr < des && des < shut, "order HideOverlay < Clear < Destroy < VR_Shutdown");
        assert(/TOTAL SetOverlayTexture=\d+ errors=0 ClearOverlayTexture=2 SetOverlayRaw=0/.test(m), "totals\n" + m);
        assert(/Clean exit/.test(s.out), "Clean exit logged");
    } finally { await s.close(); }
});

test("Electron asks to quit (\"quit\" line) and SIGTERM both end cleanly", async () => {
    for (const how of ["line", "sigterm"]) {
        const s = await session("quit-" + how);
        try {
            await s.msg(m => m.t === "hello", "hello");
            if (how === "line") s.send({ t: "quit" }); else s.proc.kill("SIGTERM");
            const r = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
            eq(r, { code: 0, sig: null }, how + " exit");
            assert(/VR_ShutdownInternal/.test(s.mocklog()), how + ": VR_Shutdown");
        } finally { await s.close(); }
    }
});

test("SteamVR quits (VREvent_Quit): acknowledged, exit 0", async () => {
    const s = await session("steamvrquit");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("quit");
        const r = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
        eq(r, { code: 0, sig: null }, "exit");
        assert(/AcknowledgeQuit_Exiting/.test(s.mocklog()), "quit acknowledged");
        await s.msg(m => m.t === "bye", "bye");
    } finally { await s.close(); }
});

test("failure paths: VR_Init fails (3), no Vulkan (5), no socket (7), bad options (2)", async () => {
    let s = await session("initfail", { env: { OPENVR_MOCK_INITFAIL: "1" } });
    try {
        eq((await s.exited).code, 3, "VR_Init failure exit code");
        await s.msg(m => m.t === "error" && m.code === 3, "error message to Electron");
    } finally { await s.close(); }
    s = await session("novk", { env: { VK_DRIVER_FILES: "/nonexistent", VK_ICD_FILENAMES: "/nonexistent" } });
    try {
        eq((await s.exited).code, 5, "no Vulkan exit code");
        assert(/VR_ShutdownInternal/.test(s.mocklog()) && !/CreateDashboardOverlay/.test(s.mocklog()), "VR_Shutdown, no overlay");
    } finally { await s.close(); }
    s = await session("nosock", { noServer: true });
    try { eq((await s.exited).code, 7, "no socket exit code"); } finally { await s.close(); }
    for (const a of [["--bogus"], ["--size", "10x10"], []]) {
        const p = spawn(bin, a);
        const code = await new Promise(r => p.on("close", r));
        eq(code, 2, "bad options " + a.join(" "));
    }
});

test("SetOverlayTexture keeps failing (error 23): stops after 10 consecutive errors, exit 6", async () => {
    const s = await session("texerr", { env: { OPENVR_MOCK_TEXTURE_ERROR: "23" } });
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.shm.fill(0, 0xff112233);
        for (let i = 0; i < 20 && s.proc.exitCode === null; i++) { try { s.send(s.shm.publish(0)); } catch {} await sleep(40); }
        const r = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
        eq(r.code, 6, "exit code");
        assert(/10 consecutive SetOverlayTexture errors/.test(s.out), "reason logged");
        // 1 thumbnail attempt + exactly 10 main attempts, no hammering
        eq(texCount(s.mocklog(), DASH), 10, "10 attempts on the dashboard overlay");
    } finally { await s.close(); }
});

test("bad shared memory header: logged, no upload, no crash", async () => {
    const s = await session("badshm");
    try {
        await s.msg(m => m.t === "hello", "hello");
        fs.writeSync(s.shm.fd, Buffer.from("XXXX"), 0, 4, 0);
        s.send(JSON.stringify({ t: "frame", n: 1, slot: 0, x: 0, y: 0, w: W, h: H }) + "\n");
        await waitFor(() => /bad header/.test(s.out), 3000, "bad header logged");
        eq(texCount(s.mocklog(), DASH), 0, "nothing uploaded");
        assert(s.proc.exitCode === null, "helper still running");
    } finally { await s.close(); }
});

let failed = 0;
for (const [name, fn] of results) {
    try { await fn(); console.log("PASS  helper: " + name); }
    catch (e) { failed++; console.log("FAIL  helper: " + name + "\n      " + String(e.message).split("\n").join("\n      ")); }
}
fs.rmSync(work, { recursive: true, force: true });
console.log(`\nhelper: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
