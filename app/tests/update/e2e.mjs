// End to end: the update button in real Electron under xvfb (main.cjs), with a fake installer and launcher in a
// throwaway HOME. Usage: node e2e.mjs <patched vesktop source dir>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loader } from "../lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const electronBin = process.env.FRAME_CORD_ELECTRON || path.join(src, "node_modules/electron/dist/electron");
if (!fs.existsSync(electronBin)) { console.log("SKIP update e2e: no electron binary at " + electronBin); process.exit(process.env.CI ? 1 : 0); }
if (spawnSync("which", ["xvfb-run"]).status !== 0) { console.log("SKIP update e2e: xvfb-run not installed"); process.exit(process.env.CI ? 1 : 0); }

const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-update-e2e-"));
const esbuild = loader(src)("esbuild");
const bundle = o => esbuild.build({ bundle: true, logLevel: "silent", ...o });
await bundle({
    stdin: { contents: `export * from "./src/main/frameUpdate"; export * from "./src/shared/utils/isDiscordUrl"; export { IpcEvents } from "./src/shared/IpcEvents";`, resolveDir: src, loader: "ts" },
    platform: "node", format: "cjs", outfile: path.join(work, "main-bundle.cjs"), external: ["electron"], tsconfig: path.join(src, "tsconfig.json")
});
// the real preload part, exposed as VesktopNative.frameUpdate
await bundle({
    stdin: { contents: `import { contextBridge } from "electron/renderer"; import { VesktopNative } from "./src/preload/VesktopNative"; contextBridge.exposeInMainWorld("VesktopNative", { frameUpdate: VesktopNative.frameUpdate });`, resolveDir: src, loader: "ts" },
    platform: "node", format: "cjs", outfile: path.join(work, "preload.cjs"), external: ["electron", "electron/renderer"], tsconfig: path.join(src, "tsconfig.json")
});
// the real update.tsx and FrameUpdate.tsx on stand-ins for Vencord
const stub = path.join(here, "vencord-stub.js");
await bundle({
    entryPoints: [path.join(here, "page.js")], platform: "browser", format: "iife", outfile: path.join(work, "bundle.js"),
    jsx: "transform", jsxFactory: "VencordCreateElement", jsxFragment: "VencordFragment",
    alias: {
        renderer: path.join(src, "src/renderer"),
        "@vencord/types/components": stub, "@vencord/types/utils": stub, "@vencord/types/webpack": stub, "@vencord/types/webpack/common": stub
    },
    plugins: [{
        name: "stub-settings",
        // the card takes only the class name helper from the settings page
        setup: b => {
            b.onResolve({ filter: /^\.\/Settings$/ }, () => ({ path: "settings", namespace: "stub" }));
            b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `export const cl = name => "vcd-settings-" + name;` }));
        }
    }]
});
fs.copyFileSync(path.join(here, "page.html"), path.join(work, "page.html"));

const RUNNING = "1.7.3-frame.25";
let failed = 0;
let total = 0;

/** One start of Electron with a fresh HOME that looks like an install. */
async function run(mode, env = {}) {
    const home = fs.mkdtempSync(path.join(work, `home-${mode}-`));
    const base = path.join(home, ".local/share/frame-cord");
    const dir = path.join(base, "app", RUNNING);
    const fake = path.join(home, "fake");
    for (const d of [dir, fake, path.join(home, ".local/bin")]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(dir, "frame-cord"), "");
    fs.symlinkSync(RUNNING, path.join(base, "app/current"));
    const installer = path.join(here, "fake-installer.sh");
    const bundled = path.join(dir, "frame-cord-install.sh");
    const copy = path.join(base, "install.sh");
    fs.copyFileSync(installer, bundled);
    // the copy of an older installer: --version, no --update
    const old = fs.readFileSync(installer, "utf8").replace(/^ {2}--update\)[\s\S]*?;;\n/m, "");
    fs.writeFileSync(copy, mode === "full" ? old : fs.readFileSync(installer, "utf8"));
    // there from the start: on a busy computer the first check can come before the test's first step
    if (mode === "full") fs.writeFileSync(path.join(fake, "available"), "0.26.0");
    const launcher = path.join(home, ".local/bin/frame-cord");
    fs.writeFileSync(launcher, `#!/bin/sh\necho run >>"$FAKE/launches"\n`, { mode: 0o755 });

    // app.getVersion() comes from the package.json of the folder Electron is started with
    const appDir = fs.mkdtempSync(path.join(work, "app-"));
    fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "frame-cord-update-test", version: RUNNING, main: "main.cjs" }));
    fs.copyFileSync(path.join(here, "main.cjs"), path.join(appDir, "main.cjs"));

    const cfg = { mode, work, fake, base, exe: path.join(dir, "frame-cord"), bundled, copy, installer, launcher, bundle: path.join(work, "main-bundle.cjs"), preload: path.join(work, "preload.cjs") };
    const childEnv = { ...process.env, ...env, HOME: home, FAKE: fake, UPDATE_E2E: JSON.stringify(cfg), ELECTRON_DISABLE_SECURITY_WARNINGS: "1" };
    for (const name of ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "XDG_CONFIG_HOME", "FRAME_CORD_LAUNCHER", ...(env.FRAME_CORD_UPDATE ? [] : ["FRAME_CORD_UPDATE"])]) delete childEnv[name];
    const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", electronBin, "--no-sandbox", appDir], { env: childEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    // a main process that hangs (an error dialog) must not hang the test: end its whole group
    const hung = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 150_000);
    let out = "";
    child.stdout.on("data", d => { out += d; if (process.env.E2E_VERBOSE) process.stdout.write(d); });
    child.stderr.on("data", d => { if (process.env.E2E_VERBOSE) process.stderr.write(d); });
    const code = await new Promise(r => child.on("exit", r));
    clearTimeout(hung);
    const line = out.split("\n").find(l => l.startsWith("RESULTS:"));
    let results = line ? JSON.parse(line.slice(8)) : { fatal: `electron produced no results (exit ${code})\n${out.slice(-1500)}` };
    if (results.fatal) results = [{ name: mode, ok: false, err: results.fatal }];
    if (mode === "quit") {
        // the app is gone, the download is still held: let it finish
        const installed = () => { try { return fs.readlinkSync(path.join(base, "app/current")); } catch { return ""; } };
        const stillOld = installed() === RUNNING;
        fs.writeFileSync(path.join(fake, "gate"), "");
        for (let i = 0; i < 100 && !fs.existsSync(path.join(fake, "finished")); i++) await new Promise(r => setTimeout(r, 100));
        const ok = stillOld && fs.existsSync(path.join(fake, "finished")) && installed() === "0.26.0";
        results.push({ name: "an install that has started finishes after the app quit", ok, err: `before: ${stillOld}, now: ${installed()}` });
    }
    for (const r of results) {
        total++;
        console.log(`${r.ok ? "PASS" : "FAIL"}  update e2e: ${r.name}`);
        if (!r.ok) { failed++; console.log("      " + r.err.split("\n").join("\n      ")); }
    }
}

await run("full");
await run("off", { FRAME_CORD_UPDATE: "0" });
await run("elsewhere");
await run("stuck");
await run("quit");
console.log(`\nupdate e2e: ${total - failed}/${total} passed`);
if (!failed) fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
