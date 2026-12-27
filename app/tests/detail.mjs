// Detailed logging in the real app: main process, recorder thread, preload and the page's part of the
// patched tree, built here with esbuild and run by Electron under xvfb, against a stand-in for
// discord.com that is full of names, ids and addresses and holds a real call with itself.
// Nothing leaves the machine. Usage: node detail.mjs <patched vesktop source dir>
// FC_KEEP=<dir> keeps the recordings there. FC_SECONDS=<n> records for longer (default 16).
import path from "node:path";
import fs from "node:fs";
import https from "node:https";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loader, tmpdir } from "./lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const electronBin = process.env.FRAME_CORD_ELECTRON || path.join(src, "node_modules/electron/dist/electron");
for (const [what, ok] of [["electron binary", fs.existsSync(electronBin)],
    ["xvfb-run", spawnSync("which", ["xvfb-run"]).status === 0], ["openssl", spawnSync("which", ["openssl"]).status === 0]]) {
    if (!ok) { console.log(`SKIP detail: no ${what}`); process.exit(process.env.CI ? 1 : 0); }
}
const SECONDS = Number(process.env.FC_SECONDS) || 16;
const esbuild = loader(src)("esbuild");
const work = tmpdir();
const appDir = path.join(work, "app");

// 1. the app, like scripts/build/build.mts makes it, without the native modules
const stub = (name, text) => (fs.writeFileSync(path.join(work, name), text), path.join(work, name));
const alias = {
    main: path.join(src, "src/main"), shared: path.join(src, "src/shared"), renderer: path.join(src, "src/renderer"),
    "uiohook-napi": stub("uiohook.js", "exports.uIOhook = { on() {}, off() {}, start() {}, stop() {} }; exports.UiohookKey = {};"),
    "discord-rpc": stub("rpc.js", "exports.CloseCode = {}; exports.createRpcServer = async () => null; exports.startGameDetection = () => null;")
};
const common = { bundle: true, format: "cjs", target: "esnext", logLevel: "error", external: ["electron"], loader: { ".node": "file" }, define: { IS_DEV: "false" }, alias };
const page = path.join(work, "page.ts");
fs.writeFileSync(page, `import { installStreamStats } from "renderer/frame/streamStats"; installStreamStats(); import "renderer/frame/detail"; window.fcReady?.();`);
for (const [entry, out, more] of [["src/main/index.ts", "main.js"], ["src/main/frameDetailWorker.ts", "frameDetailWorker.js"], ["src/preload/index.ts", "preload.js"],
    ["src/preload/splash.ts", "splashPreload.js"], [page, "renderer.js", { platform: "browser", format: "iife" }]]) {
    await esbuild.build({ ...common, platform: "node", ...more, entryPoints: [path.resolve(src, entry)], outfile: path.join(appDir, "dist/js", out) });
}
fs.writeFileSync(path.join(appDir, "dist/js/renderer.css"), "");
fs.cpSync(path.join(src, "static"), path.join(appDir, "static"), { recursive: true });
fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "frame-cord", version: "9.9.9", main: "dist/js/main.js" }));

