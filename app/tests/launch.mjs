// The launch screen in the real app: main process, preloads and static files of the patched tree,
// built here with esbuild and run by Electron under xvfb, against a stand-in for discord.com.
// Nothing leaves the machine. Usage: node launch.mjs <patched vesktop source dir>
// FC_SHOTS=<dir> also saves pictures of the launch screen.
import path from "node:path";
import fs from "node:fs";
import https from "node:https";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loader, tmpdir } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const electronBin = process.env.FRAME_CORD_ELECTRON || path.join(src, "node_modules/electron/dist/electron");
for (const [what, ok] of [["electron binary", fs.existsSync(electronBin)],
    ["xvfb-run", spawnSync("which", ["xvfb-run"]).status === 0], ["openssl", spawnSync("which", ["openssl"]).status === 0]]) {
    if (!ok) { console.log(`SKIP launch: no ${what}`); process.exit(process.env.CI ? 1 : 0); }
}
const esbuild = loader(src)("esbuild");
const work = tmpdir();
const appDir = path.join(work, "app");

// 1. the app, built like scripts/build/build.mts does, without the native modules
// native add-ons and the workspace package that needs one: nothing here uses them
const uiohookStub = path.join(work, "uiohook.js");
fs.writeFileSync(uiohookStub, "exports.uIOhook = { on() {}, off() {}, start() {}, stop() {} }; exports.UiohookKey = {};");
const rpcStub = path.join(work, "discord-rpc.js");
fs.writeFileSync(rpcStub, "exports.CloseCode = {}; exports.createRpcServer = async () => null; exports.startGameDetection = () => null;");
const common = {
    bundle: true, platform: "node", format: "cjs", target: "esnext", logLevel: "silent",
    external: ["electron"], loader: { ".node": "file" }, define: { IS_DEV: "false" },
    alias: { main: path.join(src, "src/main"), shared: path.join(src, "src/shared"), "uiohook-napi": uiohookStub, "discord-rpc": rpcStub }
};
for (const [entry, out] of [["src/main/index.ts", "main.js"], ["src/preload/index.ts", "preload.js"],
    ["src/preload/splash.ts", "splashPreload.js"]]) {
    await esbuild.build({ ...common, entryPoints: [path.join(src, entry)], outfile: path.join(appDir, "dist/js", out) });
}
fs.writeFileSync(path.join(appDir, "dist/js/renderer.js"), "");
fs.writeFileSync(path.join(appDir, "dist/js/renderer.css"), "");
fs.cpSync(path.join(src, "static"), path.join(appDir, "static"), { recursive: true });
fs.copyFileSync(path.join(here, "launch/harness.cjs"), path.join(appDir, "harness.cjs"));
fs.writeFileSync(path.join(appDir, "package.json"),
    JSON.stringify({ name: "frame-cord", version: "1.7.3-frame.26", main: "harness.cjs" }));

// 2. a stand-in for discord.com
const cert = path.join(work, "cert.pem"), key = path.join(work, "key.pem");
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=discord.com",
    "-keyout", key, "-out", cert]);
if (made.status !== 0) { console.log("FAIL launch: openssl " + made.stderr); process.exit(1); }
const PAGE = `<!doctype html><title>Discord</title><body style="margin:0;background:#1a1a1e;color:#eee">
<div id="app-mount"><div>Discord loading</div></div>
<script>setTimeout(() => { document.getElementById("app-mount").innerHTML = "<nav>Servers</nav>"; }, 2500);</script>`;
let reachable = false;
const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
    if (!reachable) return req.socket.destroy();
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

