// The settings page and the Go Live picker as the tree under test draws them, in Chromium, with
// stand-ins for Discord's React and Vencord's parts (screens/).
// Usage: node screens.mjs <patched vesktop source dir>. FC_SHOTS=<dir> also saves pictures.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loader, tmpdir } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const load = loader(src);
const esbuild = load("esbuild");
const { chromium } = load("playwright");
const stubs = path.join(here, "screens/vencord.tsx");
const out = tmpdir();
const shots = process.env.FC_SHOTS;

const parts = {
    bundle: true, format: "iife", platform: "browser", target: "chrome120", logLevel: "silent",
    jsx: "transform", jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
    inject: [path.join(here, "screens/inject.ts")],
    alias: {
        frame: path.join(src, "src/renderer/frame"),
        "renderer/ipcCommands": stubs,
        "@vencord/types/api/Styles": stubs,
        "@vencord/types/components": stubs,
        "@vencord/types/utils": stubs,
        "@vencord/types/webpack": stubs,
        "@vencord/types/webpack/common": stubs,
        "@vencord/venmic": stubs,
        renderer: path.join(src, "src/renderer"),
        shared: path.join(src, "src/shared")
    }
};
await esbuild.build({ ...parts, entryPoints: [path.join(here, "screens/entry.tsx")], outfile: path.join(out, "bundle.js") });
// the page's real start, for what it does to Vencord's settings: without the parts that need all of Discord
const start = path.join(src, "src/renderer/index.ts");
const wanted = /^\.\/(components|frame\/(settingsSection|sources)|logger|settings)\b/;
await esbuild.build({
    ...parts, entryPoints: [start], outfile: path.join(out, "start.js"),
    plugins: [{
        name: "only-the-settings",
        setup(b) {
            b.onResolve({ filter: /^(\.\/|__patches__)/ }, a => (a.importer === start && !wanted.test(a.path) ? { path: a.path, namespace: "empty" } : undefined));
            b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "" }));
        }
    }]
});
const css = fs.readFileSync(path.join(here, "screens/discord.css"), "utf8") + fs.readFileSync(path.join(out, "bundle.css"), "utf8");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="app"></div></body></html>`;
const bundle = fs.readFileSync(path.join(out, "bundle.js"), "utf8");
const startBundle = fs.readFileSync(path.join(out, "start.js"), "utf8");
const vencordSettings = fs.readFileSync(path.join(here, "screens/vencord-settings.js"), "utf8");

/** What Vesktop's preload gives the page, and what Vencord has ready by then. */
function preload({ frame, stored }) {
    window.premiumType = 2;
    const kept = { autoUpdate: true, autoUpdateNotification: true, plugins: { NoTrack: { enabled: true } }, cloud: { authenticated: false } };
    window.Vencord = { Plugins: { addPatch() {} }, Webpack: {}, PlainSettings: kept };
    window.vencordStored = { settings: JSON.parse(JSON.stringify(kept)), quickCss: ".a { color: red }" };
    window.VencordNative = {
        settings: { get: () => window.vencordStored.settings, set: async s => { window.vencordStored.settings = JSON.parse(JSON.stringify(s)); } },
        quickCss: { get: async () => window.vencordStored.quickCss, set: async css => { window.vencordStored.quickCss = css; } }
    };
    window.backups = []; // the Downloads folder: { name, time, text }, newest first
    if (stored) localStorage.setItem("VesktopState", JSON.stringify(stored));
    else localStorage.removeItem("VesktopState");
    window.saved = [];
    // Chromium's own screen capture, which the page's patches wrap
    navigator.mediaDevices.getDisplayMedia = () => new Promise((answer, refuse) => Object.assign(window, { answer, refuse }));
    const thumbnail = () => {
        const c = document.createElement("canvas");
        c.width = 480; c.height = 270;
        const x = c.getContext("2d");
        const g = x.createLinearGradient(0, 0, 480, 270);
        g.addColorStop(0, "#1d3557"); g.addColorStop(1, "#457b9d");
        x.fillStyle = g; x.fillRect(0, 0, 480, 270);
        return c.toDataURL();
    };
    window.thumbnail = thumbnail;
    // whatever the page asks for that is not listed here does nothing and answers "nothing"
    const nothing = new Proxy(async () => undefined, { get: (_, key) => (key === "then" ? undefined : nothing) });
    const soft = given => new Proxy(given, {
        get: (target, key) => {
            if (!(key in target)) return nothing;
            const value = target[key];
            return value && typeof value === "object" ? soft(value) : value;
        }
    });
    window.VesktopNative = soft({
        frame: { isGamescope: frame },
        app: { getVersion: () => "1.7.3", getFrameCordVersion: () => "0.26.0", supportsWindowsTransparency: () => false },
        settings: { get: () => ({ tray: true, arRPC: true, hardwareAcceleration: true, enableSplashScreen: true }), set: s => window.saved.push(JSON.parse(JSON.stringify(s))) },
        framePower: { get: async () => ({ profile: "lite", text: "On battery, 64 %. Lite is on." }), onChange: () => () => {} },
        frameWindow: { get: async () => ({ available: true, running: false, env: null, trouble: null, layout: "en" }), reset: async () => {} },
        frameDetail: { get: async () => window.detail ?? null, onChange: () => () => {} },
        frameBackup: {
            save: async text => { window.backups.unshift({ name: "frame-cord-backup-2026-12-26-1803.json", time: new Date(2026, 11, 26, 18, 3).getTime(), text }); return window.backups[0].name; },
            list: async () => window.backups.map(({ name, time }) => ({ name, time })),
            read: async name => window.backups.find(b => b.name === name).text
        },
        frameUpdate: { get: async () => ({ supported: true, running: "0.26.0", version: null, percent: null, error: null, checking: false, checkFailed: false, offer: true, phase: "current" }), onChange: () => () => {} },
        autostart: { isEnabled: () => false, enable() {}, disable() {} },
        arrpc: {}, fileManager: {}, debug: {}, capturer: {},
        virtmic: { list: async () => ({ ok: true, targets: [], hasPipewirePulse: true }), stop: async () => {} },
        keybinds: { getStatus: async () => ({ backend: "hook" }), getSocketPath: () => "/run/user/1000/frame-cord.sock" },
        frameEncoder: { probe: async () => ({ ok: true }), start: async () => true, stop: async () => {}, onFrames: () => () => {} }
    });
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

async function open({ frame = true, stored, width = 760, height = 900, bundle: parts = true } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    if (process.env.FC_VERBOSE) page.on("console", m => console.log("[page]", m.text()));
    if (process.env.FC_VERBOSE) page.on("pageerror", e => console.log("[page error]", e.stack));
    await page.route("http://localhost/", r => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/");
    await page.evaluate(preload, { frame, stored });
    if (parts) await page.addScriptTag({ content: bundle });
    page.done = async () => {
        eq(errors, [], "no page errors");
        await context.close();
    };
    page.said = [];
    page.on("console", m => page.said.push(m.text()));
    return page;
}
const picture = async (page, name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, name + ".png"), fullPage: true });
};
const texts = (page, selector) => page.$$eval(selector, all => all.map(e => e.textContent.trim()));
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("VesktopState")));

test("0.26.0's one-time reset runs when the patches load and is stored in one piece", async () => {
    const page = await open({ stored: { screenshareQuality: { resolution: "720", frameRate: "60" }, frameDefault720: true, other: 1 } });
    eq(await stored(page), { screenshareQuality: { resolution: "720", frameRate: "30" }, frameDefault720: true, other: 1, frameQuality720p30: true }, "moved");
    eq(await page.evaluate(() => window.t.State.store.screenshareQuality.frameRate), "30", "and in use");
    await page.done();
    const chosen = { screenshareQuality: { resolution: "480", frameRate: "60" }, frameQuality720p30: true };
    const later = await open({ stored: chosen });
    eq(await stored(later), chosen, "a later choice stays");
    await later.done();
    const desktop = await open({ frame: false, stored: { screenshareQuality: { resolution: "1440", frameRate: "60" } } });
    eq(await stored(desktop), { screenshareQuality: { resolution: "1440", frameRate: "60" } }, "untouched off the Frame");
    await desktop.done();
});

test("the SteamVR window is off after a bad run: a message at the start says so, and only then", async () => {
    const said = async (on, status, frame = true) => {
        const page = await open({ frame });
        const text = await page.evaluate(async ([on, status]) => {
            const toasts = [];
            window.Vencord.Webpack.Common.showToast = t => toasts.push(t.text);
            const { get } = VesktopNative.frameWindow;
            const native = window.VesktopNative;
            window.VesktopNative = { ...native, frame: native.frame, frameWindow: { get: async () => ({ ...(await get()), ...status }) } };
            window.t.Settings.store.frameWindow = on;
            await window.t.tellWindowOff();
            return toasts;
        }, [on, status]);
        await page.done();
        return text;
    };
    const text = ["The SteamVR window is off, because the last run did not end well. See Frame Cord Settings."];
    eq(await said(true, { trouble: "unclean" }), text, "switched on, but kept off");
    eq(await said(true, {}), [], "a good run");
    eq(await said(false, { trouble: "unclean" }), [], "not switched on: nothing is missing");
    eq(await said(true, { trouble: "unclean", env: "off" }), [], "switched off by the variable");
    eq(await said(true, { trouble: "unclean" }, false), [], "not on a Frame");
});

test("settings on the Frame: the keyboard in the window is Steam's unless one of Frame Cord's is chosen", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => window.t.show("settings"));
    await page.waitForFunction(() => document.body.textContent.includes("Keyboard in the window"));
    const options = ["Steam's keyboard, or the one you installed instead", "Frame Cord's, English", "Frame Cord's, German"];
    const select = () => page.$$eval(".vc-select", (all, first) => all
        .filter(e => e.dataset.options.startsWith(first))
        .map(e => [e.dataset.options.split("|"), e.textContent]), options[0]);
    eq(await select(), [[options, options[0]]], "Steam's by default");
    await page.evaluate(() => {
        window.t.Settings.store.frameKeyboard = "own";
        window.t.show("settings");
    });
    await page.waitForFunction(() => [...document.querySelectorAll(".vc-select")].some(e => e.textContent === "Frame Cord's, English"));
    await picture(page, "settings-keyboard");
    await page.done();
});

test("settings on the Frame: with the window running, buttons show and unlock it or put it back", async () => {
    const page = await open({ frame: true });
    await page.evaluate(() => window.t.show("settings"));
    assert(!(await texts(page, "button")).includes("Show window"), "not while the window is off");
    for (const tab of [false, true]) {
        await page.evaluate(tab => {
            const native = window.VesktopNative;
            window.asked = [];
            const get = async () => ({ available: true, running: true, tab, env: null, trouble: null, layout: "en" });
            window.VesktopNative = { ...native, frame: native.frame, frameWindow: { get, action: async what => window.asked.push(what) } };
            window.t.show("power");
            window.t.show("settings");
        }, tab);
        await page.getByRole("button", { name: "Show window" }).click();
        await page.getByRole("button", { name: "Put window back" }).click();
        eq(await page.evaluate(() => window.asked), ["show", "put_back"], "asked");
        const text = await page.evaluate(() => document.body.textContent);
        eq(text.includes("Frame Cord tab"), tab, "the tab is only named when there is one");
    }
    await picture(page, "settings-window-buttons");
    await page.done();
});

test("settings on the Frame: only what works there, in seven groups", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => window.t.show("settings"));
    await page.waitForFunction(() => document.body.textContent.includes("Lite is on"));
    await picture(page, "settings-frame");
    eq(await texts(page, ".vcd-settings-category-title"), ["SteamVR window (beta)", "Power", "While you play", "Logging", "Backup", "Advanced", "About"], "groups");
    eq(await texts(page, ".vc-form-title"), ["SteamVR window", "Show what you play", "Detailed logging", "Launch screen", "Smooth scrolling", "Hardware acceleration", "Hardware video decoding"], "switches");
    eq(await page.$eval("section > :first-child .vc-heading", e => e.textContent), "Frame Cord updates", "the update card is on top");
    const all = await page.evaluate(() => document.body.textContent);
    for (const gone of ["Tray", "Titlebar", "Menu Bar", "Notification", "Taskbar", "Splash theming", "Start With System", "Video Hardware Encoding"]) {
        assert(!all.includes(gone), "not shown: " + gone);
    }
    assert(all.includes("Frame Cord 0.26.0, by Trolli Tools."), "about");
    assert(all.includes("Based on Vesktop 1.7.3, with Vencord. Free software with no warranty."), "credits");
    assert(all.includes("Plugins and themes come from Vencord, which keeps itself up to date."), "who updates Vencord");
    // the About window cannot be opened in gamescope: its licence and source links are here
    eq(await page.$$eval(".vcd-settings-category a", a => a.map(x => [x.textContent, x.href])), [
        ["Frame Cord", "https://github.com/DerTrolli/frame-cord"],
        ["Vesktop", "https://github.com/Vencord/Vesktop"],
        ["Vencord", "https://github.com/Vendicated/Vencord"],
        ["Licence: GPL-3.0-or-later", "https://www.gnu.org/licenses/gpl-3.0.txt"],
        ["All licences", "https://github.com/DerTrolli/frame-cord/blob/main/THIRD-PARTY-NOTICES.md"],
        ["Report a problem", "https://github.com/DerTrolli/frame-cord/issues/new/choose"]
    ], "links");
    eq(await page.evaluate(() => window.t.Settings.store.tray), true, "hidden values are kept");
    await page.getByText("Smooth scrolling").click();
    eq(await page.evaluate(() => window.t.Settings.store.disableSmoothScroll), true, "switch stores the old key, inverted");
    await page.done();
});

test("settings on the Frame: detailed logging is off, and says what it does and where it saves when on", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => window.t.show("settings"));
    await page.getByText("Detailed logging").waitFor();
    assert(!(await page.evaluate(() => document.body.textContent)).includes("Recording since"), "off: no status");
    await page.evaluate(() => { window.detail = { recording: true, since: new Date(2026, 11, 26, 18, 3).getTime(), bytes: 3.25 * 2 ** 20, folder: "~/.local/share/frame-cord/detailed", trouble: null }; });
    await page.getByText("Detailed logging").click();
    eq(await page.evaluate(() => window.t.Settings.store.frameDetailedLog), true, "the switch is stored");
    await page.evaluate(() => { window.t.show("settings"); });
    for (const [status, text] of [[{}, /Recording since 0?6:03 PM|Recording since 18:03/], [{ trouble: "space", recording: false }, /less than 1 GB is free/], [{ trouble: "full", recording: false }, /This recording is full/], [{ trouble: "failed", recording: false }, /could not be written/]]) {
        const again = await open({ height: 1100 });
        await again.evaluate(more => {
            window.detail = { recording: true, since: new Date(2026, 11, 26, 18, 3).getTime(), bytes: 3.25 * 2 ** 20, folder: "~/.local/share/frame-cord/detailed", trouble: null, ...more };
            window.t.Settings.store.frameDetailedLog = true;
            window.t.show("settings");
        }, status);
        await again.getByText(text).waitFor({ timeout: 5000 });
        if (!status.trouble) {
            assert((await again.evaluate(() => document.body.textContent)).includes("3.3 MB so far. It is saved in ~/.local/share/frame-cord/detailed."), "size and place");
            await picture(again, "settings-detailed-log");
        }
        await again.done();
    }
    await page.done();
});

/** The page's real start next to Vencord's Settings plugin. `before` runs in the page between the two. */
async function started({ frame = true, before = () => {} } = {}) {
    const page = await open({ frame, bundle: false });
    await page.evaluate(() => { window.ready = new Promise(r => { window.discordReady = r; }); });
    await page.addScriptTag({ content: vencordSettings });
    await page.evaluate(before);
    await page.addScriptTag({ content: startBundle });
    return page;
}
const sections = page => page.evaluate(() => window.sections());
const around = section => [["User Settings", []], section, ["Billing Settings", []]];

test("Discord's settings on the Frame: one section with Frame Cord's name, our page first and Vencord's last", async () => {
    const page = await started();
    const arranged = around(["Frame Cord Settings", ["Frame Cord", "Plugins", "Themes", "Vencord"]]);
    eq(await sections(page), arranged, "no Updater, Cloud and Backup & Restore of Vencord's");
    eq(await page.evaluate(() => {
        const { Settings } = window.Vencord.Plugins.plugins;
        const layout = Settings.buildLayout({ key: "$Root", buildLayout: () => [] });
        const again = Settings.buildLayout({ key: "$Root", buildLayout: () => layout });
        return [again.length, again[0].buildLayout().map(e => e.key)];
    }), [1, ["vesktop", "vencord_plugins", "vencord_themes", "vencord_main"]], "a second look at the same list changes nothing");
    eq(await page.evaluate(() => window.Vencord.Plugins.plugins.Settings.getInfoRows()),
        ["Frame Cord v0.26.0", "Vencord 39263b0", "Electron 45.8.2", "Chromium 152.0.7444.60"], "versions");
    await page.done();
});

test("Discord's settings on the Frame: Vencord's Cloud shows while it is on, and a page of a plugin always", async () => {
    const page = await started({ before: () => {
        window.Vencord.PlainSettings.cloud.authenticated = true;
        window.vencordPages.push({ key: "vencord_new", title: "New page" });
    } });
    eq(await sections(page), around(["Frame Cord Settings", ["Frame Cord", "Plugins", "Themes", "Cloud", "New page", "Vencord"]]), "on");
    await page.evaluate(() => { window.Vencord.PlainSettings.cloud.authenticated = false; });
    eq((await sections(page))[1][1], ["Frame Cord", "Plugins", "Themes", "New page", "Vencord"], "gone once it is off");
    await page.done();
});

test("Discord's settings on the Frame: what Vencord renames shows again, and nothing breaks", async () => {
    const all = ["Frame Cord", "Plugins", "Themes", "Updater", "Cloud", "Backup & Restore"];
    const renamed = await started({ before: () => { for (const p of window.vencordPages) p.key = p.key.replace("vencord_", "vc_"); } });
    eq(await sections(renamed), around(["Frame Cord Settings", ["Frame Cord", "Vencord", ...all.slice(1)]]), "other names for the pages");
    await renamed.done();
    // without the settings behind them our replacements cannot work, so Vencord's own pages have to be there
    const settings = await started({ before: () => {
        const { PlainSettings } = window.Vencord;
        delete PlainSettings.autoUpdate;
        delete PlainSettings.cloud;
        delete window.VencordNative.quickCss.set;
    } });
    eq(await sections(settings), around(["Frame Cord Settings", [...all, "Vencord"]]), "other names for the settings");
    eq(await settings.evaluate(() => "autoUpdate" in window.Vencord.PlainSettings), false, "and nothing is added to them");
    await settings.done();
    const other = await started({ before: () => {
        const { Settings } = window.Vencord.Plugins.plugins;
        const { buildLayout } = Settings;
        Settings.buildLayout = function (b) {
            const layout = buildLayout.call(this, b);
            for (const s of layout) if (s.key === "vencord_section") { s.items = s.buildLayout(); delete s.buildLayout; }
            return layout;
        };
        window.sections = () => Settings.buildLayout({ key: "$Root", buildLayout: () => [] }).map(s => [s.useTitle(), s.items.length]);
        Settings.getInfoRows = () => [{ name: "Vencord" }];
    } });
    eq(await sections(other), [["Vencord Settings", 7]], "another way to build the section: it stays as Vencord made it");
    assert(other.said.some(l => l.startsWith("[FrameCord] settings: Vencord's section stays as it is")), "and the log says so: " + other.said);
    eq(await other.evaluate(() => window.Vencord.Plugins.plugins.Settings.getInfoRows()), [{ name: "Vencord" }], "other version rows too");
    await other.done();
    const gone = await started({ before: () => {
        const { Settings } = window.Vencord.Plugins.plugins;
        delete Settings.buildLayout;
        delete Settings.getInfoRows;
        delete window.Vencord.PlainSettings;
        delete window.VencordNative;
    } });
    await gone.done(); // no page errors
});

test("off the Frame Vencord's section and its updates are as Vencord made them", async () => {
    const page = await started({ frame: false, before: () => { window.Vencord.PlainSettings.autoUpdate = false; } });
    eq(await sections(page), around(["Vencord Settings", ["Vencord", "Plugins", "Themes", "Updater", "Cloud", "Backup & Restore", "Frame Cord"]]), "section");
    eq(await page.evaluate(() => window.Vencord.Plugins.plugins.Settings.getInfoRows()[0]), "Vencord 39263b0 (Frame Cord v0.26.0)", "version");
    await page.evaluate(() => window.discordReady());
    eq(await page.evaluate(() => [window.Vencord.PlainSettings.autoUpdate, window.Vencord.PlainSettings.autoUpdateNotification]), [false, true], "updates");
    await page.done();
});

test("on the Frame Vencord always updates itself at the start, once, and does not report it", async () => {
    // what Vencord's own start does (Vencord.ts, init): its answers here are what decides
    const page = await started({ before: () => {
        Object.assign(window.Vencord.PlainSettings, { autoUpdate: false, autoUpdateNotification: false }); // stored before
        window.ready.then(async () => {
            const s = window.Vencord.PlainSettings;
            window.vencordDid = { everyHalfHour: s.autoUpdate && !s.autoUpdateNotification };
            await new Promise(r => setTimeout(r, 20)); // it asks GitHub
            Object.assign(window.vencordDid, { updated: s.autoUpdate, told: s.autoUpdateNotification });
        });
    } });
    await page.evaluate(() => window.discordReady());
    await page.waitForFunction(() => window.vencordDid?.told !== undefined);
    eq(await page.evaluate(() => window.vencordDid), { everyHalfHour: false, updated: true, told: false }, "at the start");
    eq(await page.evaluate(() => window.vencordStored.settings.autoUpdateNotification), true, "nothing is stored for it");
    await page.done();
});

test("settings on the Frame: a backup holds Vencord's settings, QuickCSS and Frame Cord's, and restores them", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => { window.t.Settings.store.frameProfile = "full"; window.t.show("settings"); });
    await page.getByRole("button", { name: "Save a backup" }).click();
    await page.getByText("Saved in your Downloads folder as frame-cord-backup-2026-12-26-1803.json.").waitFor();
    await picture(page, "settings-backup");
    const backup = JSON.parse(await page.evaluate(() => window.backups[0].text));
    eq(Object.keys(backup), ["settings", "quickCss", "frameCord", "keyboard"], "Vencord's own format with ours added");
    eq([backup.settings.plugins, backup.quickCss, backup.frameCord.frameProfile], [{ NoTrack: { enabled: true } }, ".a { color: red }", "full"], "what is in it");
    // everything changes, and an older file of Vencord's is there as well
    await page.evaluate(() => {
        window.t.Settings.store.frameProfile = "lite";
        window.vencordStored = { settings: { plugins: {} }, quickCss: "" };
        window.Vencord.PlainSettings.plugins = {};
        window.Vencord.PlainSettings.cloud = { authenticated: true, settingsSyncVersion: 2 };
        window.t.Settings.store.frameDetailedLog = true;
        window.backups.push({ name: "vencord-settings-backup-2026-11-02.json", time: new Date(2026, 10, 2, 9, 30).getTime(), text: "{}" });
        window.VesktopNative = { ...window.VesktopNative, frameWindow: { get: async () => null, setLayout: async v => { window.layoutNow = v; }, restart: async () => { window.restarted = true; } }, frameBackup: window.VesktopNative.frameBackup, frame: window.VesktopNative.frame, settings: window.VesktopNative.settings };
    });
    await page.getByRole("button", { name: "Restore a backup" }).click();
    await page.waitForFunction(() => document.querySelector(".vc-modal .vc-select")?.dataset.options);
    const options = await page.$eval(".vc-modal .vc-select", e => e.dataset.options.split("|"));
    assert(options.length === 2 && /^Dec 26, 2026/.test(options[0]) && /^Nov 2, 2026.*, from Vencord$/.test(options[1]), "newest first, and whose it is: " + options);
    await picture(page, "settings-backup-restore");
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByText("Backup restored").waitFor();
    await picture(page, "settings-backup-restored");
    eq(await page.evaluate(() => [window.vencordStored.settings.plugins, window.vencordStored.quickCss, window.saved.at(-1).frameProfile]), [{ NoTrack: { enabled: true } }, ".a { color: red }", "full"], "stored again");
    eq(await page.evaluate(() => window.Vencord.PlainSettings.plugins), { NoTrack: { enabled: true } }, "also in the page, which stores its own copy with every change");
    eq(await page.evaluate(() => [window.vencordStored.settings.cloud, window.saved.at(-1).frameDetailedLog, window.layoutNow]), [{ authenticated: true, settingsSyncVersion: 2 }, true, "en"], "the Cloud and detailed logging stay as they are, the keyboard's language comes back");
    assert(!(await page.evaluate(() => window.restarted)), "no restart by itself");
    await page.getByRole("button", { name: "Restart now" }).last().click();
    eq(await page.evaluate(() => window.restarted), true, "the launcher's restart");
    await page.done();
});

test("settings on the Frame: a file from a PC's Vencord leaves Frame Cord's settings, a wrong one changes nothing", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => { window.t.Settings.store.frameProfile = "lite"; window.t.show("settings"); });
    const restore = async text => {
        await page.evaluate(text => { window.saved = []; window.backups = [{ name: "vencord-settings-backup-2026-12-20.json", time: 1, text }]; }, text);
        await page.getByRole("button", { name: "Restore a backup" }).click();
        await page.waitForFunction(() => document.querySelector(".vc-modal .vc-select")?.dataset.options);
        await page.getByRole("button", { name: "Restore", exact: true }).click();
        await page.waitForFunction(() => /Backup restored|could not be restored/.test(document.body.textContent));
        const title = await page.$eval(".vc-modal header", e => e.textContent);
        const now = await page.evaluate(() => [window.vencordStored.settings.plugins, window.vencordStored.quickCss, window.saved.length]);
        await page.evaluate(() => window.t.show("settings")); // closes the dialog
        return [title, ...now];
    };
    const before = [{ NoTrack: { enabled: true } }, ".a { color: red }", 0];
    const good = JSON.stringify({ settings: { plugins: { P: { enabled: true } } }, quickCss: "b" });
    for (const [what, text] of [["no JSON", "PK..."], ["something else", "[1]"], ["empty", "null"], ["settings only", '{"settings":{}}'], ["no settings", '{"settings":[],"quickCss":""}'],
        ["Frame Cord's part is wrong", good.replace("}}},", '}}},"frameCord":3,')], ["a key that changes every object", '{"settings":{"__proto__":{"a":1}},"quickCss":""}']]) {
        eq(await restore(text), ["Restore a backup", ...before], what);
    }
    eq(await restore(good), ["Backup restored", { P: { enabled: true } }, "b", 0], "a PC's file");
    await page.done();
});

test("settings on the Frame: no backup to restore, one that cannot be saved, and no group when Vencord changed", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => {
        window.VesktopNative = { ...window.VesktopNative, frame: window.VesktopNative.frame, frameWindow: window.VesktopNative.frameWindow, frameBackup: { list: async () => [], save: async () => { throw new Error("Error: ENOSPC: no space left on device, open '/home/steamos/Downloads/x'"); } } };
        window.t.show("settings");
    });
    await page.getByRole("button", { name: "Save a backup" }).click();
    await page.getByText("The backup could not be saved.").waitFor();
    assert(page.said.includes("[FrameCord] backup: not saved ENOSPC"), "why, without the path: " + page.said);
    await page.getByRole("button", { name: "Restore a backup" }).click();
    await page.getByText("There is no backup in your Downloads folder.").waitFor();
    assert(await page.getByRole("button", { name: "Restore", exact: true }).isDisabled(), "nothing to press");
    await page.done();
    const changed = await open();
    await changed.evaluate(() => { delete window.VencordNative.settings.set; window.t.show("settings"); });
    assert(!(await texts(changed, ".vcd-settings-category-title")).includes("Backup"), "Vencord's own page is there instead");
    await changed.done();
});

test("settings on the Frame: opening links in the app can be turned off where it is on", async () => {
    const page = await open();
    await page.evaluate(() => {
        window.t.Settings.store.openLinksWithElectron = true;
        window.t.show("settings");
    });
    await page.getByText("Open links in Frame Cord").click();
    await page.waitForFunction(() => !document.body.textContent.includes("Open links in Frame Cord"));
    eq(await page.evaluate(() => window.t.Settings.store.openLinksWithElectron), false, "off");
    await page.done();
});

test("settings off the Frame: Vesktop's sections, without the Frame's power one", async () => {
    const page = await open({ frame: false, height: 1900 });
    await page.evaluate(() => window.t.show("settings"));
    const groups = await texts(page, ".vcd-settings-category-title");
    for (const g of ["Discord Branch", "User Interface", "Behaviour", "Notifications", "Miscellaneous"]) assert(groups.includes(g), g);
    assert(!groups.includes("Frame Cord · Power") && !groups.includes("While you play"), "no Frame groups: " + groups);
    await page.done();
});

test("on the Frame one Go Live at a time: more presses open nothing, and after closing it can be asked again", async () => {
    const page = await open();
    const press = () => page.evaluate(() => {
        window.asked ??= [];
        const n = window.asked.push("open") - 1;
        navigator.mediaDevices.getDisplayMedia({ video: true }).then(
            () => (window.asked[n] = "stream"),
            e => (window.asked[n] = e.name ?? String(e)));
    });
    // the camera feed never gets ready: the dialog must not wait for it
    await page.evaluate(() => {
        const native = window.VesktopNative;
        window.VesktopNative = { frame: native.frame, virtmic: native.virtmic, frameEncoder: native.frameEncoder,
            frameCamera: { ensure: () => new Promise(() => {}), release: async () => {} } };
        window.t.show("nothing");
    });
    for (let i = 0; i < 3; i++) await press();
    await page.waitForSelector(".vcd-screen-picker-screen-grid", { timeout: 3000 });
    eq(await page.$$eval(".vc-modal", all => all.length), 1, "one dialog");
    eq(await page.evaluate(() => window.asked), ["open", "NotAllowedError", "NotAllowedError"], "the others are refused at once");
    eq(await texts(page, ".vcd-screen-picker-no-picture"), ["Loading preview…"], "the picture is still to come");
    await picture(page, "picker-loading");
    await page.locator(".vc-modal footer button", { hasText: "Cancel" }).click();
    await page.waitForFunction(() => window.asked[0] !== "open");
    await press();
    await page.waitForFunction(() => document.querySelector(".vcd-screen-picker-screen-grid"));
    eq(await page.evaluate(() => window.asked[3]), "open", "asked again after closing");
    await page.done();
});

const COVER = "#frame-cord-go-live-cover";
const coverText = page => page.$eval(COVER, c => c.querySelector("p").textContent).catch(() => null);

test("the cover while Go Live starts takes clicks, Enter and Space, lets other keys through, and is above everything", async () => {
    const page = await open();
    await page.evaluate(() => {
        document.body.insertAdjacentHTML("beforeend", `<div style="position:fixed;inset:0;z-index:2147483647"><button>Share Your Screen</button></div>`);
        const b = document.querySelector("button");
        window.presses = 0;
        window.keys = [];
        b.onclick = () => window.presses++;
        b.onkeydown = e => window.keys.push(e.key);
        b.focus();
        window.t.cover.coverGoLive("Starting the headset camera");
    });
    const at = await page.$eval("button", b => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    const pressAll = async () => {
        for (const key of ["Enter", "Space", "m"]) await page.keyboard.press(key);
        for (let i = 0; i < 3; i++) await page.mouse.click(...at);
        return page.evaluate(() => [window.presses, window.keys.splice(0)]);
    };
    eq(await pressAll(), [0, ["m"]], "nothing presses the button again, push to talk and shortcuts work");
    eq(await coverText(page), "Starting the headset camera", "it says what is happening");
    eq(await page.$eval(COVER, c => c.getAttribute("role")), "status", "read out as a status");
    await page.waitForTimeout(400);
    eq(await page.$eval(COVER, c => getComputedStyle(c).opacity), "1", "visible");
    await page.evaluate(() => window.t.cover.coverGoLive("Starting the video encoder"));
    eq([await coverText(page), await page.$$eval(COVER, all => all.length)], ["Starting the video encoder", 1], "a new text, not a second cover");
    await page.evaluate(() => window.t.cover.uncoverGoLive("live"));
    eq(await page.$$eval(COVER, all => all.length), 0, "gone");
    await page.focus("button");
    eq(await pressAll(), [5, ["Enter", " ", "m"]], "and everything works again");
    await page.done();
});

test("the cover never stays: without news it goes by itself", async () => {
    const page = await open();
    await page.clock.install();
    await page.evaluate(() => window.t.cover.coverGoLive("Starting the video encoder"));
    await page.clock.runFor(19_000);
    await page.evaluate(() => window.t.cover.coverGoLive("1080p gave no picture, trying 720p"));
    await page.clock.runFor(19_000);
    eq(await coverText(page), "1080p gave no picture, trying 720p", "each step has its own time");
    await page.clock.runFor(1500);
    eq(await coverText(page), null, "gone");
    await page.done();
});

test("Go Live from press to picture: dialog, cover with its steps, and off once Discord has the stream", async () => {
    const page = await open();
    await page.evaluate(() => {
        const native = window.VesktopNative;
        window.VesktopNative = { frame: native.frame, virtmic: { ...native.virtmic, unmute() {}, stop: async () => {} }, frameEncoder: native.frameEncoder,
            frameCamera: { ensure: () => new Promise(r => (window.cameraUp = r)), release: async () => {} } };
        window.t.show("nothing");
        const picture = document.createElement("canvas");
        picture.getContext("2d");
        // no headset camera is found: the capture of the desktop takes over
        navigator.mediaDevices.enumerateDevices = async () => [];
        window.desktop = () => window.answer(picture.captureStream(1));
        navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => (window.got = "stream"), e => (window.got = String(e)));
    });
    await page.waitForSelector(".vcd-screen-picker-screen-grid");
    eq(await coverText(page), null, "nothing covers the dialog");
    await page.locator('input[value="framecord:headset"]').dispatchEvent("change");
    await page.locator(".vc-modal footer button", { hasText: "Go Live" }).click();
    await page.waitForFunction(id => document.querySelector(id + " p")?.textContent === "Starting the headset camera", COVER);
    await page.waitForTimeout(400);
    await picture(page, "go-live-cover");
    await page.evaluate(() => window.cameraUp());
    await page.waitForFunction(() => window.answer);
    await page.evaluate(() => window.desktop());
    await page.waitForFunction(() => window.got);
    eq([await page.evaluate(() => window.got), await coverText(page)], ["stream", "Sending the picture to Discord"], "captured, not sent yet");
    const update = key => page.evaluate(streamKey => window.t.FluxDispatcher.dispatch({ type: "STREAM_UPDATE", streamKey }), key);
    await update("call:1:2");
    eq(await coverText(page), "Sending the picture to Discord", "somebody else's stream does not count");
    await update("call:1:1");
    eq(await coverText(page), null, "live");
    await page.done();
});

test("Go Live cancelled or failed: the cover goes with it", async () => {
    const page = await open();
    const ask = () => page.evaluate(() => {
        window.got = null;
        navigator.mediaDevices.enumerateDevices = async () => [];
        navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => (window.got = "stream"), e => (window.got = String(e)));
    });
    await page.evaluate(() => window.t.show("nothing"));
    await ask();
    await page.locator(".vc-modal footer button", { hasText: "Cancel" }).click();
    await page.waitForFunction(() => window.got);
    eq([await page.evaluate(() => window.got), await coverText(page)], ["Aborted", null], "cancelled");
    assert(page.said.some(l => l.startsWith("[FrameCord] go-live cancelled ")), "and in the log: " + page.said.join("|"));
    await page.evaluate(() => window.t.show("nothing"));  // the stand-in keeps a closed dialog
    await ask();
    await page.locator('input[value="framecord:headset"]').dispatchEvent("change");
    await page.locator(".vc-modal footer button", { hasText: "Go Live" }).click();
    await page.waitForFunction(() => window.refuse);
    await page.evaluate(() => window.refuse(new Error("no capture")));
    await page.waitForFunction(() => window.got);
    eq([await page.evaluate(() => window.got), await coverText(page)], ["Error: no capture", null], "failed");
    await page.done();
});

const SOURCES = () => [
    { id: "framecord:headset", name: "Headset view (your game)", url: window.thumbnail() },
    { id: "framecord:desktop", name: "Flat desktop windows...", url: "" }
];
/** Opens the picker and picks a source, as headsetView does after probing the encoder. */
async function picker(page, { source = "framecord:headset", failed = false } = {}) {
    await page.evaluate(([list, failed]) => {
        Object.assign(window.t.sources.hd, { hardware: true, failed });
        window.t.show("nothing");
        window.t.openScreenSharePicker(eval(list)(), false).catch(() => {});
    }, [`(${SOURCES})`, failed]);
    await page.locator(`input[value="${source}"]`).dispatchEvent("change");
    await page.waitForSelector(".vcd-screen-picker-quality");
}
/** The choices per section of the picker; a section without buttons gives its text. */
const radios = async page => {
    const sections = await page.$$eval(".vcd-screen-picker-quality-section", all =>
        all.map(s => {
            const buttons = [...s.querySelectorAll(".vcd-screen-picker-option-radio")];
            if (!buttons.length) return s.querySelector("p")?.textContent;
            return buttons.map(c => (c.dataset.checked === "true" ? "[" + c.textContent + "]" : c.textContent));
        }));
    return { resolution: sections[0], fps: sections[1] };
};
/** Buttons that stick out of their section, into the next one's room. */
const outOfSection = page => page.$$eval(".vcd-screen-picker-quality-section", all => all.flatMap(s => {
    const right = s.getBoundingClientRect().right;
    return [...s.querySelectorAll(".vcd-screen-picker-option-radio")]
        .filter(c => c.getBoundingClientRect().right > right + 0.5 || c.scrollWidth > c.clientWidth + 1)
        .map(c => c.textContent);
}));
const click = (page, label) => page.locator(".vcd-screen-picker-option-radio", { hasText: label }).click();

test("picker: 1080p (test) for a Nitro account on the headset view, at 30 fps only", async () => {
    const page = await open({ height: 1000 });
    await picker(page);
    eq(await radios(page), { resolution: ["480p", "[720p]", "1080p (test)"], fps: ["[30]", "60"] }, "offered");
    await click(page, "60");
    await click(page, "1080p (test)");
    eq(await radios(page), { resolution: ["480p", "720p", "[1080p (test)]"], fps: "30 fps at 1080p" }, "30 fps only, said rather than a lone button");
    eq((await stored(page)).screenshareQuality, { resolution: "1080", frameRate: "30" }, "stored");
    assert((await page.evaluate(() => document.body.textContent)).includes("1080p is a test."), "said");
    await picture(page, "picker-1080p");
    // one way of writing: sentence case, as the headings above
    eq(await outOfSection(page), [], "no button reaches out of its section");
    await click(page, "720p");
    eq(await outOfSection(page), [], "also with 30 and 60 beside three resolutions");
    await picture(page, "picker-720p-nitro");
    await click(page, "1080p (test)");
    const headings = await texts(page, "h1, h2, h3, h4, h5, button");
    assert(headings.includes("Audio sources") && headings.includes("Refresh audio sources") && headings.includes("Open audio settings"), "audio labels: " + headings);
    await page.done();
});

test("picker: no 1080p without Nitro; a stored 1080p is shown as 720p and kept", async () => {
    const page = await open({ height: 1000, stored: { screenshareQuality: { resolution: "1080", frameRate: "30" }, frameQuality720p30: true } });
    await page.evaluate(() => (window.premiumType = 0));
    await picker(page);
    eq(await radios(page), { resolution: ["480p", "[720p]"], fps: ["[30]", "60"] }, "shown");
    eq((await stored(page)).screenshareQuality.resolution, "1080", "kept");
    await picture(page, "picker-720p");
    await click(page, "60");
    eq(await radios(page), { resolution: ["480p", "[720p]"], fps: ["30", "[60]"] }, "60 fps can be chosen");
    eq((await stored(page)).screenshareQuality, { resolution: "720", frameRate: "60" }, "and is 720p");
    await page.done();
});

test("picker: no 1080p for the desktop window, and none after it failed in this run, which it says", async () => {
    const page = await open({ height: 1000 });
    await picker(page, { source: "framecord:desktop" });
    eq((await radios(page)).resolution, ["480p", "[720p]"], "desktop capture");
    await page.done();
    const again = await open({ height: 1000 });
    await picker(again, { failed: true });
    eq((await radios(again)).resolution, ["480p", "[720p]"], "failed");
    assert((await again.evaluate(() => document.body.textContent)).includes("1080p gave no picture."), "said");
    await picture(again, "picker-1080p-failed");
    await again.done();
});

test("the sending limit follows the hardware encoder's picture, not the small stand-in track", async () => {
    const page = await open();
    const limits = await page.evaluate(async () => {
        const all = [];
        for (const [height, frameRate] of [[720, "30"], [720, "60"], [1080, "30"]]) {
            const stream = await window.t.hw.startHardwareStream({ width: (height * 16) / 9, height, fps: Number(frameRate), cameraDeviceId: "x", confirmTimeoutMs: 60000, find: async () => null });
            Object.assign(window.t.sources.hd, { hardware: true, live: height === 1080 });
            window.t.State.store.screenshareQuality = { resolution: String(height), frameRate };
            let got;
            window.VesktopPatchGlobals.applyStreamQuality(
                { videoStreamParameters: [{ quality: 100 }], videoQualityManager: { setGoliveQuality: q => (got = q) } },
                stream.getVideoTracks()[0]
            );
            all.push(got.bitrateMax);
            stream.getVideoTracks()[0].stop();
        }
        return all;
    });
    // encoder rates: 2.5, 4.42 and 4.98 Mbit/s
    eq(limits, [3500000, 5308416, 5971968], "720p30, 720p60, 1080p30");
    await page.done();
});

/**
 * A running headset stream as Discord's web engine holds it: the real hwStream.ts behind a connection
 * that records the limits it is given. Every encoder run of the stand-in gives one unit at once.
 */
const running = (page, height = 720) => page.evaluate(async height => {
    const t = (window.live = { starts: [], limits: [], dispatched: [], toasts: [], fails: () => false });
    let onUnit;
    Object.assign(window.VesktopNative.frameEncoder, {
        start: async o => {
            t.starts.push([o.width, o.height, o.fps]);
            setTimeout(() => (t.fails(o) ? t.ended(1, "no") : onUnit(new Uint8Array(8), true, o.take || 0)), 20);
            return true;
        },
        stop: async () => {},
        onFrames: (id, unit, ended) => ((onUnit = unit), (t.ended = ended), () => {})
    });
    window.Vencord.Webpack = { Common: { UserStore: { getCurrentUser: () => ({ premiumType: 2 }) }, showToast: o => t.toasts.push(o.text) } };
    Object.assign(window.t.sources.hd, { hardware: true, live: height === 1080, failed: false });
    window.t.State.store.screenshareQuality = { resolution: String(height), frameRate: "30" };
    const stream = await window.t.hw.startHardwareStream({ width: (height * 16) / 9, height, fps: 30, cameraDeviceId: "x", confirmTimeoutMs: 60000, changeDelayMs: 100, find: async () => null });
    const conn = {
        streamUserId: "1", userId: "1", videoStreamParameters: [{ quality: 100 }],
        videoQualityManager: { setGoliveQuality: q => t.limits.push([q.bitrateMax, q.encode.framerate]) },
        input: { getVideoStream: () => stream, getVideoStreamId: () => "s" },
        updateVideoQuality() {}, handleVideo() {}
    };
    t.ask = (resolution, frameRate) => window.VesktopPatchGlobals.updateOngoingStream({ eachConnection: f => f(conn) }, { quality: { resolution, frameRate } });
    t.stored = () => window.t.State.store.screenshareQuality;
    window.t.FluxDispatcher.subscribe("STREAM_UPDATE_SETTINGS", e => t.dispatched.push([e.resolution, e.frameRate]));
    const track = stream.getVideoTracks()[0];
    t.limited = [];
    track.applyConstraints = async c => void t.limited.push(c);
    // what Discord calls again whenever something about the stream changes, a mute too
    t.again = () => window.VesktopPatchGlobals.applyStreamQuality(conn, track);
}, height);
const state = page => page.evaluate(() => ({ starts: window.live.starts, limits: window.live.limits, stored: window.live.stored(), toasts: window.live.toasts }));

test("stream menu: a new quality restarts the encoder, and Discord's limits follow it", async () => {
    const page = await open();
    await running(page);
    await page.evaluate(() => window.live.ask(720, 30));
    eq((await state(page)).starts.length, 1, "the same again: no restart");
    await page.evaluate(() => (window.live.limits.length = 0, window.live.ask(720, 60)));
    eq((await state(page)).limits, [], "not before the encoder has it");
    await page.waitForFunction(() => window.live.limits.length === 1);
    eq((await state(page)).starts, [[1280, 720, 30], [1280, 720, 60]], "restarted");
    eq((await state(page)).limits, [[5308416, 60]], "720p60");
    await page.done();
});

// The log of Dec 24: "Applied stream quality" came 0.2 s after each Mute and Full mute
test("a mute during the stream: Discord applies the quality again, the encoder runs on; its stand-in is never limited", async () => {
    const page = await open();
    await running(page);
    await page.evaluate(() => { for (let i = 0; i < 8; i++) window.live.again(); });
    await page.waitForTimeout(400);  // longer than changes are collected here
    eq((await state(page)).starts.length, 1, "no restart");
    eq((await state(page)).limits, Array(8).fill([3500000, 30]), "the same limits");
    await page.evaluate(() => (window.live.limits.length = 0, window.live.ask(720, 60)));
    await page.waitForFunction(() => window.live.limits.length === 1);
    eq(await page.evaluate(() => window.live.limited), [], "a limit on the stand-in would drop pictures");
    await page.done();
});

test("stream menu: 1080p can be picked while streaming; 60 fps leaves it for 720p", async () => {
    const page = await open();
    await running(page);
    await page.evaluate(() => window.live.ask(1080, 30));
    await page.waitForFunction(() => window.live.limits.length === 1);
    eq((await state(page)).starts.at(-1), [1920, 1080, 30], "1080p");
    eq((await state(page)).limits, [[5971968, 30]], "and its limit");
    await page.evaluate(() => window.live.ask(1080, 60));
    await page.waitForFunction(() => window.live.limits.length === 2);
    eq((await state(page)).starts.at(-1), [1280, 720, 60], "as in the Go Live dialog");
    eq((await state(page)).stored, { resolution: "720", frameRate: "60" }, "stored as sent");
    await page.done();
});

test("stream menu: Discord is told what is really sent, so that the next pick does not undo it", async () => {
    const page = await open();
    await running(page);
    const told = () => page.evaluate(() => window.live.dispatched.splice(0));
    const ask = async (height, fps, runs) => {
        await page.evaluate(([h, f]) => window.live.ask(h, f), [height, fps]);
        await page.waitForFunction(n => window.live.starts.length === n, runs);
        return [await told(), (await state(page)).starts.at(-1).slice(1)];
    };
    eq(await ask(720, 60, 2), [[], [720, 60]], "nothing to correct");
    await page.waitForFunction(() => window.live.limits.length === 1);
    // the menu hands on both values: 1080p, and the 60 fps from before
    eq(await ask(1080, 60, 3), [[[1080, 30]], [1080, 30]], "1080p runs at 30");
    // picked while the encoder is still restarting: 60 fps leaves 1080p, as it does when 1080p runs
    await page.evaluate(() => window.live.ask(1080, 60));
    await page.waitForFunction(() => window.live.starts.length === 4);
    eq([await told(), (await state(page)).starts.at(-1).slice(1)], [[[720, 60]], [720, 60]], "60 fps while it changes");
    await page.waitForFunction(() => window.live.limits.length >= 2);
    eq((await state(page)).toasts, [], "nothing was refused");
    // not possible at all: say so, and the menu goes back
    await page.evaluate(() => (window.t.sources.hd.failed = true, window.live.ask(1080, 60)));
    eq(await told(), [[720, 60]], "back in the menu");
    eq((await state(page)).toasts, ["1080p is not available. Staying at 720p."], "said");
    eq((await state(page)).starts.length, 4, "no restart for nothing");
    await page.done();
});

test("stream menu: 1080p without a picture goes back, is said, and the stored choice is what runs", async () => {
    const page = await open();
    await running(page);
    await page.evaluate(() => (window.live.fails = o => o.height === 1080, window.live.ask(1080, 30)));
    await page.waitForFunction(() => window.live.limits.length === 1);
    const now = await state(page);
    eq(now.starts.map(s => s[1]), [720, 1080, 720], "tried and back");
    eq(now.stored, { resolution: "720", frameRate: "30" }, "stored");
    eq(now.toasts, ["1080p at 30 fps did not work. Back to 720p at 30 fps."], "said");
    eq(await page.evaluate(() => window.t.sources.hd.failed), true, "not offered again");
    await page.evaluate(() => window.live.ask(1080, 30));
    eq((await state(page)).starts.length, 3, "and not tried again");
    await page.done();
});

test("picker: what it showed is what is handed on, also when 1080p becomes possible after its last drawing", async () => {
    const page = await open({ height: 1000, stored: { screenshareQuality: { resolution: "1080", frameRate: "30" }, frameQuality720p30: true } });
    await page.evaluate(list => {
        window.t.sources.hd.hardware = false; // the encoder has not answered yet
        window.t.show("nothing");
        window.picked = window.t.openScreenSharePicker(eval(list)(), false);
    }, `(${SOURCES})`);
    await page.locator('input[value="framecord:headset"]').dispatchEvent("change");
    await page.waitForSelector(".vcd-screen-picker-quality");
    eq((await radios(page)).resolution, ["480p", "[720p]"], "shown");
    await page.evaluate(() => (window.t.sources.hd.hardware = true));
    await page.getByRole("button", { name: "Go Live" }).click();
    eq(await page.evaluate(async () => (await window.picked).hd), false, "1080p was not on offer");
    await page.done();
});

// ---- the app's own static screens, from the real files ------------------------------------------
const STATIC = path.join(src, "static");
/** Serves static/ as the app does; vesktop://assets/splash is the app's icon. */
async function staticPage(view, { width, height, query = "", reducedMotion = "no-preference", clock = false }) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion });
    const page = await context.newPage();
    const errors = [];
    const lines = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => lines.push(m.text()));
    await page.route("http://localhost/**", r => {
        const rel = new URL(r.request().url()).pathname.slice(1);
        const file = path.join(STATIC, rel);
        if (!fs.existsSync(file)) return r.fulfill({ status: 404 });
        const type = { ".html": "text/html", ".css": "text/css", ".png": "image/png", ".otf": "font/otf" }[path.extname(file)];
        let body = fs.readFileSync(file);
        if (rel === "views/splash.html") body = body.toString().replace("vesktop://assets/splash", "/frame-cord.png");
        return r.fulfill({ contentType: type, body });
    });
    await page.addInitScript(() => (window.VesktopSplashNative = { onUpdateMessage: f => (window.say = f) }));
    if (clock) await page.clock.install();
    await page.goto(`http://localhost/views/${view}${query}`);
    await page.evaluate(() => document.fonts.ready);
    page.lines = lines;
    page.done = async () => {
        eq(errors, [], "no page errors");
        await context.close();
    };
    return page;
}
/** What is on the screen now: visible texts, and nothing outside the window or cut off. */
const seen = page => page.evaluate(() => {
    const visible = e => getComputedStyle(e).visibility === "visible" && e.getClientRects().length > 0;
    const all = [...document.querySelectorAll("h1, h2, p, li, span, button, footer")].filter(visible);
    const outside = all.filter(e => {
        const r = e.getBoundingClientRect();
        return r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0;
    });
    return { text: all.map(e => e.textContent.replace(/\s+/g, " ").trim()), outside: outside.map(e => e.textContent.trim()) };
});

