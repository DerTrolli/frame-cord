// Electron main of the update end-to-end test (run under xvfb by e2e.mjs): the real src/main/frameUpdate.ts and
// preload, a page served as https://discord.com/app with the real notice and card, a fake installer and
// launcher in a throwaway HOME.
const { app, BrowserWindow, ipcMain, net, protocol } = require("electron");
const fs = require("fs");
const path = require("path");

const cfg = JSON.parse(process.env.UPDATE_E2E);
const { registerFrameUpdate, isDiscordUrl, IpcEvents } = require(cfg.bundle);
app.commandLine.appendSwitch("disable-gpu");
// nothing goes to the network
app.commandLine.appendSwitch("no-proxy-server");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");

const report = results => console.log("RESULTS:" + JSON.stringify(results));
const bail = msg => { report({ fatal: msg }); app.exit(2); };
setTimeout(() => bail("global timeout"), 90000).unref();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const fake = name => path.join(cfg.fake, name);
const lines = name => { try { return fs.readFileSync(fake(name), "utf8").split("\n").filter(Boolean); } catch { return []; } };
const put = (name, text = "") => fs.writeFileSync(fake(name), text);
const drop = name => fs.rmSync(fake(name), { force: true });

let win;
const js = code => win.webContents.executeJavaScript(code);
const text = id => js(`document.getElementById(${JSON.stringify(id)}).textContent`);
const buttons = id => js(`[...document.querySelectorAll("#${id} button")].map(b => b.textContent + (b.disabled ? " (off)" : ""))`);
/** Clicks a button once it is there and enabled, as a person would. */
const click = (id, label) => waitFor(
    () => js(`(() => { const b = [...document.querySelectorAll("#${id} button")].find(b => b.textContent === ${JSON.stringify(label)} && !b.disabled); if (!b) return false; b.click(); return true; })()`),
    `a button "${label}" in #${id}`
);
async function waitFor(fn, what, ms = 8000) {
    const t0 = Date.now();
    for (;;) {
        if (await fn()) return;
        if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}\n  notice: ${await text("notice")}\n  settings: ${await text("settings")}`);
        await sleep(30);
    }
}
const shows = (id, part) => waitFor(async () => (await text(id)).includes(part), `"${part}" in #${id}`);

const results = [];
const test = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, err: String(e.stack || e) }); }
};

// the caller knows the window before it loads, as mainWindow.ts does: the page asks as soon as it runs
function createPage(show) {
    return new BrowserWindow({ show, width: 900, height: 600, webPreferences: { preload: cfg.preload, contextIsolation: true, sandbox: false, backgroundThrottling: false, spellcheck: false } });
}

const V = n => (n <= 25 ? `1.7.3-frame.${n}` : `0.${n}.0`); // our own count starts at 0.26.0

