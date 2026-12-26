// Node unit tests for the hardware Go Live path (main process + worker logic).
// Usage: node unit.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bundleMain, loader, runFfmpeg, tmpdir } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const work = tmpdir();
const bundlePath = await bundleMain(src, here, path.join(work, "main.cjs"));
const req = createRequire(import.meta.url);

/** Load the bundle fresh with the given env (module-level consts read env at load). */
function load(env = {}) {
    const keys = ["FRAME_CORD_FFMPEG", "FRAME_CORD_HWENC_INPUT", "FRAME_CORD_HWENC_CODEC", "FRAME_CORD_HWENC_SCALER",
        "FRAME_CORD_HWENC_WATCHDOG_MS", "FRAME_CORD_HWENC_STALL_MS", "FRAME_CORD_HWENC_HEALTHY_MS",
        "FRAME_CORD_CAMERA_PROBE_MS", "FRAME_CORD_CAMERA_LET_GO_MS", "FRAME_CORD_HWENC_CHECK_MS", "FRAME_CORD_HWENC_VF", "FRAME_CORD_HWENC_EXTRA", "FRAME_CORD_HWENC", "FRAME_CORD_SETPRIV"];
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
    assert(vf.includes("scale=640:360") && vf.includes(":out_color_matrix=bt709") && vf.endsWith("format=nv12,pad=640:384"), "scale+colours+nv12+padding: " + vf);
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
    eq(a.slice(0, 5), ["-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk", "-noauto_conversion_filters"], "hw device first");
    const vf = a[a.indexOf("-vf") + 1];
    assert(vf.indexOf("fps=30") === 0 && vf.indexOf("fps=") < vf.indexOf("hwupload") && vf.indexOf("hwupload") < vf.indexOf("scale_vulkan"), vf);
    assert(vf.includes("scale_vulkan=w=640:h=360:format=nv12") && vf.includes("hwdownload,format=nv12"), vf);
    // before hwupload it has no effect, and without it scale_vulkan converts RGB with no matrix at all
    assert(vf.includes("hwupload,setparams=colorspace=bt709,scale_vulkan="), "colour matrix right before scale_vulkan: " + vf);
    assert(vf.startsWith("fps=30,scale,format=rgb0,hwupload,"), "one plane goes to the GPU, scale_vulkan reads no other: " + vf);
});
test("args (vulkan): every camera format reaches the GPU as rgb0; a GPU that refuses it gets nothing, not three planes", () => {
    const c = load();
    // A format filter in the place of hwupload plays the GPU driver, so this needs no GPU
    const upload = (camera, takes) => {
        const a = c.buildFfmpegArgs("/dev/null", O, { FRAME_CORD_HWENC_INPUT: `-f lavfi -i color=c=0xff8040:size=64x64:rate=30,format=${camera}` });
        const before = a[a.indexOf("-vf") + 1].split("hwupload")[0];
        const own = a.filter(x => x === "-noauto_conversion_filters");
        const r = spawnSync("ffmpeg", ["-v", "error", "-nostdin", ...own, ...a.slice(a.indexOf("-f"), a.indexOf("-an")), "-vf", `${before}format=${takes}`, "-frames:v", "1", "-f", "rawvideo", "-"]);
        return r.status === 0 ? [...r.stdout.subarray(0, 3)] : "stopped";
    };
    for (const camera of ["rgb24", "bgr24", "rgb0", "bgr0", "0rgb", "bgra", "argb"]) {
        eq(upload(camera, "bgr0|bgra|rgb0|rgba|gbrp"), [255, 128, 64], camera + ", a GPU that takes all");
        eq(upload(camera, "rgb0|rgba|gbrp"), [255, 128, 64], camera + ", a GPU without blue first");
        eq(upload(camera, "gbrp"), "stopped", camera + ", a GPU with planes only");
    }
});
test("args: FRAME_CORD_HWENC_INPUT/VF/EXTRA overrides", () => {
    const c = load();
    const a = c.buildFfmpegArgs("/dev/x", O, { FRAME_CORD_HWENC_INPUT: "-f lavfi  -i foo", FRAME_CORD_HWENC_VF: "null", FRAME_CORD_HWENC_EXTRA: "-profile:v main" });
    const i = a.indexOf("-i");
    eq(a.slice(i - 2, i + 2), ["-f", "lavfi", "-i", "foo"], "input override");
    assert(!a.includes("-framerate") && !a.includes("/dev/x"), "no v4l2 input");
    eq(a[a.indexOf("-vf") + 1], "null", "vf override");
    assert(!a.includes("-init_hw_device"), "VF override drops vulkan device");
    assert(!a.join(" ").includes("matrix_coefficients"), "no colour claim about a picture we did not convert");
    assert(a.indexOf("-profile:v") > a.indexOf("-bf"), "extra after -bf");
});
test("args: input padded to the encoder's 128x32 steps, cropped back in the stream header", async () => {
    const c = load({ FRAME_CORD_HWENC_CODEC: "libx264" });
    eq(c.encoderPadding(854, 480), { width: 896, height: 480, cropRight: 42, cropBottom: 0 }, "480p");
    eq(c.encoderPadding(1280, 720), { width: 1280, height: 736, cropRight: 0, cropBottom: 16 }, "720p");
    eq(c.encoderPadding(1920, 1080), { width: 1920, height: 1088, cropRight: 0, cropBottom: 8 }, "1080p");
    const none = c.buildFfmpegArgs("/dev/v", { ...O, width: 1280, height: 704 }, {});
    assert(!none.join(" ").includes("pad=") && !none.join(" ").includes("crop_"), "nothing added when it fits");
    // viewers must see the asked-for size, not the padded one
    for (const [w, h] of [[854, 480], [1280, 720]]) {
        const file = path.join(tmpdir(), "s.h264");
        fs.writeFileSync(file, await encode(c, w, h, 1e6));
        const out = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" });
        eq(out.stdout.trim(), `${w},${h}`, "decoded size");
    }
});
// the system's ffmpeg cannot always use Vulkan without a GPU (6.1 cannot, 8 can): then the GPU path is not run
const GPU_FFMPEG = process.env.FRAME_CORD_TEST_FFMPEG || "ffmpeg";
const gpuWorks = spawnSync(GPU_FFMPEG, ["-v", "error", "-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk", "-f", "lavfi", "-i", "color=size=64x64:rate=1,format=bgr0",
    "-vf", "hwupload,setparams=colorspace=bt709,scale_vulkan=w=32:h=32:format=nv12,hwdownload,format=nv12", "-frames:v", "1", "-f", "null", "-"], { timeout: 60000 }).status === 0;
if (!gpuWorks) console.log("SKIP  the GPU scaler's colours: this ffmpeg has no working Vulkan (FRAME_CORD_TEST_FFMPEG names another one)");
for (const scaler of gpuWorks ? ["cpu", "vulkan"] : ["cpu"])
    test(`args (${scaler}): RGB camera colours arrive as BT.709, whatever the byte order, and the stream header says so`, async () => {
        const c = load({ FRAME_CORD_HWENC_CODEC: "libx264" });
        // colours and what BT.709 (limited range) makes of them
        const COLOURS = [["ff0000", [63, 102, 240]], ["00ff00", [173, 42, 26]], ["0000ff", [32, 240, 118]], ["808080", [126, 128, 128]], ["ffffff", [235, 128, 128]], ["c89678", [153, 111, 151]]];
        for (const format of ["rgb24", "bgr24", "bgr0", "rgb0"])
            for (const [rgb, want] of COLOURS) {
                const env = { FRAME_CORD_HWENC_INPUT: `-f lavfi -i color=c=0x${rgb}:size=1920x1080:rate=72,format=${format} -t 0.1`, FRAME_CORD_HWENC_EXTRA: "-qp 1 -preset ultrafast" };
                const file = path.join(tmpdir(), "c.h264");
                const args = c.buildFfmpegArgs("/dev/null", { width: 854, height: 480, fps: 30, bitrate: 1e6, scaler }, env);
                fs.writeFileSync(file, await runFfmpeg(args, scaler === "cpu" ? "ffmpeg" : GPU_FFMPEG));
                const raw = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 1 << 24 }).stdout;
                const n = 854 * 480, got = [raw[n / 2 + 400], raw[n + n / 8 + 200], raw[n + n / 4 + n / 8 + 200]];
                assert(got.every((v, i) => Math.abs(v - want[i]) <= 2), `${format} ${rgb}: sent ${got}, BT.709 is ${want}`);
                if (rgb !== "ff0000") continue;
                const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=color_range,color_space,color_transfer,color_primaries", "-of", "default=nk=1:nw=1", file], { encoding: "utf8" });
                eq(probe.stdout.trim().split("\n"), ["tv", "bt709", "bt709", "bt709"], "stream header");
            }
    });
