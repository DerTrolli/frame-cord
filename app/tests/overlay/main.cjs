// Electron main for the overlay end-to-end test (run under xvfb by e2e.mjs).
// The real frameOverlay.ts (bundled) drives an offscreen window; the real fc-overlay helper runs
// against the mock libopenvr. The mock's "SteamVR side" is scripted by appending to an events file.
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const cfg = JSON.parse(process.env.OVERLAY_E2E);
const { FrameOverlay } = require(cfg.bundle);
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("disable-gpu");

const bail = (msg, code = 2) => { console.log("RESULTS:" + JSON.stringify({ fatal: msg })); app.exit(code); };
setTimeout(() => bail("global timeout"), 150000).unref();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + what);
        await sleep(25);
    }
}
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const read = p => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const mock = () => read(cfg.mockLog);
const tex = () => mock().split("\n").filter(l => l.startsWith("TEX handle=4096 ")).length;
const script = line => fs.appendFileSync(cfg.events, line + "\n");

app.whenReady().then(async () => {
    const logs = [];
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true, frame: false,
        webPreferences: { offscreen: true, sandbox: false, backgroundThrottling: false } });
    await win.loadFile(cfg.page);
    const overlay = new FrameOverlay(win.webContents, {
        helper: cfg.helper, socketPath: cfg.socket, shmPath: cfg.shm, backoff: [200, 400],
        helperEnv: { OPENVR_MOCK_LOG: cfg.mockLog, OPENVR_MOCK_EVENTS: cfg.events, OPENVR_MOCK_TEXLOG: "1", FC_OVERLAY_DEBUG: "1" },
        log: m => { logs.push(m); if (process.env.E2E_VERBOSE) console.log("[overlay]", m); }
    });
    const events = () => win.webContents.executeJavaScript("window.__ev");
    const clearEvents = () => win.webContents.executeJavaScript("window.__ev.length = 0");
    const results = [];
    const test = async (name, fn) => {
        try { await fn(); results.push({ name, ok: true }); }
        catch (e) { results.push({ name, ok: false, err: String(e.stack || e) }); }
    };

    await overlay.start();

    await test("frames reach the helper: texture submitted, 1280x800, page pixels", async () => {
        await waitFor(() => tex() >= 1, 20000, "first texture\n" + logs.join("\n") + "\n" + mock());
        assert(/TEX handle=4096 n=1 1280x800/.test(mock()), "texture size\n" + mock());
        const s = overlay.status();
        assert(s.connected && s.framesSent >= 1, "status " + JSON.stringify(s));
    });

    await test("not shown yet: painting stops after the first frame", async () => {
        await waitFor(() => !overlay.status().painting, 5000, "painting stopped");
        const n = overlay.status().framesSent;
        await sleep(500);
        assert(overlay.status().framesSent === n, "no frames while the dashboard is hidden");
        assert(tex() === 1, "one texture submit so far, got " + tex());
    });

    await test("shown: painting resumes, partial dirty rectangles reach the helper", async () => {
        script("shown");
        await waitFor(() => overlay.status().visible && overlay.status().painting, 5000, "visible + painting");
        const before = tex();
        await waitFor(() => /frame n=\d+ slot=\d rect=0,0 (1280x800|1279x799) px00=ff0a64c8 center=ff0a64c8/.test(logs.join("\n")), 5000, "a complete frame with the page pixels (page background #0a64c8):\n" + logs.join("\n"));
        await waitFor(() => tex() >= before + 5, 10000, "more textures after shown\n" + logs.join("\n"));
        assert(/frame n=\d+ slot=\d rect=\d+,\d+ \d+x\d+ /.test(logs.join("\n")) && logs.some(l => /rect=\d+,\d+ (\d+)x(\d+)/.test(l) && !/rect=0,0 1280x800/.test(l)), "a partial rectangle was uploaded");
    });

    await test("mouse: move, click (y flipped), double click with clickCount 2", async () => {
        await clearEvents();
        script("move 300 600");           // page (300,200)
        script("down 300 600 1");
        script("up 300 600 1");
        await waitFor(async () => (await events()).some(e => e.type === "click"), 5000, "click in the page");
        let ev = await events();
        const down = ev.find(e => e.type === "mousedown");
        assert(down && down.x === 300 && down.y === 200 && down.button === 0 && down.detail === 1, "mousedown " + JSON.stringify(down));
        assert(ev.find(e => e.type === "mouseup"), "mouseup");
        assert(ev.find(e => e.type === "mousemove" && e.x === 300 && e.y === 200), "mousemove at 300,200: " + JSON.stringify(ev.slice(0, 5)));
        await clearEvents();
        await sleep(700); // past the double click time of the first click
        script("down 300 600 1"); script("up 300 600 1"); script("down 300 600 1"); script("up 300 600 1");
        await waitFor(async () => (await events()).some(e => e.type === "dblclick"), 5000, "double click");
        ev = await events();
        assert(ev.filter(e => e.type === "click").map(e => e.detail).join() === "1,2", "click details " + JSON.stringify(ev.filter(e => e.type === "click")));
        await clearEvents();
        script("down 300 600 2"); script("up 300 600 2");
        await waitFor(async () => (await events()).some(e => e.type === "mouseup"), 5000, "right button");
        ev = await events();
        assert(ev.find(e => e.type === "mousedown").button === 2, "right button is DOM button 2");
    });

    await test("scroll: smooth scroll down (negative dy) scrolls the page down, up scrolls back", async () => {
        await clearEvents();
        script("move 640 400");
        script("scroll 0 -2");
        await waitFor(async () => (await events()).some(e => e.type === "wheel"), 5000, "wheel event");
        const w = (await events()).find(e => e.type === "wheel");
        assert(w.deltaY > 0 && w.deltaX === 0, "wheel deltaY>0 for scrolling down: " + JSON.stringify(w));
        assert(Math.abs(w.deltaY) === 200, "100 px per unit: " + w.deltaY);
        assert(w.x === 640 && w.y === 400, "wheel at the last mouse position " + JSON.stringify(w));
        const y1 = await waitFor(async () => { const y = await win.webContents.executeJavaScript("scrollY"); return y > 0 ? y : 0; }, 5000, "scrollY > 0");
        script("scroll 0 1");
        await waitFor(async () => (await win.webContents.executeJavaScript("scrollY")) < y1, 5000, "scrolled back up");
    });

    await test("hidden: painting and texture submits stop; shown again resumes", async () => {
        script("hidden");
        await waitFor(() => !overlay.status().visible && !overlay.status().painting, 5000, "hidden + not painting");
        await sleep(300);
        const n = overlay.status().framesSent, t = tex();
        await sleep(800);
        assert(overlay.status().framesSent === n, "no frames sent while hidden");
        assert(tex() === t, "no texture submits while hidden");
        script("shown");
        await waitFor(() => tex() > t, 10000, "texture submits after shown");
        assert(overlay.status().painting, "painting again");
    });

    await test("helper dies (SIGKILL): restarted with backoff, frames and input work again", async () => {
        const pid = overlay.status().helperPid;
        assert(pid, "helper pid");
        const t = tex();
        const inits = () => (mock().match(/VR_InitInternal2/g) || []).length;
        assert(inits() === 1, "one VR_Init so far");
        process.kill(pid, "SIGKILL");
        await waitFor(() => !overlay.status().connected, 5000, "disconnected");
        assert(!overlay.status().painting, "not painting without a helper");
        await waitFor(() => overlay.status().connected && overlay.status().helperPid !== pid, 15000, "reconnected\n" + logs.join("\n"));
        assert(overlay.status().starts === 2, "second start");
        assert(inits() === 2, "second VR_Init");
        await waitFor(() => tex() > t, 10000, "a texture from the new helper\n" + logs.join("\n"));
        script("shown");
        await waitFor(() => overlay.status().visible, 5000, "visible again");
        await clearEvents();
        script("down 300 600 1"); script("up 300 600 1");
        await waitFor(async () => (await events()).some(e => e.type === "click"), 5000, "click after the restart");
        assert(logs.some(l => /restarting the helper in 200 ms/.test(l)), "backoff logged");
    });

    await test("stop: helper leaves cleanly (exit 0, safe order), socket and shared memory removed", async () => {
        const starts = () => (mock().match(/VR_InitInternal2/g) || []).length;
        await overlay.stop();
        assert(logs.some(l => /helper exited \(code 0, signal null\)/.test(l)), "exit code 0\n" + logs.join("\n"));
        const m = mock();
        const last = re => { const i = [...m.matchAll(re)].map(x => x.index).pop(); assert(i !== undefined, "missing " + re); return i; };
        const hide = last(/^HideOverlay handle=4096/gm), clr = last(/^ClearOverlayTexture handle=4096/gm), des = last(/^DestroyOverlay handle=4096/gm), shut = last(/^VR_ShutdownInternal/gm);
        assert(hide < clr && clr < des && des < shut, "shutdown order");
        assert(!/^SetOverlayRaw/m.test(m), "no SetOverlayRaw");
        assert(!fs.existsSync(cfg.socket) && !fs.existsSync(cfg.shm), "socket and shm files removed");
        assert(starts() === 2, "no restart after stop: " + starts());
        assert(overlay.status().painting, "page painting restored");
    });

    console.log("RESULTS:" + JSON.stringify(results));
    app.exit(0);
});
