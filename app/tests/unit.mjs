// Node unit tests for the hardware Go Live path (main process + worker logic).
// Usage: node unit.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bundleMain, runFfmpeg, tmpdir } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const work = tmpdir();
const bundlePath = await bundleMain(src, here, path.join(work, "main.cjs"));
const req = createRequire(import.meta.url);

/** Load the bundle fresh with the given env (module-level consts read env at load). */
function load(env = {}) {
    const keys = ["FRAME_CORD_FFMPEG", "FRAME_CORD_HWENC_INPUT", "FRAME_CORD_HWENC_CODEC", "FRAME_CORD_HWENC_SCALER",
        "FRAME_CORD_HWENC_WATCHDOG_MS", "FRAME_CORD_HWENC_VF", "FRAME_CORD_HWENC_EXTRA", "FRAME_CORD_HWENC"];
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    delete req.cache[bundlePath];
    return req(bundlePath);
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nalTypes = au => {
    const t = [];
    for (let i = 0; i + 4 < au.length; i++)
        if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 0 && au[i + 3] === 1) t.push(au[i + 4] & 0x1f);
    return t;
};

// ---- real ffmpeg output -------------------------------------------------------------------
const LAVFI = "-f lavfi -i testsrc2=size=1920x1080:rate=72 -t 2";
async function encode(core, width, height, bitrate) {
    const env = { FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_EXTRA: "-preset ultrafast" };
    const args = core.buildFfmpegArgs("/dev/null", { width, height, fps: 30, bitrate, scaler: "cpu" }, env);
    return new Uint8Array(await runFfmpeg(args));
}
const collect = (core, feed) => {
    const units = [];
    const s = new core.AnnexBSplitter(u => units.push(u));
    feed(s);
    s.flush();
    return units;
};
const same = (a, b) => a.length === b.length && a.every((u, i) => u.key === b[i].key && Buffer.compare(u.data, b[i].data) === 0);

let core, big, small;
test("setup: ffmpeg (libx264) produces Annex B for 1080p72 lavfi input", async () => {
    core = load({ FRAME_CORD_HWENC_CODEC: "libx264" });
    big = await encode(core, 1280, 720, 2e6);
    small = await encode(core, 320, 180, 3e5);
    assert(big.length > 50_000, "stream size " + big.length);
    eq([...small.slice(0, 4)], [0, 0, 0, 1], "starts with a 4-byte start code");
});