test("camera format: read from the loopback device, for the log", () => {
    const dir = tmpdir();
    fs.mkdirSync(path.join(dir, "video99"));
    fs.writeFileSync(path.join(dir, "video99/format"), "RGB3:1920x1080@72\n");
    eq([core.cameraFormat("/dev/video99", dir), core.cameraFormat("/dev/video7", dir)], ["RGB3:1920x1080@72", null], "format, and none");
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
/**
 * ffmpeg that stops delivering without exiting. plan says what each spawn does in turn:
 * "stall" (pictures, then silence), "silent" (nothing at all), "ok" (pictures, then a clean exit).
 */
async function stallScenario(plan) {
    const dir = tmpdir();
    const f = path.join(dir, "ffmpeg-fake.sh");
    fs.writeFileSync(f, `#!/bin/bash
# the question whether the camera still delivers (it does) is not an encoder
case "$*" in *"-f null"*) exec /usr/bin/ffmpeg "$@";; esac
echo "$*" >> "${dir}/spawns.log"
plan=(${plan.join(" ")})
case "\${plan[$(($(wc -l < "${dir}/spawns.log") - 1))]:-ok}" in
  stall) /usr/bin/ffmpeg "$@"; exec sleep 60;;
  silent) exec sleep 60;;
esac
exec /usr/bin/ffmpeg "$@"
`, { mode: 0o755 });
    load({
        FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_CODEC: "libx264",
        FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_SCALER: "cpu",
        FRAME_CORD_HWENC_WATCHDOG_MS: "1500", FRAME_CORD_HWENC_STALL_MS: "1200"
    });
    const E = req(bundlePath).enc;
    const target = mockTarget();
    E.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
    const of = ch => target.sent.filter(m => m.ch === ch);
    try {
        await until(() => of("FC_HWENC_ENDED").length, 30000, "FC_HWENC_ENDED");
        await sleep(2000);
    } finally { E.stop(); }
    const spawns = fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n");
    return { spawns, aus: of("FC_HWENC_AU"), ended: of("FC_HWENC_ENDED") };
}
test("stall: an encoder that stops delivering is restarted once and the stream goes on", async () => {
    const r = await stallScenario(["stall", "ok"]);
    eq(r.spawns.length, 2, "spawns");
    eq(r.spawns[1], r.spawns[0], "the same command again");
    assert(r.aus.length > 100, "pictures from both: " + r.aus.length);
    eq(r.ended.length, 1, "ended once, when the second finished");
    eq(r.ended[0].a[0], 0, "its exit code");
});
test("stall: when the restarted encoder stalls too, the stream is reported ended (the page takes the camera)", async () => {
    const r = await stallScenario(["stall", "stall"]);
    eq(r.spawns.length, 2, "one restart only");
    eq(r.ended.length, 1, "ended once");
});
test("stall: a restarted encoder that delivers nothing is given up on", async () => {
    const r = await stallScenario(["stall", "silent"]);
    eq(r.spawns.length, 2, "spawns");
    eq(r.ended.length, 1, "ended once");
    assert(r.aus.length < 80, "only the first one's pictures: " + r.aus.length);
});
/**
 * A camera that can stop delivering: a fake ffmpeg that writes a picture every 50 ms only while the
 * file "camera" is there, and answers "does the camera deliver?" (-f null) only then. plan says what
 * each encoder spawn does: "ok" (follows the camera), "stuck" (stops for good after its first pause
 * in the camera), "brief" (stops for good after 25 pictures), "late" (1 s until it starts).
 */
async function cameraScenario(plan, env, script) {
    const dir = tmpdir();
    const f = path.join(dir, "ffmpeg-fake.sh");
    const camera = path.join(dir, "camera");
    fs.writeFileSync(f, `#!/bin/bash
echo "\${LD_LIBRARY_PATH:-none}" >> "${dir}/libs.log"
case "$*" in *"-f null"*)
  echo "$*" >> "${dir}/asked.log"
  if [ -e "${dir}/broken" ]; then echo "Device or resource busy" >&2; exit 1; fi
  while [ ! -e "${camera}" ]; do sleep 0.05; done; exit 0;;
esac
echo "$*" >> "${dir}/spawns.log"
plan=(${plan.join(" ")})
mode=\${plan[$(($(wc -l < "${dir}/spawns.log") - 1))]:-ok}
[ "$mode" = late ] && sleep 1
n=0; paused=0
while true; do
  if [ -e "${camera}" ]; then
    if { [ "$mode" != stuck ] || [ $paused = 0 ]; } && { [ "$mode" != brief ] || [ $n -lt 25 ]; }; then
      printf '\\x00\\x00\\x00\\x01\\x09\\xf0\\x00\\x00\\x00\\x01\\x65\\x88\\x84'; n=$((n + 1))
    fi
  elif [ $n -gt 0 ]; then paused=1
  fi
  sleep 0.05
done
`, { mode: 0o755 });
    fs.writeFileSync(camera, "");
    load({
        FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: "-i camera", FRAME_CORD_HWENC_SCALER: "cpu",
        FRAME_CORD_HWENC_WATCHDOG_MS: "1500", FRAME_CORD_HWENC_STALL_MS: "1200", FRAME_CORD_CAMERA_PROBE_MS: "600", ...env
    });
    const E = req(bundlePath).enc;
    const target = mockTarget();
    const of = ch => target.sent.filter(m => m.ch === ch);
    const lines = name => {
        const file = path.join(dir, name);
        return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
    };
    const t = {
        aus: () => of("FC_HWENC_AU").length,
        ended: () => of("FC_HWENC_ENDED").length,
        spawns: () => lines("spawns.log").length,
        asked: () => lines("asked.log"),
        libs: () => lines("libs.log"),
        camera: on => (on ? fs.writeFileSync(camera, "") : fs.rmSync(camera, { force: true })),
        breakAsking: () => fs.writeFileSync(path.join(dir, "broken"), ""),
        /** pictures keep coming */
        flowing: async what => {
            const before = t.aus();
            await until(() => t.aus() > before + 10, 8000, what);
        }
    };
    E.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
    try {
        await t.flowing("first pictures");
        await script(t);
    } finally { E.stop(); }
}
test("stall: a camera that pauses is waited for, the stream stays on the hardware encoder", () =>
    cameraScenario(["ok"], {}, async t => {
        for (const [pause, spawns] of [[1, 2], [2, 3]]) {
            t.camera(false); // headset taken off
            await sleep(6000); // longer than the stall and watchdog times together, several times asked
            eq([t.spawns(), t.ended()], [spawns - 1, 0], `pause ${pause}: neither restarted nor ended`);
            t.camera(true);
            // a fresh process: the old one would repeat its last picture for the whole pause
            await until(() => t.spawns() === spawns, 8000, `pause ${pause}: a fresh encoder`);
            await t.flowing(`pause ${pause}: pictures after it`);
        }
        assert(t.asked()[0].includes("-frames:v 10"), "asked the camera: " + t.asked());
        await sleep(2000);
        eq([t.spawns(), t.ended()], [3, 0], "and nothing after it");
    }));
test("stall: the question to the camera gets none of Steam's library paths either", async () => {
    // with them ffmpeg fails at once, which counts as "the camera delivers": the stream would end up in software
    const before = process.env.LD_LIBRARY_PATH;
    process.env.LD_LIBRARY_PATH = "/steam/steamrtarm64";
    try {
        await cameraScenario(["ok"], {}, async t => {
            t.camera(false);
            await until(() => t.asked().length > 0, 8000, "the question");
            eq([...new Set(t.libs())], ["none"], "library paths ffmpeg saw");
        });
    } finally {
        if (before === undefined) delete process.env.LD_LIBRARY_PATH; else process.env.LD_LIBRARY_PATH = before;
    }
});

// ---- the camera is taken from the encoder -----------------------------------------------------
/** What ffmpeg said on the headset when Chromium gave the camera back (Dec 26, 0.28.0); it exits with 0 then. */
const LOST = `[video4linux2,v4l2 @ 0xb637be9631a0] The driver does not permit changing the time per frame
[video4linux2,v4l2 @ 0xb637be9631a0] ioctl(VIDIOC_DQBUF): Invalid argument
[in#0/video4linux2,v4l2 @ 0xb637bec08eb0] Error during demuxing: Invalid argument`;
/**
 * Go Live through the IPC handlers with an ffmpeg that loses the camera. plan says what each spawn does: "lost" (two
 * pictures, then the message above), "early" (the message before any picture), "late" (the same after 1 s of pictures),
 * "broken" (two pictures, then another error), "silent" (nothing at all), "ok" (pictures for good). t.preview(true): a
 * process of ours has the camera open, and an ffmpeg that starts meanwhile loses the camera whatever the plan says.
 */
async function lostScenario(plan, script, env = {}) {
    const dir = tmpdir(), sender = fakeSender(51), f = path.join(dir, "ffmpeg.sh"), preview = path.join(dir, "preview");
    fs.writeFileSync(path.join(dir, "lost"), LOST + "\n");
    fs.writeFileSync(path.join(dir, "right"), stripes(1280, 720));
    fs.writeFileSync(f, `#!/bin/bash
case "$*" in
  *"-i pipe:0"*) cat > /dev/null; exec cat "${dir}/right";;  # the colour check
  *"-f null"*) exit 0;;                                      # the camera delivers
esac
date +%s%3N >> "${dir}/times.log"
echo "$*" >> "${dir}/spawns.log"
plan=(${plan.join(" ")})
mode=\${plan[$(($(wc -l < "${dir}/spawns.log") - 1))]:-ok}
[ -e "${preview}" ] && mode=lost
picture() { printf '\\x00\\x00\\x00\\x01\\x09\\xf0\\x00\\x00\\x00\\x01\\x65\\x88\\x84'; sleep 0.03; }
case "$mode" in
  lost) picture; picture;;
  late) for i in {1..35}; do picture; done;;
  broken) picture; picture; echo "Conversion failed!" >&2; exit 1;;
  silent) exec sleep 60;;
  ok) while true; do picture; done;;
esac
cat "${dir}/lost" >&2; exit 0
`, { mode: 0o755 });
    const c = load({ FRAME_CORD_FFMPEG: f, XDG_CURRENT_DESKTOP: "", FRAME_CORD_HWENC_WATCHDOG_MS: "1500",
        FRAME_CORD_HWENC_STALL_MS: "1200", ...env });
    c.enc.registerFrameEncoder();
    // the preview's process, as /proc shows it
    const mods = req("fs"), { readdirSync, readlinkSync } = mods;
    const fds = "/proc/4999999/fd";
    c.ownPids.push(4999999);
    mods.readdirSync = (p, ...a) => (p === fds ? (fs.existsSync(preview) ? ["0", "31"] : ["0"]) : readdirSync(p, ...a));
    mods.readlinkSync = (p, ...a) => (p === fds + "/0" ? "/dev/null" : p === fds + "/31" ? "/dev/video99" : readlinkSync(p, ...a));
    const said = [], log = console.log;
    console.log = (...a) => void said.push(a.join(" "));
    const lines = name => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n") : []);
    const of = (ch, take = 0) => sender.sent.filter(m => m.ch === ch && (ch !== IPC.AU || m.a[3] === take));
    const t = {
        c, sender, preview: on => (on ? fs.writeFileSync(preview, "") : fs.rmSync(preview, { force: true })),
        start: (o = {}) => c.handlers.get(IPC.START)({ sender }, { width: 1280, height: 720, fps: 30, streamId: "s", ...o }),
        stop: () => c.handlers.get(IPC.STOP)({ sender }, "s"),
        spawns: () => lines("spawns.log"), times: () => lines("times.log").map(Number), ended: () => of(IPC.ENDED),
        scalers: () => lines("spawns.log").map(l => (l.includes("scale_vulkan") ? "gpu" : "cpu")).join(),
        said: what => said.filter(l => l.includes(what)).length,
        flowing: async (what, take) => {
            const before = of(IPC.AU, take).length;
            await until(() => of(IPC.AU, take).length > before + 10, 8000, what);
        }
    };
    try { await script(t); } finally {
        c.enc.stop();
        console.log = log;
        Object.assign(mods, { readdirSync, readlinkSync });
    }
}
test("lost camera: the first encoder stops with exit 0 after 2 pictures: a fresh one goes on at once, the page hears nothing", () =>
    lostScenario(["lost", "ok"], async t => {
        eq(await t.start(), true, "started");
        await until(() => t.spawns().length === 2, 3000, "the fresh encoder");
        await t.flowing("its pictures");
        const [first, second] = t.times();
        assert(second - first < 700, "no visible delay: " + (second - first) + " ms from start to start");
        eq(t.spawns()[1], t.spawns()[0], "the same command again, the GPU keeps scaling");
        await sleep(2500); // past the watchdog and a stall
        eq([t.spawns().length, t.ended().length], [2, 0], "and it stays");
        eq([t.said("the encoder lost the camera"), t.said("starting the encoder afresh")], [1, 1], "the log says so");
    }));
test("lost camera: one fresh try, then the page is told and takes the camera", () =>
    lostScenario(["lost", "lost", "ok"], async t => {
        await t.start();
        await until(() => t.ended().length, 5000, "ENDED");
        await sleep(800);
        eq([t.spawns().length, t.ended().length], [2, 1], "two encoders, ended once");
        eq(t.ended()[0].a[0], 0, "exit code");
        assert(t.ended()[0].a[1].includes("VIDIOC_DQBUF"), "with ffmpeg's reason: " + t.ended()[0].a[1]);
        eq(t.said("the encoder lost the camera again"), 1, "the log says that it was the second time");
    }));
test("lost camera: before the first picture too, and the GPU is not blamed for it", () =>
    lostScenario(["early", "ok"], async t => {
        await t.start();
        await t.flowing("pictures");
        eq([t.scalers(), t.ended().length], ["gpu,gpu", 0], "scalers");
    }));
test("lost camera: a GPU that gives no picture afterwards still makes way for the CPU, and it ends there", async () => {
    await lostScenario(["early", "silent", "ok"], async t => {
        await t.start();
        await t.flowing("pictures");
        eq([t.scalers(), t.ended().length], ["gpu,gpu,cpu", 0], "scalers");
    });
    await lostScenario(["early", "early", "early", "ok"], async t => {
        await t.start();
        await until(() => t.ended().length, 8000, "ENDED");
        await sleep(500);
        eq([t.scalers(), t.ended().length], ["gpu,gpu,cpu", 1], "no endless loop");
    });
});
test("lost camera: after a while of healthy pictures it gets a fresh try again", () =>
    lostScenario(["lost", "late", "ok"], async t => {
        await t.start();
        await until(() => t.spawns().length === 3, 8000, "the second fresh try");
        await t.flowing("pictures");
        eq(t.ended().length, 0, "not ended");
    }, { FRAME_CORD_HWENC_HEALTHY_MS: "300" }));
test("lost camera: every few seconds is not a start that keeps failing: the hardware encoder goes on", () =>
    lostScenario(["lost", "late", "late", "ok"], async t => {
        await t.start();
        await until(() => t.spawns().length === 4, 8000, "a fresh one each time");
        await t.flowing("pictures");
        eq(t.ended().length, 0, "not ended");
    }, { FRAME_CORD_HWENC_STALL_MS: "600" }));

test("lost camera: an encoder that stops for another reason goes straight to the page, as before", () =>
    lostScenario(["broken", "ok"], async t => {
        await t.start();
        await until(() => t.ended().length, 5000, "ENDED");
        await sleep(500);
        eq([t.spawns().length, t.ended()[0].a[0]], [1, 1], "no fresh try, its own exit code");
    }));
test("lost camera: while the quality changes, the new setting gets the fresh try and is not called failed", () =>
    lostScenario(["ok", "early", "ok"], async t => {
        await t.start();
        await t.flowing("first setting");
        eq(await t.start({ width: 640, height: 360, take: 1 }), true, "change");
        await t.flowing("the new setting's pictures", 1);
        const [, second, third] = t.spawns();
        eq([third, t.ended().length], [second, 0], "the new setting twice, nothing reported");
    }));
test("webcam: a quality change does not wait for Discord's own camera, which stays open", () =>
    lostScenario(["ok"], async t => {
        await t.start();
        await t.flowing("first setting");
        t.preview(true);
        const at = Date.now();
        eq(await t.start({ width: 640, height: 360, take: 1 }), true, "change");
        await until(() => t.spawns().length === 2, 3000, "the new setting's encoder");
        assert(t.times()[1] - at < 500, "at once: " + (t.times()[1] - at) + " ms");
        t.preview(false);
        await t.flowing("the new setting's pictures", 1);
        eq(t.ended().length, 0, "not ended");
    }));

test("preview: Go Live waits until our own page has let go of the camera, and no longer", () =>
    lostScenario(["ok"], async t => {
        t.preview(true);
        const starting = t.start();
        await sleep(400);
        eq(t.spawns().length, 0, "no ffmpeg while the preview has the camera");
        t.preview(false);
        const at = Date.now();
        eq(await starting, true, "started");
        await until(() => t.spawns().length, 3000, "ffmpeg");
        assert(t.times()[0] - at < 300, "right after it: " + (t.times()[0] - at) + " ms");
        await t.flowing("pictures");
        eq([t.spawns().length, t.ended().length], [1, 0], "one encoder is enough");
        eq(t.said("for the page to let go of the camera"), 1, "the log says that it waited");
        await t.start({ streamId: "t" });
        eq(t.said("for the page to let go of the camera"), 1, "and nothing when it did not have to");
    }));
test("preview: a page that keeps the camera does not hold Go Live up for ever", () =>
    lostScenario(["ok"], async t => {
        t.preview(true);
        const at = Date.now();
        const starting = t.start();
        await until(() => t.spawns().length, 3000, "ffmpeg all the same");
        assert(Date.now() - at >= 500, "after the wait");
        eq([await starting, t.said("the page still has the camera open")], [true, 1], "started, and the log says why");
    }, { FRAME_CORD_CAMERA_LET_GO_MS: "500" }));
test("preview: the fresh try waits for it too; a stop meanwhile, or a change, leaves nothing to start late", async () => {
    const opened = async t => { // the preview opens while the stream runs, which ends the encoder
        await t.start();
        t.preview(true);
        await until(() => t.said("the encoder lost the camera"), 3000, "lost");
        await sleep(200);
        eq(t.spawns().length, 1, "it waits");
    };
    await lostScenario(["lost", "ok"], async t => {
        await opened(t);
        t.preview(false);
        await t.flowing("pictures");
        eq([t.spawns().length, t.ended().length], [2, 0], "one fresh encoder");
    });
    await lostScenario(["lost", "ok"], async t => {
        await opened(t);
        await t.stop();
        t.preview(false);
        await sleep(400);
        eq(t.spawns().length, 1, "stopped: nothing new");
    });
    await lostScenario(["lost", "ok"], async t => {
        await opened(t);
        const changing = t.start({ width: 640, height: 360, take: 1 });
        t.preview(false);
        eq(await changing, true, "changed");
        await t.flowing("pictures of the change", 1);
        await sleep(300);
        eq(t.spawns().length, 2, "one encoder, the change's");
        assert(t.spawns()[1].includes("w=640:h=360"), t.spawns()[1]);
    });
});

test("the Vesktop version we show is the one we are built on", () => {
    const upstream = fs.readFileSync(new URL("../UPSTREAM", import.meta.url), "utf8");
    const shown = fs.readFileSync(path.join(src, "src/shared/vesktopVersion.ts"), "utf8");
    eq(/VESKTOP_VERSION = "(.+)"/.exec(shown)[1], /^VESKTOP_TAG=v(.+)$/m.exec(upstream)[1], "src/shared/vesktopVersion.ts");
});
test("Vencord is told the Vesktop version, not ours: with ours it calls the app severely outdated at every start", async () => {
    const out = path.join(work, "preload.cjs");
    const esbuild = loader(src)("esbuild");
    await esbuild.build({
        entryPoints: [path.join(src, "src/preload/VesktopNative.ts")], bundle: true, platform: "node", format: "cjs",
        outfile: out, logLevel: "silent", external: ["electron/renderer"], define: { IS_DEV: "false" }
    });
    const { IpcEvents } = load();
    const ipcRenderer = { on() {}, off() {}, send() {}, invoke: async () => {}, sendSync: ch => (ch === IpcEvents.GET_VERSION ? "0.26.0" : undefined) };
    const m = { exports: {} };
    vm.runInNewContext(fs.readFileSync(out, "utf8"), {
        module: m, exports: m.exports, console, process, Buffer, setTimeout, clearTimeout,
        require: name => (name === "electron/renderer" ? { ipcRenderer } : req(name))
    });
    const { app } = m.exports.VesktopNative;
    // the comparison Vencord makes (its isVesktop version check), with the oldest versions it asks for
    const atLeast = v => app.getVersion().localeCompare(v, undefined, { numeric: true }) >= 0;
    eq([atLeast("1.6.9"), atLeast("1.7.0")], [true, true], "new enough for Vencord: " + app.getVersion());
    eq(app.getFrameCordVersion(), "0.26.0", "our own number has its own call");
});
test("stall: an encoder that stays silent after the camera is back is restarted", () =>
    cameraScenario(["stuck", "ok"], {}, async t => {
        t.camera(false);
        await sleep(3000);
        eq(t.spawns(), 1, "nothing while the camera is silent");
        t.camera(true);
        await until(() => t.spawns() === 2, 8000, "the restart");
        await t.flowing("pictures from the new encoder");
        eq(t.ended(), 0, "not ended");
    }));
test("stall: a restarted encoder is not given up on while the camera is silent", () =>
    cameraScenario(["brief", "late"], {}, async t => {
        await until(() => t.spawns() === 2, 8000, "the restart");
        t.camera(false); // before the new one has delivered anything
        await sleep(4000); // past its watchdog
        eq([t.spawns(), t.ended()], [2, 0], "still there");
        t.camera(true);
        await t.flowing("its pictures");
        eq(t.ended(), 0, "not ended");
    }));
test("stall: after a while of healthy pictures a later stall gets a restart again", () =>
    cameraScenario(["brief", "brief", "ok"], { FRAME_CORD_HWENC_HEALTHY_MS: "600" }, async t => {
        await until(() => t.spawns() === 3, 15_000, "the second restart");
        await t.flowing("pictures from the third");
        eq(t.ended(), 0, "not ended");
    }));
test("stall: a camera that cannot be asked is taken to deliver (no frozen picture for ever)", () =>
    cameraScenario(["brief", "brief"], {}, async t => {
        t.breakAsking();
        await until(() => t.ended() === 1, 15_000, "ENDED");
        eq(t.spawns(), 2, "after one restart");
    }));
test("args: asking the camera whether it delivers reads a few pictures from the device and keeps none", async () => {
    const c = load({});
    eq(c.cameraProbeArgs("/dev/video99", {}).join(" "),
        "-hide_banner -loglevel error -f v4l2 -i /dev/video99 -an -frames:v 10 -f null -", "args");
});
test("args: 1080p is padded to 1088, cropped back and marked H.264 level 4; 720p is left as the encoder says", async () => {
    const c = load({ FRAME_CORD_HWENC_CODEC: "libx264" });
    const bsf = (width, height) => {
        const a = c.buildFfmpegArgs("/dev/x", { width, height, fps: 30, bitrate: c.streamBitrate(width, height, 30), scaler: "cpu" }, {});
        return a[a.indexOf("-bsf:v") + 1];
    };
    assert(/h264_metadata=aud=insert:level=4:(crop_right=0:)?crop_bottom=8/.test(bsf(1920, 1080)), bsf(1920, 1080));
    assert(!bsf(1280, 720).includes("level="), bsf(1280, 720));
    eq(c.streamBitrate(1920, 1080, 30), 4976640, "0.08 bits per pixel and frame");
    // through the real ffmpeg: what a viewer's decoder is told
    const env = { FRAME_CORD_HWENC_INPUT: "-f lavfi -i testsrc2=size=1920x1080:rate=72 -t 0.2", FRAME_CORD_HWENC_EXTRA: "-preset ultrafast -level 3.1" };
    const file = path.join(tmpdir(), "1080.h264");
    fs.writeFileSync(file, await runFfmpeg(c.buildFfmpegArgs("/dev/x", { width: 1920, height: 1080, fps: 30, bitrate: 5e6, scaler: "cpu" }, env)));
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height,level", "-of", "csv=p=0", file], { encoding: "utf8" });
    eq(probe.stdout.trim(), "1920,1080,40", "width, height, level");
});
test("launch screen: makes way once, as soon as Discord is there, and at the latest after the limit", async () => {
    const c = load();
    const run = async (isThere, limitMs = 400) => {
        let reveals = 0;
        const t0 = Date.now();
        let at = 0;
        c.revealWhen(isThere, () => { reveals++; at = Date.now() - t0; }, { limitMs, pollMs: 20 });
        await sleep(limitMs + 150);
        return { reveals, at };
    };
    let asked = 0;
    const there = await run(async () => ++asked >= 3);
    eq(there.reveals, 1, "once");
    assert(there.at < 300, "when it is there, not at the limit: " + there.at);
    eq(asked, 3, "no more polling afterwards");
    for (const [what, isThere] of [
        ["never there", async () => false],
        ["not true, only truthy", async () => "yes"],
        ["rejects", async () => { throw new Error("no page"); }],
        ["throws at once", () => { throw new Error("window destroyed"); }],
        ["no answer", () => new Promise(() => {})]
    ]) {
        const r = await run(isThere);
        eq(r.reveals, 1, what + ": once");
        assert(r.at >= 390, what + ": at the limit, not before: " + r.at);
    }
});
test("licence: the changed settings icon keeps the line of the people who wrote the file", () => {
    const head = fs.readFileSync(path.join(src, "src/renderer/components/SettingsIcon.tsx"), "utf8").split("*/")[0];
    assert(head.includes("Copyright (c) 2026 Vendicated and Vesktop contributors"), head);
});
test("run-shortcut: the command the settings show is the installed app's own binary", () => {
    const read = file => fs.readFileSync(file, "utf8");
    const installer = read(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tools/install.sh"));
    const base = /^BASE="\$HOME([^"]*)"$/m.exec(installer)[1];
    const app = /^APP="\$BASE([^"]*)"$/m.exec(installer)[1];
    const shown = /const COMMAND = "([^"]*)";/.exec(read(path.join(src, "src/renderer/globalShortcuts/ShortcutSettings.tsx")))[1];
    eq(shown, "~" + base + app, "command");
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

