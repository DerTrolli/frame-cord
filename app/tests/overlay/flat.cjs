// The second half of the overlay end-to-end test (loaded by main.cjs): the normal flat window, which is what the app
// uses, with the floating window in the mock's scripted room. Frames come from a frame subscription, the laser's
// presses are sent to the window overlay as they are ("win down X Y", y from the bottom).
const { BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

module.exports = async ({ cfg, test, sleep, waitFor, assert, eq, read, logs, renderer }) => {
    const { FrameOverlay, applyOverlayWindowOptions } = require(cfg.bundle);
    const events = path.join(cfg.flat, "events"), mockLog = path.join(cfg.flat, "mock.log");
    fs.writeFileSync(events, "");
    const mock = () => read(mockLog);
    const script = line => fs.appendFileSync(events, line + "\n");
    // the newest helper's window: its number depends on whether there is a tab
    const floatingWindow = () => [...mock().matchAll(/^CreateOverlay key=framecord\.window .* handle=(\d+)$/gm)].at(-1)?.[1];
    const shownIn = log => log.includes(`\nShowOverlay handle=${floatingWindow()}\n`);
    const tex = h => mock().split("\n").filter(l => l.startsWith(`TEX handle=${h} `)).length;
    const lines = [];
    const said = re => lines.some(l => re.test(l));
    const hooks = { quit: [], force: 0, trouble: [], layout: "en" };
    const proc = path.join(cfg.flat, "proc");
    fs.mkdirSync(proc);

    const win = new BrowserWindow(applyOverlayWindowOptions(
        { show: true, webPreferences: { sandbox: false, backgroundThrottling: false, preload: cfg.preload, contextIsolation: true } }, false));
    const wc = win.webContents;
    const js = code => wc.executeJavaScript(code);
    const load = async () => { await js(renderer); await js("ce.style.top = '200px'; ro.style.display = 'none'; 0"); };
    await win.loadFile(cfg.page);
    await load();

    const make = (extra = {}, target = wc) => new FrameOverlay(target, {
        helper: cfg.helper, socketPath: cfg.socket, shmPath: cfg.shm, backoff: [200], launcher: cfg.fakeLauncher,
        // as the app starts it next to its flat window (overlayTab, helperWindowArgs)
        helperArgs: ["--no-tab", "--launcher", cfg.fakeLauncher],
        helperEnv: {
            OPENVR_MOCK_LOG: mockLog, OPENVR_MOCK_EVENTS: events, OPENVR_MOCK_TEXLOG: "1", FC_OVERLAY_DEBUG: "1",
            OPENVR_MOCK_WORLD: "head 0 1.6 0;hand left -0.15 1.3 -0.2 -0.15 0 -0.1;hand right 0.15 1.3 -0.2 0.15 0 -0.1",
            ...cfg.home, HOME: cfg.flat
        },
        log: m => { lines.push(m); logs.push(m); if (process.env.E2E_VERBOSE) console.log("[flat]", m); },
        layout: () => hooks.layout, saveLayout: l => (hooks.layout = l),
        quit: () => hooks.quit.push({ calls: null, inCall: overlay.callState.inCall }), forceExit: () => hooks.force++,
        onTrouble: t => hooks.trouble.push(t), procDir: proc, watchMs: 100, ...extra
    });
    let overlay = make();
    const status = () => overlay.status();

    // a press of the laser on the window, at page coordinates (y from the top)
    const press = async (x, y, ms = 30) => { script(`win down ${x} ${800 - y} 1`); await sleep(ms); script(`win up ${x} ${800 - y} 1`); };
    const doublePress = async () => { for (const v of [1, 0, 1, 0]) { script(`btn left show ${v}`); await sleep(130); } };
    const panel = () => js("!!document.getElementById('fc-keyboard')");
    const keys = () => js(`Array.from(document.getElementById('fc-keyboard').shadowRoot.querySelectorAll('.key'), e => {
        const r = e.getBoundingClientRect(); return { label: e.textContent, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), left: r.left, right: r.right, bottom: r.bottom }; })`);
    const key = async (label, ms) => {  // waits for the key: Shift and the language key draw the keyboard again
        const k = await waitFor(async () => (await keys()).find(k => k.label === label), 4000, "a key " + label);
        await press(k.x, k.y, ms);
    };
    const value = (what, want, ms = 4000) => waitFor(async () => (await js(what)) === want, ms, async () => `${what} to be ${JSON.stringify(want)}, is ${JSON.stringify(await js(what))}`);

    await overlay.start();

    await test("flat window: stays a normal visible window, and its picture reaches the floating window", async () => {
        await waitFor(() => shownIn(mock()) && tex(floatingWindow()) >= 1, 20000, () => "window shown with a picture\n" + lines.join("\n") + "\n" + mock());
        assert(!wc.isOffscreen() && win.isVisible(), "a normal window");
        assert(!/CreateDashboardOverlay|framecord\.callbar/.test(mock()), "nothing of ours in SteamVR's menu\n" + mock());
        await waitFor(() => status().visible && status().painting, 3000, "painting while seen");
        await js("document.body.style.background = document.documentElement.style.background = 'rgb(9, 99, 9)'");
        await waitFor(() => said(/px00=ff096309/), 5000, () => "the new colour in a frame\n" + lines.slice(-8).join("\n"));
        const n = status().framesSent;
        await sleep(1000);
        const fps = status().framesSent - n;
        assert(fps >= 5 && fps <= 32, "at most 30 pictures a second, got " + fps);
    });

    await test("painting only when somebody can see it: a double press hides the window and stops it", async () => {
        await doublePress();
        await waitFor(() => !status().visible && !status().painting, 4000, "hidden and not painting");
        await sleep(200);
        const n = status().framesSent, t = tex(floatingWindow());
        await sleep(700);
        eq([status().framesSent - n, tex(floatingWindow()) - t], [0, 0], "no pictures while hidden");
        await doublePress();
        await waitFor(() => status().visible && status().painting && status().framesSent > n, 4000, "shown: pictures again");
    });

    // Every picture of a playing <video> makes Chromium hand over the whole window again, also when it is the same one.
    await test("the streamer's own tile standing still: the window gets no picture for it, and does again when it plays", async () => {
        const pictures = async () => { const n = () => status().framesSent + status().framesSkipped, from = n(); await sleep(1000); return n() - from; };
        await js(`{
            tick.style.display = "none";
            const track = new MediaStreamTrackGenerator({ kind: "video" }), out = track.writable.getWriter();
            const card = new Uint8Array(288 * 162 * 1.5).fill(90);
            let t = 0;
            window.feed = setInterval(() => out.write(new VideoFrame(card, { format: "I420", codedWidth: 288, codedHeight: 162, timestamp: t += 33333 })), 33);
            window.ownTile = Object.assign(document.createElement("video"), { autoplay: true, muted: true, style: "position:fixed;left:500px;top:300px" });
            ownTile.onpause = () => ownTile.play();  // as Discord's component does
            ownTile.srcObject = new MediaStream([track]);
            document.body.append(ownTile);
            window.ownTrack = track; 0;
        }`);
        try {
            await waitFor(() => js("ownTile.videoWidth"), 5000, "the tile plays");
            await sleep(700);
            assert(await pictures() >= 15, "a playing tile: many pictures");
            await js("window.letGo = holdTiles(ownTrack); 0");
            await waitFor(() => js("ownTile.paused"), 3000, "the tile stands still");
            await sleep(300);
            const still = await pictures();
            assert(still <= 1, "none for a tile that stands still, got " + still);
            await js("letGo()");
            await sleep(300);
            assert(await pictures() >= 15, "plays again");
        } finally { await js("clearInterval(feed); ownTrack.stop(); ownTile.remove(); tick.style.display = ''; 0"); }
    });

    await test("keyboard in the window: pressing a field opens it, Discord gets the upper half, SteamVR's is not asked", async () => {
        await press(100, 320);  // #inp
        await waitFor(panel, 5000, () => "page keyboard\n" + lines.slice(-10).join("\n"));
        eq([status().surface, status().panel, status().keyboardOpen], ["win", true, true], "status");
        eq(await js("document.body.getBoundingClientRect().height"), 400, "Discord's area");
        assert(!/^ShowKeyboardForOverlay /m.test(mock()), "SteamVR's keyboard is not drawn in a game: not asked for");
        const all = await keys();
        assert(all.length > 40 && all.every(k => k.left >= 39 && k.right <= 1241 && k.bottom <= 761), "no key where a held press would move the window: " + JSON.stringify(all.filter(k => !(k.left >= 39 && k.right <= 1241 && k.bottom <= 761))));
    });

    await test("keyboard in the window: its keys type into the field, the focus stays, Shift, holding Delete", async () => {
        await key("h"); await key("i");
        await value("inp.value", "hi");
        eq(await js("document.activeElement.id"), "inp", "focus stays in the field");
        await key("Delete");
        await value("inp.value", "h");
        await key("Shift");
        await key("H"); await key("h");
        await value("inp.value", "hHh");
        await key("Delete", 1200);  // held: repeats after 0.5 s
        await value("inp.value", "");
    });

    await test("keyboard in the window: DE and EN, the choice is kept; Hide closes it and gives Discord the whole window back", async () => {
        await key("EN");
        await waitFor(() => hooks.layout === "de", 3000, "saved layout");
        await key("ü"); await key("z");
        await value("inp.value", "üz");
        await key("Ausblenden");
        await waitFor(async () => !(await panel()), 3000, "closed");
        await waitFor(() => !status().panel, 3000, "the main process knows");
        eq(await js("[document.body.getBoundingClientRect().height > 700, document.documentElement.className, !!document.getElementById('fc-keyboard-page')]"), [true, "", false], "page as before");
        eq(await js("inp.value"), "üz", "Hide typed nothing");
    });

    await test("keyboard in the window: using the flat window itself never opens it, the window shown or hidden", async () => {
        const click = async (x, y) => {
            for (const type of ["mouseDown", "mouseUp"]) { wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); await sleep(30); }
            await sleep(500);
        };
        const closed = async what => eq([await panel(), status().panel, await js("document.body.getBoundingClientRect().height > 700")], [false, false, true], what);
        for (const hidden of [false, true]) {
            if (hidden) await doublePress();
            await js("document.activeElement.blur(); 0");
            await sleep(1700);  // the laser's last press is long ago
            await click(100, 320);  // #inp
            eq(await js("document.activeElement.id"), "inp", "the click arrived");
            await closed("a click into a single line field, hidden: " + hidden);
            await click(100, 220);  // #ce
            await closed("a click into the message box, hidden: " + hidden);
            await js("ce.blur(); 0");
            await js("inp.focus(); 0");
            await sleep(500);
            await closed("a field the page focused by itself, hidden: " + hidden);
        }
        eq(status().surface, "win", "the surface is still the window: the laser decides, not the surface");
        await doublePress();
        await waitFor(() => status().visible, 4000, "shown again");
        await js("inp.blur(); 0");
    });

    await test("keyboard in the window: the message box opens it only when pressed, not when Discord focuses it; Enter sends", async () => {
        await js("ce.focus(); 0");
        await sleep(600);
        eq(await panel(), false, "focus alone opens nothing");
        await press(100, 220);  // #ce
        await waitFor(panel, 5000, "opened by the press");
        assert((await keys()).some(k => k.label === "ü"), "opens in the chosen language");
        await js("window.__sent.length = 0");
        await key("o"); await key("k"); await key("Enter");
        await waitFor(async () => (await js("window.__sent.length")) === 1, 4000, "sent");
        eq(await js("window.__sent"), ["ok"], "message");
    });

    await test("the keyboard goes when the field loses the focus", async () => {
        await js("document.activeElement.blur(); 0");
        await waitFor(async () => !(await panel()) && !status().panel, 3000, "closed");
    });

    await test("another window size: shown as a whole with bars, and the laser still hits what it points at", async () => {
        win.setContentSize(1000, 1000);
        await waitFor(() => said(/page paints 1000x1000.*scaling it to fit/), 5000, () => "scaled\n" + lines.slice(-8).join("\n"));
        const n = tex(floatingWindow());
        await js("window.__ev.length = 0; document.body.style.background = 'rgb(99, 9, 9)'");
        await waitFor(() => tex(floatingWindow()) > n, 5000, "a picture in the window's own size");
        assert(!mock().includes(`TEX handle=${floatingWindow()} n=1 1000x1000`), "texture stays 1280x800");
        await press(240 + 300 * 0.8, 200 * 0.8);  // page (300,200) in a picture scaled by 0.8, 240 px from the left
        await waitFor(async () => (await js("window.__ev")).some(e => e.type === "click"), 5000, "click");
        const c = (await js("window.__ev")).find(e => e.type === "click");
        eq([c.x, c.y], [300, 200], "where it pointed");
        win.setContentSize(1280, 800);
        await sleep(300);
    });

    await test("helper restart: the window comes back as it was, a hidden one stays hidden", async () => {
        await doublePress();
        await waitFor(() => !status().visible, 4000, "hidden");
        await sleep(200);
        const pid = status().helperPid, at = mock().length;
        fs.writeFileSync(events, "");  // a new helper reads the script from its start
        process.kill(pid, "SIGKILL");
        await waitFor(() => status().connected && status().helperPid !== pid, 15000, "new helper");
        await waitFor(() => said(/window: state restored \(open=0 pinned=0 locked=0 block=0\)/), 5000, () => "state sent back\n" + lines.slice(-10).join("\n"));
        await sleep(2000);
        assert(!shownIn(mock().slice(at)), "not shown in front of a running game");
        await doublePress();
        await waitFor(() => status().visible, 4000, "shown again by the double press");
    });

    await test("Yes after the window's X: the call is left first, then the app quits the normal way", async () => {
        await js('window.__setVoice({ ch: "5" })');
        await waitFor(() => overlay.callState.inCall, 3000, "in a call");
        await js("window.__voice.calls.length = 0");
        script("wbar down 448 48 1"); script("wbar up 448 48 1");
        await sleep(800);  // Yes counts only a moment after the question
        script("wbar down 704 48 1"); script("wbar up 704 48 1");
        await waitFor(() => hooks.quit.length === 1, 6000, () => "quit\n" + lines.slice(-10).join("\n"));
        eq([hooks.quit[0].inCall, await js("window.__voice.calls")], [false, ["leave:null"]], "out of the call before quitting");
        assert(said(/the app is closing/), "the helper got quit_ack");
        eq(hooks.force, 0, "no forced exit");
        await overlay.stop();  // as will-quit does; a helper left running would end this process
    });

    await test("after stop: no keyboard, no frame subscription, the window is as before", async () => {
        eq([status().painting, status().panel, await panel(), win.isVisible()], [false, false, false, true], "state");
    });

    // SteamVR's keyboard in the window: the mock's "kb" line says which call brings one
    const steamsKeyboard = async (kb, fn) => {
        fs.writeFileSync(events, "");
        const at = mock().length, since = () => mock().slice(at), from = lines.length;
        overlay = make({ keyboardChoice: () => "steam" });
        await js("document.activeElement.blur(); inp.value = ''; 0");
        await overlay.start();
        try {
            await waitFor(() => status().connected, 15000, "connected");
            script("kb " + kb);
            await waitFor(() => shownIn(since()), 10000, "window");
            await sleep(400);
            await fn(since, () => lines.slice(from));
        } finally { await overlay.stop(); }
    };

    await test("Steam's keyboard in the window: pressing a field asks for it, its characters arrive there, Discord keeps the window", async () => {
        await steamsKeyboard("plain", async (since, said) => {
            await press(100, 320);  // #inp
            await waitFor(() => /^ShowKeyboard mode=0 line=1 flags=5 desc=Type here max=2000 /m.test(since()), 5000, () => "ShowKeyboard\n" + said().slice(-10).join("\n"));
            await waitFor(() => /^SetKeyboardTransformAbsolute /m.test(since()), 3000, "there and placed");
            for (const c of ["68", "69", "69", "08"]) script("kbchar both " + c);
            await value("inp.value", "hi");
            eq([await panel(), status().panel, await js("document.body.getBoundingClientRect().height > 700")], [false, false, true], "no page keyboard");
            eq(said().filter(l => l === "keyboard in the window: SteamVR's").length, 1, "said once");
            assert(!/^ShowKeyboardForOverlay /m.test(since()), "one call was enough");
            await js("inp.value = ''; inp.blur(); 0");
            await waitFor(() => /^HideKeyboard$/m.test(since()), 3000, "closed with the field");
        });
    });

    await test("Steam's keyboard does not come: the page's opens for that field, and is used from then on", async () => {
        await steamsKeyboard("never", async (since, said) => {
            await press(100, 320);
            await waitFor(panel, 8000, () => "page keyboard\n" + said().slice(-10).join("\n"));
            assert(/^ShowKeyboard /m.test(since()) && since().includes(`\nShowKeyboardForOverlay handle=${floatingWindow()} `), "both tried");
            await key("o"); await key("k");
            await value("inp.value", "ok");
            eq(said().filter(l => l === "keyboard in the window: Frame Cord's own, because SteamVR brought none for this field").length, 1, "why");
            await js("inp.value = ''; inp.blur(); 0");
            await waitFor(async () => !(await panel()), 3000, "closed");
            await press(100, 320);
            await waitFor(panel, 8000, "a second time");
            await js("inp.blur(); 0");
            await waitFor(async () => !(await panel()), 3000, "closed again");
            const n = (since().match(/^ShowKeyboard/gm) || []).length;
            await press(100, 320);
            await waitFor(panel, 1000, "the page's at once");
            eq((since().match(/^ShowKeyboard/gm) || []).length, n, "not asked again");
            await js("inp.blur(); 0");
        });
    });

    // FRAME_CORD_OVERLAY_TAB=1: a tab next to the flat window all the same
    await test("with a tab: pressed there it is SteamVR's keyboard, and the page's closes", async () => {
        fs.writeFileSync(events, "");
        overlay = make({ helperArgs: ["--launcher", cfg.fakeLauncher] });
        await overlay.start();
        try {
            await waitFor(() => status().connected && status().visible, 15000, "connected");
            await sleep(400);
            await press(100, 220);  // #ce, in the window
            await waitFor(panel, 5000, () => "page keyboard\n" + lines.slice(-10).join("\n"));
            script("shown");
            script("down 100 580 1"); script("up 100 580 1");  // #ce, on the dashboard
            await waitFor(() => /^ShowKeyboardForOverlay handle=4096 /m.test(mock()), 5000, () => "SteamVR keyboard\n" + lines.slice(-10).join("\n"));
            await waitFor(async () => !(await panel()), 3000, "page keyboard closed");
            eq(status().surface, "tab", "surface");
            script("hidden");
            await js("document.activeElement.blur(); 0");
        } finally { await overlay.stop(); }
    });

    await test("the helper crashes three times in a row: not started again, the app is told", async () => {
        script("hidden");
        overlay = make();
        await overlay.start();
        try {
            for (let i = 1; i <= 3; i++) {
                await waitFor(() => status().connected && status().starts === i, 15000, "helper " + i);
                await sleep(300);
                process.kill(status().helperPid, "SIGKILL");
                await waitFor(() => !status().connected, 5000, "gone");
            }
            await waitFor(() => status().gaveUp, 5000, "gave up");
            await sleep(600);
            eq([status().starts, hooks.trouble], [3, ["helper"]], "three starts, one report");
        } finally { await overlay.stop(); }
    });

    await test("SteamVR's compositor gone while SteamVR runs: the window goes off and the app is told", async () => {
        const put = (pid, comm) => { fs.mkdirSync(path.join(proc, String(pid))); fs.writeFileSync(path.join(proc, String(pid), "stat"), `${pid} (${comm}) S 1\n`); };
        put(10, "vrserver"); put(11, "vrcompositor");
        hooks.trouble.length = 0;
        const at = lines.length;
        overlay = make();
        await overlay.start();
        try {
            await waitFor(() => status().connected, 15000, "connected");
            await sleep(500);
            eq(hooks.trouble, [], "nothing while it runs");
            fs.rmSync(path.join(proc, "11"), { recursive: true });
            await waitFor(() => hooks.trouble.length === 1, 3000, "told");
            eq(hooks.trouble, ["compositor"], "why");
            await waitFor(() => lines.slice(at).some(l => /helper exited \(code 0/.test(l)), 5000, "the helper left in the safe order");
            await sleep(600);
            eq(status().starts, 1, "not started again");
        } finally { await overlay.stop(); }
    });

    // the app starts the overlay right after it creates the window: the helper can be there before the first page
    await test("the helper is ready before the page has loaded: pictures come all the same", async () => {
        const early = new BrowserWindow(applyOverlayWindowOptions({ show: true, webPreferences: { backgroundThrottling: false } }, false));
        const at = lines.length;
        overlay = make({}, early.webContents);
        await overlay.start();
        try {
            await waitFor(() => status().connected, 15000, "connected");
            await sleep(1500);  // past the second look for a picture that "hello" starts
            await early.loadFile(cfg.page);
            await waitFor(() => lines.slice(at).some(l => /px00=ff0a64c8/.test(l)), 6000, () => "the page in a frame\n" + lines.slice(at).join("\n"));
        } finally { await overlay.stop(); early.destroy(); }
    });

    win.destroy();
};