// 2. the stand-in: everything that must never be written down has a mark in it
const IDS = ["112233445566778899", "998877665544332211", "123123123123123123"];
const EMBEDDED = ["445566778899001122", "discordsays", "zebra-private-site"]; // Discord's activities run in frames with their id in the address
const SECRET = ["Zebrafriend", "Quokkaserver", "llamachannel", "hello walrus", "zebra@friend.example", "203.0.113.77", "ottertoken"];
const cert = path.join(work, "cert.pem"), key = path.join(work, "key.pem");
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=discord.com", "-keyout", key, "-out", cert]);
if (made.status !== 0) { console.log("FAIL detail: openssl " + made.stderr); process.exit(1); }
const HTML = `<!doctype html><title>${SECRET[2]} | ${SECRET[1]}</title><body style="background:#1a1a1e;color:#eee">
<div id="app-mount"><nav>${SECRET[1]}</nav><p>${SECRET[0]}: ${SECRET[3]}</p><canvas id=c width=640 height=360></canvas></div>
<iframe src="https://${EMBEDDED[0]}.${EMBEDDED[1]}.com/frame"></iframe><iframe src="https://${EMBEDDED[2]}.example/frame"></iframe><script src="/assets/web.0123456789abcdef.js"></script>`;
const SCRIPT = `
history.pushState(0, "", "/channels/${IDS[0]}/${IDS[1]}?token=${SECRET[6]}");
const messages = []; function keepMessages() { for (let i = 0; i < 60000; i++) messages.push({ i, author: "${SECRET[0]}", text: "${SECRET[3]} " + i }); }
// Discord nests its calls deeper than Electron can pass on an answer about them
(function nested(n) { n ? nested(n - 1) : keepMessages(); })(300); localStorage.setItem("${SECRET[0]}", "${SECRET[6]}");
// a function named after a person, as code made from data has it
const byUser = { ["${SECRET[0]} ${IDS[2]}"]: () => { let x = 0; for (let i = 0; i < 3e6; i++) x += Math.sqrt(i); return x; } };
setInterval(function countUnread() { byUser["${SECRET[0]} ${IDS[2]}"](); }, 60);
setInterval(function hangForAMoment() { const end = performance.now() + 120; while (performance.now() < end); document.title = "(" + messages.length + ") ${SECRET[0]}"; }, 900);
const ctx = document.getElementById("c").getContext("2d");
(function drawAvatars() { ctx.fillStyle = "hsl(" + performance.now() / 9 % 360 + ",60%,50%)"; ctx.fillRect(Math.random() * 600, 0, 60, 360); requestAnimationFrame(drawAvatars); })();
console.log("${SECRET[3]} from the page at https://discord.com/channels/${IDS[0]}/${IDS[1]}");
console.log("[FrameCord] made up: /home/${SECRET[0]}/x, ${SECRET[4]}, ${SECRET[5]}, user ${IDS[0]}, https://discord.com/channels/${IDS[0]}");
async function call() {
    const a = new RTCPeerConnection(), b = new RTCPeerConnection();
    a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate); b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate);
    const audio = new AudioContext(), tone = audio.createOscillator(), out = audio.createMediaStreamDestination(); tone.connect(out); tone.start();
    a.addTrack(document.getElementById("c").captureStream(30).getVideoTracks()[0]); a.addTrack(out.stream.getAudioTracks()[0]);
    await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription);
    channel = "${IDS[1]}"; changed.forEach(f => f());
}
let channel = null; const changed = [];
const store = o => ({ addChangeListener: f => changed.push(f), removeChangeListener() {}, ...o });
const stores = { MediaEngineStore: store({ isSelfMute: () => false, isSelfDeaf: () => false, getNoiseCancellation: () => true, getMode: () => "VOICE_ACTIVITY" }), SelectedChannelStore: store({ getVoiceChannelId: () => channel, getChannelId: () => "${IDS[1]}" }) };
Object.assign(window.Vencord, { Webpack: { Common: stores, findStore: n => stores[n], findByProps: () => undefined }, Plugins: { plugins: { a: { name: "NoTrack", started: true }, b: { name: "SilentTyping", started: false } } } });
setTimeout(call, 5000);
const set = on => VesktopNative.settings.set({ ...VesktopNative.settings.get(), frameDetailedLog: on }, "frameDetailedLog");
setTimeout(() => set(false), ${SECONDS * 1000}); setTimeout(() => { set(true); set(false); set(true); }, ${SECONDS * 1000 + 1500});`;
const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
    const js = req.url.startsWith("/assets/");
    if (req.url === "/frame") return res.writeHead(200, { "content-type": "text/html" }), res.end(`<script>localStorage.setItem("a", "${SECRET[0]}"); sessionStorage.setItem("a", "b");</script>`);
    res.writeHead(200, { "content-type": js ? "text/javascript" : "text/html" });
    res.end(js ? SCRIPT : HTML);
});
await new Promise(r => server.listen(0, "127.0.0.1", r));