// ---- the GPU shows its colours before it scales a stream --------------------------------------
/** NV12 of the check's stripes, from this table and not from the app's own sums. */
const STRIPES_NV12 = [[235, 128, 128], [63, 102, 240], [173, 42, 26], [32, 240, 118], [126, 128, 128], [153, 111, 151]];
function stripes(width, height, colours = STRIPES_NV12) {
    const b = Buffer.alloc(width * height * 1.5);
    const at = x => colours[Math.floor((x * colours.length) / width)];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) b[y * width + x] = at(x)[0];
    for (let y = 0; y < height / 2; y++) for (let x = 0; x < width; x++) b[width * (height + y) + x] = at(x & ~1)[1 + (x & 1)];
    return b;
}
// what 0.27.0 made of them: green taken for red, the rest lost
const RED_ONLY = [[63, 102, 240], [16, 128, 128], [63, 102, 240], [16, 128, 128], [39, 115, 184], [43, 113, 194]];
const HD = { width: 1280, height: 720 };
test("colour check: the right stripes pass at every size; the red picture, swapped colours, a sheared or a short one do not", () => {
    for (const [w, h] of [[854, 480], [1280, 720], [1920, 1080]]) eq(core.colourCheckFault(stripes(w, h), { width: w, height: h }), null, `right at ${w}`);
    const off = d => STRIPES_NV12.map(c => c.map(v => Math.max(0, Math.min(255, v + d))));
    eq([core.colourCheckFault(stripes(1280, 720, off(2)), HD), core.colourCheckFault(stripes(1280, 720, off(-2)), HD)], [null, null], "rounding is no fault");
    const red = core.colourCheckFault(stripes(1280, 720, RED_ONLY), HD);
    assert(red.startsWith("white is 63,102,240 instead of 235,128,128; red is 16,128,128 instead of "), "the red picture: " + red);
    assert(core.colourCheckFault(stripes(1280, 720, STRIPES_NV12.map(([y, u, v]) => [y, v, u])), HD), "blue and red swapped");
    assert(core.colourCheckFault(stripes(1280, 720, STRIPES_NV12.map(([y]) => [y, 128, 128])), HD), "no colour at all");
    assert(core.colourCheckFault(stripes(1280, 720, STRIPES_NV12.map(([y]) => [y, 102, 240])), HD), "brightness right, everything reddish");
    const sheared = stripes(1280, 720), row = Buffer.alloc(1280);
    for (let y = 0; y < 720; y++) { const x = (y * 6) % 1280; sheared.copy(row, 0, y * 1280, (y + 1) * 1280); Buffer.concat([row.subarray(x), row.subarray(0, x)]).copy(sheared, y * 1280); }
    assert(core.colourCheckFault(sheared, HD), "sheared");
    assert(/^1000 bytes instead of 1382400$/.test(core.colourCheckFault(Buffer.alloc(1000), HD)), "short");
});
if (gpuWorks)
    test("colour check: a real ffmpeg passes it with the stream's own chain, and fails it with 0.27.0's and frame.24's", () => {
        const run = change => {
            const a = core.colourCheckArgs(HD), i = a.indexOf("-vf") + 1;
            a[i] = change(a[i]);
            const r = spawnSync(GPU_FFMPEG, a.filter(x => a[i].includes("format=rgb0") || x !== "-noauto_conversion_filters"), { input: core.colourCheckPicture(), maxBuffer: 1 << 24 });
            return r.status === 0 ? core.colourCheckFault(r.stdout, HD) : "exit " + r.status + " " + r.stderr;
        };
        const stream = core.buildFfmpegArgs("/dev/v", { ...HD, fps: 30, bitrate: 1e6 }, {});
        assert(stream[stream.indexOf("-vf") + 1].startsWith("fps=30," + core.colourCheckArgs(HD).at(core.colourCheckArgs(HD).indexOf("-vf") + 1)), "the check runs the stream's own filters");
        eq(run(vf => vf), null, "as the app does it");
        assert(/white is 63,102,240/.test(run(vf => vf.replace("scale,format=rgb0,", ""))), "0.27.0: only red");
        assert(/red is 16,128,240/.test(run(vf => vf.replace("setparams=colorspace=bt709,", ""))), "frame.24: no matrix");
    });