const MESSAGES = [
    ["start", "", undefined],
    ["downloading", "Downloading Vencord…", undefined],
    ["loading", "Loading Discord…", undefined],
    ["unreachable", "Can't reach Discord. Check your Wi-Fi. Trying again…", "problem"],
    ["repairing", "Repairing. Frame Cord restarts by itself.", undefined],
    ["failed", "Frame Cord could not start. Choose Repair, or quit and try again.", "stopped"]
];

test("launch screen: every message fits, at the headset's size and at the desktop's", async () => {
    for (const [width, height] of [[1280, 720], [480, 360]]) {
        const page = await staticPage("splash.html", { width, height });
        for (const [name, message, kind] of MESSAGES) {
            await page.evaluate(([m, k]) => window.say(m, k), [message, kind]);
            const now = await seen(page);
            const where = `${name} at ${width}x${height}`;
            assert(now.text.includes("Frame Cord") && now.text.includes(message || "Starting Discord…"), where + ": " + now.text);
            assert(now.text.includes("Trolli Tools"), where);
            eq(now.outside, [], where + ": nothing cut");
            eq(now.text.includes("Quit"), kind === "stopped", where + ": Quit only once it gave up");
            if (width === 1280) await picture(page, "launch-" + name);
        }
        eq(await page.evaluate(() => [...document.fonts].filter(f => f.status === "loaded").length), 2, "both embedded fonts");
        await page.done();
    }
});

