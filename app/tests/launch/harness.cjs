// Main process of the launch test: starts the built app, then reports what is on screen as JSON
// lines. Told what to do through FC_SCENARIO. See ../launch.mjs.
const { app, BrowserWindow, Menu } = require("electron");
const fs = require("fs");
const path = require("path");

const say = o => process.stdout.write("EVENT " + JSON.stringify(o) + "\n");
const scenario = process.env.FC_SCENARIO;
const shots = process.env.FC_SHOTS;

// the start error's dialog is answered by nobody: what it offers is reported instead
let dialogButtons = null;
if (scenario === "failed") {
    require("electron").dialog.showMessageBox = (...args) => {
        dialogButtons = args.at(-1).buttons;
        return new Promise(() => {});
    };
}

require("./dist/js/main.js");

const SPLASH = `({
    ready: document.readyState === "complete",
    text: document.getElementById("message")?.textContent,
    body: document.body.className,
    title: document.querySelector("h1")?.textContent,
    icon: document.querySelector("img")?.naturalWidth,
    fonts: [...document.fonts].filter(f => f.family.includes("Frame Cord UI") && f.status === "loaded").length,
    bg: getComputedStyle(document.body).backgroundColor,
    help: getComputedStyle(document.getElementById("help")).visibility,
    inner: [innerWidth, innerHeight]
})`;

const taken = new Set();
let clicked = false;
let aboutOpened = false;
let busy = false;
setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
        const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
        const splash = windows.find(w => w.webContents.getURL().includes("splash.html"));
        const main = windows.find(w => w !== splash);
        const state = {
            splash: splash ? await splash.webContents.executeJavaScript(SPLASH) : null,
            splashVisible: !!splash?.isVisible(),
            main: main
                ? {
                      visible: main.isVisible(),
                      url: main.webContents.getURL(),
                      bg: main.getBackgroundColor(),
                      nav: await main.webContents
                          .executeJavaScript(`!!document.querySelector("nav")`)
                          .catch(() => false)
                  }
                : null
        };
        // every window there is, with the colour it has before its page is drawn
        state.windows = windows.map(w => ({ url: w.webContents.getURL(), bg: w.getBackgroundColor() }));
        state.dialog = dialogButtons;
        say(state);

        if (scenario === "about" && !aboutOpened && state.main?.nav) {
            const find = items => items.flatMap(i => [i, ...(i.submenu ? find(i.submenu.items) : [])]);
            const item = find(Menu.getApplicationMenu()?.items ?? []).find(i => i.label === "About Frame Cord");
            if (item) {
                aboutOpened = true;
                item.click();
            }
        }

        const s = state.splash;
        const key = s?.ready && `${s.body}|${s.text}`;
        if (shots && key && !taken.has(key) && s.fonts) {
            taken.add(key);
            await new Promise(r => setTimeout(r, 300));
            const image = await splash.webContents.capturePage();
            fs.writeFileSync(path.join(shots, `app-launch-${taken.size}.png`), image.toPNG());
        }
        if (scenario === "quit" && !clicked && s?.body.includes("problem")) {
            clicked = true;
            await splash.webContents.executeJavaScript(`document.getElementById("quit").click()`);
        }
    } catch (e) {
        say({ error: String(e) });
    } finally {
        busy = false;
    }
}, 100);

app.on("will-quit", () => say({ quit: true }));