/** Go Live through the IPC handlers with an ffmpeg whose GPU answers the check like `answer` says. */
function checkScenario(answer, extra = {}) {
    const dir = tmpdir(), sender = fakeSender(41), f = path.join(dir, "ffmpeg.sh");
    fs.writeFileSync(path.join(dir, "answer"), answer);
    fs.writeFileSync(path.join(dir, "right"), stripes(1280, 720));
    fs.writeFileSync(path.join(dir, "wrong"), stripes(1280, 720, RED_ONLY));
    fs.writeFileSync(f, `#!/bin/bash
case "$*" in *-encoders*) echo " V..... h264_v4l2m2m"; exit 0;; esac
case "$*" in *"-i pipe:0"*) echo $$ > "${dir}/check.pid";; esac
echo "$*" >> "${dir}/spawns.log"
case "$*" in *"-i pipe:0"*) case $(cat "${dir}/answer") in
    hang) exec sleep 60;;
    refuse) echo "no such format" >&2; exit 234;;  # without reading the picture
    nothing) exit 0;;
    slow) sleep 1.2;;&
    wrong) cat > "${dir}/asked-with"; exec cat "${dir}/wrong";;
    *) cat > "${dir}/asked-with"; exec cat "${dir}/right";;
esac;; esac
exec sleep 60
`, { mode: 0o755 });
    const c = load({ FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_CHECK_MS: "700", XDG_CURRENT_DESKTOP: "", ...extra });
    c.enc.registerFrameEncoder();
    const lines = () => (fs.existsSync(path.join(dir, "spawns.log")) ? fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n") : []);
    return {
        c, dir, answer: a => fs.writeFileSync(path.join(dir, "answer"), a),
        /** starts a stream: how often the GPU was asked for it, and what scales it */
        async live(o = {}) {
            const n = lines().length;
            const ok = await c.handlers.get(IPC.START)({ sender }, { width: 640, height: 360, fps: 30, streamId: "s", ...o });
            const runsOf = ls => ls.filter(l => !l.includes("-i pipe:0"));
            if (ok) await until(() => runsOf(lines().slice(n)).length, 8000, "the stream's ffmpeg");
            await sleep(150);  // nothing more may come
            const now = lines().slice(n), runs = runsOf(now);
            return [ok, now.length - runs.length, runs.map(l => (l.includes("scale_vulkan") ? "gpu" : l.includes("scale=") ? "cpu" : l)).join()];
        },
        stopStream: () => c.handlers.get(IPC.STOP)({ sender }, "s"), lines,
        probe: () => c.handlers.get("FC_HWENC_PROBE")({ sender })
    };
}
test("colour check: the GPU scales after it has shown the right colours, and is asked once", async () => {
    const s = checkScenario("right");
    try {
        eq(await s.live(), [true, 1, "gpu"], "first stream");
        eq(fs.statSync(path.join(s.dir, "asked-with")).size, 1920 * 1080 * 3, "it got the whole picture");
        eq(await s.live({ width: 1280, height: 720 }), [true, 0, "gpu"], "the next one starts at once");
        eq(await s.live({ width: 320, height: 180, take: 1 }), [true, 0, "gpu"], "a change does not ask");
    } finally { s.c.enc.stop(); }
});
test("colour check: wrong colours, and the CPU scales every stream and every change; the GPU is not asked again", async () => {
    const s = checkScenario("wrong");
    try {
        eq(await s.live(), [true, 1, "cpu"], "first stream");
        eq(await s.live({ width: 320, height: 180, take: 1 }), [true, 0, "cpu"], "a change keeps the CPU");
        s.answer("right");
        eq(await s.live(), [true, 0, "cpu"], "next stream");
    } finally { s.c.enc.stop(); }
});
test("colour check: it runs while the dialog is open, so the stream does not wait for it; never two at once", async () => {
    const s = checkScenario("slow", { FRAME_CORD_HWENC_CHECK_MS: "5000" });
    try {
        const at = Date.now();
        eq([await s.probe(), await s.probe()], [{ ok: true }, { ok: true }], "the dialog's question");
        assert(Date.now() - at < 900, "which does not wait either");
        eq(await s.live(), [true, 0, "gpu"], "picked quickly: the stream waits for the one that runs");
        eq(s.lines().filter(l => l.includes("-i pipe:0")).length, 1, "asked once");
        const again = Date.now();
        eq(await s.live(), [true, 0, "gpu"], "next one");
        assert(Date.now() - again < 600, "at once");
    } finally { s.c.enc.stop(); }
});
test("colour check: a GPU that refuses or hangs: the CPU scales this stream, the next one asks again", async () => {
    const s = checkScenario("refuse");
    try {
        eq(await s.live(), [true, 1, "cpu"], "refused");
        s.answer("nothing");
        eq(await s.live(), [true, 1, "cpu"], "no picture");
        s.answer("hang");
        const at = Date.now();
        eq(await s.live(), [true, 1, "cpu"], "hangs");
        assert(Date.now() - at < 2500, "given up in time");
        s.answer("right");
        eq(await s.live(), [true, 1, "gpu"], "works now");
    } finally { s.c.enc.stop(); }
});
test("colour check: a stream stopped or replaced while the GPU is being asked starts nothing late", async () => {
    const s = checkScenario("slow", { FRAME_CORD_HWENC_CHECK_MS: "5000" });
    try {
        const first = s.live();
        await sleep(300);
        s.stopStream();
        eq(await first, [false, 1, ""], "stopped");
        s.c.enc.stop();
        eq(await s.live({ streamId: "t" }), [true, 0, "gpu"], "the answer still counts for the next one");
    } finally { s.c.enc.stop(); }
});
test("colour check: the app quits while the GPU is being asked: it is ended at once, also without setpriv", async () => {
    for (const extra of [{}, { FRAME_CORD_SETPRIV: "/nonexistent/setpriv" }]) {
        const s = checkScenario("hang", { FRAME_CORD_HWENC_CHECK_MS: "60000", ...extra });
        await s.probe();
        await until(() => s.lines().length, 8000, "the check");
        const pid = Number(fs.readFileSync(path.join(s.dir, "check.pid"), "utf8"));
        assert(alive(pid), "it runs");
        s.c.appEvents["before-quit"].forEach(quit => quit());
        if (!(await gone(pid, 2000))) { process.kill(pid, "SIGKILL"); throw new Error("still running 2 s after the app quit"); }
    }
});
test("colour check: not for a stream that the CPU scales anyway, nor with filters of one's own", async () => {
    for (const [extra, want] of [[{ FRAME_CORD_HWENC_SCALER: "cpu" }, "cpu"], [{ FRAME_CORD_HWENC_VF: "scale=640:360" }, "cpu"]]) {
        const s = checkScenario("wrong", extra);
        try { eq(await s.live(), [true, 0, want], JSON.stringify(extra)); } finally { s.c.enc.stop(); }
    }
});

// ---- a change of quality during a stream (main process) ----------------------------------------
/** A running stream through the IPC handlers, and a change asked for it. */
async function changeScenario(input, extra = {}) {
    const dir = tmpdir(), sender = fakeSender(31);
    const f = path.join(dir, "ffmpeg.sh");
    // the question to the camera (it delivers, unless it is off) is answered at once; a run at 320 wide can be made to say nothing
    fs.writeFileSync(f, `#!/bin/bash
case "$*" in *"-f null"*) [ -e "${dir}/camera-off" ] && touch "${dir}/asked-off" && exec sleep 60; exit 0;; esac
echo $$ >> "${dir}/pids"
echo "$*" >> "${dir}/spawns.log"
case "$*" in *scale=320:*) [ -e "${dir}/silent" ] && exec sleep 60;; esac
exec /usr/bin/ffmpeg "$@"
`, { mode: 0o755 });
    const c = load({ FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: input, FRAME_CORD_HWENC_CODEC: "libx264",
        FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_SCALER: "cpu", XDG_CURRENT_DESKTOP: "", ...extra });
    c.enc.registerFrameEncoder();
    const start = o => c.handlers.get(IPC.START)({ sender }, o);
    const units = take => sender.sent.filter(m => m.ch === IPC.AU && m.a[3] === take);
    await start({ width: 640, height: 360, fps: 30, streamId: "s" });
    await until(() => units(0).length, 10000, "running");
    const spawns = () => fs.readFileSync(path.join(dir, "spawns.log"), "utf8").trim().split("\n");
    return { c, dir, sender, start, units, spawns };
}
test("change: the old encoder is gone before the new one starts, which runs at the new size and rate", async () => {
    const s = await changeScenario(LONG);
    try {
        const old = pids(s.dir)[0];
        eq(await s.start({ width: 320, height: 180, fps: 60, streamId: "s", take: 1 }), true, "started");
        assert(!alive(old), "old ffmpeg gone when start() answers");
        await until(() => s.units(1).length, 10000, "units of the new run");
        assert(s.units(1)[0].a[1], "a keyframe first");
        const types = nalTypes(s.units(1)[0].a[0]);
        assert(types.includes(7) && types.includes(8), "with SPS and PPS: " + types);
        const [first, second] = s.spawns();
        assert(first.includes("scale=640:360") && second.includes("scale=320:180") && second.includes("fps=60") && second.includes("-g 60"), second);
        assert(second.includes("-b:v 2500000"), "bitrate for the new size: " + second);
        eq(s.sender.sent.filter(m => m.ch === IPC.ENDED).length, 0, "no end reported for the replaced one");
    } finally { s.c.enc.stop(); }
});
test("change: a setting that gives no picture is given up once, and going back works", async () => {
    const s = await changeScenario(LONG, { FRAME_CORD_HWENC_WATCHDOG_MS: "700", FRAME_CORD_HWENC_STALL_MS: "600" });
    try {
        fs.writeFileSync(path.join(s.dir, "silent"), "");
        await s.start({ width: 320, height: 180, fps: 30, streamId: "s", take: 1 });
        await until(() => s.sender.sent.some(m => m.ch === IPC.ENDED), 15000, "given up");
        eq(s.spawns().length, 2, "no retries of the silent setting");
        eq(await s.start({ width: 640, height: 360, fps: 30, streamId: "s", take: 2 }), true, "back");
        await until(() => s.units(2).length, 10000, "pictures again");
    } finally { s.c.enc.stop(); }
});
/** Makes the running ffmpeg hang without ending. */
const hang = s => process.kill(pids(s.dir).at(-1), "SIGSTOP");
test("change: a setting that has worked keeps its one restart through a camera pause", async () => {
    const s = await changeScenario(LONG, { FRAME_CORD_HWENC_WATCHDOG_MS: "700", FRAME_CORD_HWENC_STALL_MS: "600" });
    const off = path.join(s.dir, "camera-off");
    try {
        await s.start({ width: 320, height: 180, fps: 30, streamId: "s", take: 1 });
        await until(() => s.units(1).length, 10000, "the new setting works");
        fs.writeFileSync(off, "");
        hang(s);
        await until(() => fs.existsSync(path.join(s.dir, "asked-off")), 10000, "the camera was asked and gave nothing");
        await sleep(300);
        fs.writeFileSync(path.join(s.dir, "silent"), ""); // the ones to come give nothing
        fs.rmSync(off);
        await until(() => s.sender.sent.some(m => m.ch === IPC.ENDED), 20000, "given up in the end");
        eq(s.spawns().length, 4, "stream, change, afresh after the pause, one restart");
    } finally { s.c.enc.stop(); }
});
test("change: a restart that was used up before does not count for the new setting", async () => {
    const s = await changeScenario(LONG, { FRAME_CORD_HWENC_WATCHDOG_MS: "3000", FRAME_CORD_HWENC_STALL_MS: "600" });
    try {
        hang(s);
        await until(() => s.spawns().length === 2, 10000, "restarted");
        await s.start({ width: 320, height: 180, fps: 30, streamId: "s", take: 1 });
        await until(() => s.units(1).length, 10000, "the new setting works");
        hang(s);
        await until(() => s.spawns().length === 4, 10000, "restarted as well");
        const before = s.units(1).length;
        await until(() => s.units(1).length > before + 5, 10000, "pictures again");
        eq(s.sender.sent.filter(m => m.ch === IPC.ENDED).length, 0, "the stream goes on");
    } finally { s.c.enc.stop(); }
});
test("change: refused for another stream or a stopped one, and cancelled by a stop meanwhile", async () => {
    const s = await changeScenario(LONG);
    try {
        eq(await s.start({ width: 320, height: 180, fps: 30, streamId: "older", take: 1 }), false, "another id");
        eq(await s.c.handlers.get(IPC.START)({ sender: fakeSender(32) }, { width: 320, height: 180, fps: 30, streamId: "s", take: 1 }), false, "another page");
        assert(alive(pids(s.dir)[0]), "the running one untouched");
        const changing = s.start({ width: 320, height: 180, fps: 30, streamId: "s", take: 1 });
        await s.c.handlers.get(IPC.STOP)({ sender: s.sender }, "s");
        eq(await changing, false, "cancelled");
        await sleep(300);
        eq(s.spawns().length, 1, "nothing new spawned");
        eq(await s.start({ width: 320, height: 180, fps: 30, streamId: "s", take: 2 }), false, "stopped stays stopped");
    } finally { s.c.enc.stop(); }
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


// ---- ffmpeg dies with the app (setpriv --pdeathsig, process group) ------------------------
import { execFileSync, spawn as nodeSpawn, spawnSync } from "node:child_process";
const hasSetpriv = spawnSync("setpriv", ["--pdeathsig", "KILL", "--", "true"]).status === 0;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid, ms) { const t0 = Date.now(); while (alive(pid)) { if (Date.now() - t0 > ms) return false; await sleep(25); } return true; }
/** Runs the main-side start logic in a plain Node process (no Electron) with a fake ffmpeg that sleeps. */
async function runChild(extraEnv, arg) {
    const dir = tmpdir();
    const fake = path.join(dir, "ffmpeg-sleeper.sh");
    // helper: a grandchild in the same group, to see whether the whole group is killed
    fs.writeFileSync(fake, `#!/bin/bash\necho $$ > "${dir}/ffmpeg.pid"\nsleep 300 &\necho $! > "${dir}/helper.pid"\nwait\n`, { mode: 0o755 });
    const child = nodeSpawn(process.execPath, [path.join(here, "pdeathsig-child.cjs"), bundlePath, arg ?? ""], {
        env: { ...process.env, FRAME_CORD_FFMPEG: fake, ...extraEnv }, stdio: ["ignore", "pipe", "inherit"]
    });
    let out = ""; child.stdout.on("data", d => (out += d));
    const exited = new Promise(r => child.on("exit", r));
    await until(() => fs.existsSync(path.join(dir, "helper.pid")) && fs.readFileSync(path.join(dir, "helper.pid"), "utf8").trim(), 5000, "fake ffmpeg to start");
    const pid = Number(fs.readFileSync(path.join(dir, "ffmpeg.pid"), "utf8"));
    const helper = Number(fs.readFileSync(path.join(dir, "helper.pid"), "utf8"));
    return { child, pid, helper, exited, out: () => out };
}
test("ffmpeg: parent SIGKILLed -> fake ffmpeg is gone within 2 s (setpriv --pdeathsig)", async () => {
    if (!hasSetpriv) { console.log("      (skipped: no setpriv here)"); return; }
    const r = await runChild({});
    assert(alive(r.pid), "fake ffmpeg is running");
    r.child.kill("SIGKILL");
    await r.exited;
    const ok = await gone(r.pid, 2000);
    if (!ok) { process.kill(r.pid, "SIGKILL"); }
    process.kill(r.helper, "SIGKILL"); // the helper isn't the direct child, clean it up
    assert(ok, "fake ffmpeg still alive 2 s after its parent was SIGKILLed");
});
test("ffmpeg: without setpriv it still starts (plain spawn) and stop() kills the whole process group", async () => {
    const r = await runChild({ FRAME_CORD_SETPRIV: "/nonexistent/setpriv" }, "stop");
    await r.exited;
    assert(r.out().includes("STOPPED"), "child ran stop()");
    const a = await gone(r.pid, 2000), b = await gone(r.helper, 2000);
    for (const p of [r.pid, r.helper]) try { process.kill(p, "SIGKILL"); } catch {}
    assert(a, "ffmpeg gone after stop()");
    assert(b, "helper in the same group gone after stop()");
});
test("ffmpeg: with setpriv, stop() also kills the group", async () => {
    if (!hasSetpriv) return;
    const r = await runChild({}, "stop");
    await r.exited;
    const a = await gone(r.pid, 2000), b = await gone(r.helper, 2000);
    for (const p of [r.pid, r.helper]) try { process.kill(p, "SIGKILL"); } catch {}
    assert(a && b, "ffmpeg and helper gone after stop()");
});
test("ffmpegCommand: setpriv prefix only when available", () => {
    const c = load();
    eq(c.ffmpegCommand("ffmpeg", ["-i", "x"], "setpriv"), { cmd: "setpriv", args: ["--pdeathsig", "KILL", "--", "ffmpeg", "-i", "x"] }, "with");
    eq(c.ffmpegCommand("ffmpeg", ["-i", "x"], null), { cmd: "ffmpeg", args: ["-i", "x"] }, "without");
});

// ---- camera on demand: state machine with injected exec / fs / clock ---------------------
function camHarness(over = {}, opts = {}) {
    const c = load();
    const h = {
        t: 0, timers: [], calls: [], logs: [], marker: false, active: true, hasUnit: true, hasSystemctl: true,
        device: "/dev/video99", readable: true, users: [], failStart: false, failStop: false, ...over
    };
    const deps = {
        exec: async (cmd, args) => {
            h.calls.push([cmd, ...args].join(" "));
            if (!h.hasSystemctl) return { code: -1, stdout: "" };
            const verb = args[1];
            if (verb === "cat") return { code: h.hasUnit ? 0 : 1, stdout: "" };
            if (verb === "is-active") return { code: h.active ? 0 : 3, stdout: "" };
            if (verb === "stop") {
                if (h.holdStop) await new Promise(r => (h.releaseStop = r)); // a stop that is still running
                if (h.failStop) return { code: 1, stdout: "" }; h.active = false; return { code: 0, stdout: "" };
            }
            if (verb === "start") { if (h.failStart) return { code: 1, stdout: "" }; h.active = true; return { code: 0, stdout: "" }; }
            return { code: 1, stdout: "" };
        },
        execSync: (cmd, args) => { h.calls.push("sync " + [cmd, ...args].join(" ")); if (args[1] === "start") h.active = true; return { code: 0, stdout: "" }; },
        findDevice: () => h.device, isReadable: () => h.readable, consumers: () => h.users,
        producing: () => h.t >= (h.producerAt ?? Infinity),
        markerExists: () => h.marker, writeMarker: () => (h.marker = true), removeMarker: () => (h.marker = false),
        now: () => h.t,
        sleep: ms => new Promise(r => h.timers.push({ at: h.t + ms, fn: r })),
        setTimer: (fn, ms) => { const t = { at: h.t + ms, fn }; h.timers.push(t); return t; },
        clearTimer: t => { h.timers = h.timers.filter(x => x !== t); },
        log: m => h.logs.push(m)
    };
    h.cam = new c.CameraOnDemand(deps, { gamescope: true, disabled: false, ...opts });
    /** advance the fake clock, running due timers (and letting promises settle in between) */
    h.advance = async ms => {
        const end = h.t + ms;
        for (;;) {
            for (let i = 0; i < 5; i++) await Promise.resolve();
            await sleep(0);
            const due = h.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            h.timers = h.timers.filter(x => x !== due);
            h.t = Math.max(h.t, due.at);
            due.fn();
        }
        h.t = end;
        await sleep(0);
    };
    h.stops = () => h.calls.filter(c => c.endsWith(" stop steamvr-v4l2cam")).length;
    h.starts = () => h.calls.filter(c => c.includes(" start steamvr-v4l2cam")).length;
    return h;
}
test("camera: idle at start -> stopped, marker written, decision logged", async () => {
    const h = camHarness();
    await h.cam.init();
    eq(h.stops(), 1, "stop calls"); assert(h.marker, "marker"); assert(!h.active, "service inactive");
    assert(h.logs.some(l => l.startsWith("[FrameCord] camera stopped")), "logged");
});
test("camera: device already open by another process -> left running, no marker", async () => {
    const h = camHarness({ users: [4242] });
    await h.cam.init();
    eq(h.stops(), 0, "no stop"); assert(!h.marker, "no marker"); assert(h.active, "still active");
    assert(h.logs.some(l => l.includes("camera left running: in use by pid 4242")), "logged");
    // and it is never touched later
    await h.cam.ensure(); h.cam.release(); await h.advance(60000);
    eq(h.stops() + h.starts(), 0, "no start/stop ever");
});
test("camera: service not running at start, or no unit / systemctl / not gamescope / disabled -> nothing happens", async () => {
    let h = camHarness({ active: false }); await h.cam.init();
    eq(h.stops(), 0, "inactive: no stop"); assert(!h.marker, "inactive: no marker");
    h = camHarness({ hasUnit: false }); await h.cam.init(); eq(h.stops(), 0, "no unit"); assert(!h.cam.isEnabled, "no unit: disabled");
    h = camHarness({ hasSystemctl: false }); await h.cam.init(); eq(h.stops(), 0, "no systemctl");
    h = camHarness({}, { gamescope: false }); await h.cam.init(); eq(h.calls.length, 0, "not gamescope: no commands at all");
    assert(h.logs.some(l => l.includes("not in gamescope")), "not gamescope logged");
    h = camHarness({}, { disabled: true }); await h.cam.init(); eq(h.calls.length, 0, "disabled: no commands at all");
    assert(h.logs.some(l => l.includes("FRAME_CORD_CAMERA_ONDEMAND=0")), "disabled logged");
    // ensure/release are harmless no-ops
    eq(await h.cam.ensure(), true, "ensure ok when off"); h.cam.release(); eq(h.calls.length, 0, "still nothing");
});
test("camera: ensure starts it, waits for the device, removes the marker; release -> stop after 20 s grace", async () => {
    const h = camHarness(); await h.cam.init();
    let ready = null; const p = h.cam.ensure().then(v => (ready = v));
    await h.advance(1000);
    eq(ready, null, "not ready before the settle time"); eq(h.starts(), 1, "started"); assert(!h.marker, "marker removed");
    await h.advance(3000);
    eq(ready, true, "ready"); await p;
    h.cam.release();
    await h.advance(19000); eq(h.stops(), 1, "still running within grace (only the initial stop)"); assert(h.active, "active in grace");
    await h.advance(1500);
    eq(h.stops(), 2, "stopped again after grace"); assert(h.marker, "marker rewritten"); assert(!h.active, "inactive");
});
test("camera: use within the grace period cancels the stop; refcount needs every user released", async () => {
    const h = camHarness(); await h.cam.init();
    const p = h.cam.ensure(); await h.advance(4000); await p;
    await h.cam.ensure(); // second user, already running: immediate
    eq(h.starts(), 1, "one start");
    h.cam.release(); await h.advance(30000); eq(h.stops(), 1, "one user left: not stopped");
    h.cam.release(); await h.advance(10000);
    await h.cam.ensure(); await h.advance(15000);
    eq(h.stops(), 1, "re-ensured inside grace: not stopped"); eq(h.starts(), 1, "and not restarted");
    h.cam.release(); await h.advance(21000); eq(h.stops(), 2, "stopped after the last release + grace");
});
test("camera: concurrent ensure calls share one start", async () => {
    const h = camHarness(); await h.cam.init();
    const a = h.cam.ensure(), b = h.cam.ensure(); await h.advance(4000);
    eq([await a, await b], [true, true], "both ready"); eq(h.starts(), 1, "one start");
});
test("camera: grace expiry with another process using the device -> not stopped, rechecked later", async () => {
    const h = camHarness(); await h.cam.init();
    const p = h.cam.ensure(); await h.advance(4000); await p;
    h.users = [777]; h.cam.release(); await h.advance(21000);
    eq(h.stops(), 1, "not stopped while in use"); assert(h.logs.some(l => l.includes("still in use by pid 777")), "logged");
    h.users = []; await h.advance(21000); eq(h.stops(), 2, "stopped once free");
});
test("camera: ensure waits at most 6 s when the device never shows up, and still returns", async () => {
    const h = camHarness(); await h.cam.init();
    h.device = null;
    let r = "pending"; h.cam.ensure().then(v => (r = v));
    await h.advance(5500); eq(r, "pending", "still waiting at 5.5 s");
    await h.advance(1000); eq(r, false, "gave up at 6 s"); assert(h.logs.some(l => l.includes("not ready")), "logged");
});
test("camera: device unlisted while stopped (v4l2loopback may drop it) -> start waits for it to appear", async () => {
    const h = camHarness(); await h.cam.init();
    h.device = null;
    let r = "pending"; h.cam.ensure().then(v => (r = v));
    await h.advance(4000); eq(r, "pending", "no device yet"); h.device = "/dev/video7";
    await h.advance(500); eq(r, true, "ready when the node appears"); assert(h.logs.some(l => l.includes("/dev/video7")), "node logged");
});
test("camera: failed start -> ensure returns false, marker stays so the launcher can retry", async () => {
    const h = camHarness(); await h.cam.init(); h.failStart = true;
    eq(await h.cam.ensure(), false, "false"); assert(h.marker, "marker kept"); assert(h.cam.isStopped, "still stopped");
});
test("camera: failed stop -> no marker, never owned", async () => {
    const h = camHarness({ failStop: true }); await h.cam.init();
    assert(!h.marker, "no marker"); const p = h.cam.ensure(); h.cam.release(); await h.advance(30000); await p;
    eq(h.stops(), 1, "only the initial attempt");
});
test("camera: restore on quit starts it and removes the marker; nothing to do when we never stopped it", async () => {
    let h = camHarness(); await h.cam.init(); h.cam.restore();
    assert(h.active, "running again"); assert(!h.marker, "marker removed"); assert(h.calls.includes("sync systemctl --user start steamvr-v4l2cam"), "sync start");
    h = camHarness({ users: [9] }); await h.cam.init(); h.cam.restore();
    eq(h.calls.filter(c => c.startsWith("sync")).length, 0, "not ours: untouched");
    h = camHarness(); await h.cam.init(); const p = h.cam.ensure(); await h.advance(4000); await p; h.cam.release();
    h.cam.restore(); await h.advance(60000); eq(h.stops(), 1, "pending grace timer cancelled by quit");
});
test("camera: a marker left by a killed run is adopted when the service is still stopped, dropped when it runs", async () => {
    let h = camHarness({ marker: true, active: false }); await h.cam.init();
    assert(h.cam.isStopped, "adopted"); const p = h.cam.ensure(); await h.advance(4000); await p; eq(h.starts(), 1, "starts on demand");
    h = camHarness({ marker: true, active: true }); await h.cam.init();
    assert(h.marker === true || h.stops() === 1, "stale marker handled (service idle -> stopped again)");
});
test("camera: findDeviceUsers scans /proc fds, ignores the v4l2cam producer and non-matching fds", () => {
    const c = load();
    const root = tmpdir();
    const mk = (pid, cmdline, links) => {
        fs.mkdirSync(path.join(root, String(pid), "fd"), { recursive: true });
        fs.writeFileSync(path.join(root, String(pid), "cmdline"), cmdline);
        links.forEach((l, i) => fs.symlinkSync(l, path.join(root, String(pid), "fd", String(i))));
    };
    mk(100, "ffmpeg\0-i\0/dev/video99\0", ["/dev/null", "/dev/video99"]);
    mk(101, "/usr/bin/steamvr-v4l2cam\0--device\0/dev/video99\0", ["/dev/video99"]);
    mk(102, "chrome\0", ["/dev/video98", "socket:[1]"]);
    mk(103, "gst-launch-1.0\0v4l2cam-feeder\0", ["/dev/video99"]);
    fs.mkdirSync(path.join(root, "self")); // not a pid
    eq(c.findDeviceUsers("/dev/video99", root, 0), [100], "only the ffmpeg consumer");
    eq(c.findDeviceUsers("/dev/video99", "/nonexistent", 0), [], "no /proc");
});


test("camera: the log says when during the wait the unit was up, the device there and the producer had it open", async () => {
    const h = camHarness({ active: false, marker: true, producerAt: 700 });
    await h.cam.init();
    const p = h.cam.ensure();
    await h.advance(4000);
    await p;
    eq(h.logs.at(-1), "[FrameCord] camera ready /dev/video99 after 3500 ms (unit active after 0 ms, device there after 0 ms, producer has it open after 750 ms)", "line");
    const asked = h.calls.filter(c => c.includes("is-active")).length;
    assert(asked <= 2, "the unit is not asked again once it is up: " + asked);
    const no = camHarness({ active: false, marker: true, device: null });
    await no.cam.init();
    const q = no.cam.ensure();
    await no.advance(7000);
    await q;
    assert(no.logs.at(-1).includes("unit active after 0 ms, device there: not seen, producer has it open: not seen"), no.logs.at(-1));
});
test("camera: the producer is found apart from the users", () => {
    const c = load();
    const root = tmpdir();
    for (const [pid, cmdline] of [[100, "ffmpeg"], [101, "steamvr-v4l2cam"]]) {
        fs.mkdirSync(path.join(root, String(pid), "fd"), { recursive: true });
        fs.writeFileSync(path.join(root, String(pid), "cmdline"), cmdline);
        fs.symlinkSync("/dev/video99", path.join(root, String(pid), "fd", "3"));
    }
    eq(c.findDeviceHolders("/dev/video99", root, 0), { users: [100], producers: [101] }, "holders");
});

// ---- renderer getUserMedia wrapper ---------------------------------------------------------
const wrapperJs = path.join(work, "cameraOnDemand.cjs");
(await import("./lib.mjs")).loader(src)("esbuild").buildSync({
    entryPoints: [path.join(src, "src/renderer/frame/cameraOnDemand.ts")], bundle: true, platform: "node", format: "cjs", outfile: wrapperJs, logLevel: "silent"
});
function fakeTrack() {
    const t = { ls: {}, stopped: false, addEventListener(n, f) { (t.ls[n] ??= []).push(f); }, stop() { t.stopped = true; }, clone() { return fakeTrack(); } };
    t.end = () => (t.ls.ended ?? []).forEach(f => f());
    return t;
}
function wrapperHarness(failGum = false, videoTracks = 1) {
    const events = [], tracks = [];
    const camera = { ensure: async () => { events.push("ensure"); return true; }, release: async () => { events.push("release"); } };
    const md = { getUserMedia: async () => {
        events.push("gum"); if (failGum) throw new Error("denied");
        for (let i = 0; i < videoTracks; i++) tracks.push(fakeTrack());
        return { getVideoTracks: () => tracks };
    } };
    req(wrapperJs).installCameraOnDemand(camera, md);
    return { events, tracks, md };
}
test("renderer: getUserMedia with video ensures first and releases when the track is stopped (once)", async () => {
    const h = wrapperHarness();
    await h.md.getUserMedia({ video: true });
    eq(h.events, ["ensure", "gum"], "ensure before gum");
    h.tracks[0].stop(); h.tracks[0].stop(); h.tracks[0].end();
    await sleep(0); eq(h.events, ["ensure", "gum", "release"], "one release");
});
test("renderer: released only when all video tracks / clones ended", async () => {
    const h = wrapperHarness(false, 2);
    await h.md.getUserMedia({ video: {} });
    const clone = h.tracks[0].clone();
    h.tracks[0].end(); h.tracks[1].end(); await sleep(0);
    eq(h.events.filter(e => e === "release").length, 0, "clone still live");
    clone.stop(); await sleep(0);
    eq(h.events.filter(e => e === "release").length, 1, "released after the clone");
});
test("renderer: audio-only untouched; failed getUserMedia releases", async () => {
    let h = wrapperHarness();
    await h.md.getUserMedia({ audio: true });
    eq(h.events, ["gum"], "audio only: no camera calls");
    h = wrapperHarness(true);
    let threw = false; try { await h.md.getUserMedia({ video: true }); } catch { threw = true; }
    assert(threw, "error propagates"); eq(h.events, ["ensure", "gum", "release"], "released on failure");
});


// ---- bug-hunt fixes: probe, stream ownership, camera races, log, listeners ---------------------
const IPC = { START: "FC_HWENC_START", STOP: "FC_HWENC_STOP", AU: "FC_HWENC_AU", ENDED: "FC_HWENC_ENDED", CAM_ENSURE: "FC_CAMERA_ENSURE", CAM_RELEASE: "FC_CAMERA_RELEASE" };
const { EventEmitter } = req("node:events");
const fakeSender = id => Object.assign(new EventEmitter(), { id, sent: [], send(ch, ...a) { this.sent.push({ ch, a }); }, isDestroyed: () => false });
/** ffmpeg stand-in that records its pid (the script becomes ffmpeg through exec) */
function pidFfmpeg(dir) {
    const f = path.join(dir, "ffmpeg-pid.sh");
    fs.writeFileSync(f, `#!/bin/bash\necho $$ >> "${dir}/pids"\nexec /usr/bin/ffmpeg "$@"\n`, { mode: 0o755 });
    return f;
}
const pids = dir => fs.existsSync(path.join(dir, "pids")) ? fs.readFileSync(path.join(dir, "pids"), "utf8").trim().split("\n").map(Number) : [];
const LONG = "-re -f lavfi -i testsrc2=size=640x360:rate=30 -t 60";
async function startEncoder(sender, id, dir) {
    const c = load({ FRAME_CORD_FFMPEG: pidFfmpeg(dir), FRAME_CORD_HWENC_INPUT: LONG, FRAME_CORD_HWENC_CODEC: "libx264",
        FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_SCALER: "cpu", XDG_CURRENT_DESKTOP: "" });
    c.enc.registerFrameEncoder();
    return c;
}
const begin = (c, sender, streamId) => c.handlers.get(IPC.START)({ sender }, { width: 640, height: 360, fps: 30, streamId });

test("probe: ffmpeg not usable is not remembered, a yes is; 'no such encoder' is final", async () => {
    const dir = tmpdir(); const f = path.join(dir, "ff.sh");
    let c = load({ FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: "x" });
    const r1 = await c.enc.probe();
    assert(!r1.ok && /not usable/.test(r1.reason), "first probe fails: " + JSON.stringify(r1));
    fs.writeFileSync(f, "#!/bin/bash\necho ' V..... h264_v4l2m2m  V4L2 mem2mem'\n", { mode: 0o755 });
    assert((await c.enc.probe()).ok, "retried and ok after ffmpeg became usable");
    fs.rmSync(f);
    assert((await c.enc.probe()).ok, "a yes stays cached");
    // definitive no: ffmpeg runs but lacks the encoder; fixing it later is not picked up in this session
    c = load({ FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: "x" });
    fs.writeFileSync(f, "#!/bin/bash\necho ' V..... libx264'\n", { mode: 0o755 });
    const no = await c.enc.probe();
    assert(!no.ok && /has no/.test(no.reason), "no encoder: " + JSON.stringify(no));
    fs.writeFileSync(f, "#!/bin/bash\necho ' V..... h264_v4l2m2m'\n", { mode: 0o755 });
    assert(!(await c.enc.probe()).ok, "'ffmpeg has no encoder' is cached");
});
test("ffmpeg gets none of Steam's library paths: probe and stream work with a libavformat that does not fit", async () => {
    // Started from Steam we inherit its LD_LIBRARY_PATH; on the Frame its libavformat kept ffmpeg from starting.
    const lib = /(libavformat\.so\.\d+)/.exec(execFileSync("ldd", ["/usr/bin/ffmpeg"], { encoding: "utf8" }))[1];
    const dir = tmpdir(); fs.writeFileSync(path.join(dir, lib), "");
    const before = { ...process.env };
    Object.assign(process.env, { LD_LIBRARY_PATH: dir, LD_PRELOAD: path.join(dir, "overlay.so") });
    try {
        const bad = spawnSync("/usr/bin/ffmpeg", ["-version"], { encoding: "utf8" });
        assert(bad.status !== 0 && bad.stderr.includes(lib), "the stand-in breaks ffmpeg: " + bad.stderr);
        const c = load({ FRAME_CORD_FFMPEG: "/usr/bin/ffmpeg", FRAME_CORD_HWENC_INPUT: LAVFI, FRAME_CORD_HWENC_CODEC: "libx264",
            FRAME_CORD_HWENC_EXTRA: "-preset ultrafast", FRAME_CORD_HWENC_SCALER: "cpu" });
        eq(await c.enc.probe(), { ok: true }, "probe");
        const target = mockTarget();
        c.enc.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6 });
        await until(() => target.sent.some(m => m.ch === "FC_HWENC_ENDED"), 30000, "ended");
        eq(target.sent.filter(m => m.ch === "FC_HWENC_AU").length, 60, "AUs");
        eq(process.env.LD_LIBRARY_PATH, dir, "our own environment stays as it is");
        eq(c.systemEnv({ LD_LIBRARY_PATH: "x", LD_PRELOAD: "y", HOME: "/h" }), { HOME: "/h" }, "both are gone, the rest stays");
    } finally {
        for (const k of ["LD_LIBRARY_PATH", "LD_PRELOAD"]) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    }
});
test("probe: concurrent calls share one run", async () => {
    const dir = tmpdir(); const f = path.join(dir, "ff.sh");
    fs.writeFileSync(f, `#!/bin/bash\necho x >> "${dir}/runs"\necho ' V..... h264_v4l2m2m'\n`, { mode: 0o755 });
    const c = load({ FRAME_CORD_FFMPEG: f, FRAME_CORD_HWENC_INPUT: "x" });
    const [a, b] = await Promise.all([c.enc.probe(), c.enc.probe()]);
    assert(a.ok && b.ok, "both ok");
    eq(fs.readFileSync(path.join(dir, "runs"), "utf8").trim().split("\n").length, 1, "ffmpeg runs");
});
test("encoder: page destroyed / crashed / reloaded stops ffmpeg; same-document navigation does not", async () => {
    for (const how of ["destroyed", "render-process-gone", "did-start-navigation (details)", "did-start-navigation (positional)"]) {
        const dir = tmpdir(); const sender = fakeSender(7);
        const c = await startEncoder(sender, "s1", dir);
        eq(await begin(c, sender, "s1"), true, "start");
        await until(() => sender.sent.some(m => m.ch === IPC.AU), 10000, "first AU");
        const pid = pids(dir).at(-1);
        assert(alive(pid), "ffmpeg running");
        if (how === "destroyed") sender.emit("destroyed");
        else if (how === "render-process-gone") sender.emit("render-process-gone", {}, { reason: "crashed" });
        else {
            // pushState inside Discord's SPA or a sub-frame: ffmpeg must keep running
            if (how.includes("details")) {
                sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
                sender.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
            } else {
                sender.emit("did-start-navigation", {}, "https://discord.com/x", true, true);
                sender.emit("did-start-navigation", {}, "https://discord.com/x", false, false);
            }
            await sleep(400);
            assert(alive(pid), how + ": in-place / sub-frame navigation keeps it running");
            if (how.includes("details")) sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
            else sender.emit("did-start-navigation", {}, "https://discord.com/x", false, true);
        }
        await until(() => !alive(pid), 4000, how + ": ffmpeg gone");
        await sleep(200);
        eq(sender.sent.filter(m => m.ch === IPC.ENDED).length, 0, how + ": no ENDED to a dead page");
        c.enc.stop();
    }
});
test("encoder: a page that is not the owner (an older stream's page) can't stop the encoder by going away", async () => {
    const dir = tmpdir(); const a = fakeSender(1), b = fakeSender(2);
    const c = await startEncoder(a, "a", dir);
    await begin(c, a, "a");
    await begin(c, b, "b"); // replaces a's stream
    await until(() => b.sent.some(m => m.ch === IPC.AU), 10000, "AU for b");
    const pid = pids(dir).at(-1);
    a.emit("destroyed");
    await sleep(500);
    assert(alive(pid), "b's ffmpeg keeps running when a's page is destroyed");
    b.emit("destroyed");
    await until(() => !alive(pid), 4000, "gone with b's page");
});
test("encoder: stop for a stale stream id is ignored; the current id stops it; events carry the id", async () => {
    const dir = tmpdir(); const sender = fakeSender(3);
    const c = await startEncoder(sender, "A", dir);
    await begin(c, sender, "A");
    await begin(c, sender, "B");
    await until(() => sender.sent.some(m => m.ch === IPC.AU), 10000, "AU");
    const pid = pids(dir).at(-1); // (a start killed at once may not have written its pid)
    for (const m of sender.sent.filter(m => m.ch === IPC.AU)) eq(m.a[2], "B", "AU carries the stream id");
    await c.handlers.get(IPC.STOP)({ sender }, "A");
    await sleep(500);
    assert(alive(pid), "stale stop(A) did not end stream B");
    await c.handlers.get(IPC.STOP)({ sender }, "B");
    await until(() => !alive(pid), 4000, "stop(B)");
    // a stop without an id (older callers) still stops
    await begin(c, sender, "C");
    await until(() => sender.sent.filter(m => m.ch === IPC.AU && m.a[2] === "C").length > 0, 10000, "C running");
    const pidC = pids(dir).at(-1);
    await c.handlers.get(IPC.STOP)({ sender });
    await until(() => !alive(pidC), 4000, "id-less stop");
});
test("encoder: a stop(id) during a start that is still waiting for the camera cancels that start", async () => {
    const dir = tmpdir(); const sender = fakeSender(4);
    const c = await startEncoder(sender, "A", dir);
    const p = begin(c, sender, "A"); // not awaited: ensureCamera() is pending
    await c.handlers.get(IPC.STOP)({ sender }, "A");
    eq(await p, false, "cancelled start reports false");
    await sleep(300);
    eq(pids(dir).length, 0, "ffmpeg never spawned");
});
test("camera handlers: listeners are added once per page, not once per hold; a gone page drops its holds", async () => {
    const c = load({ XDG_CURRENT_DESKTOP: "" });
    c.registerFrameCamera();
    const sender = fakeSender(11);
    const ens = c.handlers.get(IPC.CAM_ENSURE), rel = c.handlers.get(IPC.CAM_RELEASE);
    for (let i = 0; i < 5; i++) { await ens({ sender }); rel({ sender }); }
    await ens({ sender });
    for (const ev of ["destroyed", "render-process-gone", "did-start-navigation"]) eq(sender.listenerCount(ev), 1, `${ev} listeners`);
    // other users of the same helper (the encoder) share the page but not the key
    const dir = tmpdir();
    const e = await startEncoder(sender, "x", dir);
    await begin(e, sender, "x");
    for (const ev of ["destroyed", "render-process-gone", "did-start-navigation"]) eq(sender.listenerCount(ev), 2, `${ev} listeners with the encoder`);
    e.enc.stop();
});
test("onSenderGone: same key twice registers once; different keys register separately", () => {
    const c = load();
    const s = fakeSender(1); let n = 0;
    c.onSenderGone(s, "k", () => n++); c.onSenderGone(s, "k", () => n++); c.onSenderGone(s, "other", () => n++);
    eq(s.listenerCount("destroyed"), 2, "destroyed");
    s.emit("destroyed");
    eq(n, 2, "both keys called once");
});