let ref;
test("splitter: 60 units (2 s at 30 fps from 72 fps input), keys at 0 and 30", () => {
    ref = collect(core, s => s.push(big));
    eq(ref.length, 60, "units");
    eq(ref.map((u, i) => u.key ? i : -1).filter(i => i >= 0), [0, 30], "key indices");
});
test("splitter: every IDR unit is SPS+PPS+IDR, others are a single non-IDR slice", () => {
    // x264 also writes an SEI (6) before the slice; ignore it
    ref.forEach((u, i) => eq(nalTypes(u.data).filter(t => t !== 6), u.key ? [7, 8, 5] : [1], `unit ${i} NAL types`));
});
test("splitter: no AUD (NAL 9) in any output, every NAL has a 4-byte start code", () => {
    for (const u of ref) assert(!nalTypes(u.data).includes(9), "AUD leaked");
    for (const u of ref) { const d = u.data; assert(d[0] === 0 && d[1] === 0 && d[2] === 0 && d[3] === 1, "start code"); }
});
test("splitter: 1-byte chunks give identical units", () => {
    const a = collect(core, s => s.push(small));
    const b = collect(core, s => { for (let i = 0; i < small.length; i++) s.push(small.subarray(i, i + 1)); });
    eq(a.length, 60, "units (whole)");
    assert(same(a, b), "1-byte chunks differ from whole-buffer result");
});
test("splitter: random chunk sizes (several seeds) give identical units", () => {
    for (let seed = 1; seed <= 5; seed++) {
        let x = seed * 2654435761 >>> 0;
        const rnd = () => (x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32;
        const max = [3, 7, 100, 1400, 65536][seed - 1];
        const got = collect(core, s => {
            for (let i = 0; i < big.length;) { const n = 1 + Math.floor(rnd() * max); s.push(big.subarray(i, i + n)); i += n; }
        });
        assert(same(ref, got), `seed ${seed} (max chunk ${max}) differs`);
    }
});
test("splitter: units are emitted as they complete (last unit only on flush)", () => {
    const got = [];
    const s = new core.AnnexBSplitter(u => got.push(u));
    s.push(big);
    eq(got.length, 59, "before flush");
    s.flush();
    eq(got.length, 60, "after flush");
});
test("splitter: garbage before first AUD is dropped; data without AUD emits nothing", () => {
    const junk = new Uint8Array([1, 2, 3, 0, 0, 1, 0x41, 9, 9]);
    const got = collect(core, s => { s.push(junk); s.push(ref[0].data); });
    eq(got.length, 0, "no AUD anywhere -> nothing");
    const withAud = new Uint8Array([...junk, 0, 0, 0, 1, 9, 0x10, 0, 0, 0, 1, 0x41, 7, 7, 0, 0, 0, 1, 9, 0x10]);
    const g2 = collect(core, s => s.push(withAud));
    eq(g2.length, 1, "one unit");
    eq([...g2[0].data], [0, 0, 0, 1, 0x41, 7, 7], "payload without AUD/junk");
    eq(g2[0].key, false, "key");
});
test("splitter: a keyframe without SPS/PPS gets the last ones put in front (late viewers can decode)", () => {
    const A = [0, 0, 0, 1, 9, 0x10];
    const sps = [0x67, 0x42, 0xc0, 0x1f], pps = [0x68, 0xce, 0x3c, 0x80];
    const sc = [0, 0, 0, 1];
    const stream = new Uint8Array([
        ...A, ...sc, ...sps, ...sc, ...pps, ...sc, 0x65, 1, 1,   // first IDR with headers
        ...A, ...sc, 0x41, 2, 2,                                 // P frame
        ...A, ...sc, 0x06, 5, 5, ...sc, 0x65, 3, 3,              // later IDR (with SEI) without headers
        ...A
    ]);
    const got = collect(core, s => s.push(stream));
    eq(got.length, 3, "three units");
    eq([...got[1].data], [...sc, 0x41, 2, 2], "P frame unchanged");
    eq(got[2].key, true, "later IDR is key");
    eq([...got[2].data], [...sc, ...sps, ...sc, ...pps, ...sc, 0x06, 5, 5, ...sc, 0x65, 3, 3], "SPS+PPS put in front");
    eq([...got[0].data], [...sc, ...sps, ...sc, ...pps, ...sc, 0x65, 1, 1], "first IDR not doubled");
});
test("findAuds / splitNals: 3- and 4-byte start codes", () => {
    const b = new Uint8Array([0, 0, 0, 1, 9, 0xf0, 0, 0, 1, 0x65, 1, 2, 0, 0, 0, 1, 9, 0x30]);
    eq(core.findAuds(b), [0, 12], "aud positions");
    eq(core.splitNals(b).map(n => [...n]), [[9, 0xf0], [0x65, 1, 2], [9, 0x30]], "nals");
    eq(core.findAuds(new Uint8Array([0, 0, 1, 9, 0])), [0], "3-byte start code at 0");
});

// ---- args, bitrate, camera ----------------------------------------------------------------
const O = { width: 640, height: 360, fps: 30, bitrate: 2_500_000 };
test("args (cpu): fps filter before scale, -bf 0, -g fps, aud insert, bsf for SPS/PPS, no vulkan device", () => {
    const c = load();
    const a = c.buildFfmpegArgs("/dev/video3", { ...O, scaler: "cpu" }, {});
    const vf = a[a.indexOf("-vf") + 1];
    assert(vf.startsWith("fps=30,") && vf.indexOf("fps=") < vf.indexOf("scale="), "fps before scale: " + vf);
    assert(vf.includes("scale=640:360") && vf.endsWith("format=nv12"), "scale+nv12: " + vf);
    eq(a[a.indexOf("-bf") + 1], "0", "-bf");
    eq(a[a.indexOf("-g") + 1], "30", "-g");
    eq(a[a.indexOf("-c:v") + 1], "h264_v4l2m2m", "default codec");
    const bsf = a[a.indexOf("-bsf:v") + 1];
    assert(bsf.includes("h264_metadata=aud=insert") && bsf.includes("dump_extra=freq=keyframe"), bsf);
    assert(!a.includes("-init_hw_device"), "no vulkan device on cpu path");
    eq(a.slice(-3), ["-f", "h264", "pipe:1"], "output");
    for (const k of ["-b:v", "-maxrate", "-bufsize"]) eq(a[a.indexOf(k) + 1], "2500000", k);
    const i = a.indexOf("-i");
    eq(a.slice(i - 3, i + 2), ["v4l2", "-framerate", "30", "-i", "/dev/video3"], "v4l2 input");
});
test("args (vulkan, default scaler): init_hw_device before inputs, fps before hwupload/scale_vulkan", () => {
    const c = load();
    const a = c.buildFfmpegArgs("/dev/video3", O, {});
    eq(a.slice(0, 4), ["-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk"], "hw device first");
    const vf = a[a.indexOf("-vf") + 1];
    assert(vf.indexOf("fps=30") === 0 && vf.indexOf("fps=") < vf.indexOf("hwupload") && vf.indexOf("hwupload") < vf.indexOf("scale_vulkan"), vf);
    assert(vf.includes("scale_vulkan=w=640:h=360:format=nv12") && vf.includes("hwdownload,format=nv12"), vf);
});
test("args: FRAME_CORD_HWENC_INPUT/VF/EXTRA overrides", () => {
    const c = load();
    const a = c.buildFfmpegArgs("/dev/x", O, { FRAME_CORD_HWENC_INPUT: "-f lavfi  -i foo", FRAME_CORD_HWENC_VF: "null", FRAME_CORD_HWENC_EXTRA: "-profile:v main" });
    const i = a.indexOf("-i");
    eq(a.slice(i - 2, i + 2), ["-f", "lavfi", "-i", "foo"], "input override");
    assert(!a.includes("-framerate") && !a.includes("/dev/x"), "no v4l2 input");
    eq(a[a.indexOf("-vf") + 1], "null", "vf override");
    assert(!a.includes("-init_hw_device"), "VF override drops vulkan device");
    assert(a.indexOf("-profile:v") > a.indexOf("-bf"), "extra after -bf");
});
test("args: 60 fps changes -g and fps filter", () => {
    const a = load().buildFfmpegArgs("/dev/v", { ...O, fps: 60, scaler: "cpu" }, {});
    eq(a[a.indexOf("-g") + 1], "60", "-g");
    assert(a[a.indexOf("-vf") + 1].startsWith("fps=60,"), "fps=60");
    eq(a[a.indexOf("-framerate") + 1], "60", "-framerate");
});
test("streamBitrate / streamSize", () => {
    const c = load();
    eq(c.streamBitrate(640, 360, 30), 2_500_000, "480p30 floor");
    eq(c.streamBitrate(1280, 720, 30), 2_500_000, "720p30 (2.2M) floored");
    eq(c.streamBitrate(1280, 720, 60), Math.round(1280 * 720 * 60 * 0.08), "720p60");
    eq(c.streamBitrate(1920, 1080, 60), 8_000_000, "cap");
    eq(c.streamSize(720), { width: 1280, height: 720 }, "720");
    eq(c.streamSize(481), { width: 856, height: 482 }, "odd height rounds even");
});
function fakeSysfs(map) {
    const d = path.join(tmpdir(), "v4l");
    fs.mkdirSync(d);
    for (const [dev, name] of Object.entries(map)) {
        fs.mkdirSync(path.join(d, dev));
        if (name !== null) fs.writeFileSync(path.join(d, dev, "name"), name + "\n");
    }
    return d;
}
test("camera finder: picks the SteamVR device (case-insensitive), ignores others", () => {
    const c = load();
    eq(c.findHeadsetCameraDevice(fakeSysfs({ video0: "Integrated Camera", video1: "Integrated Camera", video4: "steamvr headset camera" })), "/dev/video4", "dev");
});
test("camera finder: none / missing sysfs -> null", () => {
    const c = load();
    eq(c.findHeadsetCameraDevice(fakeSysfs({ video0: "Integrated Camera" })), null, "no match");
    eq(c.findHeadsetCameraDevice("/nonexistent/sysfs"), null, "no sysfs");
});
test("camera finder: lowest-numbered SteamVR node wins (video2 before video10)", () => {
    const c = load();
    eq(c.findHeadsetCameraDevice(fakeSysfs({ video10: "SteamVR Camera", video2: "SteamVR Camera" })), "/dev/video2", "numeric order");
});
test("camera finder: an unreadable earlier entry doesn't hide the SteamVR camera", () => {
    const c = load();
    eq(c.findHeadsetCameraDevice(fakeSysfs({ video0: null, video1: "SteamVR Camera" })), "/dev/video1", "skip bad entry");
});

// ---- frameEncoder.start: retry + watchdog -------------------------------------------------
const fakeFfmpeg = (dir, mode) => {
    const f = path.join(dir, "ffmpeg-fake.sh");
    fs.writeFileSync(f, `#!/bin/bash
echo "$*" >> "${dir}/spawns.log"
case "$*" in
  *scale_vulkan*) case "${mode}" in
      hang-vulkan) exec sleep 60;;
      fail-vulkan|fail-all) echo "vulkan exploded" >&2; exit 1;;
  esac;;
esac
if [ "${mode}" = fail-all ]; then echo "everything exploded" >&2; exit 1; fi
exec /usr/bin/ffmpeg "$@"
`, { mode: 0o755 });
    return f;
};
function mockTarget() {
    const sent = [];
    return { sent, send: (ch, ...a) => sent.push({ ch, a, t: Date.now() }), isDestroyed: () => false };
}
async function until(fn, ms, what) {
    const t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + what); await sleep(50); }
}
async function retryScenario(mode, extraEnv = {}) {
    const dir = tmpdir();
    const c = load({
        FRAME_CORD_FFMPEG: fakeFfmpeg(dir, mode), FRAME_CORD_HWENC_INPUT: LAVFI,
        FRAME_CORD_HWENC_CODEC: "libx264", FRAME_CORD_HWENC_EXTRA: "-preset ultrafast",
        FRAME_CORD_HWENC_WATCHDOG_MS: "600", ...extraEnv
    });
    const E = req(bundlePath);
    const ev = E.enc; // IpcEvents are string constants
    const target = mockTarget();
    ev.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
    const ended = () => target.sent.filter(m => m.ch === "FC_HWENC_ENDED");
    await until(() => ended().length > 0, 30000, "FC_HWENC_ENDED");
    await sleep(300);
    const spawns = fs.existsSync(path.join(dir, "spawns.log")) ? fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n") : [];
    return { target, spawns, ended: ended(), aus: target.sent.filter(m => m.ch === "FC_HWENC_AU") };
}
test("start: vulkan ffmpeg hangs with no output -> watchdog kills it, second spawn uses CPU scale and streams", async () => {
    const r = await retryScenario("hang-vulkan");
    eq(r.spawns.length, 2, "spawn count");
    assert(r.spawns[0].includes("scale_vulkan") && r.spawns[0].includes("-init_hw_device"), "first is vulkan: " + r.spawns[0]);
    assert(!r.spawns[1].includes("vulkan") && r.spawns[1].includes("scale=640:360"), "second is cpu: " + r.spawns[1]);
    eq(r.aus.length, 60, "AUs delivered from the retry");
    eq(r.aus.filter(m => m.a[1]).length, 2, "key units");
    eq(r.ended.length, 1, "exactly one ENDED, after the retry finished");
    eq(r.ended[0].a[0], 0, "exit code of the cpu run");
});
test("start: vulkan ffmpeg exits with error and no output -> retried with CPU scale", async () => {
    const r = await retryScenario("fail-vulkan");
    eq(r.spawns.length, 2, "spawn count");
    assert(r.spawns[1].includes("scale=640:360") && !r.spawns[1].includes("vulkan"), r.spawns[1]);
    eq(r.aus.length, 60, "AUs");
    eq(r.ended.length, 1, "ended once");
});
test("start: both fail -> exactly two spawns (no retry loop), one ENDED with stderr", async () => {
    const r = await retryScenario("fail-all");
    eq(r.spawns.length, 2, "spawn count");
    eq(r.ended.length, 1, "ended once");
    eq(r.ended[0].a[0], 1, "exit code");
    assert(r.ended[0].a[1].includes("everything exploded"), "stderr tail: " + r.ended[0].a[1]);
});
test("start: FRAME_CORD_HWENC_SCALER=cpu failing is not retried", async () => {
    const r = await retryScenario("fail-all", { FRAME_CORD_HWENC_SCALER: "cpu" });
    eq(r.spawns.length, 1, "spawn count");
    eq(r.ended.length, 1, "ended once");
});
test("start: a healthy vulkan run (watchdog must not fire after output) is not retried", async () => {
    // fake: vulkan path works (delegates to real ffmpeg using libx264 + VF override is not set, so
    // emulate by making the vulkan args harmless: FRAME_CORD_HWENC_VF set => 'scale_vulkan' absent).
    const dir = tmpdir();
    load({ FRAME_CORD_FFMPEG: fakeFfmpeg(dir, "ok"), FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_CODEC: "libx264",
        FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_VF: "fps=30,scale=640:360,format=yuv420p",
        FRAME_CORD_HWENC_WATCHDOG_MS: "4000" });
    const target = mockTarget();
    req(bundlePath).enc.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 }); // scaler defaults to vulkan
    await until(() => target.sent.some(m => m.ch === "FC_HWENC_ENDED"), 30000, "ended");
    const spawns = fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n");
    eq(spawns.length, 1, "spawns");
    eq(target.sent.filter(m => m.ch === "FC_HWENC_AU").length, 60, "AUs");
});
test("start: restarting while running does not report the killed encoder's exit as ENDED for the new stream", async () => {
    const dir = tmpdir();
    load({ FRAME_CORD_FFMPEG: "/usr/bin/ffmpeg", FRAME_CORD_HWENC_INPUT: "-re -f lavfi -i testsrc2=size=640x360:rate=30 -t 30",
        FRAME_CORD_HWENC_CODEC: "libx264", FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_SCALER: "cpu" });
    const E = req(bundlePath).enc;
    const target = mockTarget();
    E.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
    await until(() => target.sent.some(m => m.ch === "FC_HWENC_AU"), 10000, "first AU");
    E.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 }); // second stream
    await sleep(1500);
    const stale = target.sent.filter(m => m.ch === "FC_HWENC_ENDED");
    E.stop();
    eq(stale.length, 0, "ENDED sent while the second encoder was still running (would make the renderer fall back)");
});
test("stop(): kills the encoder, no retry", async () => {
    const dir = tmpdir();
    load({ FRAME_CORD_FFMPEG: fakeFfmpeg(dir, "hang-vulkan"), FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_CODEC: "libx264", FRAME_CORD_HWENC_WATCHDOG_MS: "5000" });
    const E = req(bundlePath).enc;
    const target = mockTarget();
    E.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
    await sleep(300);
    E.stop();
    await sleep(1200);
    eq(fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n").length, 1, "spawns");
});

// ---- worker (vaapiH264.js) logic in a vm -------------------------------------------------
function loadWorker() {
    const listeners = {};
    const posted = [];
    const self = {
        addEventListener: (t, f) => (listeners[t] ??= []).push(f),
        postMessage: m => posted.push(m),
        webpackChunkdiscord_app: [],
        importScripts: () => {}
    };
    const ctx = vm.createContext({ self, URL, TransformStream, ReadableStream, WritableStream, Uint8Array, ArrayBuffer, workerUrl: "http://x/y.js" });
    vm.runInContext(fs.readFileSync(path.join(src, "src/renderer/workers/vaapiH264.js"), "utf8"), ctx);
    const msg = data => {
        const ev = { data, stopped: false, stopImmediatePropagation() { this.stopped = true; } };
        for (const f of listeners.message ?? []) { f(ev); if (ev.stopped) break; }
        return ev.stopped;
    };
    return { msg, posted, listeners, run: async frames => {
        let controller;
        const readable = new ReadableStream({ start: c => (controller = c) });
        const transformer = { options: { vesktopVideoSender: true }, readable, writable: new WritableStream() };
        for (const f of listeners.rtctransform) f({ transformer });
        const out = []; const reader = transformer.readable.getReader();
        const pump = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return; out.push(value); } })();
        for (const f of frames) controller.enqueue(f);
        controller.close();
        await pump;
        return out;
    } };
}
// like RTCEncodedVideoFrame: .data only accepts an ArrayBuffer (a Uint8Array view throws a TypeError)
const mkFrame = (ssrc, mime = "video/H264", type = "delta", bytes = [0, 0, 0, 1, 0x41, 0xaa]) => {
    let data = new Uint8Array(bytes).buffer;
    return {
        type, getMetadata: () => ({ synchronizationSource: ssrc, mimeType: mime }),
        get data() { return data; },
        set data(v) {
            if (!(v instanceof ArrayBuffer) && !(v instanceof SharedArrayBuffer)) throw new TypeError("Failed to set the 'data' property on 'RTCEncodedVideoFrame': Failed to convert value to 'ArrayBuffer'.");
            data = v;
        }
    };
};
const AU = (key, tag) => new Uint8Array(key ? [0, 0, 0, 1, 0x65, tag] : [0, 0, 0, 1, 0x41, tag]);
const tagOf = f => new Uint8Array(f.data)[5];
// NOTE: AUs reach the worker as Uint8Array (hwStream broadcasts what the preload hands over)