// 3. one run, ended with SIGTERM as the launcher does it
const home = path.join(work, "home", SECRET[0].toLowerCase()), data = path.join(home, ".config/frame-cord"), vencord = path.join(data, "sessionData/vencordFiles");
fs.mkdirSync(vencord, { recursive: true });
fs.mkdirSync(path.join(home, "run"), { mode: 0o700 });
for (const [f, t] of [["vencordDesktopMain.js", ""], ["vencordDesktopPreload.js", ""], ["vencordDesktopRenderer.js", "window.Vencord = {};"], ["vencordDesktopRenderer.css", ""]])
    fs.writeFileSync(path.join(vencord, f), t);
fs.writeFileSync(path.join(data, "state.json"), JSON.stringify({ firstLaunch: false }));
fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ frameDetailedLog: true }));
const folder = path.join(home, ".local/share/frame-cord/detailed");
const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1600x1000x24", electronBin, "--no-sandbox", "--disable-gpu", "--no-proxy-server", "--ignore-certificate-errors",
    "--autoplay-policy=no-user-gesture-required", "--disable-features=WebRtcHideLocalIpsWithMdns", `--host-resolver-rules=${["discord.com", `*.${EMBEDDED[1]}.com`, `${EMBEDDED[2]}.example`].map(h => `MAP ${h} 127.0.0.1:${server.address().port}`)}, MAP * ~NOTFOUND`, appDir],
    { env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: path.join(home, "run"), XDG_CURRENT_DESKTOP: "gamescope", ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
        FRAME_CORD_DETAIL_MS: "150", ...(process.env.FC_ENV ? JSON.parse(process.env.FC_ENV) : {}) }, stdio: ["ignore", "pipe", "pipe"], detached: true });
let out = "";
for (const s of [child.stdout, child.stderr]) s.on("data", d => { out += d; if (process.env.DETAIL_VERBOSE) process.stdout.write(d); });
const mainPid = () => {
    for (const p of fs.readdirSync("/proc").filter(p => /^\d+$/.test(p))) {
        let c = ""; try { c = fs.readFileSync(`/proc/${p}/cmdline`, "utf8"); } catch {}
        if (c.startsWith(electronBin) && !c.includes("--type=") && c.includes(appDir)) return Number(p);
    }
};
await new Promise(r => setTimeout(r, SECONDS * 1000 + 5500));
const pid = mainPid();
const askedAt = Date.now();
if (pid) process.kill(pid, "SIGTERM");
let endedAfter = null;
await Promise.race([new Promise(r => child.on("close", () => { endedAfter = Date.now() - askedAt; r(); })), new Promise(r => setTimeout(r, 8000))]);
try { process.kill(-child.pid, "SIGKILL"); } catch {}