test("camera: ensure() during an in-flight stop waits for it, then starts again", async () => {
    const h = camHarness(); await h.cam.init();
    let p = h.cam.ensure(); await h.advance(4000); await p;
    h.cam.release();
    h.holdStop = true;
    await h.advance(21000); // grace over: stop is running but has not finished
    eq(h.stops(), 2, "stop issued");
    let done = null; const q = h.cam.ensure().then(v => (done = v));
    await h.advance(200);
    eq(done, null, "ensure waits for the stop");
    eq(h.starts(), 1, "no start while the stop is running");
    h.holdStop = false; h.releaseStop();
    await h.advance(5000); await q;
    eq(h.starts(), 2, "started after the stop"); eq(done, true, "ensure ok"); assert(h.active, "camera running");
    assert(!h.marker, "marker removed");
});
test("camera: ensure() before init() completes waits for init, then (re)starts the camera init stopped", async () => {
    const h = camHarness();
    const i = h.cam.init();
    let r = null; const p = h.cam.ensure().then(v => (r = v));
    await h.advance(100);
    eq(r, null, "not answered before init decided");
    await h.advance(6000); await i; await p;
    eq(r, true, "ensure ok"); assert(h.active, "camera running at the end"); eq(h.starts(), 1, "restarted after init's idle stop");
    h.cam.release(); await h.advance(21000);
    eq(h.stops(), 2, "refcount was taken: stops again after grace once released");
});
test("camera: ensure() when not enabled (off) is still immediate", async () => {
    const h = camHarness({}, { gamescope: false }); const i = h.cam.init();
    eq(await h.cam.ensure(), true, "ensure"); await i;
});

