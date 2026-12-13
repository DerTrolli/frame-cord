// Usage: node run.mjs <patched vesktop source dir>
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const srcReq = createRequire(path.join(src, "package.json"));
const hereReq = createRequire(import.meta.url);
const load = name => {
    for (const r of [srcReq, hereReq]) { try { return r(name); } catch {} }
    throw new Error(`Cannot find module '${name}' (looked in ${src} and ${here}); run with NODE_PATH or install it`);
};
const esbuild = load("esbuild");
const { chromium } = load("playwright");

const ts = path.join(src, "src/renderer/frame/headsetView.ts");
if (!fs.existsSync(path.join(src, "src/renderer/frame/streamStats.ts"))) { console.error("missing streamStats.ts"); process.exit(2); }
if (!fs.existsSync(ts)) { console.error("missing " + ts); process.exit(2); }

const built = await esbuild.build({
    entryPoints: [path.join(here, "entry.ts")],
    bundle: true, write: false, format: "iife", platform: "browser", target: "chrome120", logLevel: "silent",
    alias: {
        frame: path.join(src, "src/renderer/frame"),
        "@vencord/types/utils": path.join(here, "stubs/logger.ts"),
        "renderer/components/ScreenSharePicker": path.join(here, "stubs/picker.ts"),
        "renderer/utils": path.join(here, "stubs/utils.ts")
    }
});
const bundle = built.outputFiles[0].text;
const html = `<!doctype html><html><body><script>${fs.readFileSync(path.join(here, "page.js"), "utf8")}</script>
<script>${bundle}</script><script>${fs.readFileSync(path.join(here, "cases.js"), "utf8")}</script></body></html>`;

const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-sandbox"]
});
let failed = 0;
try {
    const page = await browser.newPage();
    page.on("pageerror", e => console.log("  [pageerror]", e.message));
    await page.route("http://localhost/", r => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/");
    const results = await page.evaluate(() => window.runAll());
    for (const r of results) {
        console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
        if (!r.ok) { failed++; console.log("      " + r.err.split("\n").slice(0, 3).join("\n      ")); }
    }
    console.log(`\n${results.length - failed}/${results.length} passed`);
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);