let failed = 0, total = 0;
const check = (name, ok, detail) => {
    total++;
    if (ok) return console.log("PASS  detail: " + name);
    failed++;
    console.log(`FAIL  detail: ${name}\n      ${String(detail ?? "").slice(0, 1500)}`);
};
const runs = fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
check("a folder for each time it was on, also twice in one second", runs.length === 3, JSON.stringify(runs) + out.slice(-1500));
if (process.env.FC_KEEP) fs.cpSync(folder, process.env.FC_KEEP, { recursive: true });
const read = run => fs.readFileSync(path.join(folder, run, "log.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
const log = runs[0] ? read(runs[0]) : [];
// The two that began within one moment write in threads of their own, so either can be the first to take its folder
const again = runs.slice(1).map(read).find(r => r.at(-1)?.why === "quit") ?? [];
const of = k => log.filter(l => l.k === k);
const last = k => of(k).at(-1) ?? {};
const events = of("event").map(e => e.what);
const start = log[0] ?? {};
check("it begins with what runs where, with which settings", start.k === "start" && start.version === "9.9.9" && start.cores > 0 && !!start.chrome && start.settings?.showGames !== undefined, JSON.stringify(start));
check("every line has its time, in order", log.every((l, i) => typeof l.t === "number" && (!i || l.t >= log[i - 1].t - 1.5)), "");
const programs = Object.keys(last("cpu").p ?? {});
check("CPU of every process", ["main", "page", "network"].every(p => programs.includes(p)), JSON.stringify(last("cpu")));
check("the page's work shows up as its CPU", of("cpu").some(l => l.p?.page > 5), JSON.stringify(of("cpu").slice(-3)));
check("threads by name, the recorder among them", Object.values(last("threads").p ?? {}).length > 1 && of("threads").some(l => l.p?.main?.some(t => t[0] === "fc-detail")), JSON.stringify(last("threads")));
check("memory, simple and shared out", last("mem").p?.page?.anon > 5 && last("pss").p?.page?.pss > 5 && last("pss").p?.main?.own > 5, JSON.stringify([last("mem"), last("pss")]));
check("the whole machine and who else is busy", last("sys").cores?.length > 0 && last("sys").mem?.total > 100 && Array.isArray(last("others").top), JSON.stringify([last("sys"), last("others")]));
check("the page's own counters", of("counters").some(c => c.script > 1 && c.heap > 1 && c.nodes > 1), JSON.stringify(of("counters").slice(-2)));
check("slow moments with the script that caused them", of("page").some(p => p.slowFrames > 0 && p.by?.some(b => /web\.0123456789abcdef\.js/.test(b[0]))), JSON.stringify(of("page").slice(-2)));
check("what is open, by kind only", of("page").some(p => p.view === "server channel" && p.visible === true), JSON.stringify(last("page")));
check("the call: when it began", of("event").some(e => e.what === "call" && e.inCall === true), events.join());
const rtc = of("rtc").flatMap(r => r.streams), video = rtc.filter(s => s.way === "out" && s.kind === "video").at(-1), voices = rtc.filter(s => s.kind === "voices").at(-1);
check("the call: what goes out", video?.kbps > 10 && video.fps > 1 && video.msPerPicture > 0 && /^\d+x\d+$/.test(video.size), JSON.stringify(rtc.slice(-4)));
check("the call: what comes in", voices?.streams === 1 && voices.kbps > 1 && rtc.some(s => s.way === "in" && s.kind === "video" && s.fps > 1), JSON.stringify(rtc.slice(-4)));
check("Discord's voice filters and the plugins that run", of("voice")[0]?.krisp === true && JSON.stringify(of("event").find(e => e.what === "plugins")?.names) === '["NoTrack"]', JSON.stringify([of("voice"), of("event").filter(e => e.what === "plugins")]));
check("our own log lines, from the app and from the page", of("say").some(s => /^gpu /.test(s.text)) && of("say").some(s => s.text.startsWith("made up:")), JSON.stringify(of("say")));
check("the page's life", ["page starts", "page has loaded"].every(e => events.includes(e)) && events.some(e => e.startsWith("window ")), events.join());
const looks = of("look");
check("closer looks, before the call and during it", looks.some(l => l.situation === "quiet") && looks.some(l => l.situation === "call+stream" || l.situation === "call"), JSON.stringify(looks) + JSON.stringify(of("error")));
const file = (what, who) => { const l = looks.filter(x => x.what === what && x.of === who).at(-1); return l && JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(folder, runs[0], l.file)))); };
const flat = b => (b ? [b, ...(b.c ?? []).flatMap(flat)] : []);
const cpuPage = file("cpu", "page"), cpuMain = file("cpu", "main"), heap = file("heap", "page"), memory = file("memory", "all");
check("a look at the CPU names the functions", flat(cpuPage?.tree).some(b => b.n.startsWith("hangForAMoment · web.")) && cpuPage.busy > 20 && cpuMain?.idle > 100, JSON.stringify(cpuPage)?.slice(0, 900));
check("a look at the memory names who holds it", flat(heap?.tree).some(b => b.n.startsWith("keepMessages · web.") && b.v > 500), JSON.stringify(heap)?.slice(0, 900));
check("Chromium's own memory list, with the process each part belongs to", memory?.processes?.some(p => p.name === "page") && memory.events.some(e => e.args?.dumps?.allocators?.malloc?.attrs?.size && memory.processes.some(p => p.inner === e.pid || p.pid === e.pid)), JSON.stringify(memory)?.slice(0, 900));
check("switched off: the last line says so", log.at(-1)?.k === "stop" && log.at(-1).why === "switched off", JSON.stringify(log.slice(-2)));
check("every closer look comes to its end, without a fault", events.filter(e => e === "look ends").length === events.filter(e => e === "look begins").length && !of("error").length, JSON.stringify([of("error"), of("event").filter(e => e.what.startsWith("look"))]).slice(0, 900));
check("on again while the app runs: records, and ends with the app", again.some(l => l.k === "counters" && l.heap > 1) && again.at(-1)?.k === "stop" && again.at(-1).why === "quit", JSON.stringify(again.slice(-2)));
check("one recording per folder", runs.every(r => read(r).filter(l => l.k === "start").length === 1), JSON.stringify(runs));
check("the app still ends at once", endedAfter !== null && endedAfter < 3000, `${endedAfter} ms`);
check("no errors in the log", !of("error").length && !again.some(l => l.k === "error"), JSON.stringify(of("error")));

