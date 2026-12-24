// Electron main for the overlay end-to-end test (run under xvfb by e2e.mjs).
// The real frameOverlay.ts (bundled) drives an offscreen window; the real fc-overlay helper runs
// against the mock libopenvr. The mock's "SteamVR side" is scripted by appending to an events file.
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("fs");
const path = require("path");

const cfg = JSON.parse(process.env.OVERLAY_E2E);
const { FrameOverlay, IpcEvents } = require(cfg.bundle);
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("disable-gpu");

const bail = (msg, code = 2) => { console.log("RESULTS:" + JSON.stringify({ fatal: msg })); app.exit(code); };
setTimeout(() => bail("global timeout"), 240000).unref();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + (typeof what === "function" ? await what() : what));
        await sleep(25);
    }
}
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const read = p => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const mock = () => read(cfg.mockLog);
const tex = () => mock().split("\n").filter(l => l.startsWith("TEX handle=4096 ")).length;
const script = line => fs.appendFileSync(cfg.events, line + "\n");

app.whenReady().then(async () => {
    const logs = [];
    // what ipc.ts does in the app: tell the preload that the overlay is on
    ipcMain.on(IpcEvents.FRAME_OVERLAY_IS, e => { e.returnValue = true; });
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true, frame: false,
        webPreferences: { offscreen: true, sandbox: false, backgroundThrottling: false, preload: cfg.preload, contextIsolation: true } });
    win.webContents.on("console-message", (...a) => { const m = a[0] && a[0].message !== undefined ? a[0].message : a[2]; logs.push("page: " + m); });
    await win.loadFile(cfg.page);
    await win.webContents.executeJavaScript(read(cfg.renderer));  // the real renderer scripts (keyboard focus tracking, call bar)
    const overlay = new FrameOverlay(win.webContents, {
        helper: cfg.helper, socketPath: cfg.socket, shmPath: cfg.shm, backoff: [200, 400], launcher: cfg.fakeLauncher,
        helperArgs: ["--launcher", cfg.fakeLauncher, "--restart-timeout", "2000", "--bar-dump", cfg.ppm, "--no-window", "--no-wrist"],
        helperEnv: { OPENVR_MOCK_LOG: cfg.mockLog, OPENVR_MOCK_EVENTS: cfg.events, OPENVR_MOCK_TEXLOG: "1", FC_OVERLAY_DEBUG: "1", ...cfg.home },
        log: m => { logs.push(m); if (process.env.E2E_VERBOSE) console.log("[overlay]", m); }
    });
    const js = code => win.webContents.executeJavaScript(code);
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

    // ---- phase 2 -----------------------------------------------------------------------------
    const mockLines = re => mock().split("\n").filter(l => re.test(l));
    const shows = () => mockLines(/^ShowKeyboardForOverlay /);
    const hides = () => mockLines(/^HideKeyboard$/).length;
    // click at page coordinates (y from the top); OpenVR's y goes up from the bottom
    const click = (x, y) => { script(`down ${x} ${800 - y} 1`); script(`up ${x} ${800 - y} 1`); };
    const ppm = () => { const b = fs.readFileSync(cfg.ppm); const m = /^P6\n(\d+) (\d+)\n255\n/.exec(b.toString("latin1", 0, 30)); return (x, y) => [...b.subarray(m[0].length + (y * +m[1] + x) * 3, m[0].length + (y * +m[1] + x) * 3 + 3)].join(); };
    const barColor = async (x, want, what) => waitFor(() => { try { return ppm()(x, 10) === want; } catch { return false; } }, 5000, what);
    const GREY = "46,50,60", MARKED = "255,153,51", DIM = "34,37,45", GREY_HOVER = "70,75,88";  // the pointer stays on the button it clicked
    const launches = () => (fs.existsSync(cfg.marker) ? fs.readFileSync(cfg.marker, "utf8").trim().split("\n").filter(Boolean) : []);

    await test("keyboard: click into an input -> ShowKeyboardForOverlay (single line, placeholder, 256 chars, not modal); a read-only input does not", async () => {
        click(100, 320);  // #inp
        await waitFor(() => shows().length >= 1, 5000, "ShowKeyboardForOverlay\nactive=" + (await js("document.activeElement.id + ' hasFocus=' + document.hasFocus() + ' api=' + JSON.stringify(Object.keys(VesktopNative.frameOverlay))")) + "\n" + logs.filter(l => !/helper: .*frame n=/.test(l)).join("\n"));
        assert(/^ShowKeyboardForOverlay handle=4096 mode=0 line=0 flags=5 desc=Type here max=256 text= uv=0$/.test(shows()[0]), shows()[0]);
        assert(overlay.status().keyboardOpen, "status");
        click(100, 540);  // #ro, read only: leaves the input, takes no keyboard
        await waitFor(() => hides() >= 1, 5000, "HideKeyboard after leaving for a read-only field");
        assert(shows().length === 1, "no show for the read-only field");
    });

    await test("keyboard: scripted characters reach the input, Backspace removes, Enter arrives as a key", async () => {
        click(100, 320);
        await waitFor(() => shows().length >= 2, 5000, "shown again");
        await js("window.__keys.length = 0");
        script("char 68"); script("char 69"); script("char e282ac"); script("char 08"); script("char 0a");
        await waitFor(async () => (await js("window.__keys")).includes("inp:Enter"), 5000, "Enter key");
        eq(await js("inp.value"), "hi", "typed h, i, euro; backspace removed the euro");
        const keys = await js("window.__keys");
        assert(keys.includes("inp:Backspace"), "Backspace key event: " + keys);
    });

    await test("keyboard: textarea gets multi-line mode, its maxlength, newline from Enter; moving between fields does not flicker the keyboard", async () => {
        const h0 = hides();
        click(100, 400);  // #ta
        await waitFor(() => shows().length >= 3, 5000, "shown for the textarea");
        assert(/line=1 flags=5 desc=Notes max=500 /.test(shows()[2]), shows()[2]);
        await sleep(500);
        assert(hides() === h0, "no HideKeyboard between two fields");
        script("char 61"); script("char 0a"); script("char 62"); script("char 63"); script("char 08");
        const text = async () => "textarea text a, newline, b: " + (await js("JSON.stringify(ta.value)"));
        await waitFor(async () => (await js("ta.value")) === "a\nb", 5000, text);
    });

    await test("keyboard: typed as fast as it goes, letters never overtake Enter or Backspace", async () => {
        await js("ta.value = ''");
        const rounds = 40;
        for (let i = 0; i < rounds; i++) for (const c of ["61", "0a", "62", "63", "08"]) script("char " + c);
        await waitFor(async () => (await js("ta.value")) === "a\nb".repeat(rounds), 15000, async () => "every letter in its place: " + (await js("JSON.stringify(ta.value)")));
    });

    await test("keyboard: contenteditable (Slate-like) box: multi line, aria-label, text typed, Enter is a key (sends), Backspace edits", async () => {
        click(100, 480);  // #ce
        await waitFor(() => shows().length >= 4, 5000, "shown for the message box");
        assert(/line=1 flags=5 desc=Message #general max=2000 /.test(shows()[3]), shows()[3]);
        script("char 68"); script("char 656c6c6f"); script("char 08"); script("char 0a");
        await waitFor(async () => (await js("window.__sent")).length === 1, 5000, "Enter sent the message");
        eq(await js("window.__sent"), ["hell"], "h + ello, backspace removed the o");
        eq(await js("ce.textContent"), "", "box cleared by the page's own Enter handler");
    });

    await test("keyboard: closed by the user, then a tap into the same box shows it again; clicking elsewhere hides it", async () => {
        script("kclosed");
        await waitFor(() => !overlay.status().keyboardOpen, 5000, "closed state");
        const n = shows().length;
        click(100, 480);
        await waitFor(() => shows().length === n + 1, 5000, "shown again after the tap");
        const h = hides();
        click(900, 700);  // nothing focusable
        await waitFor(() => hides() === h + 1, 5000, "HideKeyboard on blur");
        assert(!overlay.status().keyboardOpen, "closed");
        script("kdone"); await sleep(100);  // harmless
    });

    await test("call bar: the bar texture is submitted (512x96), the bar is shown with the dashboard", async () => {
        await waitFor(() => /TEX handle=4098 n=1 512x96/.test(mock()), 5000, "bar texture\n" + mock());
        assert(/^ShowOverlay handle=4098/m.test(mock()), "bar shown while the dashboard tab is visible");
        assert(/^SetOverlayTransformAbsolute handle=4098 /m.test(mock()), "bar placed under the dashboard");
        await barColor(64, GREY, "idle mute button");
        assert(ppm()(320, 10) === DIM, "leave dimmed outside a call");
    });

    await test("call bar: the call state of the page (joined a call) is drawn", async () => {
        await js('window.__setVoice({ ch: "123" })');
        await barColor(320, MARKED, "leave marked in a call");
    });

    await test("call bar: Mute click -> the page's toggleSelfMute runs -> state comes back and Mute turns red; again toggles back", async () => {
        script("bar move 64 48"); script("bar down 64 48"); script("bar up 64 48");
        await waitFor(async () => (await js("window.__voice.calls")).includes("mute"), 5000, "toggleSelfMute called");
        await barColor(64, MARKED, "mute button marked");
        assert((await js("window.__voice.mute")) === true, "muted");
        script("bar down 64 48"); script("bar up 64 48");
        await barColor(64, GREY_HOVER, "mute button idle again");
        eq(await js("window.__voice.calls"), ["mute", "mute"], "two toggles");
    });

    await test("call bar: Deafen click -> toggleSelfDeaf; deafened shows muted too", async () => {
        script("bar move 192 48"); script("bar down 192 48"); script("bar up 192 48");
        await waitFor(async () => (await js("window.__voice.calls")).includes("deafen"), 5000, "toggleSelfDeaf called");
        await barColor(192, MARKED, "deafen marked");
        await barColor(64, MARKED, "mute marked while deafened");
        script("bar down 192 48"); script("bar up 192 48");
        await barColor(192, GREY_HOVER, "deafen idle again");
        await barColor(64, GREY, "mute idle again");
    });

    await test("call bar: Leave click -> voice disconnect (selectVoiceChannel(null)) -> Leave dims; a second click does nothing", async () => {
        script("bar move 320 48"); script("bar down 320 48"); script("bar up 320 48");
        await waitFor(async () => (await js("window.__voice.calls")).includes("leave:null"), 5000, "left the call");
        await barColor(320, DIM, "leave dimmed again");
        script("bar down 320 48"); script("bar up 320 48");
        await sleep(400);
        eq((await js("window.__voice.calls")).filter(c => c.startsWith("leave")).length, 1, "no second leave");
    });

    await test("call bar: missing Discord internals are logged, never crash the page", async () => {
        await js("(() => { const w = window.Vencord.Webpack; window.__saved = w.findByProps; w.findByProps = () => undefined; return 1; })()");
        const before = (await js("window.__voice.calls")).length;
        script("bar move 64 48"); script("bar down 64 48"); script("bar up 64 48");
        await sleep(600);
        eq((await js("window.__voice.calls")).length, before, "nothing was toggled");
        eq(await js("1 + 1"), 2, "page alive");
        await js("window.Vencord.Webpack.findByProps = window.__saved; 0");
    });

    await test("settings buttons: what the settings page asks for reaches the helper", async () => {
        overlay.windowButton("put_back");
        await waitFor(() => logs.some(l => /window: put_back asked for in the settings/.test(l)), 5000, "helper heard it");
    });

    await test("restart: click -> Electron answers and runs the launcher once; the helper does not start a second one", async () => {
        const n0 = launches().length;
        script("bar move 448 48"); script("bar down 448 48"); script("bar up 448 48");
        await waitFor(() => launches().length === n0 + 1, 5000, "launcher run by Electron");
        assert(overlay.status().restarts === 1, "status restarts");
        await sleep(3200);  // past the helper's 2 s restart timeout
        assert(launches().length === n0 + 1, "no second launch from the helper, got " + launches().length);
        assert(logs.some(l => /restart requested/.test(l)), "logged");
    });

    await test("restart with Electron's main process hung (3.2 s): the helper starts the launcher itself after its timeout", async () => {
        const n0 = launches().length;
        script("bar move 448 48"); script("bar down 448 48"); script("bar up 448 48");
        // block this process right away: no socket reads, no answer
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3200);
        const during = launches().length;  // read before the event loop sees the click
        assert(during === n0 + 1, "the helper ran the launcher while Electron was blocked: " + during + " vs " + n0);
        const [, , ppid] = launches()[n0].split(" ");
        assert(+ppid !== process.pid && +ppid !== overlay.status().helperPid, "the helper's launcher is detached (parent " + ppid + ", not Electron " + process.pid + " or the helper)");
        await waitFor(() => launches().length === n0 + 2, 5000, "Electron handles the late click too");
    });

    await test("hidden: painting and texture submits stop; shown again resumes", async () => {
        script("hidden");
        await waitFor(() => !overlay.status().visible && !overlay.status().painting, 5000, "hidden + not painting");
        await waitFor(() => { const m = mock(); return m.lastIndexOf("HideOverlay handle=4098") > m.lastIndexOf("ShowOverlay handle=4098"); }, 5000, "the call bar is hidden with the dashboard");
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
        await js('window.__setVoice({ mute: true, ch: "9" })');  // the new helper must be told
        const t = tex();
        const inits = () => (mock().match(/VR_InitInternal2 type=2/g) || []).length;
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
        await barColor(64, MARKED, "the new helper draws the current call state (muted)");
        await barColor(320, MARKED, "... in a call");
        await clearEvents();
        script("down 300 600 1"); script("up 300 600 1");
        await waitFor(async () => (await events()).some(e => e.type === "click"), 5000, "click after the restart");
        assert(logs.some(l => /restarting the helper in 200 ms/.test(l)), "backoff logged");
    });

    await test("stop: helper leaves cleanly (exit 0, safe order), socket and shared memory removed", async () => {
        const starts = () => (mock().match(/VR_InitInternal2 type=2/g) || []).length;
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

    await test("floating window: with the menu closed the page is painted for the window, and a click with its laser arrives", async () => {
        const at = mock().length, since = () => mock().slice(at);
        const own = new FrameOverlay(win.webContents, {
            helper: cfg.helper, socketPath: cfg.socket, shmPath: cfg.shm, backoff: [200, 400], launcher: cfg.fakeLauncher, helperArgs: [],
            helperEnv: { OPENVR_MOCK_LOG: cfg.mockLog, OPENVR_MOCK_EVENTS: cfg.events, OPENVR_MOCK_TEXLOG: "1", OPENVR_MOCK_WORLD: "head 0 1.6 0;hand right 0.15 1.3 -0.2 0.15 0 -0.1", ...cfg.home },
            log: m => { logs.push(m); if (process.env.E2E_VERBOSE) console.log("[overlay]", m); }
        });
        await own.start();
        try {
            await waitFor(() => /^ShowOverlay handle=4099$/m.test(since()), 10000, "window\n" + since());
            await waitFor(() => own.status().visible && own.status().painting, 3000, "painting for the window");
            const shows = () => since().split("\n").filter(l => l.startsWith("TEX handle=4099 ")).length, n = shows();
            await js("document.body.style.background = 'rgb(9, 99, 9)'");
            await waitFor(() => shows() > n, 5000, "a change of the page reaches the window");
            await clearEvents();
            script("hand right 0.15 1.3 -0.2 0 1.5 -1.2");
            await waitFor(() => /^LASER on framecord\.window$/m.test(since()), 3000, "laser");
            await sleep(150);
            script("trigger right 1"); await sleep(100); script("trigger right 0");
            await waitFor(async () => (await events()).some(e => e.type === "click"), 5000, "click in the page");
            assert(logs.every(l => !/unknown|TypeError/.test(l)), "no complaint about the new lines");
        } finally { await own.stop(); }
        assert(since().lastIndexOf("LASER off framecord.window") > since().lastIndexOf("LASER on framecord.window"), "the laser is off afterwards");
    });

    // the normal flat window: see flat.cjs
    await require(cfg.flatTest)({ cfg, test, sleep, waitFor, assert, eq, read, logs, renderer: read(cfg.renderer) });

    console.log("RESULTS:" + JSON.stringify(results));
    app.exit(0);
});
