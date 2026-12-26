// fc-overlay (the helper) against the mock libopenvr and lavapipe, with this script playing Electron.
// Usage: node helper.mjs <dir with fc-overlay + mock libopenvr_api.so>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { W, H, sleep, readPpm, startSession, texCount, waitFor } from "./lib.mjs";

const bin = path.join(path.resolve(process.argv[2]), "fc-overlay");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-helper-"));
const results = [];
const test = (name, fn) => results.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

// The menu tab alone, as with the window and the wrist buttons switched off. With them: floating.mjs
const session = (name, o = {}) => startSession(bin, work, name, { ...o, args: ["--no-window", "--no-wrist", ...(o.args ?? [])] });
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
            [/SetOverlayTexture handle=4097 vulkan format=37 size=256x256/, "thumbnail is a Vulkan texture in RGBA order"]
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

test("figures: the app's detailed log gets the helper's own work and SteamVR's counters of the game", async () => {
    const s = await session("figures");
    try {
        await s.msg(m => m.t === "hello", "hello");
        assert(!/GetCumulativeStats/.test(s.mocklog()), "never asked for by itself");
        s.shm.fill(0, 0xff112233);
        s.send(s.shm.publish(0));
        await waitFor(() => texCount(s.mocklog(), DASH) >= 1, 5000, "first texture");
        s.send({ t: "figures" });
        const f = await s.msg(m => m.t === "figures", "figures");
        eq([f.uploads, f.torn, f.presents, f.dropped, f.reprojected, f.timed_out, f.frames], [1, 0, 9000, 12, 34, 1, 8950], "counters");
        eq([f.game_cpu_ms, f.game_gpu_ms, f.steamvr_cpu_ms, f.steamvr_gpu_ms, f.target_ms], [40000, 60000, 9000, 18000, 99000], "times");
        assert(f.game > 0 && f.upload_ms >= 0 && f.submit_ms >= 0, "the game's process and our own times " + JSON.stringify(f));
        assert(/GetCumulativeStats size_ok=1/.test(s.mocklog()), "with the right size");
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
        assert(/TOTAL SetOverlayTexture=\d+ errors=0 ClearOverlayTexture=3 SetOverlayRaw=0/.test(m), "totals\n" + m);
        assert(/Clean exit/.test(s.out), "Clean exit logged");
    } finally { await s.close(); }
});