// everything that was written, looks included
const written = runs.flatMap(r => fs.readdirSync(path.join(folder, r)).map(f => {
    const b = fs.readFileSync(path.join(folder, r, f));
    return [f, (f.endsWith(".gz") ? zlib.gunzipSync(b) : b).toString()];
}));
const found = written.flatMap(([f, text]) => [...IDS, ...SECRET, ...EMBEDDED, ...EMBEDDED.map(e => e.replaceAll("-", "_")), "discord.com/channels"].filter(s => s && text.toLowerCase().includes(s.toLowerCase())).map(s => {
    const i = text.toLowerCase().indexOf(s.toLowerCase());
    return `${f}: ...${text.slice(Math.max(0, i - 80), i + 60)}...`;
}));
check("no message, name, id or address anywhere", written.length > 5 && !found.length, found.join("\n      "));
const modes = [folder, ...runs.map(r => path.join(folder, r))].map(d => fs.statSync(d).mode & 0o777).concat(runs.flatMap(r => fs.readdirSync(path.join(folder, r)).map(f => fs.statSync(path.join(folder, r, f)).mode & 0o777)));
check("only the headset's own user can read it", modes.every(m => (m & 0o077) === 0), modes.map(m => m.toString(8)).join());

// the reader (tools/detail-log.py) understands it
const python = (...args) => spawnSync("python3", ["-I", path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tools/detail-log.py"), ...args], { encoding: "utf8" });
const tables = python("tables", path.join(folder, runs[0]));
check("the reader makes tables of it", /\| Renderer \| [\d.]+ \| [\d.]+ \|/.test(tables.stdout) && /\| \| quiet \| call\+stream \|/.test(tables.stdout) && /my voice, kbit\/s \|  \| [\d.]+ \|/.test(tables.stdout), tables.stdout.slice(0, 1200) + tables.stderr);
// as 0.28.0 wrote it: the look only ended with the app, and a stream that nobody watches was no stream
const old = path.join(work, "old"), end = log.at(-1)?.t ?? 0, atLook = of("event").find(e => e.what === "look begins")?.t ?? 0;
fs.mkdirSync(old);
fs.writeFileSync(path.join(old, "log.jsonl"), log.filter(l => !(l.what === "look begins" && l.t > atLook) && l.what !== "look ends" && !(l.k === "look" && l.t > atLook + 5))
    .map(l => l.k === "rtc" ? { ...l, sending: false } : l).concat({ t: end, k: "event", what: "look ends", ms: 61_000 }).map(l => JSON.stringify(l)).join("\n"));
const mended = python("tables", old);
check("the reader keeps what came after a look that never ended", /\| \| quiet \| call\+stream \|/.test(mended.stdout) && /my voice, kbit\/s \|  \| [\d.]+ \|/.test(mended.stdout), mended.stdout.slice(0, 900) + mended.stderr);
const graphs = python("flames", path.join(folder, runs[0]), "-o", path.join(work, "flames.html"));
const html = fs.existsSync(path.join(work, "flames.html")) ? fs.readFileSync(path.join(work, "flames.html"), "utf8") : "";
check("the reader makes flame graphs of it", html.includes('"scene":"quiet"') && html.includes('"scene":"call and stream"') && html.includes("keepMessages"), graphs.stderr + html.length);
console.log(`\ndetail: ${total - failed}/${total} passed (${log.length} lines, ${Math.round(written.reduce((n, [, t]) => n + t.length, 0) / 1024)} KB)`);
if (failed && !process.env.DETAIL_VERBOSE) console.log(out.split("\n").filter(l => /FrameCord|Error/.test(l)).slice(-15).join("\n"));
fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