const modes = {
    async full() {
        await test("the check after the start announces the new version: notice and card", async () => {
            put("available", V(26));
            await shows("settings", `You have version ${V(25)}.`); // before the first check
            await shows("notice", `Frame Cord ${V(26)} is available.`);
            eq(await buttons("notice"), ["×", "Update"], "notice buttons");
            eq(await js(`VesktopNative.frameUpdate.get().then(s => [s.phase, s.version])`), ["available", V(26)], "state");
            await shows("settings", `Version ${V(26)} is available.`);
            await shows("settings", `You have version ${V(25)}.`);
            eq(await buttons("settings"), ["Update", "Check for updates"], "card buttons");
        });

        await test("only the main window may ask", async () => {
            const other = createPage(false);
            await other.loadURL("https://discord.com/app");
            const before = lines("version-runs").length;
            for (const what of ["get", "check", "update", "restart"]) {
                const err = await other.webContents.executeJavaScript(`VesktopNative.frameUpdate.${what}().then(() => "allowed", e => e.message)`);
                assert(/not the main window/.test(err), `${what} from another window: ${err}`);
            }
            eq([lines("version-runs").length, lines("update-runs").length], [before, 0], "installer runs");
            other.destroy();
        });

        await test("one click: progress in both places, one update, then the launcher restarts once", async () => {
            drop("gate");
            await click("notice", "Update");
            await js(`VesktopNative.frameUpdate.update()`); // and once more, from the other place
            await shows("notice", `Downloading Frame Cord ${V(26)}: 42 %.`);
            await shows("settings", `Downloading version ${V(26)}: 42 %.`);
            eq(await buttons("settings"), ["Downloading (off)", "Check for updates (off)"], "card buttons while downloading");
            eq(await buttons("notice"), ["×", "Hide"], "notice button while downloading");
            eq(lines("update-runs"), [cfg.bundled], "one run, of the bundled installer (the copy has no --update)");
            eq(lines("launches").length, 0, "no restart before it is installed");
            put("gate");
            await waitFor(() => lines("launches").length === 1, "the launcher");
            await shows("settings", "Restarting Frame Cord...");
            await shows("settings", "Frame Cord did not restart."); // the fake launcher closes nothing
            await click("settings", "Restart now");
            await waitFor(() => lines("launches").length === 2, "the launcher again");
            await shows("settings", "Frame Cord did not restart.");
        });

        await test("in a call it asks; after the call: downloads, restarts only on a click", async () => {
            drop("gate");
            fs.copyFileSync(cfg.installer, cfg.copy); // the copy learned --update
            put("available", V(27));
            await click("settings", "Check for updates");
            await shows("notice", `Frame Cord ${V(27)} is available.`);
            await js("window.__call = true");
            await click("notice", "Update");
            await shows("modal", "You are in a call");
            await shows("modal", "Frame Cord restarts for the update and you leave the call.");
            eq(await buttons("modal"), ["×", "After the call", "Update now"], "dialog buttons");
            eq(lines("update-runs").length, 1, "nothing starts before the answer");
            await click("modal", "After the call");
            await shows("settings", "Frame Cord shows a notice when your call ends.");
            eq(await text("notice"), "", "no notice during the call");
            await waitFor(() => lines("update-runs").length === 2, "the download during the call");
            eq(lines("update-runs")[1], cfg.copy, "the copy is used once it knows --update");
            put("gate");
            await shows("settings", `Version ${V(27)} is ready.`);
            await sleep(2500); // the store looks at the call every 2 s
            eq([await text("notice"), lines("launches").length], ["", 2], "still in the call");
            await js("window.__call = false");
            await shows("notice", `Frame Cord ${V(27)} is ready.`);
            await sleep(2500);
            eq(lines("launches").length, 2, "never restarts unasked");
            await click("notice", "Restart now");
            await waitFor(() => lines("launches").length === 3, "the launcher");
            await shows("settings", "Frame Cord did not restart.");
        });

        await test("a closed notice stays closed; the card still offers the update", async () => {
            await click("notice", "×");
            await click("settings", "Check for updates");
            await sleep(500);
            eq(await text("notice"), "", "notice");
            put("available", V(28));
            await click("settings", "Check for updates");
            await shows("notice", `Frame Cord ${V(28)} is available.`); // a newer one gets its own
            await click("notice", "×");
            await click("settings", "Check for updates");
            await sleep(500);
            eq(await text("notice"), "", "notice after the next check");
            await shows("settings", `Version ${V(28)} is available.`);
        });

        await test("a failed download says one sentence and can be tried again", async () => {
            put("fail");
            await click("settings", "Update");
            await shows("settings", "The download did not finish.");
            eq(await buttons("settings"), ["Try again", "Check for updates"], "card buttons");
            eq(lines("launches").length, 3, "no restart");
            drop("fail");
            await click("settings", "Try again");
            await waitFor(() => lines("launches").length === 4, "the launcher");
            await shows("settings", "Frame Cord did not restart.");
        });

        await test("a launcher that cannot run: a sentence, and the button still works", async () => {
            fs.renameSync(cfg.launcher, cfg.launcher + ".away");
            await click("settings", "Restart now");
            await shows("settings", "Frame Cord could not restart. Start it again from the menu.");
            fs.renameSync(cfg.launcher + ".away", cfg.launcher);
            await click("settings", "Restart now");
            await waitFor(() => lines("launches").length === 5, "the launcher");
        });

        await test("a rolled back version is not announced, only offered in the settings", async () => {
            // as after install.sh --rollback: back on the running version, the newer one in the skip file
            fs.unlinkSync(path.join(cfg.base, "app/current"));
            fs.symlinkSync(V(25), path.join(cfg.base, "app/current"));
            put("available", V(29));
            fs.writeFileSync(path.join(cfg.base, "skip-version"), V(29) + "\n");
            await click("settings", "Check for updates");
            await shows("settings", `Version ${V(29)} is available. You went back from it earlier.`);
            eq(await text("notice"), "", "notice");
        });
    },

    async off() {
        await test("FRAME_CORD_UPDATE=0: no check of its own, the button still checks", async () => {
            put("available", V(26));
            await sleep(1200);
            eq(lines("version-runs").length, 0, "installer runs");
            eq(await text("notice"), "", "notice");
            await shows("settings", "Not checked yet.");
            await click("settings", "Check for updates");
            await shows("settings", `Version ${V(26)} is available.`);
            eq(lines("version-runs").length, 1, "installer runs");
        });
    },

    async elsewhere() {
        await test("not the installed app: quiet, no card, no installer, no launcher", async () => {
            put("available", V(26));
            await sleep(1200);
            await js(`VesktopNative.frameUpdate.check().then(() => VesktopNative.frameUpdate.update()).then(() => VesktopNative.frameUpdate.restart())`);
            await sleep(500);
            eq(await js(`VesktopNative.frameUpdate.get().then(s => [s.supported, s.running])`), [false, V(25)], "state");
            eq([await text("notice"), await text("settings")], ["", ""], "page");
            eq([lines("version-runs").length, lines("update-runs").length, lines("launches").length], [0, 0, 0], "runs");
        });
    },

    async stuck() {
        await test("an install that says nothing for too long is reported, not killed", async () => {
            put("available", V(26));
            await shows("settings", `Version ${V(26)} is available.`);
            await click("settings", "Update");
            await shows("settings", "The update is taking too long.");
            eq(await buttons("settings"), ["Try again", "Check for updates"], "card buttons");
            put("gate"); // it was left alone and finishes
            await shows("settings", `Version ${V(26)} is ready.`);
            eq(lines("launches").length, 0, "no restart unasked");
        });

        await test("no installer that knows --update: a sentence that says what to do", async () => {
            for (const file of [cfg.copy, cfg.bundled]) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^ {2}--update\)[\s\S]*?;;\n/m, ""));
            put("available", V(27));
            await click("settings", "Check for updates");
            await shows("settings", `Version ${V(27)} is available.`);
            await click("settings", "Update");
            await shows("settings", "This version cannot update itself. Run the installer once in Konsole.");
            eq(lines("update-runs").length, 1, "installer runs");
        });
    },

    async quit() {
        await test("quit during a download", async () => {
            put("available", V(26));
            await shows("settings", `Version ${V(26)} is available.`);
            await click("settings", "Update");
            await shows("settings", "42 %");
        });
    }
};