test("Electron asks to quit (\"quit\" line), SIGTERM and SIGHUP (terminal closed) all end cleanly", async () => {
    for (const how of ["line", "sigterm", "sighup"]) {
        const s = await session("quit-" + how);
        try {
            await s.msg(m => m.t === "hello", "hello");
            if (how === "line") s.send({ t: "quit" }); else s.proc.kill(how.toUpperCase());
            const r = await Promise.race([s.exited, sleep(5000).then(() => "timeout")]);
            eq(r, { code: 0, sig: null }, how + " exit");
            assert(/^DestroyOverlay handle=4096[^]*^VR_ShutdownInternal/m.test(s.mocklog()), how + ": overlay destroyed, then VR_Shutdown");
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

/** A process that is called "vrserver", like SteamVR's server. */
function fakeServer(dir) {
    const f = path.join(dir, "vrserver");
    fs.copyFileSync("/bin/sleep", f);
    fs.chmodSync(f, 0o755);
    const p = spawn(f, ["60"]);
    p.gone = new Promise(r => p.on("exit", r));
    return p;
}

test("SteamVR quits slowly: the helper stays until the server is gone, so Electron's next helper cannot catch it", async () => {
    const server = fakeServer(fs.mkdtempSync(path.join(work, "srv-")));
    const s = await session("slowquit");
    try {
        await s.msg(m => m.t === "hello", "hello");
        assert(s.out.includes(`vrserver pid ${server.pid}`), "found the server\n" + s.out);
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible 1");
        s.event("quit");
        await s.msg(m => m.t === "bye", "bye");
        eq(s.msgs.at(-1).quit, 1, "says that SteamVR quits, so a missing compositor is no fault");
        assert(s.msgs.at(-2).t === "visible" && s.msgs.at(-2).v === 0, "painting stops first: " + JSON.stringify(s.msgs));
        await sleep(1000);
        assert(/VR_ShutdownInternal/.test(s.mocklog()), "disconnected from SteamVR while waiting");
        assert(s.proc.exitCode === null, "still waiting for the server");
        server.kill("SIGKILL");
        await server.gone;
        eq(await Promise.race([s.exited, sleep(3000).then(() => "timeout")]), { code: 0, sig: null }, "exit after the server");
    } finally { server.kill("SIGKILL"); await s.close(); }
});

test("SteamVR's server dies without a Quit event: noticed, exit 0 without calls to the dead server", async () => {
    const server = fakeServer(fs.mkdtempSync(path.join(work, "srv-")));
    const s = await session("servercrash");
    try {
        await s.msg(m => m.t === "hello", "hello");
        server.kill("SIGKILL");
        eq(await Promise.race([s.exited, sleep(5000).then(() => "timeout")]), { code: 0, sig: null }, "exit");
        assert(/SteamVR's server \(pid \d+\) is gone/.test(s.out), "logged");
        assert(!/^(HideOverlay|DestroyOverlay)/m.test(s.mocklog()), "no overlay calls");
    } finally { server.kill("SIGKILL"); await s.close(); }
});

test("frames: a notice that is handled late never shows a half-written newer frame", async () => {
    const s = await session("torn");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.shm.fill(0, 0xff111111);
        const n1 = s.shm.publish(0);
        s.shm.fill(1, 0xff222222);
        const n2 = s.shm.publish(1);
        s.shm.fill(0, 0xff333333, [0, 0, W, H / 2]);  // frame 3 is being written into frame 1's slot; the counter is still 2
        s.send(n1);
        await sleep(500);
        assert(!/frame n=1 /.test(s.out), "frame 1 must not be shown\n" + s.out);
        s.send(n2);
        await waitFor(() => /frame n=2 slot=1 rect=0,0 1280x800 px00=ff222222 center=ff222222/.test(s.out), 3000, "frame 2, complete");
    } finally { await s.close(); }
});

test("Electron reads slowly: nothing but mouse moves gets lost", async () => {
    const s = await session("slowreader");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible 1");
        s.conn.pause();
        const N = 2600;  // about 99 KB: Node reads 64 KB ahead and the socket holds about 280 lines more
        s.event(Array.from({ length: N }, () => "scroll 0 1").join("\n"));
        s.event("down 10 10 1");
        s.event("up 10 10 1");
        s.event("hidden");
        await sleep(500);
        assert(!s.msgs.some(m => m.t === "visible" && m.v === 0), "the reader is really blocked");
        s.conn.resume();
        await s.msg(m => m.t === "visible" && m.v === 0, "visible 0 arrives");
        eq(s.msgs.filter(m => m.t === "scroll").length, N, "every scroll");
        eq(s.msgs.filter(m => m.t === "mouse" && m.k !== "move").map(m => m.k), ["down", "up"], "button down and up");
    } finally { await s.close(); }
});

test("failure paths: VR_Init fails (3), no Vulkan (5), no socket (7), bad options (2)", async () => {
    let s = await session("initfail", { env: { OPENVR_MOCK_INITFAIL: "1" } });
    try {
        eq((await s.exited).code, 3, "VR_Init failure exit code");
        await s.msg(m => m.t === "error" && m.code === 3, "error message to Electron");
    } finally { await s.close(); }
    // SteamVR does not run: the helper must leave without starting its server (stuck passthrough, STATUS known bug 9)
    s = await session("noserver", { env: { OPENVR_MOCK_NOSERVER: "1" } });
    try {
        eq((await Promise.race([s.exited, sleep(5000).then(() => ({ code: "still running" }))])).code, 3, "exit code without SteamVR");
        await s.msg(m => m.t === "error" && m.code === 3, "error message to Electron without SteamVR");
        assert(!/SERVER STARTED|VR_InitInternal2 type=2/.test(s.mocklog()), "SteamVR was started\n" + s.mocklog());
    } finally { await s.close(); }
    s = await session("novk", { env: { VK_DRIVER_FILES: "/nonexistent", VK_ICD_FILENAMES: "/nonexistent" } });
    try {
        eq((await s.exited).code, 5, "no Vulkan exit code");
        assert(/VR_ShutdownInternal/.test(s.mocklog()) && !/CreateDashboardOverlay/.test(s.mocklog()), "VR_Shutdown, no overlay");
    } finally { await s.close(); }
    s = await session("nosock", { noServer: true });
    try { eq((await s.exited).code, 7, "no socket exit code"); } finally { await s.close(); }
    for (const a of [["--bogus"], ["--size", "10x10"], ["--wrist", "foot"], []]) {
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

// ---- phase 2: keyboard, call bar, restart ---------------------------------------------------------------

const BAR = 4098;  // the call bar is created right after the dashboard overlay (4096) and its thumbnail (4097)
const BTN_X = { mute: 64, deafen: 192, leave: 320, restart: 448 };  // button centres, image pixels (y 48 of 96, flipped: also 48)
const rgb = c => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
const ppmWait = async (s, pred, what) => waitFor(() => { try { const i = readPpm(s.ppm); return pred(i) ? i : null; } catch { return null; } }, 5000, what);
const clickBar = (s, name, x = BTN_X[name], y = 48) => { s.event(`bar move ${x} ${y}`); s.event(`bar down ${x} ${y}`); s.event(`bar up ${x} ${y}`); };
const dashSession = async (name, o = {}) => {
    const dir = path.join(work, name + "-x");
    fs.mkdirSync(dir, { recursive: true });
    const ppm = path.join(dir, "bar.ppm");
    const s = await session(name, { ...o, args: ["--bar-dump", ppm, ...(o.args ?? [])] });
    s.ppm = ppm;
    return s;
};

test("keyboard: control bar flag on the dashboard overlay; kbd show/hide -> ShowKeyboardForOverlay/HideKeyboard, not modal", async () => {
    const s = await session("kbd");
    try {
        await s.msg(m => m.t === "hello", "hello");
        assert(/SetOverlayFlag handle=4096 flag=16777216 on=1/.test(s.mocklog()), "VROverlayFlags_EnableControlBarKeyboard (1<<24) on the dashboard overlay\n" + s.mocklog());
        // the page can focus its message box by itself; with the dashboard closed that must not bring up a keyboard
        s.send({ t: "kbd", show: 1, multi: 1, max: 2000, desc: "hidden" });
        await s.msg(m => m.t === "kbd_closed", "kbd_closed while hidden");
        assert(!/ShowKeyboardForOverlay/.test(s.mocklog()), "no keyboard while the dashboard is hidden");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        s.send({ t: "kbd", show: 1, multi: 0, max: 300, desc: "Message #general" });
        await waitFor(() => /ShowKeyboardForOverlay/.test(s.mocklog()), 3000, "ShowKeyboardForOverlay");
        // handle 4096, Normal (0), single line (0), flags 0 (Modal off), description, max chars, existing text empty
        assert(/^ShowKeyboardForOverlay handle=4096 mode=0 line=0 flags=5 desc=Message #general max=300 text= uv=0$/m.test(s.mocklog()), "arguments\n" + s.mocklog());
        s.send({ t: "kbd", show: 1, multi: 1, max: 2000, desc: "Write" });
        await waitFor(() => /line=1 flags=5 desc=Write max=2000/.test(s.mocklog()), 3000, "multi line");
        s.send({ t: "kbd", show: 0 });
        await waitFor(() => /^HideKeyboard$/m.test(s.mocklog()), 3000, "HideKeyboard");
    } finally { await s.close(); }
    const s2 = await session("kbdflags", { env: { FC_OVERLAY_KBD_FLAGS: "5" } });
    try {
        await s2.msg(m => m.t === "hello", "hello");
        s2.event("shown");
        await s2.msg(m => m.t === "visible" && m.v === 1, "visible");
        s2.send({ t: "kbd", show: 1, multi: 0, max: 10, desc: "x" });
        await waitFor(() => /flags=5 /.test(s2.mocklog()), 3000, "flags override");
    } finally { await s2.close(); }
});

test("keyboard: a late \"closed\" of the keyboard that the helper hid itself is not passed on", async () => {
    const s = await session("kbdlate");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        const show = async n => {
            s.send({ t: "kbd", show: 1, multi: 0, max: 10, desc: "x" });
            await waitFor(() => (s.mocklog().match(/^ShowKeyboardForOverlay /gm) ?? []).length === n, 3000, "keyboard");
        };
        await show(1);
        s.send({ t: "kbd", show: 0 });
        await waitFor(() => /^HideKeyboard$/m.test(s.mocklog()), 3000, "HideKeyboard");
        s.event("kclosed"), s.event("kclosedglobal"), s.event("char 68");
        await s.msg(m => m.t === "key", "the events have been read");
        await sleep(100);
        eq(s.msgs.filter(m => m.t === "kbd_closed").length, 0, "nothing for the app");
        // the next one is closed by the user: that is news again
        await show(2);
        s.event("kclosed");
        await s.msg(m => m.t === "kbd_closed", "closed by the user");
    } finally { await s.close(); }
});

test("keyboard: hello says that win is understood; without a window, asking for it there brings kbd_none and no keyboard", async () => {
    const s = await session("kbdwin", { args: ["--no-window", "--no-wrist"] });
    try {
        const hello = await s.msg(m => m.t === "hello", "hello");
        eq([hello.kbd, hello.window], [1, 0], "hello");
        s.send({ t: "kbd", show: 1, win: 1, multi: 1, max: 2000, desc: "x" });
        await s.msg(m => m.t === "kbd_none", "kbd_none");
        assert(!/ShowKeyboard/.test(s.mocklog()), "nothing asked for\n" + s.mocklog());
    } finally { await s.close(); }
});

test("keyboard: characters (letters, backspace, newline, UTF-8) and done/closed come back; closed globally only for our overlay", async () => {
    const s = await session("kbdchars");
    try {
        await s.msg(m => m.t === "hello", "hello");
        for (const l of ["char 68", "char 08", "char 0a", "char e282ac", "char 6162", "kdone", "kclosed", "kclosedglobal"]) s.event(l);
        await s.msg(m => m.t === "kbd_closed", "kbd_closed");
        await waitFor(() => s.msgs.filter(m => m.t === "kbd_closed").length >= 2, 3000, "global close");
        eq(s.msgs.filter(m => m.t === "key").map(m => m.h), ["68", "08", "0a", "e282ac", "6162"], "key messages are hex of the bytes, in order");
        assert(s.msgs.some(m => m.t === "kbd_done"), "done");
        // Closed after a manual close: HideKeyboard is not called again for a keyboard that is gone
        s.send({ t: "kbd", show: 0 });
        await sleep(200);
        assert(!/^HideKeyboard$/m.test(s.mocklog()), "no HideKeyboard when it is already closed");
    } finally { await s.close(); }
});

test("call bar: second overlay with a 512x96 texture, mouse scale, flags; hidden until the dashboard shows; pose under the dashboard; hidden again", async () => {
    const s = await dashSession("barpose", { args: ["--bar-gap", "0.10"] });
    try {
        const hello = await s.msg(m => m.t === "hello", "hello");
        eq(hello.bar, 1, "hello says the bar exists");
        await waitFor(() => texCount(s.mocklog(), BAR) >= 1, 5000, "bar texture");
        const m0 = s.mocklog();
        for (const [re, what] of [
            [/CreateOverlay key=framecord\.callbar name=Frame Cord Call bar handle=4098/, "created"],
            [/TEX handle=4098 n=1 512x96/, "512x96 texture"],
            [/SetOverlayTexture handle=4098 vulkan format=(37|44) size=512x96/, "Vulkan texture"],
            [/SetOverlayMouseScale handle=4098 scale=512x96/, "mouse scale"],
            [/SetOverlayInputMethod handle=4098 method=1/, "mouse input"],
            [/SetOverlayWidthInMeters handle=4098 width=0\.56/, "width 0.56 m (512 of the 1280 px of the 1.4 m dashboard)"],
            [/SetOverlayFlag handle=4098 flag=32768 on=1/, "VisibleInDashboard"]
        ]) assert(re.test(m0), what + "\n" + m0);
        assert(!/^ShowOverlay handle=4098/m.test(m0), "not shown while the dashboard is hidden");
        s.event("shown");
        await waitFor(() => /^ShowOverlay handle=4098/m.test(s.mocklog()), 5000, "bar shown with the dashboard");
        const m1 = s.mocklog();
        assert(/GetTransformForOverlayCoordinates handle=4096 origin=1 at=640\.0,0\.0/.test(m1), "dashboard sampled at its bottom centre\n" + m1);
        const pose = /^SetOverlayTransformAbsolute handle=4098 origin=1 pos=\S+ m=(\S+)$/m.exec(m1);
        assert(pose, "absolute transform for the bar\n" + m1);
        // expected, derived independently: mock plane centre (0.3,1.2,-1.5), yaw 20 deg, dashboard 1.4 x 0.875 m
        const yaw = 20 * Math.PI / 180, cs = Math.cos(yaw), sn = Math.sin(yaw);
        const bottom = [0.3, 1.2 - 0.4375, -1.5];
        const c = [bottom[0] + 0.004 * sn, bottom[1] - (0.10 + 0.105 / 2), bottom[2] + 0.004 * cs];
        const want = [cs, 0, sn, c[0], 0, 1, 0, c[1], -sn, 0, cs, c[2]];
        const got = pose[1].split(/[/,]/).map(Number);
        assert(got.length === 12 && got.every((v, i) => Math.abs(v - want[i]) < 2e-3), `bar pose ${got.map(v => v.toFixed(3))} expected ${want.map(v => v.toFixed(3))}`);
        const poses = () => (s.mocklog().match(/^SetOverlayTransformAbsolute handle=4098/gm) || []).length;
        await sleep(700);
        eq(poses(), 1, "the pose is not re-sent while the dashboard stays where it is");
        s.event("hidden");
        await waitFor(() => /^HideOverlay handle=4098/m.test(s.mocklog().split("ShowOverlay handle=4098")[1] ?? ""), 5000, "bar hidden with the dashboard");
    } finally { await s.close(); }
});

test("call bar: never head-locked - when the dashboard pose can't be derived (fails / wrong units) the bar stays hidden", async () => {
    for (const [name, env] of [["xfail", { OPENVR_MOCK_XFORM_FAIL: "1" }], ["xunits", { OPENVR_MOCK_XFORM_UNITS: "norm" }]]) {
        const s = await dashSession("bar" + name, { env });
        try {
            await s.msg(m => m.t === "hello", "hello");
            s.event("shown");
            await waitFor(() => /cannot derive the dashboard pose, bar stays hidden/.test(s.out), 5000, name + ": logged");
            await sleep(500);
            assert(!/^SetOverlayTransformTrackedDeviceRelative handle=4098/m.test(s.mocklog()), name + ": never attached to the headset");
            assert(!/^SetOverlayTransformAbsolute handle=4098/m.test(s.mocklog()), name + ": no absolute pose from nonsense samples");
            assert(!/^ShowOverlay handle=4098/m.test(s.mocklog()), name + ": bar not shown");
        } finally { await s.close(); }
    }
});

test("call bar: comes up by itself when the dashboard pose is only known a moment after the tab opened", async () => {
    const s = await dashSession("barlate", { env: { OPENVR_MOCK_XFORM_FAILS: "3" } });
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await waitFor(() => /^ShowOverlay handle=4098/m.test(s.mocklog()), 3000, "bar shown after the pose works");
        assert(/^SetOverlayTransformAbsolute handle=4098/m.test(s.mocklog()), "placed under the dashboard");
    } finally { await s.close(); }
});

test("call bar: --no-bar creates no second overlay", async () => {
    const s = await session("nobar", { args: ["--no-bar"] });
    try {
        const hello = await s.msg(m => m.t === "hello", "hello");
        eq(hello.bar, 0, "hello bar=0");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        assert(!/framecord\.callbar/.test(s.mocklog()), "no call bar overlay\n" + s.mocklog());
    } finally { await s.close(); }
});

test("call bar: buttons and states are drawn (muted/deafened marked, hover, dim Leave), uploads only when something changed", async () => {
    const s = await dashSession("barstate");
    try {
        await s.msg(m => m.t === "hello", "hello");
        const px = (i, x, y) => i.at(x, y);
        // the colours of strips.hpp: a button, one that is off, under the laser; ACCENT is the frame of one that is on
        const CARD = 0x2E323C, PANEL = 0x22252D, LINE = 0x464B58, ACCENT = 0xFF9933;
        // y 10 is inside the button, in that frame; y 16 is above the icon
        let img = await ppmWait(s, i => i.w === 512 && i.h === 96, "bar image");
        eq([0, 1, 2, 3].map(b => px(img, BTN_X[["mute", "deafen", "leave", "restart"][b]], 10)), [CARD, CARD, PANEL, CARD].map(rgb), "idle colours");
        eq(px(img, 256, 4), rgb(0x16181E), "background outside the buttons");
        assert(Array.from({ length: 40 }, (_, i) => px(img, 40 + i, 64)).some(v => v.every(c => c > 200)), "the MUTE label is drawn in white under the icon");
        s.event("shown");  // a hidden bar is not redrawn (power): it catches up when the dashboard shows
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        const ups = () => texCount(s.mocklog(), BAR);
        // one image from the start, one that catches up: that one comes a moment after "visible"
        await waitFor(() => ups() >= 2, 5000, "the image that catches up");
        const n0 = ups();
        s.send({ t: "bar", muted: 0, deaf: 0, call: 0 });
        await sleep(300);
        eq(ups(), n0, "same state: no new texture");
        s.send({ t: "bar", muted: 1, deaf: 0, call: 1 });
        img = await ppmWait(s, i => i.at(64, 10).join() === rgb(ACCENT).join(), "muted button marked");
        eq([px(img, 192, 10), px(img, 320, 10)], [CARD, ACCENT].map(rgb), "deafen idle, leave marked while in a call");
        // the slash over the muted microphone (button centre is x 64, icon centre y 34)
        eq(px(img, 64, 34), rgb(ACCENT), "slash drawn across the muted mic");
        s.send({ t: "bar", muted: 1, deaf: 1, call: 1 });
        img = await ppmWait(s, i => i.at(192, 10).join() === rgb(ACCENT).join(), "deafened button marked");
        assert(ups() >= n0 + 2, "uploads for the two changes");
        // hover only changes the colour of that button
        s.event("bar move 448 48");
        img = await ppmWait(s, i => i.at(448, 10).join() === rgb(LINE).join(), "hovered button lighter");
        s.event("bar down 448 48");
        img = await ppmWait(s, i => i.at(448, 10).join() === rgb(PANEL).join(), "pressed button darker");
        s.event("bar up 448 48");
        img = await ppmWait(s, i => i.at(448, 10).join() === rgb(LINE).join(), "released: hover colour again");
        s.send({ t: "bar", muted: 0, deaf: 0, call: 0 });
        img = await ppmWait(s, i => i.at(64, 10).join() === rgb(CARD).join() && i.at(320, 10).join() === rgb(PANEL).join(), "back to idle");
    } finally { await s.close(); }
});

test("call bar: clicks (y flipped) on each button become bar_click; press and release on different buttons, or in the gaps, do not click", async () => {
    const s = await dashSession("barclick");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        for (const id of ["mute", "deafen", "leave"]) clickBar(s, id);
        // GL y 80 is image y 16 (inside the button); y 2 is image y 94 (in the padding)
        clickBar(s, "mute", 64, 80);
        s.event("bar move 64 48"); s.event("bar down 64 48"); s.event("bar move 192 48"); s.event("bar up 192 48");  // dragged off
        clickBar(s, "x", 4, 48);   // left padding
        clickBar(s, "x", 64, 2);   // bottom padding
        s.event("bar down 64 48 2"); s.event("bar up 64 48 2");  // right button
        await waitFor(() => s.msgs.filter(m => m.t === "bar_click").length >= 4, 5000, "clicks");
        await sleep(300);
        eq(s.msgs.filter(m => m.t === "bar_click").map(m => m.id), ["mute", "deafen", "leave", "mute"], "clicks in order, nothing for drags, gaps and the right button");
    } finally { await s.close(); }
});

// A fake launcher: records its pid and parent pid
function fakeLauncher(dir) {
    const l = path.join(dir, "fake-launcher.sh"), marker = path.join(dir, "launcher-ran");
    fs.writeFileSync(l, `#!/bin/sh\necho "run $$ $PPID $(date +%s%N)" >> "${marker}"\n`, { mode: 0o755 });
    return { launcher: l, marker, lines: () => (fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim().split("\n") : []) };
}

test("restart: Electron answers (restart_ack) -> the helper does not start the launcher", async () => {
    const dir = fs.mkdtempSync(path.join(work, "fl-"));
    const fl = fakeLauncher(dir);
    const s = await dashSession("restartack", { args: ["--launcher", fl.launcher, "--restart-timeout", "1200"] });
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        clickBar(s, "restart");
        await s.msg(m => m.t === "bar_click" && m.id === "restart", "restart click");
        await sleep(300);
        s.send({ t: "restart_ack" });
        await sleep(2200);
        eq(fl.lines().length, 0, "launcher not started");
        assert(s.proc.exitCode === null, "helper still running");
    } finally { await s.close(); }
});

test("restart: no answer from Electron within 5 s (default) -> the helper starts the launcher detached, once", async () => {
    const dir = fs.mkdtempSync(path.join(work, "fl-"));
    const fl = fakeLauncher(dir);
    const s = await dashSession("restartnoack", { args: ["--launcher", fl.launcher] });
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        const t0 = Date.now();
        clickBar(s, "restart");
        await sleep(3500);
        eq(fl.lines().length, 0, "not yet after 3.5 s");
        await waitFor(() => fl.lines().length >= 1, 5000, "launcher started");
        const dt = Date.now() - t0;
        assert(dt >= 4800 && dt < 7500, "after about 5 s, took " + dt + " ms");
        const [, pid, ppid] = fl.lines()[0].split(" ");
        assert(+pid !== s.proc.pid && +ppid !== s.proc.pid, `detached: not a child of the helper (pid ${pid}, parent ${ppid}, helper ${s.proc.pid})`);
        await sleep(500);
        eq(fl.lines().length, 1, "started once");
        assert(s.proc.exitCode === null, "helper keeps running until the launcher replaces it");
        assert(/did not answer the restart request within 5000 ms/.test(s.out), "logged");
    } finally { await s.close(); }
});

test("restart: a launcher that does not exist is logged and does not hurt the helper", async () => {
    const s = await dashSession("restartbad", { args: ["--launcher", "/nonexistent/frame-cord", "--restart-timeout", "300"] });
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        clickBar(s, "restart");
        await waitFor(() => /not executable/.test(s.out), 4000, "logged");
        assert(s.proc.exitCode === null, "helper still running");
    } finally { await s.close(); }
});

test("exit order with the keyboard open and the bar: HideKeyboard, hide dashboard + bar, clear, destroy bar then dashboard, VR_Shutdown", async () => {
    const s = await session("exitkbd");
    try {
        await s.msg(m => m.t === "hello", "hello");
        s.event("shown");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        s.send({ t: "kbd", show: 1, multi: 0, max: 100, desc: "x" });
        await waitFor(() => /ShowKeyboardForOverlay/.test(s.mocklog()), 3000, "keyboard");
        s.send({ t: "quit" });
        eq(await Promise.race([s.exited, sleep(5000).then(() => "timeout")]), { code: 0, sig: null }, "exit");
        const m = s.mocklog();
        const at = re => { const i = m.search(re); assert(i >= 0, "missing " + re + "\n" + m); return i; };
        const order = [/^HideKeyboard$/m, /^HideOverlay handle=4096/m, /^ClearOverlayTexture handle=4096/m, /^ClearOverlayTexture handle=4098/m, /^DestroyOverlay handle=4098/m, /^DestroyOverlay handle=4096/m, /^VR_ShutdownInternal/m].map(at);
        assert(order.every((v, i) => i === 0 || order[i - 1] < v), "order " + order);
        assert(/^HideOverlay handle=4098/m.test(m) && at(/^HideOverlay handle=4098/m) < at(/^ClearOverlayTexture handle=4096/m), "bar hidden before anything is cleared");
        assert(/SetOverlayRaw=0/.test(m), "no SetOverlayRaw");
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
