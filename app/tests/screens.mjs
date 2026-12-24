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

await esbuild.build({
    entryPoints: [path.join(here, "screens/entry.tsx")],
    bundle: true, format: "iife", platform: "browser", target: "chrome120", logLevel: "silent",
    outfile: path.join(out, "bundle.js"),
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
});
const css = fs.readFileSync(path.join(here, "screens/discord.css"), "utf8") + fs.readFileSync(path.join(out, "bundle.css"), "utf8");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="app"></div></body></html>`;
const bundle = fs.readFileSync(path.join(out, "bundle.js"), "utf8");

/** What Vesktop's preload gives the page, and what Vencord has ready by then. */
function preload({ frame, stored }) {
    window.premiumType = 2;
    window.Vencord = { Plugins: { addPatch() {} }, Webpack: {} };
    if (stored) localStorage.setItem("VesktopState", JSON.stringify(stored));
    else localStorage.removeItem("VesktopState");
    window.saved = [];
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

async function open({ frame = true, stored, width = 760, height = 900 } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    if (process.env.FC_VERBOSE) page.on("console", m => console.log("[page]", m.text()));
    if (process.env.FC_VERBOSE) page.on("pageerror", e => console.log("[page error]", e.stack));
    await page.route("http://localhost/", r => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/");
    await page.evaluate(preload, { frame, stored });
    await page.addScriptTag({ content: bundle });
    page.done = async () => {
        eq(errors, [], "no page errors");
        await context.close();
    };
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

test("settings on the Frame: only what works there, in five groups", async () => {
    const page = await open({ height: 1100 });
    await page.evaluate(() => window.t.show("settings"));
    await page.waitForFunction(() => document.body.textContent.includes("Lite is on"));
    await picture(page, "settings-frame");
    eq(await texts(page, ".vcd-settings-category-title"), ["SteamVR window (beta)", "Power", "While you play", "Advanced", "About"], "groups");
    eq(await texts(page, ".vc-form-title"), ["SteamVR window", "Show what you play", "Launch screen", "Smooth scrolling", "Hardware acceleration", "Hardware video decoding"], "switches");
    eq(await page.$eval("section > :first-child .vc-heading", e => e.textContent), "Frame Cord updates", "the update card is on top");
    const all = await page.evaluate(() => document.body.textContent);
    for (const gone of ["Tray", "Titlebar", "Menu Bar", "Notification", "Taskbar", "Splash theming", "Start With System", "Video Hardware Encoding"]) {
        assert(!all.includes(gone), "not shown: " + gone);
    }
    assert(all.includes("Frame Cord 0.26.0, by Trolli Tools."), "about");
    assert(all.includes("Based on Vesktop 1.7.3, with Vencord. Free software with no warranty."), "credits");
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

test("the sending limit follows the hardware encoder's picture, not the 128x72 stand-in track", async () => {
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