test("worker: before frameCordHw everything passes untouched", async () => {
    const w = loadWorker();
    const out = await w.run([mkFrame(5), mkFrame(6)]);
    eq(out.length, 2, "frames");
    eq(tagOf(out[0]), 0xaa, "unchanged");
});
test("worker: swaps matching ssrc only; waits for a keyframe; queue consumed in order; confirmed once", async () => {
    const w = loadWorker();
    eq(w.msg({ frameCordHw: true, ssrc: 1234 }), true, "hw msg stops propagation");
    eq(w.msg({ frameCordAu: AU(false, 1), key: false }), true, "au msg stops propagation");
    w.msg({ frameCordAu: AU(false, 2), key: false });
    w.msg({ frameCordAu: AU(true, 3), key: true });
    w.msg({ frameCordAu: AU(false, 4), key: false });
    const out = await w.run([mkFrame(1234), mkFrame(99), mkFrame(1234), mkFrame(1234)]);
    // 1st: skips non-key AUs 1,2 -> key 3; webcam (99) untouched; then 4; then queue empty -> dropped
    eq(out.map(tagOf), [3, 0xaa, 4], "output tags");
    eq(w.posted.filter(p => p.frameCordConfirmed).length, 1, "confirmed exactly once");
});
test("worker: empty queue drops the frame; before the first keyframe non-key AUs are discarded and frame dropped", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 7 });
    w.msg({ frameCordAu: AU(false, 1), key: false });
    const out = await w.run([mkFrame(7), mkFrame(7)]);
    eq(out.length, 0, "dropped");
    eq(w.posted.length, 0, "not confirmed");
});
test("worker: queue over 8 resets and waits for next keyframe", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 7 });
    w.msg({ frameCordAu: AU(true, 0), key: true });
    for (let i = 1; i <= 8; i++) w.msg({ frameCordAu: AU(false, i), key: false }); // 9th -> reset
    w.msg({ frameCordAu: AU(false, 50), key: false });
    w.msg({ frameCordAu: AU(true, 51), key: true });
    const out = await w.run([mkFrame(7), mkFrame(7)]);
    eq(out.map(tagOf), [51], "restarted at the new keyframe; second frame dropped (empty)");
});
test("worker: ssrc is compared as uint32 (ssrc above 2^31)", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 3000000000 });
    w.msg({ frameCordAu: AU(true, 9), key: true });
    const out = await w.run([mkFrame(3000000000)]);
    eq(out.map(tagOf), [9], "swapped");
});
test("worker: non-H264 on our ssrc -> posts frameCordCodec, frame passes through", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 7 });
    const out = await w.run([mkFrame(7, "video/VP8")]);
    eq(out.length, 1, "passed");
    eq(w.posted, [{ frameCordCodec: "video/VP8" }], "posted");
});
test("worker: frameCordHw:false stops swapping and clears the queue; later frameCordHw:true needs a new keyframe", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 7 });
    w.msg({ frameCordAu: AU(true, 1), key: true });
    w.msg({ frameCordHw: false });
    eq((await w.run([mkFrame(7)])).map(tagOf), [0xaa], "passthrough after off");
    w.msg({ frameCordAu: AU(true, 2), key: true }); // ignored while inactive
    w.msg({ frameCordHw: true, ssrc: 7 });
    eq((await w.run([mkFrame(7)])).length, 0, "queue empty after re-enable -> dropped");
});
test("worker: non-vesktopVideoSender transforms are left alone; foreign messages not swallowed", async () => {
    const w = loadWorker();
    eq(w.msg({ something: 1 }), false, "foreign message");
    eq(w.msg("str"), false, "string message");
    const t = { options: {}, readable: "orig" };
    for (const f of w.listeners.rtctransform) f({ transformer: t });
    eq(t.readable, "orig", "readable untouched");
});
test("worker: fixKeyframeHeaders still reorders IDR,SPS,PPS to SPS,PPS,IDR for key H264 frames", async () => {
    const w = loadWorker();
    const b = [0, 0, 0, 1, 0x65, 1, 1, 0, 0, 0, 1, 0x67, 2, 0, 0, 0, 1, 0x68, 3];
    const out = await w.run([{ type: "key", data: new Uint8Array(b).buffer, getMetadata: () => ({ synchronizationSource: 1, mimeType: "video/H264" }) }]);
    eq([...new Uint8Array(out[0].data)], [0, 0, 0, 1, 0x67, 2, 0, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 1, 1], "reordered");
});

// ---- run ---------------------------------------------------------------------------------
let failed = 0;
for (const [name, fn] of cases) {
    try { await fn(); console.log(`PASS  ${name}`); }
    catch (e) { failed++; console.log(`FAIL  ${name}\n      ${String(e.message).split("\n").slice(0, 3).join("\n      ")}`); }
}
console.log(`\nunit: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