test("launch screen: after 30 s a hint and a way out; Quit asks the app to quit", async () => {
    const page = await staticPage("splash.html", { width: 1280, height: 720, clock: true });
    await page.clock.runFor(29_000);
    assert(!(await seen(page)).text.includes("Quit"), "not before");
    await page.clock.runFor(2_000);
    const now = await seen(page);
    assert(now.text.includes("This is taking longer than usual. Check your Wi-Fi.") && now.text.includes("Quit"), "after: " + now.text);
    await picture(page, "launch-late");
    await page.getByRole("button", { name: "Quit" }).click();
    assert(page.lines.includes("frame-cord:quit"), "asked: " + page.lines);
    await page.done();
});

test("launch screen: no motion where the system asks for none; no progress it cannot know", async () => {
    for (const [reducedMotion, expected] of [["no-preference", "pulse"], ["reduce", "none"]]) {
        const page = await staticPage("splash.html", { width: 1280, height: 720, reducedMotion });
        eq(await page.$eval("#dots i", e => getComputedStyle(e).animationName), expected, reducedMotion);
        eq(await page.$$eval("progress", all => all.length), 0, "no bar");
        await page.done();
    }
});

test("About: Frame Cord and its version, the sources and licences, fits its window", async () => {
    const page = await staticPage("about.html", { width: 1000, height: 750, query: "?APP_VERSION=0.26.0&VESKTOP_VERSION=1.7.3" });
    await picture(page, "about");
    const now = await seen(page);
    assert(now.text.includes("Version 0.26.0. Discord for your Steam Frame."), "version");
    assert(now.text.some(t => t.includes("built on Vesktop 1.7.3, with Vencord")), "what it is built on");
    assert(now.text.includes("Trolli Tools"), "footer");
    eq(now.outside, [], "nothing cut");
    eq(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, "no scrolling");
    const links = await page.$$eval("a", a => a.map(x => x.href));
    for (const url of ["gnu.org/licenses/gpl-3.0", "DerTrolli/frame-cord", "Vencord/Vesktop", "Vendicated/Vencord", "THIRD-PARTY-NOTICES"]) {
        assert(links.some(l => l.includes(url)), "link to " + url);
    }
    await page.done();
});

let failedCases = 0;
for (const [name, fn] of cases) {
    try {
        await fn();
        console.log("PASS  " + name);
    } catch (e) {
        failedCases++;
        console.log("FAIL  " + name + "\n      " + String(e.message || e).split("\n").slice(0, 4).join("\n      "));
    }
}
await browser.close();
console.log(`\nscreens: ${cases.length - failedCases}/${cases.length} passed`);
process.exit(failedCases ? 1 : 0);
