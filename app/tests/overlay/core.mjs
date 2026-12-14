// Unit tests for src/main/frameOverlayCore.ts (pure logic of the SteamVR overlay, Electron side).
// Usage: node core.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import { loader } from "../lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-core-")), "core.cjs");
await loader(src)("esbuild").build({
    stdin: { contents: `export * from "./src/main/frameOverlayCore";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent"
});
const c = createRequire(import.meta.url)(out);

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

test("window options: offscreen 1280x800, hidden, no position, content size", () => {
    const o = c.applyOverlayWindowOptions({ width: 900, height: 700, x: 5, y: 6, show: true, webPreferences: { sandbox: true, preload: "p.js" } });
    eq([o.width, o.height, o.show, o.frame, "x" in o, "y" in o, o.useContentSize], [1280, 800, false, false, false, false, true], "window");
    eq(o.webPreferences, { sandbox: true, preload: "p.js", offscreen: true }, "webPreferences keep the rest and add offscreen");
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

let failed = 0;
for (const [name, fn] of cases) {
    try { fn(); console.log("PASS  overlay core: " + name); }
    catch (e) { failed++; console.log("FAIL  overlay core: " + name + "\n      " + e.message); }
}
console.log(`\noverlay core: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