app.whenReady().then(async () => {
    // the page is served locally under Discord's address: nothing goes to the network
    protocol.handle("https", req => {
        const name = { "/app": "page.html", "/bundle.js": "bundle.js", "/bundle.css": "bundle.css" }[new URL(req.url).pathname];
        return name ? net.fetch("file://" + path.join(cfg.work, name)) : new Response("", { status: 404 });
    });
    // what ipc.ts answers in the app; the preload asks when it loads
    ipcMain.on(IpcEvents.FRAME_IS_GAMESCOPE, e => { e.returnValue = false; });
    ipcMain.on(IpcEvents.FRAME_OVERLAY_IS, e => { e.returnValue = false; });

    registerFrameUpdate({
        // the same test as isMainWindowSender in mainWindow.ts, which main.ts passes in
        isAllowed: e => e.sender === win?.webContents && e.senderFrame === e.sender.mainFrame && isDiscordUrl(e.senderFrame.url),
        send: s => { if (win && !win.isDestroyed()) win.webContents.send(IpcEvents.FRAME_UPDATE_CHANGED, s); },
        home: process.env.HOME,
        execPath: cfg.mode === "elsewhere" ? process.execPath : cfg.exe,
        times: { firstCheck: 400, diskEvery: 200, restartWait: 1500 },
        silenceMs: cfg.mode === "stuck" ? 700 : undefined
    });
    app.on("window-all-closed", () => {});
    win = createPage(true);
    await win.loadURL("https://discord.com/app");
    await modes[cfg.mode]();
    report(results);
    app.quit();
}).catch(e => bail(String(e.stack || e)));
