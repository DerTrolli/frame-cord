// End-to-end test of hardware Go Live in Electron's Chromium (H.264 decode) under xvfb.
// Usage: node e2e.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bundleMain, loader, runFfmpeg, tmpdir } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const work = tmpdir();
const electronBin = process.env.FRAME_CORD_ELECTRON || path.join(src, "node_modules/electron/dist/electron");
if (!fs.existsSync(electronBin)) { console.log("SKIP e2e: no electron binary at " + electronBin + " (run node_modules/electron/install.js)"); process.exit(process.env.CI ? 1 : 0); }
if (spawnSync("which", ["xvfb-run"]).status !== 0) { console.log("SKIP e2e: xvfb-run not installed"); process.exit(process.env.CI ? 1 : 0); }
const esbuild = loader(src)("esbuild");

// 1. real libx264 access units at 640x360 through the real encoder args + splitter
const mainBundle = await bundleMain(src, here, path.join(work, "main.cjs"));
process.env.FRAME_CORD_HWENC_CODEC = "libx264";
const core = createRequire(import.meta.url)(mainBundle);
const o = { width: 640, height: 360, fps: 30, bitrate: 1_500_000, scaler: "cpu" };
const env = { FRAME_CORD_HWENC_INPUT: "-f lavfi -i testsrc2=size=1920x1080:rate=72 -t 5", FRAME_CORD_HWENC_EXTRA: "-preset ultrafast -profile:v baseline" };
const bytes = new Uint8Array(await runFfmpeg(core.buildFfmpegArgs("/dev/null", o, env)));
const aus = [];
const sp = new core.AnnexBSplitter(u => aus.push({ k: u.key, b: Buffer.from(u.data).toString("base64") }));
sp.push(bytes); sp.flush();
if (aus.length !== 150 || !aus[0].k) { console.log(`FAIL setup: expected 150 AUs starting with a key, got ${aus.length}`); process.exit(1); }
fs.writeFileSync(path.join(work, "aus.json"), JSON.stringify(aus));
// a second set at another size, for a change of quality during the stream
const small = new Uint8Array(await runFfmpeg(core.buildFfmpegArgs("/dev/null", { ...o, width: 320, height: 180 }, env)));
const aus2 = [];
const sp2 = new core.AnnexBSplitter(u => aus2.push({ k: u.key, b: Buffer.from(u.data).toString("base64") }));
sp2.push(small); sp2.flush();
fs.writeFileSync(path.join(work, "aus2.json"), JSON.stringify(aus2));

// and red, green, blue and skin side by side in the camera's own format (24-bit RGB), for what viewers see of them. On the
// GPU path too when FRAME_CORD_TEST_FFMPEG names an ffmpeg that can use Vulkan here (see unit.mjs)
const gpu = process.env.FRAME_CORD_TEST_FFMPEG;
const bars = ["ff0000", "00ff00", "0000ff", "c89678"].map((c, i) => `color=c=0x${c}:size=480x1080:rate=72,format=rgb24[c${i}]`).join(";") + ";[c0][c1][c2][c3]hstack=inputs=4,format=rgb24";
const colours = new Uint8Array(await runFfmpeg(core.buildFfmpegArgs("/dev/null", { ...o, scaler: gpu ? "vulkan" : "cpu" },
    { ...env, FRAME_CORD_HWENC_INPUT: `-f lavfi -i ${bars} -t 2` }), gpu || "ffmpeg"));
const aus3 = [];
const sp3 = new core.AnnexBSplitter(u => aus3.push({ k: u.key, b: Buffer.from(u.data).toString("base64") }));
sp3.push(colours); sp3.flush();
fs.writeFileSync(path.join(work, "aus3.json"), JSON.stringify(aus3));

// 2. renderer bundle (real hwStream.ts / streamStats.ts), worker, stub, page
await esbuild.build({
    entryPoints: [path.join(here, "e2e/entry.ts")], bundle: true, format: "iife", platform: "browser", target: "chrome120",
    outfile: path.join(work, "bundle.js"), logLevel: "silent",
    alias: {
        frame: path.join(src, "src/renderer/frame"),
        "@vencord/types/utils": path.join(here, "stubs/logger.ts"),
        "renderer/components/ScreenSharePicker": path.join(here, "stubs/picker.ts"),
        "renderer/utils": path.join(here, "stubs/utils.ts")
    }
});
fs.copyFileSync(path.join(src, "src/renderer/workers/vaapiH264.js"), path.join(work, "vaapi.js"));
fs.copyFileSync(path.join(here, "e2e/stub-discord-worker.js"), path.join(work, "stub.js"));
fs.copyFileSync(path.join(here, "e2e/page.js"), path.join(work, "page.js"));
fs.writeFileSync(path.join(work, "index.html"), `<!doctype html><body><script src="bundle.js"></script><script src="page.js"></script></body>`);

// 3. run Electron headless
const childEnv = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "1" };
delete childEnv.NODE_OPTIONS; delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", electronBin, "--no-sandbox", path.join(here, "e2e/main.cjs"), work],
    { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", d => { out += d; if (process.env.E2E_VERBOSE) process.stdout.write(d); });
child.stderr.on("data", d => { if (process.env.E2E_VERBOSE) process.stderr.write(d); });
const code = await new Promise(r => child.on("close", r));
const line = out.split("\n").find(l => l.startsWith("RESULTS:"));
if (!line) { console.log("FAIL e2e: electron produced no results (exit " + code + ")\n" + out.slice(-1500)); process.exit(1); }
const res = JSON.parse(line.slice(8));
if (res.fatal) { console.log("FAIL e2e: " + res.fatal); process.exit(1); }
let failed = 0;
for (const r of res) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  e2e: ${r.name}`);
    if (!r.ok) { failed++; console.log("      " + r.err.split("\n").join("\n      ")); }
}
console.log(`\ne2e: ${res.length - failed}/${res.length} passed`);
process.exit(failed ? 1 : 0);