async function run(scenario, onState) {
    const home = path.join(work, "home-" + scenario);
    const data = path.join(home, ".config/frame-cord");
    const vencord = path.join(data, "sessionData/vencordFiles");
    fs.mkdirSync(vencord, { recursive: true });
    fs.mkdirSync(path.join(home, "run"), { mode: 0o700 });
    fs.writeFileSync(path.join(vencord, "vencordDesktopMain.js"), "");
    fs.writeFileSync(path.join(vencord, "vencordDesktopPreload.js"), "");
    fs.writeFileSync(path.join(vencord, "vencordDesktopRenderer.js"), "window.Vencord = {};");
    fs.writeFileSync(path.join(vencord, "vencordDesktopRenderer.css"), "");
    fs.writeFileSync(path.join(data, "state.json"), JSON.stringify(scenario === "first" ? {} : { firstLaunch: false }));
    // a Vencord that throws is a start that cannot succeed
    if (scenario === "failed") fs.writeFileSync(path.join(vencord, "vencordDesktopMain.js"), "throw new Error('broken on purpose');");

    const env = { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: path.join(home, "run"),
        XDG_CURRENT_DESKTOP: "gamescope", ELECTRON_DISABLE_SECURITY_WARNINGS: "1", FC_SCENARIO: scenario };
    if (process.env.FC_SHOTS && scenario === "start") env.FC_SHOTS = path.resolve(process.env.FC_SHOTS);
    const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 2600x1500x24", electronBin, "--no-sandbox", "--disable-gpu",
        "--no-proxy-server", "--ignore-certificate-errors", `--host-resolver-rules=MAP discord.com 127.0.0.1:${port}, MAP * ~NOTFOUND`,
        ...(env.FC_SHOTS ? ["--force-device-scale-factor=2"] : []), appDir], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const states = [];
    let out = "", rest = "", quit = false;
    child.stdout.on("data", d => {
        rest += d;
        const lines = rest.split("\n");
        rest = lines.pop();
        for (const l of lines) {
            out += l + "\n";
            if (process.env.LAUNCH_VERBOSE) console.log(l);
            if (!l.startsWith("EVENT ")) continue;
            const s = JSON.parse(l.slice(6));
            if (s.quit) quit = true;
            else if (!s.error) { states.push(s); onState(s, states, () => process.kill(-child.pid, "SIGKILL")); }
        }
    });
    child.stderr.on("data", d => { out += d; });
    let timedOut = false;
    const limit = setTimeout(() => { timedOut = true; process.kill(-child.pid, "SIGKILL"); }, 30_000);
    await new Promise(r => child.on("close", r));
    clearTimeout(limit);
    return { states, quit, timedOut, out };
}

let failed = 0, total = 0;
const check = (name, ok, detail) => {
    total++;
    if (ok) return console.log("PASS  launch: " + name);
    failed++;
    console.log(`FAIL  launch: ${name}\n      ${detail ?? ""}`);
};

// start: Discord out of reach at first, then there, with its own loading time
let shownAt = null;
const start = await run("start", (s, all, stop) => {
    if (s.splash?.body.includes("problem")) setTimeout(() => { reachable = true; }, 500);
    if (s.main?.visible && !s.splash) shownAt ??= all.length;
    if (shownAt !== null && all.length > shownAt + 3) stop();
});
const s = start.states;
const first = s.find(x => x.splash?.ready && x.splash.fonts);
const problem = s.find(x => x.splash?.body.includes("problem"));
const loading = s.filter(x => x.main && x.main.url.startsWith("https://discord.com") && x.main.nav === false && reachable);
check("starts with Frame Cord's own screen", first?.splash.title === "Frame Cord" && first.splash.icon > 0 &&
    first.splash.bg === "rgb(22, 24, 30)", JSON.stringify(first ?? s.slice(-2)));
check("the launch screen has the size of the window and the embedded font", first?.splash.inner[0] === 1280 &&
    first.splash.inner[1] === 720 && first.splash.fonts >= 1, JSON.stringify(first?.splash));
check("says so in plain words when Discord cannot be reached",
    problem?.splash.text === "Can't reach Discord. Check your Wi-Fi. Trying again…", JSON.stringify(problem?.splash));
check("stays while Discord's page is still empty, the window behind it hidden",
    loading.length > 5 && loading.every(x => x.splash && !x.main.visible), JSON.stringify(loading.slice(-3)));
const after = shownAt === null ? null : s[shownAt - 1];
check("makes way once Discord is there", !!after && after.main.nav && !after.splash, JSON.stringify(s.slice(-3)) + start.out.slice(-800));
check("no white window at any time", s.every(x => !x.main || x.main.bg.toLowerCase() === "#16181e"),
    JSON.stringify(s.find(x => x.main && x.main.bg.toLowerCase() !== "#16181e")));

reachable = false;
const quit = await run("quit", () => {});
check("Quit on the launch screen quits the app", quit.quit && !quit.timedOut, quit.out.slice(-800));

const failedStart = await run("failed", (s, all, stop) => {
    if (s.dialog && s.splash?.ready && s.splash.body.includes("stopped")) stop();
});
const gaveUp = failedStart.states.at(-1);
check("a start that failed says what to do, with a button the dialog really has",
    gaveUp?.splash?.text === "Frame Cord could not start. Choose Repair, or quit and try again." && !!gaveUp.dialog?.includes("Repair"),
    JSON.stringify(gaveUp) + failedStart.out.slice(-800));

const dark = w => w.bg.toLowerCase() === "#16181e";
const own = async (scenario, view) => {
    reachable = true;
    const result = await run(scenario, (s, all, stop) => {
        if (s.windows.some(w => w.url.includes(view))) stop();
    });
    const window = result.states.at(-1)?.windows.find(w => w.url.includes(view));
    check(`the ${view} window is never white`, !!window && dark(window), JSON.stringify(window) + result.out.slice(-800));
};
await own("first", "first-launch.html");
await own("about", "about.html");

server.close();
console.log(`\nlaunch: ${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
