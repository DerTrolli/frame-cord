// (xvfb screen 1920x1080 by default: a screen of exactly 1280x800 makes Chromium paint 1279x799; E2E_SCREEN=1280x800x24 tries that.)
// End to end: the real frameOverlay.ts in Electron (offscreen window, then the normal flat window; xvfb) + the real fc-overlay
// helper + the mock libopenvr (scripted by an events file). Usage: node e2e.mjs <patched vesktop dir> <helper bin dir>
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loader } from "../lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const binDir = path.resolve(process.argv[3] ?? "");
const electronBin = process.env.FRAME_CORD_ELECTRON || path.join(src, "node_modules/electron/dist/electron");
if (!fs.existsSync(electronBin)) { console.log("SKIP overlay e2e: no electron binary at " + electronBin); process.exit(process.env.CI ? 1 : 0); }
if (spawnSync("which", ["xvfb-run"]).status !== 0) { console.log("SKIP overlay e2e: xvfb-run not installed"); process.exit(process.env.CI ? 1 : 0); }
if (!fs.existsSync(path.join(binDir, "fc-overlay"))) { console.log("FAIL overlay e2e: no fc-overlay in " + binDir); process.exit(1); }

const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-e2e-"));
const esbuild = loader(src)("esbuild");
await esbuild.build({
    stdin: { contents: `export * from "./src/main/frameOverlay"; export * from "./src/main/frameOverlayCore"; export * from "./src/main/frameOverlayGuard"; export { IpcEvents } from "./src/shared/IpcEvents";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: path.join(work, "overlay.cjs"), external: ["electron"], logLevel: "silent"
});
// the real preload part (frameOverlayNative) exposed as VesktopNative.frameOverlay, and the real renderer scripts, injected into the test page
await esbuild.build({
    stdin: { contents: `import { contextBridge } from "electron/renderer"; import { frameOverlayNative } from "./src/preload/frameOverlay"; contextBridge.exposeInMainWorld("VesktopNative", { frameOverlay: frameOverlayNative });`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: path.join(work, "preload.cjs"), external: ["electron", "electron/renderer"], logLevel: "silent"
});
await esbuild.build({
    stdin: { contents: `import "./src/renderer/frame/overlayKeyboard"; import "./src/renderer/frame/overlayScreenKeyboard"; import "./src/renderer/frame/overlayCallBar"; import { holdTiles } from "./src/renderer/frame/stillTile"; Object.assign(window, { holdTiles });`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "browser", format: "iife", outfile: path.join(work, "renderer.js"), logLevel: "silent"
});
const fakeLauncher = path.join(work, "fake-launcher.sh");
const marker = path.join(work, "launcher-ran");
fs.writeFileSync(fakeLauncher, `#!/bin/sh\necho "run $$ $PPID" >> "${marker}"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(work, "events"), "");
fs.mkdirSync(path.join(work, "flat"));
const cfg = {
    bundle: path.join(work, "overlay.cjs"), page: path.join(here, "page.html"), helper: path.join(binDir, "fc-overlay"),
    preload: path.join(work, "preload.cjs"), renderer: path.join(work, "renderer.js"), fakeLauncher, marker, ppm: path.join(work, "bar.ppm"),
    socket: path.join(work, "overlay.sock"), shm: path.join(work, "overlay-shm"), mockLog: path.join(work, "mock.log"),
    // the helper writes settings and action files: into this directory, never into the real home
    home: { HOME: work, XDG_CONFIG_HOME: "", XDG_RUNTIME_DIR: work, FC_VRSERVER_PORT: "1" }, events: path.join(work, "events"),
    flat: path.join(work, "flat"), flatTest: path.join(here, "flat.cjs")
};
const env = { ...process.env, OVERLAY_E2E: JSON.stringify(cfg), ELECTRON_DISABLE_SECURITY_WARNINGS: "1" };
delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 " + (process.env.E2E_SCREEN || "1920x1080x24"), electronBin, "--no-sandbox", path.join(here, "main.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", d => { out += d; if (process.env.E2E_VERBOSE) process.stdout.write(d); });
child.stderr.on("data", d => { if (process.env.E2E_VERBOSE) process.stderr.write(d); });
const code = await new Promise(r => child.on("close", r));
const line = out.split("\n").find(l => l.startsWith("RESULTS:"));
const cleanup = () => fs.rmSync(work, { recursive: true, force: true });
if (!line) { console.log("FAIL overlay e2e: electron produced no results (exit " + code + ")\n" + out.slice(-1500)); process.exit(1); }
const res = JSON.parse(line.slice(8));
if (res.fatal) { console.log("FAIL overlay e2e: " + res.fatal); process.exit(1); }
let failed = 0;
for (const r of res) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  overlay e2e: ${r.name}`);
    if (!r.ok) { failed++; console.log("      " + r.err.split("\n").join("\n      ")); }
}
console.log(`\noverlay e2e: ${res.length - failed}/${res.length} passed`);
if (!failed) cleanup();
process.exit(failed ? 1 : 0);
