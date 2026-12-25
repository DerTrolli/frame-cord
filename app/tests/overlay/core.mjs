// Unit tests for src/main/frameOverlayCore.ts, frameOverlayGuard.ts and frameWindow.ts (logic of the SteamVR overlay,
// Electron side).
// Usage: node core.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import { loader } from "../lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-core-")), "core.cjs");
await loader(src)("esbuild").build({
    stdin: { contents: `export * from "./src/main/frameOverlayCore"; export * from "./src/main/frameOverlayGuard";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent"
});
const c = createRequire(import.meta.url)(out);

// frameWindow.ts decides at its load: it gets stand-ins (read from globalThis.FW) and is loaded afresh per start
const windowOut = path.join(path.dirname(out), "window.cjs");
const stubs = {
    electron: "export const app = { on: (e, f) => (FW.on[e] = f), getLocale: () => 'de-DE', quit: () => FW.quits++, exit: () => FW.exits++ };",
    "./constants": "export const DATA_DIR = FW.dir;",
    "./frame": "export const IS_GAMESCOPE = FW.gamescope;",
    "./frameOverlay": "export class FrameOverlay { constructor(wc, o) { FW.options = o; } start() { return Promise.resolve(); } stopNow() { FW.stopped++; } }",
    "./frameRestart": "export const runLauncher = async l => void FW.launched.push(l);",
    "./settings": "export const Settings = { store: FW.settings }; export const State = { store: FW.state };",
    "./utils/ipcWrappers": "export const handle = (e, f) => (FW.ipc[e] = f); export const handleSync = handle;"
};
await loader(src)("esbuild").build({
    stdin: { contents: `export * from "./src/main/frameWindow"; export { IpcEvents } from "./src/shared/IpcEvents";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: windowOut, logLevel: "silent",
    plugins: [{ name: "stubs", setup(b) {
        b.onResolve({ filter: /^(electron|\.\/(constants|frame|frameOverlay|frameRestart|settings|utils\/ipcWrappers))$/ }, a => ({ path: a.path, namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, a => ({ contents: stubs[a.path] }));
        b.onResolve({ filter: /^shared\// }, a => ({ path: path.join(src, "src", a.path + ".ts") }));
    } }]
});
const req = createRequire(import.meta.url);
function startApp(dir, settings, env = {}) {
    const helper = path.join(dir, "fc-overlay");
    fs.writeFileSync(helper, "", { mode: 0o755 });
    const FW = (globalThis.FW = { dir, gamescope: true, settings, state: {}, on: {}, ipc: {}, launched: [], quits: 0, exits: 0, stopped: 0 });
    for (const k of Object.keys(process.env)) if (k.startsWith("FRAME_CORD_")) delete process.env[k];
    Object.assign(process.env, { FRAME_CORD_OVERLAY_BIN: helper, ...env });
    delete req.cache[windowOut];
    const m = req(windowOut);
    const log = console.log;
    console.log = () => {};
    try { m.registerFrameWindow(); m.startFrameWindow({}); } finally { console.log = log; }
    const ask = () => FW.ipc[m.IpcEvents.FRAME_WINDOW_GET]();
    return { FW, m, ask, marker: () => c.readGuard(path.join(dir, "overlay-run.json")), call: (ev, v) => FW.ipc[m.IpcEvents[ev]]({}, v) };
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const assert = (v, m) => { if (!v) throw new Error("assertion failed: " + m); };

test("only on with gamescope + FRAME_CORD_OVERLAY=1 + helper present (off everywhere else)", () => {
    const on = { FRAME_CORD_OVERLAY: "1" };
    assert(c.overlayEnabled(true, on, true), "all three");
    for (const [g, env, h] of [[false, on, true], [true, {}, true], [true, { FRAME_CORD_OVERLAY: "0" }, true], [true, { FRAME_CORD_OVERLAY: "true" }, true], [true, on, false]])
        assert(!c.overlayEnabled(g, env, h), `off for ${g} ${JSON.stringify(env)} ${h}`);
});

test("helper path: next to the binary, FRAME_CORD_OVERLAY_BIN overrides; socket and shm paths per user", () => {
    eq(c.overlayHelperPath({}, "/opt/fc/frame-cord"), "/opt/fc/fc-overlay", "next to the binary");
    eq(c.overlayHelperPath({ FRAME_CORD_OVERLAY_BIN: "/x/y" }, "/opt/fc/frame-cord"), "/x/y", "override");
    eq(c.overlayPaths({ XDG_RUNTIME_DIR: "/run/user/1000" }, 1000), { socket: "/run/user/1000/frame-cord-overlay-1000.sock", shm: "/dev/shm/frame-cord-overlay-1000" }, "paths");
    eq(c.overlayPaths({}, 7).socket, "/tmp/frame-cord-overlay-7.sock", "fallback dir");
});

test("window options: the flat window stays visible at 1280x800; offscreen only when asked for", () => {
    const given = () => ({ width: 900, height: 700, x: 5, y: 6, show: true, webPreferences: { sandbox: true, preload: "p.js" } });
    const flat = c.applyOverlayWindowOptions(given(), false);
    eq([flat.width, flat.height, flat.show, flat.frame, "x" in flat, "y" in flat, flat.useContentSize], [1280, 800, true, false, false, false, true], "flat window");
    eq(flat.webPreferences, { sandbox: true, preload: "p.js" }, "not offscreen");
    const off = c.applyOverlayWindowOptions(given(), true);
    eq([off.width, off.height, off.show, off.useContentSize], [1280, 800, false, true], "offscreen window");
    eq(off.webPreferences, { sandbox: true, preload: "p.js", offscreen: true }, "webPreferences keep the rest and add offscreen");
});

test("shared memory header layout (what the C++ helper reads)", () => {
    const h = c.encodeShmHeader(1280, 800);
    eq(h.length, 64, "64 bytes");
    eq(h.toString("latin1", 0, 4), "FCOV", "magic");
    eq([4, 8, 12, 16, 20].map(o => h.readUInt32LE(o)), [1, 1280, 800, 5120, 2], "version, width, height, stride, slots");
    const f = c.encodeFrameHeader(7, 1, { x: 1, y: 2, w: 3, h: 4 });
    eq(f.length, 32, "frame header bytes 24..55");
    eq(c.FRAME_HEADER_OFFSET, 24, "offset");
    eq(Number(f.readBigUInt64LE(0)), 7, "counter at 24");
    eq([8, 16, 20, 24, 28].map(o => f.readUInt32LE(o)), [1, 1, 2, 3, 4], "ready slot at 32, dirty rect at 40..52");
    eq([c.slotOffset(0, 1280, 800), c.slotOffset(1, 1280, 800), c.shmSize(1280, 800)], [4096, 4096 + 5120 * 800, 4096 + 2 * 5120 * 800], "slots and size");
    eq(c.frameLine(3, 1, { x: 0, y: 0, w: 1280, h: 800 }), '{"t":"frame","n":3,"slot":1,"x":0,"y":0,"w":1280,"h":800}\n', "frame line");
});

test("line parser: split chunks, several lines, garbage dropped", () => {
    const got = [];
    const p = new c.LineParser(m => got.push(m));
    p.push('{"t":"hello","pid":1,"w":1,"h":2}\n{"t":"vis');
    p.push('ible","v":1}\nnot json\n{"nope":1}\n{"t":"bye"}\n');
    eq(got.map(m => m.t), ["hello", "visible", "bye"], "messages");
});

test("restart backoff grows, caps, and some exit codes are permanent", () => {
    eq([1, 2, 3, 6, 7, 50].map(n => c.backoffMs(n)), [1000, 2000, 4000, 30000, 30000, 30000], "default table");
    eq(c.backoffMs(2, [10, 20]), 20, "custom table");
    eq([2, 5, 3, 4, 6, 7, 0, null].map(c.isPermanentFailure), [true, true, false, false, false, false, false, false], "permanent exit codes");
});

test("input: move, down/up with button mapping, hover before the click, held buttons as modifiers", () => {
    let t = 0;
    const m = new c.InputMapper(() => t);
    eq(m.map({ t: "mouse", k: "move", x: 10.4, y: 20.6, b: 0 }), [{ type: "mouseMove", x: 10, y: 21 }], "move rounds");
    eq(m.map({ t: "mouse", k: "down", x: 100, y: 200, b: 1 }), [{ type: "mouseMove", x: 100, y: 200 }, { type: "mouseDown", x: 100, y: 200, button: "left", clickCount: 1, modifiers: ["leftButtonDown"] }], "down moves first");
    eq(m.map({ t: "mouse", k: "move", x: 110, y: 200, b: 0 })[0].modifiers, ["leftButtonDown"], "drag keeps the button state");
    eq(m.map({ t: "mouse", k: "up", x: 110, y: 200, b: 1 }), [{ type: "mouseUp", x: 110, y: 200, button: "left", clickCount: 1 }], "up");
    t = 5000;
    eq(m.map({ t: "mouse", k: "down", x: 1, y: 1, b: 2 })[1].button, "right", "right");
    eq(m.map({ t: "mouse", k: "down", x: 1, y: 1, b: 4 })[1].button, "middle", "middle");
});

test("input: click count 1 -> 2 -> 3 within time and distance, resets after time, distance, or 3", () => {
    let t = 1000;
    const m = new c.InputMapper(() => t);
    const down = (x = 50, y = 50) => m.map({ t: "mouse", k: "down", x, y, b: 1 })[1].clickCount;
    const up = () => m.map({ t: "mouse", k: "up", x: 50, y: 50, b: 1 })[0].clickCount;
    eq([down(), up()], [1, 1], "first");
    t += 200; eq([down(), up()], [2, 2], "second within 500 ms");
    t += 200; eq(down(), 3, "third"); up();
    t += 200; eq(down(), 3, "capped at 3"); up();
    t += 600; eq(down(), 1, "after 600 ms starts over"); up();
    t += 100; eq(down(80, 50), 1, "30 px away starts over"); up();
    t += 100; eq(down(82, 52), 2, "2 px away still counts"); up();
});

test("input: smooth scroll becomes a precise wheel event at the last pointer position, 100 px per unit", () => {
    const m = new c.InputMapper(() => 0);
    m.map({ t: "mouse", k: "move", x: 640, y: 400, b: 0 });
    eq(m.map({ t: "scroll", dx: 0.25, dy: -1.5 }), [{ type: "mouseWheel", x: 640, y: 400, deltaX: 25, deltaY: -150, canScroll: true, hasPreciseScrollingDeltas: true }], "wheel");
    eq(new c.InputMapper(() => 0, 40).map({ t: "scroll", dx: 0, dy: 1 })[0].deltaY, 40, "custom px per unit");
    eq(m.map({ t: "scroll", dx: NaN, dy: 1 }), [], "NaN ignored");
    eq(m.map({ t: "mouse", k: "move", x: NaN, y: 1, b: 0 }), [], "NaN mouse ignored");
    eq(m.map({ t: "hello", pid: 1, w: 1, h: 1 }), [], "other messages ignored");
});

test("keyboard: key ops (backspace, enter, tab, arrows, grouped text, dropped controls, UTF-8)", () => {
    eq(c.keyOps("h"), [{ kind: "text", text: "h" }], "one char");
    eq(c.keyOps("ab\bc\n"), [{ kind: "text", text: "ab" }, { kind: "key", key: "Backspace" }, { kind: "text", text: "c" }, { kind: "key", key: "Enter" }], "text, backspace, text, enter");
    eq(c.keyOps("\r"), [{ kind: "key", key: "Enter" }], "CR is Enter too");
    eq(c.keyOps("\x7f"), [{ kind: "key", key: "Backspace" }], "DEL is Backspace");
    eq(c.keyOps("a\tb"), [{ kind: "text", text: "a" }, { kind: "key", key: "Tab" }, { kind: "text", text: "b" }], "tab");
    eq(c.keyOps("\x1b[D\x1b[C\x1b[A\x1b[B\x1b[3~").map(o => o.key), ["Left", "Right", "Up", "Down", "Delete"], "ANSI arrow sequences from the minimal keyboard");
    eq(c.keyOps("\x01x\x1bz"), [{ kind: "text", text: "xz" }], "other control characters and a lone ESC are dropped");
    eq(c.keyOps("€😀"), [{ kind: "text", text: "€😀" }], "euro and an emoji stay whole");
    eq(c.keyOps(""), [], "empty");
});

test("keyboard: hex payload of a key message decodes to UTF-8; bad payloads give nothing", () => {
    eq(c.decodeKeyHex("68"), "h", "h");
    eq(c.decodeKeyHex("08"), "\b", "backspace");
    eq(c.decodeKeyHex("e282ac"), "€", "euro (3 bytes)");
    eq(c.decodeKeyHex("f09f9880"), "😀", "emoji (4 bytes)");
    for (const bad of ["", "6", "zz", "68 69", undefined, 5, "00".repeat(40)]) eq(c.decodeKeyHex(bad), "", "bad " + String(bad));
});

test("keyboard: lines for the helper (show with properties, hide), description sanitized, max chars bounded", () => {
    eq(c.keyboardLine({ editing: false }), '{"t":"kbd","show":0}\n', "hide");
    eq(c.keyboardLine({ editing: true, multi: false, max: 300, desc: "Message" }), '{"t":"kbd","show":1,"multi":0,"max":300,"desc":"Message"}\n', "show");
    eq(c.keyboardLine({ editing: true, multi: true }), '{"t":"kbd","show":1,"multi":1,"max":2000,"desc":""}\n', "defaults");
    for (const max of [0, -5, NaN, 1e9]) eq(JSON.parse(c.keyboardLine({ editing: true, max })).max, 2000, "max " + max + " falls back");
    eq(c.sanitizeDesc('a "quoted"\\ \n text\u0007'), "a quoted text", "quotes, backslashes and control characters become spaces");
    eq(c.sanitizeDesc("x".repeat(100)).length, 60, "cut at 60");
    for (const d of ['"', "\\", "\n\t", "  odd", "plain ä€"]) JSON.parse(c.keyboardLine({ editing: true, desc: d }));
    eq(c.sanitizeDesc(undefined), "", "undefined");
});

test("keyboard state: show on focus, no repeat, hide on blur, show again after the user closed it, new helper asks again", () => {
    const k = new c.KeyboardState();
    const a = { editing: true, multi: false, max: 256, desc: "A" };
    assert(k.report(a)?.includes('"show":1'), "focus shows");
    eq(k.report({ ...a }), null, "same field again: nothing");
    assert(k.report({ ...a, multi: true })?.includes('"multi":1'), "a different kind of field updates it");
    assert(k.isOpen(), "open");
    eq(k.report({ editing: false }), '{"t":"kbd","show":0}\n', "blur hides");
    eq(k.report({ editing: false }), null, "blur again: nothing");
    k.report(a); k.closed();
    assert(!k.isOpen(), "closed by the user");
    assert(k.report({ ...a })?.includes('"show":1'), "a tap into the same field shows it again");
    assert(k.reset()?.includes('"show":1') && k.isOpen(), "a new helper while a field has focus: show again");
    k.report({ editing: false });
    eq(k.reset(), null, "a new helper with no field focused: nothing");
});

test("call bar and restart messages: state line, actions, launcher path, helper messages parse", () => {
    eq(c.barLine({ muted: true, deafened: false, inCall: true }), '{"t":"bar","muted":1,"deaf":0,"call":1}\n', "bar line");
    eq([c.isCallAction("mute"), c.isCallAction("deafen"), c.isCallAction("leave"), c.isCallAction("restart"), c.isCallAction("x"), c.isCallAction(undefined)], [true, true, true, false, false, false], "page actions (restart is handled by the main process)");
    eq(c.overlayLauncherPath({}, "/home/u"), "/home/u/.local/bin/frame-cord", "default launcher");
    eq(c.overlayLauncherPath({ FRAME_CORD_LAUNCHER: "/x/l" }, "/home/u"), "/x/l", "override");
    eq(c.RESTART_ACK_LINE, '{"t":"restart_ack"}\n', "ack line");
    const got = [];
    const p = new c.LineParser(m => got.push(m));
    p.push('{"t":"key","h":"08"}\n{"t":"kbd_done"}\n{"t":"kbd_closed"}\n{"t":"bar_click","id":"mute"}\n');
    eq(got.map(m => m.t), ["key", "kbd_done", "kbd_closed", "bar_click"], "phase 2 messages");
});

// ---- the floating window ---------------------------------------------------------------------------

test("switch: off by default; the setting turns it on, a bad last run keeps it off, the environment wins", () => {
    const on = (env, setting, blocked, gamescope = true, helper = true) => c.overlayEnabled(gamescope, env, helper, setting, blocked);
    eq(on({}, false, false), false, "off by default");
    eq(on({}, true, false), true, "the setting");
    eq(on({}, true, true), false, "blocked after a bad run");
    eq(on({ FRAME_CORD_OVERLAY: "1" }, false, true), true, "FRAME_CORD_OVERLAY=1 beats both");
    eq(on({ FRAME_CORD_OVERLAY: "0" }, true, false), false, "FRAME_CORD_OVERLAY=0 beats the setting");
    eq(on({ FRAME_CORD_OVERLAY: "" }, true, false), true, "an empty variable is not set");
    eq(on({}, true, false, false), false, "not outside gamescope");
    eq(on({ FRAME_CORD_OVERLAY: "1" }, true, false, true, false), false, "not without the helper");
});

test("helper options: wrist and hidden start, the environment wins over the setting", () => {
    eq(c.helperWindowArgs({}, undefined), [], "nothing chosen: the helper's defaults");
    eq(c.helperWindowArgs({}, "right"), ["--wrist", "right"], "setting");
    eq(c.helperWindowArgs({}, "off"), ["--no-wrist"], "setting off");
    eq(c.helperWindowArgs({ FRAME_CORD_OVERLAY_WRIST: "left" }, "off"), ["--wrist", "left"], "environment wins");
    eq(c.helperWindowArgs({ FRAME_CORD_OVERLAY_WRIST: "off" }, "right"), ["--no-wrist"], "environment off");
    eq(c.helperWindowArgs({ FRAME_CORD_OVERLAY_WRIST: "both" }, "right"), ["--wrist", "right"], "nonsense is ignored");
    eq(c.helperWindowArgs({ FRAME_CORD_OVERLAY_WINDOW: "0", FRAME_CORD_OVERLAY_BAR_GAP: "0.05" }), ["--window-hidden", "--bar-gap", "0.05"], "hidden start and bar gap");
    eq(c.helperWindowArgs({ FRAME_CORD_OVERLAY_WINDOW: "1", FRAME_CORD_OVERLAY_BAR_GAP: "-1" }), [], "1 and a bad gap: nothing");
});

test("menu tab: never next to the flat window, however the app was started: that would be a second Frame Cord", () => {
    eq(c.overlayTab({}, false), false, "a restart after an update, a terminal, SSH or autostart");
    eq(c.overlayTab({ FRAME_CORD_STEAM: "1", SteamGameId: "12345" }, false), false, "from Steam");
    eq(c.overlayTab({}, true), true, "offscreen there is no flat window");
    eq(c.overlayTab({ FRAME_CORD_OVERLAY_TAB: "1" }, false), true, "asked for");
    eq(c.overlayTab({ FRAME_CORD_OVERLAY_TAB: "0" }, true), false, "asked away");
    for (const k of ["SteamGameId", "SteamAppId", "SteamOverlayGameId"]) eq(c.startedFromSteam({ [k]: "12345" }), true, k);
    eq([c.startedFromSteam({ FRAME_CORD_STEAM: "1" }), c.startedFromSteam({ SteamAppId: "0", SteamGameId: "" })], [true, false], "for the log");
    eq(c.helperWindowArgs({}, "right", false), ["--no-tab", "--wrist", "right"], "helper option");
    eq(c.helperWindowArgs({}, "right", true), ["--wrist", "right"], "with the tab: nothing new");
});

test("settings buttons: the lines for the helper, nothing else accepted", () => {
    eq(c.windowLine("show"), '{"t":"window","do":"show"}\n', "show");
    eq(c.windowLine("put_back"), '{"t":"window","do":"put_back"}\n', "put back");
    eq([c.isWindowAction("show"), c.isWindowAction("put_back"), c.isWindowAction("quit"), c.isWindowAction(1)], [true, true, false, false], "checked");
});

test("a page of another size is scaled as a whole with bars, and the laser maps back onto it", () => {
    eq(c.fitInto(1280, 800, 1280, 800), null, "same size");
    eq(c.fitInto(1279, 799, 1280, 800), null, "a pixel off is copied as it is");
    eq(c.fitInto(0, 800, 1280, 800), null, "empty");
    const wide = c.fitInto(1920, 1080, 1280, 800);
    eq([wide.x, wide.y, wide.w, wide.h], [0, 40, 1280, 720], "1080p: bars above and below");
    eq(c.fromOverlay(wide, 640, 400), { x: 960, y: 540 }, "middle stays middle");
    eq(c.fromOverlay(wide, 0, 0), { x: 0, y: 0 }, "in the bar: the nearest point of the page");
    eq(c.fromOverlay(wide, 1279, 799), { x: 1918.5, y: 1079 }, "clamped inside the page");
    const tall = c.fitInto(400, 800, 1280, 800);
    eq([tall.x, tall.y, tall.w, tall.h, tall.scale], [440, 0, 400, 800, 1], "bars left and right");
});

test("new lines: surface, the window's state (kept as it is), quit_app; the answers", () => {
    const got = [];
    const p = new c.LineParser((m, line) => got.push([m.t, line]));
    const win = '{"t":"win","open":0,"pin":1,"lock":1,"block":0,"w":1.250,"pose":"1.0000,0.0000"}';
    p.push('{"t":"surface","s":"win"}\n' + win + '\n{"t":"quit_app"}\n');
    eq(got.map(g => g[0]), ["surface", "win", "quit_app"], "types");
    eq(got[1][1], win, "the line itself is handed on unchanged");
    eq(c.WIN_FRESH_LINE, '{"t":"win","fresh":1}\n', "fresh");
    eq(c.QUIT_ACK_LINE, '{"t":"quit_ack"}\n', "ack");
});

const box = { editing: true, multi: true, max: 2000, desc: "Message" };
const line1 = { editing: true, multi: false, max: 256, desc: "Search" };

test("which keyboard: SteamVR's in the menu tab, the page's in the window", () => {
    const k = new c.KeyboardRouter();
    assert(k.report(line1, true)?.includes('"show":1') && !k.panel, "tab (the default): SteamVR's");
    eq(k.report({ editing: false }, true), '{"t":"kbd","show":0}\n', "and it hides");
    eq(k.setSurface("win"), null, "nothing open: nothing to say");
    eq(k.report(line1, true), null, "window: no SteamVR keyboard");
    assert(k.panel && k.isOpen(), "the page's keyboard, at once for a single line field");
    eq(k.report({ editing: false }, true), null, "leaving the field");
    assert(!k.panel && !k.isOpen(), "closes it");
});

test("which keyboard: the message box, which Discord focuses by itself, only opens it when pressed", () => {
    const k = new c.KeyboardRouter();
    k.setSurface("win");
    k.report(box, true);
    assert(!k.panel, "focus alone: not opened");
    k.report({ ...box, press: true }, true);
    assert(k.panel, "pressed: opened");
    k.report(box, true);
    assert(k.panel, "a later report without a press keeps it");
    k.panel = false;  // its Hide key
    k.report(box, true);
    assert(!k.panel, "stays hidden");
    k.report({ ...box, press: true }, true);
    assert(k.panel, "until the box is pressed again");
});

test("which keyboard: without the laser the page's stays closed, the flat window shows the same page", () => {
    const k = new c.KeyboardRouter();
    k.setSurface("win");
    eq([k.report(line1, false), k.panel], [null, false], "a field the page focused by itself");
    eq([k.report({ ...box, press: true }, false), k.panel], [null, false], "a press in the flat window");
    k.report({ ...box, press: true }, true);
    assert(k.panel, "a press of the laser opens it");
    k.report(line1, false);
    assert(k.panel, "and it stays for the next field, for example after its Tab key");
    k.report({ editing: false }, false);
    assert(!k.panel, "until the fields are left");
});

test("which keyboard: going from tab to window and back", () => {
    const k = new c.KeyboardRouter();
    k.report(box, true);
    eq(k.setSurface("win"), '{"t":"kbd","show":0}\n', "SteamVR's keyboard is closed when the window is pressed");
    eq(k.setSurface("win"), null, "same surface again");
    k.report({ ...box, press: true }, true);
    assert(k.panel, "page keyboard");
    eq(k.setSurface("tab"), null, "a change alone says nothing");
    assert(k.panel, "and leaves the page's keyboard open");
    assert(k.report({ ...box, press: true }, true)?.includes('"show":1'), "pressed in the tab: SteamVR's");
    assert(!k.panel, "page keyboard closed");
    k.closed();
    assert(k.report(box, true)?.includes('"show":1'), "closed by the user: the next report shows it again, as before");
    k.setSurface("win"); k.report({ ...box, press: true }, true);
    k.reset();
    eq([k.getSurface(), k.panel], ["tab", false], "a new helper starts with the tab");
});

const steam = (choice = () => "steam", asks = true) => {
    const k = new c.KeyboardRouter(choice);
    k.helperAsks = asks;
    k.setSurface("win");
    return k;
};
const winLine = l => l !== null && l.includes('"show":1') && l.includes('"win":1');

test("which keyboard in the window: SteamVR's, asked for with win, under the page keyboard's conditions", () => {
    const k = steam();
    eq([k.why(), k.report(line1, false), k.panel], [null, null, false], "without the laser nothing");
    assert(winLine(k.report(line1, true)) && !k.panel && k.isOpen(), "a single line field, at once");
    eq(k.report(line1, true), null, "not twice");
    assert(winLine(k.report({ ...line1, press: true }, true)), "but a press says it again: the keyboard may just be gone");
    assert(winLine(k.report(box, false)), "the next field, for example after Tab");
    eq(k.report({ editing: false }, false), '{"t":"kbd","show":0}\n', "left");
    eq(k.report(box, true), null, "the message box, focused by Discord itself");
    assert(winLine(k.report({ ...box, press: true }, true)), "pressed");
    k.closed();
    eq(k.report(box, false), null, "closed by the user: stays closed");
    assert(winLine(k.report({ ...box, press: true }, true)), "until the box is pressed again");
    eq(k.reset(), null, "a new helper starts with the tab: not asked for there");
    eq(JSON.parse(c.keyboardLine(line1, true)).win, 1, "the line");
    assert(!c.keyboardLine({ editing: false }, true).includes("win"), "hiding is the same everywhere");
});

test("which keyboard in the window: none came: the page's at once, and for the rest of the run", () => {
    const k = steam();
    k.report({ ...box, press: true }, true);
    k.none();
    eq([k.panel, k.why()], [true, "none"], "opens for this field");
    k.panel = false; // its Hide key
    eq([k.report(box, false), k.panel], [null, false], "stays hidden");
    eq([k.report({ ...box, press: true }, true), k.panel], [null, true], "not asked again");
    const once = steam();
    once.report({ ...box, press: true }, true);
    once.none(true);
    eq([once.panel, once.why()], [true, "once"], "only for this field");
    eq([once.report({ ...box, press: true }, true), once.panel], [null, true], "pressed again: it stays");
    once.panel = false; // its Hide key
    assert(winLine(once.report({ ...box, press: true }, true)) && !once.panel, "the next press asks SteamVR again");
    const late = steam();
    late.report(line1, true);
    late.report({ editing: false }, false);
    late.none();
    assert(!late.panel, "the field is gone: nothing opens");
    eq([late.report(line1, true), late.panel], [null, true], "the next one");
    late.reset();
    late.setSurface("win");
    eq(late.why(), "none", "a new helper does not undo it");
});

test("which keyboard in the window: the page's when chosen or with an older helper; the setting applies at once", () => {
    eq([c.keyboardChoice(undefined), c.keyboardChoice("own"), c.keyboardChoice("junk")], ["steam", "own", "steam"], "setting");
    for (const [k, why] of [[steam(() => "own"), "chosen"], [steam(() => "steam", false), "helper"]]) {
        eq([k.why(), k.report(line1, true), k.panel], [why, null, true], why);
    }
    let choice = "steam";
    const k = steam(() => choice);
    k.report(line1, true);
    choice = "own";
    eq([k.report(line1, false), k.panel], ['{"t":"kbd","show":0}\n', true], "SteamVR's closes, the page's opens");
    choice = "steam";
    assert(winLine(k.report(line1, false)) && !k.panel, "and back");
    eq(k.newPage(), '{"t":"kbd","show":0}\n', "a new page has no field");
    k.report(line1, true);
    k.setSurface("tab");
    const inTab = k.report(line1, false);
    assert(inTab.includes('"show":1') && !winLine(inTab), "the menu tab asks anew, for its own keyboard");
});

test("keyboard language: the chosen one, else German for a German system", () => {
    eq([c.keyboardLayout(undefined, "de-DE"), c.keyboardLayout(undefined, "de"), c.keyboardLayout(undefined, "en-US"), c.keyboardLayout(undefined, "fr"), c.keyboardLayout(undefined, "den")], ["de", "de", "en", "en", "en"], "system");
    eq([c.keyboardLayout("en", "de-DE"), c.keyboardLayout("de", "en-US"), c.keyboardLayout("fr", "de")], ["en", "de", "de"], "chosen");
});

test("protection: a run that did not end by a normal quit keeps the window off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-guard-"));
    const f = path.join(dir, "sub", "overlay-run.json");
    eq(c.readGuard(f), null, "no marker: fine");
    c.armGuard(f);
    eq(c.readGuard(f), "unclean", "still armed at the next start");
    c.disarmGuard(f);
    eq([c.readGuard(f), fs.existsSync(f)], [null, false], "a normal quit removes it");
    for (const why of ["helper", "compositor"]) {
        c.armGuard(f); c.tripGuard(f, why);
        eq(c.readGuard(f), why, "tripped: " + why);
        c.disarmGuard(f);
        eq(c.readGuard(f), why, "a normal quit does not remove the reason");
        c.clearGuard(f);
        eq(c.readGuard(f), null, "switched on again");
    }
    for (const junk of ["", "{", '{"state":"off","reason":"other"}', "null"]) {
        fs.writeFileSync(f, junk);
        eq(c.readGuard(f), "unclean", "unreadable marker " + JSON.stringify(junk));
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

test("protection: the compositor counts as gone only while its server lives on, and twice in a row", () => {
    const proc = fs.mkdtempSync(path.join(os.tmpdir(), "fc-proc-"));
    const put = (pid, comm, state = "S") => { fs.mkdirSync(path.join(proc, String(pid)), { recursive: true }); fs.writeFileSync(path.join(proc, String(pid), "stat"), `${pid} (${comm}) ${state} 1 1\n`); };
    const kill = pid => fs.rmSync(path.join(proc, String(pid)), { recursive: true, force: true });
    const w = new c.CompositorWatch(proc);
    w.look();
    eq([w.gone(), w.gone()], [false, false], "no SteamVR: nothing to miss");
    put(10, "vrserver"); put(11, "vrcompositor"); put(12, "bash");
    w.look();
    eq([w.gone(), w.gone()], [false, false], "both there");
    kill(11);
    w.look();  // a new helper looks again: what was known stays
    eq([w.gone(), w.gone()], [false, true], "gone for two looks");
    put(11, "vrcompositor"); w.look();
    kill(11); kill(10);
    eq([w.gone(), w.gone(), w.gone()], [false, false, false], "SteamVR ended as a whole");
    put(10, "vrserver"); put(11, "vrcompositor"); w.look();
    put(11, "vrcompositor", "Z");
    eq([w.gone(), w.gone()], [false, true], "crashed but not collected yet");
    put(11, "other"); w.look(); 
    eq(w.gone(), true, "its number now belongs to something else");
    // SteamVR said goodbye: its compositor may be gone long before its server
    put(11, "vrcompositor"); w.look(); w.forget();
    eq(w.gone(), false, "still there for a moment");
    kill(11);
    eq([w.gone(), w.gone(), w.gone()], [false, false, false], "a normal end, however long the server stays");
    w.connected();  // SteamVR is back, its compositor not yet
    eq(w.gone(), false, "nothing to miss yet");
    put(11, "vrcompositor");
    eq([w.gone(), w.gone()], [false, false], "it is there now");
    kill(11);
    eq([w.gone(), w.gone()], [false, true], "and watched again");
    // the helper was connected before the compositor ran
    const early = new c.CompositorWatch(proc);
    early.look();
    eq(early.gone(), false, "no compositor yet");
    put(11, "vrcompositor");
    eq([early.gone(), early.gone()], [false, false], "found later");
    kill(11);
    eq([early.gone(), early.gone()], [false, true], "and missed when it dies");
    fs.rmSync(proc, { recursive: true, force: true });
});

test("in the app: off until switched on; armed while it runs, disarmed by a normal quit", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-fw-"));
    let a = startApp(dir, {});
    eq([a.m.OVERLAY, !!a.FW.options, a.marker(), a.ask().running, a.ask().available], [false, false, null, false, true], "as it comes");
    a = startApp(dir, { frameWindow: true, frameWrist: "right" });
    eq([a.m.OVERLAY, a.m.OVERLAY_OFFSCREEN, a.marker()], [true, false, "unclean"], "switched on: the marker is there before anything runs");
    assert(a.FW.options.helperArgs.join(" ").includes("--wrist right"), "wrist setting reaches the helper");
    a.FW.on["will-quit"]();
    eq([a.marker(), a.FW.stopped], [null, 1], "normal quit");
    eq(startApp(dir, {}, { FRAME_CORD_OVERLAY: "1" }).m.OVERLAY, true, "the variable switches it on");
    fs.rmSync(dir, { recursive: true, force: true });
});

test("in the app: after a run that did not end well the window stays off until it is switched on again", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-fw-"));
    startApp(dir, { frameWindow: true });  // no will-quit: killed
    let a = startApp(dir, { frameWindow: true });
    eq([a.m.OVERLAY, !!a.FW.options, a.ask().trouble], [false, false, "unclean"], "off, and the page is told why");
    a.call("FRAME_WINDOW_RESET");
    eq([a.ask().trouble, a.marker()], [null, null], "switched on again");
    a.call("FRAME_WINDOW_RESTART");
    eq(a.FW.launched.length, 1, "restart runs the launcher");
    a = startApp(dir, { frameWindow: true });
    a.FW.options.onTrouble("helper");
    a.FW.on["will-quit"]();
    eq([a.marker(), a.ask().trouble], ["helper", "helper"], "a crashing helper is remembered across a normal quit");
    a = startApp(dir, { frameWindow: true }, { FRAME_CORD_OVERLAY: "1" });
    eq([a.m.OVERLAY, a.marker()], [true, "unclean"], "the variable wins (the start test over SSH), and the run is guarded again");
    fs.rmSync(dir, { recursive: true, force: true });
});

test("in the app: the keyboard language is kept in the state, junk is not", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-fw-"));
    const a = startApp(dir, {});
    eq(a.ask().layout, "de", "from the system");
    a.call("FRAME_WINDOW_SET_LAYOUT", "en");
    a.call("FRAME_WINDOW_SET_LAYOUT", "xx");
    eq([a.ask().layout, a.FW.state.frameKeyboardLayout], ["en", "en"], "chosen");
    fs.rmSync(dir, { recursive: true, force: true });
});

let failed = 0;
for (const [name, fn] of cases) {
    try { fn(); console.log("PASS  overlay core: " + name); }
    catch (e) { failed++; console.log("FAIL  overlay core: " + name + "\n      " + e.message); }
}
console.log(`\noverlay core: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
