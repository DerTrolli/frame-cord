// Shared helpers for the Node-side tests (unit.mjs, e2e.mjs).
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";

export function loader(src) {
    const srcReq = createRequire(path.join(src, "package.json"));
    const hereReq = createRequire(import.meta.url);
    return name => {
        for (const r of [srcReq, hereReq]) { try { return r(name); } catch {} }
        throw new Error(`Cannot find module '${name}'`);
    };
}

/** Bundle src/main frame encoder modules for node. Returns the bundle path. */
export async function bundleMain(src, here, outFile) {
    const esbuild = loader(src)("esbuild");
    const stubs = path.join(here, "stubs");
    await esbuild.build({
        stdin: {
            contents: `export * from "main/frameEncoderCore"; export * from "main/frameCameraCore"; export * from "main/frameSenders"; export * from "main/frameLogCore"; export * from "main/framePowerCore"; export * from "main/frameUsageCore"; export * from "main/frameLauncherCore"; export * from "main/frameTitle"; export * from "main/frameSignalsCore"; export * from "shared/frameStreams"; export * from "main/frameRevealCore"; export { IpcEvents } from "shared/IpcEvents"; export { handlers, syncHandlers } from "${path.join(stubs, "ipcWrappers.ts")}"; export { appEvents, ownPids, paths } from "electron"; import * as enc from "main/frameEncoder"; export { enc }; export { registerFrameCamera } from "main/frameCamera"; export { registerFrameInfo } from "main/frame"; export { registerFrameBackup } from "main/frameBackup";`,
            resolveDir: src, loader: "ts"
        },
        bundle: true, platform: "node", format: "cjs", outfile: outFile, logLevel: "silent",
        alias: {
            main: path.join(src, "src/main"),
            shared: path.join(src, "src/shared"),
            electron: path.join(stubs, "electron-main.ts")
        },
        plugins: [{
            name: "stub-ipc",
            setup(b) { b.onResolve({ filter: /utils\/ipcWrappers$/ }, () => ({ path: path.join(stubs, "ipcWrappers.ts") })); }
        }]
    });
    return outFile;
}

/** Run ffmpeg with args, collect stdout. */
export function runFfmpeg(args, ffmpeg = "ffmpeg") {
    return new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
        const out = []; let err = "";
        p.stdout.on("data", d => out.push(d));
        p.stderr.on("data", d => (err += d));
        p.on("close", code => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exit ${code}: ${err.slice(-500)}`)));
    });
}

export const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fc-test-"));