// frameLog
const logHarness = (over = {}, deps = {}) => {
    const h = { files: new Set(), renames: [], appends: [], switches: {}, mkdirs: [] };
    const c = load();
    const d = { platform: "linux", env: {}, home: "/home/u", gamescope: false,
        hasSwitch: n => n in h.switches, switchValue: n => h.switches[n] ?? "", appendSwitch: (n, v = "") => (h.switches[n] = v),
        exists: f => h.files.has(f), mkdirp: x => h.mkdirs.push(x), rename: (a, b) => { h.renames.push([a, b]); h.files.delete(a); h.files.add(b); },
        append: (f, t) => h.appends.push([f, t]), ...over, ...deps };
    h.log = new c.FrameLog(d);
    return h;
};
test("log: not in gamescope, no switch, no FRAME_CORD_LOG -> no file logging, nothing forced", () => {
    const h = logHarness();
    eq(h.log.setup(), false, "setup"); eq(h.switches, {}, "no switches appended");
    h.log.line("log", "x"); h.log.start(); eq(h.appends, [], "nothing written");
});
test("log: FRAME_CORD_LOG=1 or gamescope without the switch -> default file; FRAME_CORD_LOG=0 / non-Linux -> off", () => {
    for (const over of [{ env: { FRAME_CORD_LOG: "1" } }, { gamescope: true }]) {
        const h = logHarness(over);
        eq(h.log.setup(), true, "setup"); eq(h.switches["log-file"], "/home/u/.local/share/frame-cord/app.log", "switch value");
        eq(h.switches["enable-logging"], "file", "enable-logging");
    }
    assert(!logHarness({ gamescope: true, env: { FRAME_CORD_LOG: "0" } }).log.setup(), "off");
    assert(!logHarness({ gamescope: true, platform: "win32" }).log.setup(), "non-linux");
});
test("log: launcher's --log-file is used as is and never renamed, with or without start()", () => {
    const h = logHarness({ gamescope: true });
    h.switches["log-file"] = "/x/app.log"; h.files.add("/x/app.log");
    eq(h.log.setup(), true, "setup"); eq(h.log.file, "/x/app.log", "file");
    h.log.line("log", "hello");
    eq(h.appends.length, 1, "written at once, without waiting for start() (an early crash keeps its lines)");
    h.log.start();
    eq(h.renames, [], "never renamed (the launcher owns rotation)");
    eq(h.appends.length, 1, "line written");
});
test("log: default file is rotated only when start() is called (we hold the lock); a second instance never renames", () => {
    const second = logHarness({ gamescope: true });
    const file = "/home/u/.local/share/frame-cord/app.log";
    second.files.add(file);
    second.log.setup(); second.log.line("log", "Vesktop is already running. Quitting...");
    eq(second.renames, [], "no rename without start()"); eq(second.appends, [], "no write without start()");
    const first = logHarness({ gamescope: true });
    first.files.add(file);
    first.log.setup(); first.log.line("log", "early line");
    eq(first.renames, [], "not rotated before start()");
    first.log.start();
    eq(first.renames, [[file, file + ".1"]], "rotated at start()");
    eq(first.appends.length, 1, "held-back line written after the rotation");
    assert(first.appends[0][1].includes("early line"), "content");
    first.log.line("warn", "later"); eq(first.appends.length, 2, "later lines go straight to the file");
    first.log.start(); eq(first.renames.length, 1, "start() twice rotates once");
});
test("log: own default file keeps the last 5 runs", () => {
    const h = logHarness({ gamescope: true });
    const file = "/home/u/.local/share/frame-cord/app.log";
    for (const f of [file, file + ".1", file + ".2", file + ".4", file + ".5"]) h.files.add(f);
    h.log.setup(); h.log.start();
    eq(h.renames, [[file + ".4", file + ".5"], [file + ".2", file + ".3"], [file + ".1", file + ".2"], [file, file + ".1"]], "shifted oldest first, .5 overwritten");
});
test("log: lines held back are capped", () => {
    const h = logHarness({ gamescope: true }); h.log.setup();
    for (let i = 0; i < 2000; i++) h.log.line("log", "x" + i);
    h.log.start(); eq(h.appends.length, 500, "cap");
});

