// Main process of the launch test: starts the built app, then reports what is on screen as JSON
// lines. Told what to do through FC_SCENARIO. See ../launch.mjs.
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const say = o => process.stdout.write("EVENT " + JSON.stringify(o) + "\n");
const scenario = process.env.FC_SCENARIO;
const shots = process.env.FC_SHOTS;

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
        say(state);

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
