// Detailed logging, the parts without Electron: what may be written down, reading a made-up /proc and
// /sys, folding recordings, when to look closer, what is kept, and the page's figures of a call.
// Usage: node detail-core.mjs <patched vesktop source dir>
import path from "node:path";
import { createRequire } from "node:module";
import { loader, tmpdir } from "./lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const out = path.join(tmpdir(), "detail.cjs");
globalThis.VesktopNative = { frame: { isGamescope: false } };
await loader(src)("esbuild").build({
    stdin: { contents: `export * from "shared/frameDetail"; export * from "main/frameDetailCore"; export * from "renderer/frame/detail"; export { hardwareSenders } from "renderer/frame/streamStats";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "error",
    alias: { main: path.join(src, "src/main"), shared: path.join(src, "src/shared"), renderer: path.join(src, "src/renderer") }
});
const d = createRequire(import.meta.url)(out);

const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

// ---- what may be written down ---------------------------------------------------------------
test("texts lose ids, addresses and the home folder, and keep what is needed", () => {
    const home = "/home/zebra";
    for (const [from, to] of [
        ["user 112233445566778899 joined", "user (id) joined"],
        ["see https://discord.com/channels/112233445566778899/2 now", "see (address) now"],
        ["at f (https://discord.com/assets/web.0123456789abcdef.js:12:3)", "at f (web.0123456789abcdef.js:12:3)"],
        ["/home/zebra/.config/x and /home/other/y", "~/.config/x and ~/y"],
        ["mail zebra@friend.example", "mail (address)"],
        ["203.0.113.77:50000 and 2001:db8:85a3::8a2e:370:7334", "(address):50000 and (address)"],
        ["at 203.0.113.77. Then [2a02:908:12::ab]:50000, 2001:db8:1:2:3:4:5:6: no, aa:bb:cc:dd:ee:ff", "at (address). Then [(address)]:50000, (address) no, (address)"],
        ["discord.gg/zebra and /run/media/zebra/card", "(address) and ~/card"],
        ["header 67640020acb200a00bbf1380b501010140000003004000000f03c60c92 at 29.970029830932617 fps", "header 67640020 acb200a0 0bbf1380 b5010101 40000003 00400000 0f03c60c 92 at 29.970029830932617 fps"],
        ["Electron 45.8.2, Chrome 156.0.8078.159, at 18:03:11:123, 1280x720", "Electron 45.8.2, Chrome 156.0.8078.159, at 18:03:11:123, 1280x720"]
    ]) eq(d.cleanText(from, home), to, from);
    const long = d.cleanText("begin " + "x ".repeat(3000) + "end");
    assert(long.length < 1020 && long.startsWith("begin") && long.endsWith("end"), "a long text keeps its beginning and its end");
    for (const secret of ["112233445566778899", "203.0.113.77", "zebra@friend.example"]) for (let cut = 1; cut < secret.length; cut++) {
        const got = d.cleanText("https://a.example/" + "y".repeat(20_000 - 19 - cut) + " " + secret);
        eq(got, "(address) ", "nothing of an id that is cut in two");
    }
});
test("records keep numbers and lists; keys are cleaned too, everything else is dropped", () => {
    eq(d.clean({ a: 1.5, b: true, c: null, d: undefined, e: () => 1, f: NaN, g: [1, "112233445566778899"], "112233445566778899": 1, h: 112233445566778899 }),
        { a: 1.5, b: true, c: null, f: null, g: [1, "(id)"], "(id)": 1, h: null }, "clean");
});
test("names of scripts and functions: files and plain names only", () => {
    for (const [from, to] of [["https://discord.com/assets/a1b2.js?x=1", "a1b2.js"], ["https://discord.com/channels/@me/1", ""], ["blob:https://discord.com/1-2", "script made by the page"],
        ["node:internal/timers", "Node.js and Electron"], ["file:///VencordDesktopRenderer", "VencordDesktopRenderer"], ["webpack://x/WebpackModule123", "Discord module changed by Vencord"], ["", ""]])
        eq(d.scriptName(from), to, from);
    eq([d.functionName(""), d.functionName("(garbage collector)"), d.functionName("get isReady"), d.functionName("a.b.c"), d.functionName("112233445566778899"), d.functionName("Zoë's list")],
        ["(no name)", "(garbage collector)", "get isReady", "a.b.c", "(name left out)", "(name left out)"], "functions");
});
test("what is open, never which one", () => {
    for (const [from, to] of [["https://discord.com/login?redirect_to=x", "login"], ["https://discord.com/channels/@me", "friends"], ["https://discord.com/channels/@me/112233445566778899", "direct message"],
        ["https://discord.com/channels/112233445566778899/998877665544332211", "server channel"], ["https://discord.com/channels/112233445566778899", "server"], ["https://example.com/zebra", "other page"],
        ["vesktop://static/views/splash.html", "splash.html"], ["about:blank", "none"], ["nonsense", "none"]]) eq(d.viewOf(from), to, from);
});

// ---- a made-up headset ----------------------------------------------------------------------
function machine() {
    const f = {};
    const stat = (pid, name, parent, ticks, pages) => { f[`/proc/${pid}/stat`] = `${pid} (${name}) S ${parent} 1 1 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 100 9999 ${pages} 0`; };
    const cmd = (pid, line) => { f[`/proc/${pid}/cmdline`] = line; };
    stat(100, "frame-cord", 1, 5, 500); cmd(100, "bash\0/home/u/.local/bin/frame-cord\0");
    stat(200, "electron", 100, 1000, 30000); cmd(200, "/opt/frame-cord/frame-cord --no-zygote");
    stat(201, "electron", 200, 200, 9000); cmd(201, "/opt/frame-cord/frame-cord --type=gpu-process --x");
    stat(202, "electron", 200, 400, 90000); cmd(202, "/opt/frame-cord/frame-cord --type=renderer --lang=en");
    stat(203, "electron", 200, 10, 9000); cmd(203, "/opt/frame-cord/frame-cord --type=renderer --lang=en");
    stat(204, "electron", 200, 20, 9000); cmd(204, "/x --type=utility --utility-sub-type=audio.mojom.AudioService --y");
    stat(205, "ffmpeg", 200, 50, 5000); cmd(205, "ffmpeg\0-i\0/dev/video0\0");
    stat(206, "fc-overlay", 200, 5, 2000); cmd(206, "fc-overlay\0");
    stat(300, "steamvr-v4l2cam", 1, 60, 3000);
    stat(400, "A (game) x", 1, 5000, 600000);
    stat(401, "kworker/0:1", 2, 7, 0);
    const threads = (pid, list) => list.forEach(([tid, name, cpu, wait, runs]) => {
        f[`/proc/${pid}/task/${tid}/comm`] = name + "\n";
        f[`/proc/${pid}/task/${tid}/schedstat`] = `${cpu * 1e6} ${wait * 1e6} ${runs}\n`;
    });
    f["/proc/202/status"] = "Name:\telectron\nVmRSS:\t  360000 kB\nRssAnon:\t  204800 kB\nRssFile:\t  102400 kB\nRssShmem:\t  1024 kB\nVmSwap:\t  51200 kB\nThreads:\t42\nNSpid:\t202\t7\n";
    f["/proc/202/smaps_rollup"] = "5500-7ff0 ---p 00000000 00:00 0 [rollup]\nRss: 360000 kB\nPss: 307200 kB\nPss_Anon: 204800 kB\nPss_File: 97280 kB\nPss_Shmem: 5120 kB\nPrivate_Clean: 1024 kB\nPrivate_Dirty: 203776 kB\nSwapPss: 51200 kB\n";
    f["/proc/201/fdinfo/9"] = "pos:\t0\ndrm-driver:\tmsm\ndrm-client-id:\t7\ndrm-engine-gpu:\t1000000000 ns\ndrm-cycles-gpu:\t5\ndrm-total-memory:\t92160 KiB\ndrm-shared-memory:\t1 KiB\ndrm-resident-memory:\t81920 KiB\n";
    f["/proc/201/fdinfo/10"] = f["/proc/201/fdinfo/9"]; // the same client, opened twice
    f["/proc/stat"] = "cpu  9 9 9 9\ncpu0 100 0 100 800 0 0 0 0 0 0\ncpu1 0 0 0 1000 0 0 0 0 0 0\nintr 1\n";
    for (const what of ["cpu", "memory", "io"]) f[`/proc/pressure/${what}`] = "some avg10=0.00 avg60=0.00 avg300=0.00 total=1000000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=500000\n";
    f["/proc/meminfo"] = "MemTotal: 16777216 kB\nMemFree: 1048576 kB\nMemAvailable: 4194304 kB\nCached: 2097152 kB\nSwapTotal: 8388608 kB\nSwapFree: 7340032 kB\n";
    f["/sys/block/zram0/mm_stat"] = " 1073741824 268435456 280000000 0 0 0 0 0 0\n";
    for (const [n, khz] of [[0, 2016000], [2, 3187200], [10, 1000000]]) f[`/sys/devices/system/cpu/cpufreq/policy${n}/scaling_cur_freq`] = khz + "\n";
    f["/sys/class/devfreq/3d00000.gpu/cur_freq"] = "615000000\n";
    for (const [n, type, t] of [[0, "cpu-0-0", 61500], [1, "gpuss-0", 72000], [2, "broken", -40000]]) { f[`/sys/class/thermal/thermal_zone${n}/type`] = type + "\n"; f[`/sys/class/thermal/thermal_zone${n}/temp`] = t + "\n"; }
    f["/sys/class/power_supply/usb/type"] = "USB\n";
    Object.assign(f, { "/sys/class/power_supply/a-controller/type": "Battery\n", "/sys/class/power_supply/a-controller/scope": "Device\n", "/sys/class/power_supply/a-controller/capacity": "80\n" });
    Object.assign(f, { "/sys/class/power_supply/bat/type": "Battery\n", "/sys/class/power_supply/bat/capacity": "64\n", "/sys/class/power_supply/bat/status": "Discharging\n", "/sys/class/power_supply/bat/current_now": "-2000000\n", "/sys/class/power_supply/bat/voltage_now": "3850000\n" });
    const fs = {
        read: file => f[file] ?? null,
        list: dir => [...new Set(Object.keys(f).filter(k => k.startsWith(dir + "/")).map(k => k.slice(dir.length + 1).split("/")[0]))]
    };
    return { f, fs, stat, threads, cmd };
}

test("our processes by what they are, the launcher and the camera feed too, and who else is busy", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.page = 202;
    s.look(0);
    eq(s.processes().map(p => p.name).sort(), ["audio", "camera", "ffmpeg", "gpu", "helper", "launcher", "main", "page", "window"], "names");
    eq(s.processes().find(p => p.name === "page"), { pid: 202, inner: 7, name: "page" }, "its number inside the sandbox");
    m.stat(400, "A (game) x", 1, 5150, 600000); // 1.5 s of CPU in 2 s
    eq(s.look(2000).top[0], ["A (game) x", 75, 2344], "the game");
});
test("CPU is percent of one core since the last sample, also for one that was started meanwhile", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.page = 202;
    s.look(0);
    eq(s.cpu(0), {}, "nothing to compare with yet");
    m.stat(202, "electron", 200, 500, 90000);
    eq([s.cpu(2000).page, s.cpu(4000).page], [50, 0], "1 s in 2 s, then nothing");
    delete m.f["/proc/205/stat"];
    m.stat(207, "ffmpeg", 200, 0, 100); m.cmd(207, "ffmpeg\0");
    s.look(5000);
    s.cpu(6000);
    m.stat(207, "ffmpeg", 200, 30, 100);
    eq(s.cpu(8000).ffmpeg, 15, "the next ffmpeg has the name of the one that ended");
});
test("another page process takes over the name of the page", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.look(0);
    eq(s.processes().filter(p => /page|window/.test(p.name)).map(p => p.name), ["window", "window#2"], "not known yet");
    s.page = 203;
    s.look(1);
    eq(s.processes().filter(p => /page|window/.test(p.name)).map(p => [p.pid, p.name]), [[202, "window"], [203, "page"]], "known");
});
test("threads: the same names together, CPU, waiting for a core, how often it ran", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.page = 202;
    s.look(0);
    m.threads(202, [[202, "electron", 100, 10, 50], [210, "ThreadPoolForeg", 0, 0, 0], [211, "ThreadPoolForeg", 0, 0, 0], [212, "asleep", 1, 1, 1]]);
    s.threads(0);
    m.threads(202, [[202, "electron", 600, 110, 250], [210, "ThreadPoolForeg", 100, 0, 10], [211, "ThreadPoolForeg", 100, 0, 10], [212, "asleep", 1, 1, 1]]);
    eq(s.threads(2000).page, [["electron", 25, 5, 100], ["ThreadPoolForeg", 10, 0, 10]], "threads");
});
test("memory: own, files, swapped out, shared out", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.page = 202;
    s.look(0);
    eq(s.memory().page, { anon: 200, file: 100, shm: 1, swap: 50, threads: 42 }, "simple");
    eq(s.pss().page, { pss: 300, own: 200, anon: 200, file: 95, shm: 5, swap: 50 }, "shared out");
    eq(s.graphics(0).gpu, { mb: 80 }, "graphics memory, each client once");
    m.f["/proc/201/fdinfo/9"] = m.f["/proc/201/fdinfo/9"].replace("1000000000 ns", "1500000000 ns");
    delete m.f["/proc/201/fdinfo/10"];
    eq(s.graphics(5000).gpu, { mb: 80, busy: 10 }, "0.5 s of the graphics chip in 5 s");
});
test("the machine: cores, waiting, memory, zram, clocks, heat, battery", () => {
    const m = machine(), s = new d.Sampler(m.fs, 200);
    s.system(0);
    m.f["/proc/stat"] = "cpu0 200 0 200 800 0 0 0 0 0 0\ncpu1 0 0 50 1000 0 0 0 0 0 0\n";
    m.f["/proc/pressure/memory"] = m.f["/proc/pressure/memory"].replace("total=1000000", "total=1100000");
    eq(s.system(2000), {
        cores: [100, 25], waiting: { "memory some": 5 }, mem: { total: 16384, available: 4096, free: 1024, files: 2048, swapped: 1024 }, zram: { holds: 1024, takes: 267 },
        mhz: [2016, 3187, 1000], gpuMhz: 615, hottest: [["gpuss-0", 72], ["cpu-0-0", 61.5]], battery: { percent: 64, status: "Discharging", watts: 7.7 }
    }, "system");
    eq(new d.Sampler({ read: () => null, list: () => [] }, 1).system(0), {}, "nothing there: nothing said, no error");
});

// ---- closer looks ---------------------------------------------------------------------------
const frame = (functionName, url = "", lineNumber = -1, columnNumber = -1) => ({ functionName, url, lineNumber, columnNumber });
test("a CPU recording becomes a tree in ms, without the idle time", () => {
    const got = d.foldCpu({
        nodes: [{ id: 1, callFrame: frame("(root)"), children: [2, 3, 5] }, { id: 2, callFrame: frame("(idle)") },
            { id: 3, callFrame: frame("render", "https://discord.com/assets/web.1.js", 0, 99), children: [4] }, { id: 4, callFrame: frame("112233445566778899", "https://discord.com/channels/1/2") }, { id: 5, callFrame: frame("(garbage collector)") }],
        samples: [2, 3, 4, 4, 5, 2], timeDeltas: [0, 50000, 1000, 2000, 2000, 5000]
    });
    eq([got.idle, got.busy], [50, 10], "idle and busy");
    eq(got.tree, { n: "all", v: 10, c: [{ n: "render · web.1.js:1:100", v: 5, c: [{ n: "(name left out)", v: 4 }] }, { n: "(garbage collector)", v: 5 }] }, "tree");
});
test("a memory recording becomes a tree in KB, small ones together", () => {
    const kid = (name, selfSize, children = []) => ({ callFrame: frame(name), selfSize, children });
    const got = d.foldHeap({ head: kid("(root)", 0, [kid("keep", 10 * 2 ** 20, [kid("tiny", 10), kid("tiny2", 10)]), kid("other", 2 ** 20)]) });
    eq(got, { n: "all", v: 11264.02, c: [{ n: "keep", v: 10240.02, c: [{ n: "2 small ones", v: 0.02 }] }, { n: "other", v: 1024 }] }, "tree");
});
test("Chromium's memory dump keeps sizes and nothing else", () => {
    const got = d.thinDump([
        { ph: "M", name: "process_labels", pid: 1, args: { labels: "Zebrafriend | Quokkaserver" } }, { ph: "M", name: "thread_name", pid: 1, tid: 2, args: { name: "CrRendererMain" } }, { ph: "X", name: "x" },
        { ph: "v", pid: 1, name: "periodic_interval", args: { dumps: { allocators: { "malloc": { guid: "a", attrs: { size: { type: "scalar", units: "bytes", value: "a0" }, name: { type: "string", value: "Zebrafriend" } } },
            "sqlite/x/https://quokka": { attrs: { size: { type: "scalar", value: "1" } } }, "site_storage/localstorage/0x1/https___445566778899001122_discordsays_com": { attrs: { size: { type: "scalar", value: "1" } } }, "web_cache/x_112233445566778899": { attrs: { size: { type: "scalar", value: "1" } } }, "cc/tile_memory/tile_5": { attrs: { size: { type: "scalar", value: "1" } } } } } } }]);
    eq(got, [{ ph: "M", name: "thread_name", pid: 1, tid: 2, args: { name: "CrRendererMain" } }, { ph: "v", pid: 1, name: "periodic_interval", args: { dumps: { allocators: { malloc: { attrs: { size: { type: "scalar", value: "a0" } } } } } } }], "thin");
});
test("the page's counters as percent of the time, starting again with a new page", () => {
    const c = new d.PageCounters(), m = (task, script, layouts) => Object.entries({ TaskDuration: task, ScriptDuration: script, LayoutCount: layouts, Nodes: 5, JSHeapUsedSize: 50 * 2 ** 20 }).map(([name, value]) => ({ name, value }));
    eq(c.line(m(10, 5, 100), 0), { heap: 50, heapTotal: 0, nodes: 5 }, "first");
    const second = c.line(m(12, 6, 120), 10_000);
    eq([second.tasks, second.script, second.layouts], [20, 10, 2], "2 s and 1 s of 10 s, 2 layouts per second");
    eq(c.line(m(1, 0.5, 3), 20_000).tasks, undefined, "a new page");
});

// ---- when and how much ------------------------------------------------------------------------
test("closer looks: once it has settled after a change, two minutes apart, else every ten minutes; memory once per situation", () => {
    const p = new d.LookPlan(0), looks = [], none = { call: false, stream: false, window: false };
    for (let t = 0; t <= 60 * 60_000; t += 5000) {
        const min = t / 60_000;
        p.is({ ...none, call: min >= 5 && min < 30, stream: min >= 6 && min < 10 }, t);
        const due = p.due(t);
        if (due) looks.push([+min.toFixed(2), due.situation, due.first]);
    }
    eq(looks, [[0.75, "quiet", true], [5.75, "call", true], [7.75, "call+stream", true], [17.75, "call", false], [27.75, "call", false], [37.75, "quiet", false], [47.75, "quiet", false], [57.75, "quiet", false]], "looks");
    const long = new d.LookPlan(0), during = [], often = new d.LookPlan(0), now = [];
    for (let t = 0; t <= 60 * 60_000; t += 5000) {
        long.is({ call: true, stream: true, window: Math.floor(t / 60_000) % 4 === 3 }, t); // the window opens again and again
        if (long.due(t)) during.push(t / 60_000);
    }
    for (let t = 0; t <= 10 * 60_000; t += 5000) {
        often.is({ call: true, stream: t >= 3 * 60_000, window: t >= 3 * 60_000 && Math.floor(t / 20_000) % 2 === 1 }, t);
        const due = often.due(t);
        if (due) now.push([due.situation, due.first]);
    }
    eq(now, [["call", true], ["call+stream+window", true], ["call+stream", true]], "a window that opens and closes all the time does not put off the look at a stream");
    eq(during, [0.75, 3.25], "never twice for the same during a stream: the page stands still for a moment");
});
test("old recordings make room, the oldest first", () => {
    const runs = [["2026-12-01", 200], ["2026-12-03", 200], ["2026-12-02", 200], ["2026-12-04", 50]].map(([name, mb]) => ({ name, bytes: mb * 2 ** 20 }));
    eq(d.toDelete(runs), ["2026-12-02", "2026-12-01"], "500 MB in all, with room for a new one of 200");
    eq(d.toDelete([]), [], "none");
    eq(d.runName(new Date(2026, 11, 6, 8, 3, 1)), "2026-12-06_08-03-01", "name");
});

// ---- the page ---------------------------------------------------------------------------------
test("a call's figures: rates since the last look, each stream by itself, voices together, no ids", () => {
    const f = new d.RtcFigures();
    const report = (n, more = {}) => new Map(Object.entries({
        C: { id: "C", type: "codec", mimeType: "video/H264" },
        O: { id: "O", type: "outbound-rtp", kind: "video", ssrc: 77, codecId: "C", remoteId: "R", bytesSent: n * 125_000, framesEncoded: n * 30, totalEncodeTime: n * 0.15, frameWidth: 1280, frameHeight: 720, keyFramesEncoded: n, encoderImplementation: "OpenH264", qualityLimitationReason: "cpu" },
        R: { id: "R", type: "remote-inbound-rtp", fractionLost: 0.01, roundTripTime: 0.025 },
        A: { id: "A", type: "inbound-rtp", kind: "audio", bytesReceived: n * 5000, packetsLost: n, concealedSamples: n * 480, silentConcealedSamples: n * 470, jitter: 0.004, trackIdentifier: "112233445566778899-zebra" },
        B: { id: "B", type: "inbound-rtp", kind: "audio", bytesReceived: n * 250, jitter: 0.002 }, ...more
    }));
    eq(f.lines(report(1), 0), [], "nothing to compare with yet");
    eq(f.lines(report(11), 10_000), [
        { way: "out", kind: "video", codec: "H264", kbps: 1000, lostThere: 0.01, roundTripMs: 25, size: "1280x720", fps: 30, msPerPicture: 5, keys: 10, asked: 0, by: "OpenH264", limitedBy: "cpu" },
        { way: "in", kind: "voices", streams: 2, talking: 1, kbps: 42, lost: 10, hidden: 100, jitterMs: 4 }], "lines");
    d.hardwareSenders.set(77, "hardware");
    eq(f.lines(report(12), 20_000)[0].placeholder, true, "the hardware encoder's stream is marked");
});
test("slow moments: how many, how long, by which script; empty after each report", () => {
    const s = new d.SlowMoments();
    s.frame({ duration: 120, scripts: [{ duration: 100, sourceURL: "https://discord.com/assets/web.1.js", sourceFunctionName: "render", sourceCharPosition: 1234 }, { duration: 5, sourceURL: "", sourceFunctionName: "" }] });
    s.frame({ duration: 80, scripts: [{ duration: 70, sourceURL: "https://discord.com/assets/web.1.js", sourceFunctionName: "render", sourceCharPosition: 1234 }] });
    s.input({ duration: 160 });
    eq(s.take(), { slowFrames: 2, slowMs: 200, worstMs: 120, by: [["render · web.1.js@1234", 170], ["(no name)", 5]], slowInputs: 1, slowestInputMs: 160 }, "taken");
    eq(s.take(), { slowFrames: 0, slowMs: 0, worstMs: 0 }, "empty");
});
test("the page reports only while it is on", async () => {
    globalThis.location = { href: "https://discord.com/channels/@me" };
    globalThis.document = { visibilityState: "visible", hasFocus: () => true, getAnimations: () => [], images: [], querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
    const said = [];
    let change;
    d.installDetail({ get: async () => ({ recording: false, everyMs: 20 }), onChange: f => (change = f), report: async r => said.push(r.k) }, () => undefined);
    await new Promise(r => setTimeout(r, 70));
    eq(said, [], "off");
    change({ recording: true, everyMs: 20 });
    await new Promise(r => setTimeout(r, 90));
    assert(said.length >= 3 && said.every(k => k === "page"), "on: " + said);
    change({ recording: false, everyMs: 20 });
    said.length = 0;
    await new Promise(r => setTimeout(r, 70));
    eq(said, [], "off again");
});

let failed = 0;
for (const [name, fn] of cases) {
    try { await fn(); console.log(`PASS  detail core: ${name}`); }
    catch (e) { failed++; console.log(`FAIL  detail core: ${name}\n      ${String(e.message).split("\n").slice(0, 3).join("\n      ")}`); }
}
console.log(`\ndetail core: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