// framePowerCore
const fakeSys = supplies => {
    const files = new Map(), dirs = new Map();
    for (const [name, attrs] of Object.entries(supplies)) {
        dirs.set("/sys", [...(dirs.get("/sys") ?? []), name]);
        for (const [k, v] of Object.entries(attrs)) files.set(`/sys/${name}/${k}`, v + "\n");
    }
    return { list: d => dirs.get(d) ?? [], read: f => files.get(f) ?? null, files };
};
const BAT = (status, capacity = 43) => ({ BAT0: { type: "Battery", status, capacity } });
const ACLINE = online => ({ ucsi: { type: "USB", online: online ? 1 : 0 } });
const powerHarness = (supplies, over = {}) => {
    const c = load(); const fs = fakeSys(supplies); const t = { now: 1000 };
    let setting = over.setting ?? "auto";
    const p = new c.PowerProfile({ fs, root: "/sys", now: () => t.now, getSetting: () => setting, env: over.env });
    return { c, fs, t, p, set: v => (setting = v), poll: () => p.poll(), adv: ms => (t.now += ms) };
};
test("power: Discharging battery -> readBattery says on battery; Charging / Full / Not charging do not", () => {
    const c = load();
    for (const [status, dis] of [["Discharging", true], ["Charging", false], ["Full", false], ["Not charging", false], ["Unknown", false]]) {
        const b = c.readBattery(fakeSys(BAT(status, 77)), "/sys");
        eq([b.present, b.status, b.capacity, b.discharging], [true, status, 77, dis], status);
    }
});
test("power: no battery (desktop / dev kit) -> never on battery, always Full", () => {
    const h = powerHarness({ ...ACLINE(true) });
    eq(h.c.readBattery(h.fs, "/sys").present, false, "present");
    for (let i = 0; i < 5; i++) { h.adv(15000); eq(h.poll().state.profile, "full", "profile"); }
    eq(h.p.state.battery.status, null, "status");
    assert(/No battery/.test(h.c.describe(h.p.state)), "status line");
    eq(h.c.readBattery(fakeSys({}), "/nonexistent").present, false, "missing root");
});
test("power: weak charger online but battery Discharging still counts as on battery", () => {
    const h = powerHarness({ ...ACLINE(true), ...BAT("Discharging", 20) });
    eq(h.poll().state.battery.discharging, true, "discharging");
    h.adv(30000); eq(h.poll().state.profile, "lite", "lite after 30 s");
});
test("power: Device-scope batteries (controllers) are ignored", () => {
    const h = powerHarness({ hid: { type: "Battery", scope: "Device", status: "Discharging", capacity: 50 }, ...BAT("Charging") });
    eq(h.poll().state.battery.status, "Charging", "system battery is the one that counts");
    eq(h.p.state.battery.discharging, false, "device battery ignored");
});
test("power: a System-scope battery wins over a peripheral battery without a scope file", () => {
    const h = powerHarness({ AAA_pad: { type: "Battery", status: "Discharging", capacity: 10 }, BAT1: { type: "Battery", scope: "System", status: "Charging", capacity: 80 } });
    const b = h.c.readBattery(h.fs, "/sys");
    eq([b.status, b.capacity, b.discharging], ["Charging", 80, false], "only the system battery counts");
    h.adv(60000); h.poll(); h.adv(60000); eq(h.poll().state.profile, "full", "plugged in stays Full");
});
test("power: hysteresis - Lite only after 30 s of discharging, Full at once on charge, a blip resets the timer", () => {
    const h = powerHarness(BAT("Discharging"));
    let r = h.poll(); eq([r.state.profile, r.changed], ["full", true], "first poll logs, still Full");
    h.adv(15000); r = h.poll(); eq([r.state.profile, r.changed], ["full", false], "15 s: Full, no change");
    h.adv(14999); eq(h.poll().state.profile, "full", "29.999 s: still Full");
    h.adv(1); r = h.poll(); eq([r.state.profile, r.changed], ["lite", true], "30 s: Lite");
    h.adv(15000); r = h.poll(); eq([r.state.profile, r.changed], ["lite", false], "stays Lite quietly");
    h.fs.files.set("/sys/BAT0/status", "Charging\n");
    h.adv(1); r = h.poll(); eq([r.state.profile, r.changed], ["full", true], "plugged in: Full at once");
    h.fs.files.set("/sys/BAT0/status", "Discharging\n");
    h.adv(15000); eq(h.poll().state.profile, "full", "unplugged again: timer restarts");
    h.adv(20000); h.fs.files.set("/sys/BAT0/status", "Full\n"); eq(h.poll().state.profile, "full", "blip");
    h.fs.files.set("/sys/BAT0/status", "Discharging\n"); h.adv(15000); h.poll(); h.adv(15000);
    eq(h.poll().state.profile, "full", "only 15 s since the blip");
    h.adv(15000); eq(h.poll().state.profile, "lite", "30 s after the blip");
});
test("power: setting full/lite overrides auto at once; env FRAME_CORD_PROFILE beats the setting; junk means auto", () => {
    const h = powerHarness(BAT("Charging"), { setting: "lite" });
    let r = h.poll(); eq([r.state.profile, r.state.forced], ["lite", false], "setting lite while charging");
    h.set("full"); h.fs.files.set("/sys/BAT0/status", "Discharging\n"); h.adv(60000); h.poll(); h.adv(60000);
    r = h.poll(); eq(r.state.profile, "full", "always Full even on battery for minutes");
    h.set("auto"); r = h.poll(); eq([r.state.profile, r.changed], ["lite", true], "back to auto: already discharging long enough");
    h.set("nonsense"); eq(h.poll().state.setting, "auto", "junk setting is auto");
    const e = powerHarness(BAT("Charging"), { setting: "full", env: "lite" });
    r = e.poll(); eq([r.state.profile, r.state.forced], ["lite", true], "env wins");
    eq(powerHarness(BAT("Charging"), { env: "LITE " }).poll().state.profile, "lite", "env is trimmed, case-insensitive");
    eq(powerHarness(BAT("Discharging"), { env: "bogus" }).poll().state.profile, "full", "bogus env ignored");
    eq(powerHarness(BAT("Charging"), { setting: "lite", env: "auto" }).poll().state.profile, "lite", "env auto does not override");
    assert(/forced/.test(e.c.describe(r.state)), "status line mentions forced");
});
test("power: describe() status lines", () => {
    const h = powerHarness(BAT("Discharging", 43)); h.poll(); h.adv(30000); h.poll();
    eq(h.c.describe(h.p.state), "On battery, 43 %, Lite", "on battery");
    h.fs.files.set("/sys/BAT0/status", "Charging\n"); h.poll();
    eq(h.c.describe(h.p.state), "Charging, 43 %, Full", "charging");
});

// stream id router (preload)
test("usage: /proc stat with spaces and brackets in the name, rss, junk", () => {
    const c = load();
    const stat = "12 (V4L2 (x) Cam) S 1 12 12 0 -1 4194304 5 0 0 0 250 50 0 0 20 0 1 0 100 1000 200";
    eq(c.parseProcStat(stat), 3, "user + system seconds");
    eq([c.parseProcStat(null), c.parseProcStat("junk")], [null, null], "unreadable");
    eq([c.parseProcRss("Name:\tx\nVmRSS:\t  2048 kB\n"), c.parseProcRss(null)], [2048, 0], "rss");
});
test("usage: percent of one core per kind over the window; new and restarted processes don't spike", () => {
    const c = load();
    const m = new c.UsageMeter();
    const p = (pid, type, cpuSeconds, name) => ({ pid, type, name, cpuSeconds, residentKb: 102400 });
    eq(m.sample([p(1, "Browser", 100), p(2, "Tab", 50)], 1000), null, "first sample only starts the window");
    const r = m.sample([p(1, "Browser", 100.5), p(2, "Tab", 55), p(3, "Tab", 900), p(4, "Utility", 7, "Audio Service")], 11000);
    eq(r, { s: 10, cpu: { Browser: 5, Tab: 50 }, total: 55, mb: { Browser: 100, Tab: 200, "Audio Service": 100 } }, "10 s window");
    // pid 2 is a new process now (its counter went back), pid 4 has a window
    const r2 = m.sample([p(1, "Browser", 100.5), p(2, "Tab", 1), p(4, "Utility", 8, "Audio Service")], 21000);
    eq(r2.cpu, { Browser: 0, Tab: 0, "Audio Service": 10 }, "second window");
});
test("StreamRouter: listeners per stream id; an older stream's cleanup leaves the newer one alone", () => {
    const c = load();
    let attached = 0; const r = new c.StreamRouter(() => attached++);
    const got = [];
    const offA = r.add("A", (d, k) => got.push(["A", d, k]), (code) => got.push(["A-end", code]));
    const offB = r.add("B", (d, k) => got.push(["B", d, k]), (code) => got.push(["B-end", code]));
    eq(attached, 1, "attached once");
    r.unit(new Uint8Array(1), true, "A"); r.unit(new Uint8Array(2), false, "B"); r.ended(1, "x", "B");
    eq(got.map(g => g[0]), ["A", "B", "B-end"], "routed by id");
    offA(); r.unit(new Uint8Array(1), true, "A"); eq(got.length, 3, "A removed");
    r.unit(new Uint8Array(1), true, "B"); eq(got.length, 4, "B untouched by A's cleanup");
    r.unit(new Uint8Array(1), true); eq(got.length, 5, "id-less event goes to the only stream");
    offB(); r.unit(new Uint8Array(1), true, "B"); eq(got.length, 5, "B removed");
    // same id re-added: the old cleanup must not remove the new listeners
    const off1 = r.add("C", () => got.push("c1"), () => {}); r.add("C", () => got.push("c2"), () => {});
    off1(); r.unit(new Uint8Array(1), true, "C"); eq(got.slice(5), ["c2"], "stale unsubscribe is a no-op");
});
test("frame info: the sync IPC answers whether we run in gamescope", () => {
    let c = load({ XDG_CURRENT_DESKTOP: "gamescope" }); c.registerFrameInfo();
    eq(c.syncHandlers.get("FC_IS_GAMESCOPE")(), true, "gamescope");
    c = load({ XDG_CURRENT_DESKTOP: "KDE" }); c.registerFrameInfo();
    eq(c.syncHandlers.get("FC_IS_GAMESCOPE")(), false, "KDE");
});
test("static: vaapi worker is forced only on the Frame, Vesktop's setting decides elsewhere", () => {
    const t = fs.readFileSync(path.join(src, "src/renderer/patches/vaapiH264.ts"), "utf8");
    assert(/predicate:\s*\(\)\s*=>\s*isLinux\s*&&\s*\(isFrame\(\)\s*\|\|\s*Settings\.store\.hardwareVideoEncoding\)/.test(t), "predicate");
    const f = fs.readFileSync(path.join(src, "src/renderer/patches/screenShareFixes.ts"), "utf8");
    assert(/if \(isFrame\(\)\) \{\s*installStreamStats\(\);/.test(f), "stream stats only on the Frame");
});

// worker: stream ids and progress reports
test("worker: a stale 'off' (older stream id) does not stop the newer stream; stale AUs are ignored", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 5, id: "A" });
    w.msg({ frameCordHw: true, ssrc: 5, id: "B" });
    w.msg({ frameCordHw: false, id: "A" }); // late stop of the first stream
    w.msg({ frameCordAu: AU(true, 1), key: true, id: "A" });
    w.msg({ frameCordAu: AU(true, 2), key: true, id: "B" });
    const out = await w.run([mkFrame(5, "video/H264", "key")]);
    eq(out.length, 1, "frame passed"); eq(tagOf(out[0]), 2, "swapped with the B unit, not the stale A unit");
    w.msg({ frameCordHw: false, id: "B" });
    w.msg({ frameCordAu: AU(true, 3), key: true, id: "B" });
    const out2 = await w.run([mkFrame(5, "video/H264", "key")]);
    eq(tagOf(out2[0]), 0x41 === 0x41 ? 0xaa : 0, "stopped by its own id: frame untouched");
});
test("worker: confirm and codec messages carry the stream id; swap progress is reported at most once a second", async () => {
    const w = loadWorker();
    w.msg({ frameCordHw: true, ssrc: 5, id: "A" });
    for (let i = 0; i < 6; i++) w.msg({ frameCordAu: AU(i === 0, i), key: i === 0, id: "A" });
    const frames = []; for (let i = 0; i < 6; i++) frames.push(mkFrame(5, "video/H264", i === 0 ? "key" : "delta"));
    await w.run(frames);
    const conf = w.posted.filter(m => m.frameCordConfirmed); eq(conf, [{ frameCordConfirmed: true, id: "A" }], "confirmed once, with id");
    const swaps = w.posted.filter(m => "frameCordSwaps" in m);
    eq(swaps.length, 1, "one progress report for 6 swaps in under a second"); eq(swaps[0].id, "A", "report id");
    await sleep(1100);
    for (let i = 0; i < 2; i++) w.msg({ frameCordAu: AU(i === 0, 9), key: i === 0, id: "A" });
    await w.run([mkFrame(5, "video/H264", "key"), mkFrame(5)]);
    const s2 = w.posted.filter(m => "frameCordSwaps" in m);
    eq(s2.length, 2, "next report a second later"); eq(s2[1].frameCordSwaps, 7, "cumulative count");
    w.msg({ frameCordHw: true, ssrc: 6, id: "B" });
    const w2 = await w.run([mkFrame(6, "video/VP8")]);
    eq(w.posted.filter(m => m.frameCordCodec).map(m => m.id), ["B"], "codec message carries the id");
});

// launcher refresh (frameLauncherCore) and GPU diagnostics summaries
const LV = n => `#!/usr/bin/env bash\n# frame-cord-launcher-version: ${n}\n# Frame Cord launcher\n`;
const OLD_EXEC = '#!/usr/bin/env bash\n# Frame Cord launcher (written by install.sh)\nexec "$APP" "$@"\n';
test("launcher: version line parsing", () => {
    const c = load();
    eq(c.parseLauncherVersion(LV(7)), 7, "plain");
    eq(c.parseLauncherVersion(OLD_EXEC), null, "old launcher has none");
    eq(c.parseLauncherVersion("echo '# frame-cord-launcher-version: 3'"), null, "must be its own line");
    eq(c.parseLauncherVersion("# frame-cord-launcher-version: x"), null, "not a number");
});
test("launcher: plan - old/missing version is refreshed, current or foreign is left alone", () => {
    const c = load(), P = c.planLauncherRefresh;
    eq(P(OLD_EXEC, LV(2), LV(2)).refreshLauncher, { from: 0, to: 2 }, "missing -> 0 -> 2");
    eq(P(LV(1), LV(2), LV(2)).refreshLauncher, { from: 1, to: 2 }, "lower");
    eq(P(LV(2), LV(2), LV(2)), { refreshLauncher: null, replaceCopy: false }, "equal: nothing");
    eq(P(LV(3), LV(2), LV(2)).refreshLauncher, null, "newer launcher kept");
    eq(P("#!/bin/sh\necho mine\n", LV(2), null), { refreshLauncher: null, replaceCopy: false }, "someone else's file untouched, copy too");
    eq(P(null, LV(2), LV(1)), { refreshLauncher: null, replaceCopy: false }, "no launcher: nothing");
    eq(P(LV(2), "no version", null), { refreshLauncher: null, replaceCopy: false }, "bundled without version: nothing");
    eq(P(LV(2), LV(2), OLD_EXEC).replaceCopy, true, "copy without version line replaced");
    eq(P(LV(2), LV(2), LV(1)).replaceCopy, true, "lower copy replaced");
    eq(P(LV(2), LV(2), null).replaceCopy, true, "missing copy created");
    eq(P(LV(2), LV(2), LV(2)).replaceCopy, false, "current copy kept");
});
function launcherHarness(files, over = {}) {
    const logs = [], wrote = [], ran = [];
    const c = load();
    const deps = {
        platform: "linux", launcherFile: "/l", copyFile: "/c", bundledFile: "/b",
        read: f => (f in files ? files[f] : null), writeCopy: t => wrote.push(t),
        runRefresh: done => { ran.push(1); deps.finish = done; }, log: m => logs.push(m), ...over
    };
    return { c, deps, logs, wrote, ran, run: () => c.refreshLauncherIfOld(deps) };
}
test("launcher: refresh runs detached, logs on completion, copy replaced", () => {
    const h = launcherHarness({ "/l": OLD_EXEC, "/b": LV(2), "/c": OLD_EXEC });
    h.run();
    eq([h.ran.length, h.wrote.length], [1, 1], "ran once, copy written");
    eq(h.wrote[0], LV(2), "copy is the bundled installer");
    eq(h.logs.some(l => /launcher refreshed/.test(l)), false, "not logged before it finished (startup is not blocked)");
    h.deps.finish(0);
    assert(h.logs.includes("[FrameCord] launcher refreshed v0 -> v2"), "success line: " + h.logs);
});
test("launcher: failures are logged, never thrown; other platforms and current installs do nothing", () => {
    let h = launcherHarness({ "/l": LV(1), "/b": LV(2), "/c": LV(2) });
    h.run(); h.deps.finish(3);
    assert(h.logs.some(l => /launcher refresh failed \(v1 -> v2\): exit 3/.test(l)), "exit code logged: " + h.logs);
    h = launcherHarness({ "/l": LV(1), "/b": LV(2), "/c": LV(2) }, { runRefresh: () => { throw new Error("spawn boom"); } });
    h.run();
    assert(h.logs.some(l => /spawn boom/.test(l)), "throwing spawn logged");
    h = launcherHarness({ "/l": LV(1), "/b": LV(2), "/c": LV(1) }, { writeCopy: () => { throw new Error("disk full"); }, platform: "linux" });
    h.run(); assert(h.logs.some(l => /disk full/.test(l)) && h.ran.length === 1, "copy failure does not stop the launcher refresh");
    h = launcherHarness({ "/l": LV(1), "/b": LV(2) }, { platform: "win32" });
    h.run(); eq([h.ran.length, h.wrote.length, h.logs.length], [0, 0, 0], "win32 untouched");
    h = launcherHarness({ "/l": LV(2), "/b": LV(2), "/c": LV(2) });
    h.run(); eq([h.ran.length, h.wrote.length, h.logs.length], [0, 0, 0], "current: untouched");
});
test("gpu diagnostics: summary keeps devices and GL/ANGLE lines, trims", () => {
    const c = load();
    const info = {
        gpuDevice: [{ vendorId: 4318, deviceId: 7, vendorString: "Qualcomm", driverVersion: "1.2", active: true, junk: 1 }],
        auxAttributes: { glImplementationParts: "(gl=egl-angle,angle=vulkan)", glRenderer: "Adreno", unrelated: "x" }
    };
    const o = JSON.parse(c.summarizeGpuInfo(info));
    eq(o.gpuDevice[0], { vendorId: 4318, deviceId: 7, vendorString: "Qualcomm", driverVersion: "1.2", active: true }, "device fields");
    eq(o.aux, { glImplementationParts: "(gl=egl-angle,angle=vulkan)", glRenderer: "Adreno" }, "aux fields");
    assert(c.summarizeGpuInfo({ gpuDevice: [{ vendorString: "x".repeat(2000) }] }).length <= 603, "trimmed");
    eq(JSON.parse(c.summarizeGpuInfo(undefined)), { gpuDevice: [], aux: {} }, "no info");
    eq(JSON.parse(c.describeChildGone({ type: "GPU", reason: "crashed", exitCode: 5 })), { type: "GPU", reason: "crashed", exitCode: 5 }, "child gone");
});

// window title (frameTitle)
test("title: the window is called Frame Cord, never after the Discord page", () => {
    const c = load(), T = c.frameWindowTitle;
    eq(T("Discord"), "Frame Cord", "plain");
    eq(T("(28) Discord | Friends"), "Frame Cord (28)", "unread count kept");
    eq(T("(99+) Discord | #general"), "Frame Cord (99+)", "99+");
    eq(T("• Discord | Friends"), "Frame Cord", "dot prefix dropped");
    eq(T("(28) Discord | Friends", true), "Frame Cord", "static title");
    eq(T(""), "Frame Cord", "empty"); eq(T(undefined), "Frame Cord", "missing");
});

// signals (frameSignalsCore): TERM/INT/HUP quit the normal way, once, with a forced exit as backstop
test("signals: handlers for TERM, INT and HUP quit once and force exit after the time box", () => {
    const c = load();
    const h = {}, calls = { quit: 0, exit: [], timers: [], log: [] };
    const q = c.installSignalQuit({
        on: (s, fn) => { h[s] = fn; }, quit: () => calls.quit++, exit: x => calls.exit.push(x),
        log: m => calls.log.push(m), setTimer: (fn, ms) => calls.timers.push([fn, ms])
    }, 1234);
    eq(Object.keys(h).sort(), ["SIGHUP", "SIGINT", "SIGTERM"], "three signals");
    eq(q(), false, "not quitting yet");
    h.SIGTERM(); h.SIGINT();
    eq(calls.quit, 1, "app.quit once even for two signals");
    eq(q(), true, "quitting");
    eq(calls.timers.map(t => t[1]), [1234], "one backstop timer");
    eq(calls.exit, [], "no forced exit before the timer");
    calls.timers[0][0]();
    eq(calls.exit, [0], "forced exit when quit does not finish");
    assert(calls.log.some(l => l.includes("SIGTERM") && l.includes("forcing")), "logged");
});
test("signals: start env line says which display variables were set", () => {
    const c = load();
    const l = c.startEnvLine({ DISPLAY: ":0", XDG_CURRENT_DESKTOP: "gamescope" });
    assert(l.includes("DISPLAY=:0") && l.includes("WAYLAND_DISPLAY=unset") && l.includes("XDG_CURRENT_DESKTOP=gamescope"), l);
});

test("worker: a placeholder is never sent to viewers, whether or not the swap is set up for its sender", async () => {
    const w = loadWorker();
    const sized = (ssrc, width, height, mime) => {
        const f = mkFrame(ssrc, mime);
        const meta = f.getMetadata();
        f.getMetadata = () => ({ ...meta, width, height });
        return f;
    };
    const all = () => [sized(5, 288, 162), sized(6, 160, 90), sized(6, 320, 180), sized(5, 1280, 720)];
    const widths = out => out.map(f => f.getMetadata().width);
    eq(widths(await w.run(all())), [160, 320, 1280], "before the page has said anything");
    w.msg({ frameCordHw: true, ssrc: 7, id: "s" });
    eq(widths(await w.run(all())), [160, 320, 1280], "the sender's SSRC has changed");
    w.msg({ frameCordHw: true, ssrc: 5, id: "s" });
    eq(widths(await w.run([sized(5, 288, 162, "video/VP8")])), [], "not H.264");
    w.msg({ frameCordAu: AU(true, 1), key: true, id: "s" });
    const out = await w.run([sized(5, 288, 162), sized(5, 288, 162)]);
    eq(out.map(tagOf), [1], "swapped, and nothing when no unit is waiting");
});

// ---- backups of the settings (Downloads folder) --------------------------------------------
test("backup: saved under a name of its day and time, listed newest first, read back; nothing else can be read", async () => {
    const c = load(), home = tmpdir(), folder = path.join(home, "Downloads"); // the folder is missing at first
    Object.assign(c.paths, { home, downloads: home }); // Electron's answer without a user-dirs.dirs
    c.registerFrameBackup(e => e.ok);
    const ask = (what, arg, e = { ok: true }) => Promise.resolve().then(() => c.handlers.get("FC_BACKUP_" + what)(e, arg));
    const refused = p => p.then(() => false, () => true);
    eq(await ask("LIST"), [], "no folder");
    const name = await ask("SAVE", '{"a":"\u00e4"}');
    assert(/^frame-cord-backup-\d{4}-\d\d-\d\d-\d{6}\.json$/.test(name), "name: " + name);
    eq(fs.readFileSync(path.join(folder, name), "utf8"), '{"a":"\u00e4"}', "written");
    // what a browser or a person makes of a second file, one from a PC, and things that are no backup
    const add = (n, seconds, text = "{}") => { fs.writeFileSync(path.join(folder, n), text); fs.utimesSync(path.join(folder, n), seconds, seconds); };
    add("vencord-settings-backup-2026-11-02.json", 2000);
    add("vencord-settings-backup-2026-11-02 (1).json", 3000);
    add("holiday.json", 9000);
    add("frame-cord-backup-2026.json.part", 9000);
    add("frame-cord-backup-huge.json", 9000, Buffer.alloc(10 * 2 ** 20 + 1));
    fs.mkdirSync(path.join(folder, "frame-cord-backup-folder.json"));
    const list = await ask("LIST");
    eq(list.map(f => f.name), [name, "vencord-settings-backup-2026-11-02 (1).json", "vencord-settings-backup-2026-11-02.json"], "list");
    eq(list[1].time, 3000_000, "time in ms");
    eq(await ask("READ", name), '{"a":"\u00e4"}', "read");
    fs.writeFileSync(path.join(home, "secret.json"), "secret");
    for (const bad of ["holiday.json", "../secret.json", "frame-cord-backup-/../../secret.json", "/etc/passwd", "", undefined, {}, [name]]) {
        assert(await refused(ask("READ", bad)), "refused: " + JSON.stringify(bad));
    }
    for (const bad of [undefined, 3, {}, "x".repeat(10 * 2 ** 20 + 1)]) assert(await refused(ask("SAVE", bad)), "not saved: " + String(bad).slice(0, 20));
    for (const what of ["SAVE", "LIST", "READ"]) assert(await refused(ask(what, name, { ok: false })), what + " only for the main window");
    // a system with its own name for the folder
    const other = load();
    Object.assign(other.paths, { home, downloads: path.join(home, "T\u00e9l\u00e9chargements") });
    other.registerFrameBackup(() => true);
    eq(fs.existsSync(path.join(other.paths.downloads, await other.handlers.get("FC_BACKUP_SAVE")({}, "{}"))), true, "the system's own folder");
});

// ---- run ---------------------------------------------------------------------------------
let failed = 0;
for (const [name, fn] of cases) {
    try { await fn(); console.log(`PASS  ${name}`); }
    catch (e) { failed++; console.log(`FAIL  ${name}\n      ${String(e.message).split("\n").slice(0, 3).join("\n      ")}`); }
}
console.log(`\nunit: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
