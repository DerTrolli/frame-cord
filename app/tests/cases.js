const hv = window.hv, ss = window.ss;
const cases = (window.__cases = []);
const test = (n, f) => cases.push([n, f]);
const HEAD = "framecord:headset", DESK = "framecord:desktop";
const lastTrack = () => __streams[__streams.length - 1].getVideoTracks()[0];
const q = (resolution, frameRate) => () => ({ resolution, frameRate });
const vc = i => __gumCalls[i].video; // video constraints of the i-th getUserMedia call

test("no SteamVR camera -> null, picker not opened, camera not opened", async () => {
    window.__cameraLabel = "Integrated Webcam";
    eq(await hv.getHeadsetDisplayMedia(q(720, 30)), null, "result");
    eq(__pickerCalls.length, 0, "picker calls");
    eq(__streams.length, 0, "getUserMedia calls");
});
test("picker offers exactly headset + desktop, headset has a jpeg thumbnail", async () => {
    __pickerImpl = pick(DESK);
    await hv.getHeadsetDisplayMedia(q(720, 30));
    eq(__pickerCalls.length, 1, "picker calls");
    const s = __pickerCalls[0].sources;
    eq(s.map(x => x.id), [HEAD, DESK], "ids");
    assert(s[0].url.startsWith("data:image/jpeg"), "thumbnail is a jpeg data url");
    assert(s[0].url.length > 500, `thumbnail non-trivial (${s[0].url.length})`);
    assert(s.every(x => x.name), "all have names");
    eq(__pickerCalls[0].skip, false, "skipPicker");
});
test("preview opened small (height 360, fps<=15) and stopped before the picker opens", async () => {
    __pickerImpl = pick(HEAD);
    await hv.getHeadsetDisplayMedia(q(720, 30));
    const p = vc(0);
    eq(p.height.ideal, 360, "preview height");
    assert(p.frameRate.max <= 15, "preview fps max " + JSON.stringify(p.frameRate));
    eq(__pickerCalls[0].liveCams, 0, "live camera tracks when the picker opened");
});
test("no camera tracks live while the picker is open (checked mid-pick)", async () => {
    let midPick = -1;
    __pickerImpl = async () => { await sleep(50); midPick = liveCams(); return { id: HEAD }; };
    await hv.getHeadsetDisplayMedia(q(720, 30));
    eq(midPick, 0, "live tracks during pick");
});
test("headset pick -> stream track at requested height, fps <= requested, contentHint motion", async () => {
    __pickerImpl = pick(HEAD);
    const ms = await hv.getHeadsetDisplayMedia(q(480, 20));
    assert(ms instanceof MediaStream, "returns MediaStream");
    eq(__gumCalls.length, 2, "preview + stream opens");
    const c = vc(1);
    eq(c.height, { ideal: 480, max: 480 }, "height constraint");
    eq(c.frameRate, { ideal: 20, max: 20 }, "frameRate constraint");
    eq(c.resizeMode, "crop-and-scale", "resizeMode");
    const tr = ms.getVideoTracks();
    eq(tr.length, 1, "one track");
    const st = tr[0].getSettings();
    eq(st.height, 480, "track height");
    assert(st.frameRate <= 20, "track fps " + st.frameRate);
    const f = await firstFrameSize(tr[0]);
    eq([f.w, f.h], [st.width, st.height], "frame size matches settings");
    eq(f.h, 480, "frame height");
    eq(tr[0].contentHint, "motion", "contentHint");
});
test("different quality -> different height (240@15)", async () => {
    __pickerImpl = pick(HEAD);
    const ms = await hv.getHeadsetDisplayMedia(q(240, 15));
    const st = ms.getVideoTracks()[0].getSettings();
    eq(st.height, 240, "height");
    assert(st.frameRate <= 15, "fps " + st.frameRate);
});
test("quality is read after the pick, not before", async () => {
    let cur = { resolution: 360, frameRate: 30 };
    __pickerImpl = async () => { cur = { resolution: 480, frameRate: 24 }; return { id: HEAD }; };
    const ms = await hv.getHeadsetDisplayMedia(() => cur);
    eq(ms.getVideoTracks()[0].getSettings().height, 480, "height from post-pick quality");
});
test("resolution 0 -> no height / resizeMode constraint, fps still capped", async () => {
    __pickerImpl = pick(HEAD);
    const ms = await hv.getHeadsetDisplayMedia(q(0, 30));
    const c = vc(1);
    assert(!("height" in c), "no height constraint: " + JSON.stringify(c));
    assert(!("resizeMode" in c), "no resizeMode");
    eq(c.frameRate, { ideal: 30, max: 30 }, "frameRate");
    assert(ms.getVideoTracks()[0].getSettings().height > 0, "has a size");
});
test("streamConstraints: pure shape", () => {
    eq(hv.streamConstraints("abc", { resolution: 720, frameRate: 30 }),
        { deviceId: { exact: "abc" }, frameRate: { ideal: 30, max: 30 }, height: { ideal: 720, max: 720 }, resizeMode: "crop-and-scale" }, "720");
    eq(hv.streamConstraints("abc", { resolution: 0, frameRate: 60 }),
        { deviceId: { exact: "abc" }, frameRate: { ideal: 60, max: 60 } }, "0");
});
test("on the Frame a stream without the hardware encoder is said, once; off the Frame nothing is said", async () => {
    const saved = window.VesktopNative, toasts = [];
    window.Vencord = { Webpack: { Common: { showToast: t => toasts.push(t) } } };
    try {
        __pickerImpl = pick(HEAD);
        await hv.getHeadsetDisplayMedia(q(720, 30));
        eq(toasts.length, 0, "off the Frame");
        window.VesktopNative = { ...saved, frame: { isGamescope: true } }; // no frameEncoder: probe says no
        await hv.getHeadsetDisplayMedia(q(720, 30));
        eq(toasts, [{ text: "Streaming without the hardware encoder. Games may stutter." }], "one toast");
        __pickerImpl = pick(DESK);
        await hv.getHeadsetDisplayMedia(q(720, 30));
        eq(toasts.length, 1, "not for desktop capture");
    } finally { window.VesktopNative = saved; delete window.Vencord; }
});
test("contentHint from picker is honoured", async () => {
    __pickerImpl = pick(HEAD, { contentHint: "detail" });
    const ms = await hv.getHeadsetDisplayMedia(q(480, 30));
    eq(ms.getVideoTracks()[0].contentHint, "detail", "contentHint");
});
test("reopen failure -> default constraints used, stream returned", async () => {
    __pickerImpl = pick(HEAD);
    __gumHook = (c, n) => { if (n === 2) throw new DOMException("overconstrained", "OverconstrainedError"); };
    const ms = await hv.getHeadsetDisplayMedia(q(720, 30));
    assert(ms instanceof MediaStream && ms.getVideoTracks().length === 1, "got a stream");
    eq(__gumCalls.length, 3, "preview + failed + fallback");
    const c = vc(2);
    eq(Object.keys(c), ["deviceId"], "fallback only has deviceId");
    eq(__virmicStops, 0, "virtmic untouched");
    eq(lastTrack().readyState, "live", "fallback track live");
});
test("both reopen attempts fail -> throws, virtmic.stop called, no live tracks", async () => {
    __pickerImpl = pick(HEAD);
    __gumHook = (c, n) => { if (n >= 2) throw new DOMException("busy", "NotReadableError"); };
    let err;
    try { await hv.getHeadsetDisplayMedia(q(720, 30)); } catch (e) { err = e; }
    assert(err && err.name === "NotReadableError", "rethrows the last error: " + err);
    eq(__gumCalls.length, 3, "gum calls");
    eq(__virmicStops, 1, "virtmic.stop calls");
    eq(liveCams(), 0, "live camera tracks");
});
test("both fail tolerates virtmic.stop rejecting (still throws the camera error)", async () => {
    VesktopNative.virtmic.stop = () => Promise.reject(new Error("boom"));
    __pickerImpl = pick(HEAD);
    __gumHook = (c, n) => { if (n >= 2) throw new DOMException("busy", "NotReadableError"); };
    let err;
    try { await hv.getHeadsetDisplayMedia(q(720, 30)); } catch (e) { err = e; }
    assert(err && err.name === "NotReadableError", "camera error: " + err);
});
test("picker cancel -> throws, no live tracks, stream never reopened", async () => {
    __pickerImpl = () => Promise.reject(new Error("closed"));
    let err;
    try { await hv.getHeadsetDisplayMedia(q(720, 30)); } catch (e) { err = e; }
    assert(err && err.message === "closed", "rethrows picker error");
    eq(__gumCalls.length, 1, "only the preview was opened");
    eq(liveCams(), 0, "live camera tracks");
});
test("desktop pick -> null, virtmic.stop called, no live tracks, stream never opened", async () => {
    __pickerImpl = pick(DESK);
    eq(await hv.getHeadsetDisplayMedia(q(720, 30)), null, "result");
    eq(__virmicStops, 1, "virtmic.stop calls");
    eq(__gumCalls.length, 1, "only the preview");
    eq(liveCams(), 0, "live camera tracks");
});
test("desktop pick tolerates virtmic.stop rejecting", async () => {
    VesktopNative.virtmic.stop = () => Promise.reject(new Error("boom"));
    __pickerImpl = pick(DESK);
    eq(await hv.getHeadsetDisplayMedia(q(720, 30)), null, "result");
    eq(liveCams(), 0, "live camera tracks");
});
test("preview getUserMedia failure -> null, picker not opened", async () => {
    __gumFail = true;
    eq(await hv.getHeadsetDisplayMedia(q(720, 30)), null, "result");
    eq(__pickerCalls.length, 0, "picker calls");
});
test("stopping the returned track stops the camera", async () => {
    __pickerImpl = pick(HEAD);
    const ms = await hv.getHeadsetDisplayMedia(q(480, 30));
    eq(liveCams(), 1, "camera live while sharing");
    ms.getVideoTracks()[0].stop();
    eq(liveCams(), 0, "live camera tracks");
});

// ---- on the Frame the picker opens at once ----
/** A Frame whose camera feed takes until ready() is called. */
async function onFrame(run) {
    const saved = window.VesktopNative, toasts = [];
    const feed = { ensured: 0, released: 0 };
    let ready;
    const up = new Promise(r => (ready = r));
    window.Vencord = { Webpack: { Common: { showToast: t => toasts.push(t.text) } } };
    window.VesktopNative = {
        ...saved,
        frame: { isGamescope: true },
        frameCamera: { ensure: () => (feed.ensured++, up), release: async () => void feed.released++ }
    };
    try {
        await run({ feed, ready, toasts });
    } finally { window.VesktopNative = saved; delete window.Vencord; }
}
const until = async (what, f) => {
    for (let i = 0; i < 100 && !f(); i++) await sleep(50);
    assert(f(), what);
};

test("on the Frame: the picker is there before the camera feed, and its picture follows", () => onFrame(async F => {
    let close;
    __pickerImpl = () => new Promise((_, reject) => (close = reject));
    const asked = hv.getHeadsetDisplayMedia(q(720, 30)).catch(e => e.message);
    await until("picker open", () => __pickerCalls.length === 1);
    eq([F.feed.ensured, __gumCalls.length], [1, 0], "the feed is asked for, nothing is waited for");
    eq(__pickerCalls[0].sources[0].url, "", "no picture yet");
    F.ready();
    assert((await __pickerCalls[0].headsetPicture).startsWith("data:image/jpeg"), "the picture comes later");
    eq([liveCams(), F.feed.released], [0, 0], "the camera is free again, the feed is held while the picker is open");
    close(new Error("closed"));
    eq(await asked, "closed", "cancel");
    eq(F.feed.released, 1, "let go on cancel");
}));
test("on the Frame: picking and starting before the picture is there works", () => onFrame(async F => {
    __pickerImpl = pick(HEAD);
    const asked = hv.getHeadsetDisplayMedia(q(480, 30));
    await until("picker open", () => __pickerCalls.length === 1);
    F.ready();
    const ms = await asked;
    eq(ms.getVideoTracks()[0].getSettings().height, 480, "stream at the picked size");
    eq(liveCams(), 1, "only the stream holds the camera: the preview is gone or never opened");
    eq(F.feed.released, 1, "the picker's hold is let go");
}));
test("on the Frame: closing before the camera is up never opens it", () => onFrame(async F => {
    __pickerImpl = () => Promise.reject(new Error("closed"));
    let err;
    try { await hv.getHeadsetDisplayMedia(q(720, 30)); } catch (e) { err = e.message; }
    eq([err, F.feed.released], ["closed", 1], "cancelled and let go");
    F.ready();
    await sleep(500);
    eq(__gumCalls.length, 0, "no preview is opened afterwards");
}));
test("on the Frame: a camera that does not show up is said, and normal screen share follows", () => onFrame(async F => {
    window.__cameraLabel = "Integrated Webcam";
    __pickerImpl = pick(HEAD);
    F.ready();
    eq(await hv.getHeadsetDisplayMedia(q(720, 30)), null, "result");
    eq(await __pickerCalls[0].headsetPicture, "", "no preview");
    eq(F.toasts, ["The headset camera did not start."], "said");
    eq([__virmicStops, F.feed.released], [1, 1], "audio capture and feed let go");
}));
test("on the Frame: a camera that gives no frames does not leave the picker or the stream waiting", () => onFrame(async F => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = () => new Promise(() => {}); // what play() does without frames
    try {
        __pickerImpl = () => new Promise(() => {});
        hv.getHeadsetDisplayMedia(q(720, 30));
        await until("picker open", () => __pickerCalls.length === 1);
        F.ready();
        const picture = await Promise.race([__pickerCalls[0].headsetPicture, sleep(6000).then(() => "hung")]);
        eq([picture, liveCams()], ["", 0], "given up, camera free");
    } finally { HTMLMediaElement.prototype.play = play; }
}));

// ---- streamStats: real loopback WebRTC in Chromium ----
async function loopback() {
    const a = new RTCPeerConnection(), b = new RTCPeerConnection();
    a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate);
    b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate);
    const canvas = document.createElement("canvas");
    canvas.width = 640; canvas.height = 360;
    const g = canvas.getContext("2d");
    let n = 0;
    const timer = setInterval(() => {
        g.fillStyle = `hsl(${(n * 7) % 360},80%,50%)`; g.fillRect(0, 0, 640, 360);
        g.fillStyle = "#fff"; g.fillRect((n * 13) % 600, (n * 7) % 320, 40, 40); n++;
    }, 33);
    const track = canvas.captureStream(30).getVideoTracks()[0];
    a.addTrack(track, new MediaStream([track]));
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    const close = () => { clearInterval(timer); track.stop(); a.close(); b.close(); };
    return { a, b, close };
}
async function encoded(pc, min) {
    for (let i = 0; i < 100; i++) {
        const r = await pc.getStats();
        let ok = false;
        r.forEach(s => { if (s.type === "outbound-rtp" && s.kind === "video" && s.framesEncoded >= min) ok = true; });
        if (ok) return;
        await sleep(100);
    }
    throw new Error("no frames encoded in 10s");
}
test("summarize: real loopback stream -> encoder, size, codec; msPerFrame on 2nd call", async () => {
    const { a, close } = await loopback();
    try {
        await encoded(a, 5);
        const prev = new Map();
        const first = ss.summarize(await a.getStats(), prev);
        eq(first.length, 1, "one video sender");
        eq(first[0].msPerFrame === null || typeof first[0].msPerFrame === "number", true, "first msPerFrame type");
        await sleep(1000);
        const [s] = ss.summarize(await a.getStats(), prev);
        assert(typeof s.encoder === "string" && s.encoder.length > 0 && s.encoder !== "unknown", "encoder: " + s.encoder);
        assert(s.width > 0 && s.height > 0, `size ${s.width}x${s.height}`);
        eq(typeof s.msPerFrame, "number", "msPerFrame on 2nd call: " + s.msPerFrame);
        assert(s.msPerFrame >= 0, "msPerFrame >= 0");
        assert(typeof s.codec === "string" && s.codec.length > 0 && !s.codec.startsWith("video/"), "codec: " + s.codec);
        assert(typeof s.limitedBy === "string" && s.limitedBy.length > 0, "limitedBy");
        assert(typeof s.fps === "number" && s.fps >= 0, "fps");
        eq(s.hardware === null || typeof s.hardware === "boolean", true, "hardware flag");
    } finally { close(); }
});
test("summarize: ignores audio / idle senders and empty reports", async () => {
    eq(ss.summarize(new Map(), new Map()), [], "empty report");
    const fake = new Map([
        ["a", { id: "a", type: "outbound-rtp", kind: "audio", framesEncoded: 10 }],
        ["v", { id: "v", type: "outbound-rtp", kind: "video", framesEncoded: 0 }]
    ]);
    eq(ss.summarize(fake, new Map()), [], "audio + zero-frame video skipped");
});
test("summarize: msPerFrame math from deltas, null with no new frames", () => {
    const rep = (n, t) => new Map([["v", { id: "v", type: "outbound-rtp", kind: "video", framesEncoded: n, totalEncodeTime: t,
        codecId: "c", encoderImplementation: "X", frameWidth: 1280, frameHeight: 720, framesPerSecond: 29.6 }],
        ["c", { id: "c", mimeType: "video/VP8" }]]);
    const prev = new Map();
    const a = ss.summarize(rep(100, 1.0), prev)[0];
    eq(a.msPerFrame, 10, "first: 1.0s/100 frames");
    eq([a.codec, a.fps, a.width, a.height, a.limitedBy], ["VP8", 30, 1280, 720, "unknown"], "fields");
    eq(ss.summarize(rep(110, 1.5), prev)[0].msPerFrame, 50, "delta: 0.5s/10 frames");
    eq(ss.summarize(rep(110, 1.5), prev).length, 0 + 1, "still listed");
    eq(ss.summarize(rep(110, 1.5), prev)[0].msPerFrame, null, "no new frames -> null");
});
test("installStreamStats: wraps constructor, instanceof works, new pc tracked + logged, idempotent", async () => {
    const Orig = window.RTCPeerConnection, origSI = window.setInterval, origLog = console.log;
    let tick = null, installs = 0;
    window.setInterval = (f, ms) => { installs++; if (!tick) tick = f; return origSI(() => {}, 1e9); };
    try {
        ss.installStreamStats(window);
        eq(installs, 0, "no timer before any connection exists");
        const Wrapped = window.RTCPeerConnection;
        assert(Wrapped !== Orig, "constructor replaced");
        const probe = new Wrapped();
        eq(installs, 1, "the first connection starts the timer");
        window.setInterval = origSI;
        assert(probe instanceof Orig && probe instanceof Wrapped, "instanceof works both ways");
        assert(typeof probe.createOffer === "function", "behaves as a peer connection");
        probe.close();
        ss.installStreamStats(window);
        assert(window.RTCPeerConnection === Wrapped, "second install keeps the same wrapper");
        eq(installs, 1, "still only one polling timer");
        // a connection created after install is polled by the timer callback
        const a = new window.RTCPeerConnection(), b = new Orig();
        const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 180;
        const g = canvas.getContext("2d"); let n = 0;
        const t = origSI(() => { g.fillStyle = `hsl(${n++ * 9},80%,50%)`; g.fillRect(0, 0, 320, 180); }, 33);
        const track = canvas.captureStream(30).getVideoTracks()[0];
        try {
            a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate);
            b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate);
            a.addTrack(track);
            await a.setLocalDescription(await a.createOffer());
            await b.setRemoteDescription(a.localDescription);
            await b.setLocalDescription(await b.createAnswer());
            await a.setRemoteDescription(b.localDescription);
            await encoded(a, 5);
            const lines = [];
            console.log = (...x) => lines.push(x.join(" "));
            await tick();
            await sleep(300);
            await tick();
            console.log = origLog;
            const l = lines.find(x => x.startsWith("[FrameCord] stream-stats "));
            assert(l, "tick logged a stream-stats line; got " + JSON.stringify(lines));
            const o = JSON.parse(l.slice("[FrameCord] stream-stats ".length));
            assert(o.encoder && o.width > 0 && o.height > 0, "line content " + l);
        } finally { console.log = origLog; clearInterval(t); track.stop(); a.close(); b.close(); }
    } finally { window.RTCPeerConnection = Orig; window.setInterval = origSI; console.log = origLog; }
});

test("installStreamStats: the timer runs only while a connection is active, and comes back with the next one", async () => {
    class FakePC extends EventTarget { constructor() { super(); this.connectionState = "new"; } async getStats() { return new Map(); } }
    const timers = [];
    const win = { RTCPeerConnection: FakePC, setInterval: f => timers.push({ f, cleared: false }) - 1, clearInterval: i => { timers[i].cleared = true; } };
    ss.installStreamStats(win);
    eq(timers.length, 0, "nothing runs before a connection exists");
    const a = new win.RTCPeerConnection();
    eq(timers.length, 1, "started by the first connection");
    a.connectionState = "connected"; await timers[0].f();
    assert(!timers[0].cleared, "kept while connected");
    a.connectionState = "closed"; await timers[0].f();
    assert(timers[0].cleared, "stopped once nothing is connected");
    const b = new win.RTCPeerConnection();
    eq(timers.length, 2, "a new connection starts it again");
    b.connectionState = "new"; await timers[1].f();
    assert(timers[1].cleared, "a connection that never connects doesn't keep it alive");
    b.connectionState = "connected"; b.dispatchEvent(new Event("connectionstatechange"));
    eq(timers.length, 3, "connecting later restarts it");
    b.connectionState = "closed"; await timers[2].f();
});

test("Go Live options: 480/720 and 30/60, default 720p 30; 1080p only at 30 fps", () => {
    eq([...src.FRAME_RESOLUTIONS], ["480", "720"], "resolutions");
    eq([...src.FRAME_FPS], ["30", "60"], "fps");
    eq({ ...src.DEFAULT_QUALITY }, { resolution: "720", frameRate: "30" }, "default");
    eq([...src.streamResolutions(true, true)], ["480", "720", "1080"], "with 1080p");
    eq(src.streamResolutionLabels(true, true), ["480p", "720p", "1080p (test)"], "labelled as a test");
    eq(src.streamResolutionLabels(true), ["480p", "720p"], "labels without 1080p");
    eq([...src.streamFps(true, "1080")], ["30"], "no 60 fps at 1080p");
    eq([...src.streamFps(true, "720")], ["30", "60"], "60 fps stays a choice at 720p");
});

test("clampQuality maps every old or Discord option onto the Frame's options", () => {
    const c = (r, f) => src.clampQuality(r, f, true);
    eq(c(480, 30), { resolution: 480, frameRate: 30 }, "480p30");
    eq(c(720, 60), { resolution: 720, frameRate: 60 }, "720p60");
    eq(c(1080, 60), { resolution: 720, frameRate: 60 }, "1080 -> 720");
    eq(c(2160, 30), { resolution: 720, frameRate: 30 }, "4K -> 720");
    eq(c(0, 30), { resolution: 720, frameRate: 30 }, "source -> 720");
    eq(c(360, 15), { resolution: 480, frameRate: 30 }, "15 fps -> 30");
    eq(c(720, 5), { resolution: 720, frameRate: 30 }, "5 fps -> 30");
    eq(c(NaN, NaN), { resolution: 720, frameRate: 30 }, "garbage -> safe values");
    const hd = (r, f) => src.clampQuality(r, f, true, true);
    eq(hd(1080, 30), { resolution: 1080, frameRate: 30 }, "1080p30 kept where allowed");
    eq(hd(1080, 60), { resolution: 1080, frameRate: 30 }, "1080p60 -> 1080p30");
    eq(hd(1440, 60), { resolution: 1080, frameRate: 30 }, "more -> 1080p30");
    eq(hd(720, 60), { resolution: 720, frameRate: 60 }, "720p60 unchanged");
    eq(hd(0, 30), { resolution: 720, frameRate: 30 }, "source -> 720, not 1080");
});

test("1080p: only with Nitro, a hardware encoder and no failure in this run; anything unknown says no", () => {
    const saved = window.Vencord;
    const account = premiumType => (window.Vencord = { Webpack: { Common: { UserStore: { getCurrentUser: () => ({ premiumType }) } } } });
    try {
        Object.assign(src.hd, { hardware: true, failed: false, live: false });
        for (const [type, allowed] of [[undefined, false], [null, false], [0, false], [1, true], [2, true], [3, false], [4, false], ["2", false]]) {
            account(type);
            eq(src.offers1080(true), allowed, "premiumType " + JSON.stringify(type));
        }
        account(2);
        eq(src.offers1080(false), false, "not off the Frame (Vesktop's own options there)");
        src.hd.hardware = false;
        eq(src.offers1080(true), false, "no hardware encoder");
        src.hd.hardware = true; src.hd.failed = true;
        eq(src.offers1080(true), false, "failed once in this run");
        src.hd.failed = false;
        for (const broken of [undefined, {}, { Webpack: { Common: { UserStore: { getCurrentUser: () => null } } } },
            { Webpack: { Common: { UserStore: { getCurrentUser: () => { throw new Error("not ready"); } } } } }]) {
            window.Vencord = broken;
            eq(src.offers1080(true), false, "store not there or throwing");
        }
    } finally {
        window.Vencord = saved;
        Object.assign(src.hd, { hardware: false, failed: false, live: false });
    }
});

test("off the Frame: Vesktop's options, default and no clamping", () => {
    const c = (r, f) => src.clampQuality(r, f, false);
    eq(c(1080, 60), { resolution: 1080, frameRate: 60 }, "1080p60 kept");
    eq(c(0, 15), { resolution: 0, frameRate: 15 }, "source / 15 fps kept");
    eq(c(2160, 30), { resolution: 2160, frameRate: 30 }, "4K kept");
    eq([...src.streamResolutions(false)], ["480", "720", "1080", "1440", "2160", "0"], "resolution options");
    eq(src.streamResolutionLabels(false), ["480", "720", "1080", "1440", "2160", "Source"], "labels");
    eq([...src.streamFps(false)], ["15", "30", "60"], "fps options");
    eq([...src.streamFps(false, "1080")], ["15", "30", "60"], "fps options at 1080p");
    eq({ ...src.defaultQuality(false) }, { resolution: "720", frameRate: "30" }, "default 720p30");
    eq([...src.streamResolutions(true)], ["480", "720"], "Frame options");
    eq([...src.streamFps(true)], ["30", "60"], "Frame fps");
    eq({ ...src.defaultQuality(true) }, { resolution: "720", frameRate: "30" }, "Frame default");
});
test("everybody starts from 720p30 once; what is picked afterwards stays", () => {
    const q = (resolution, frameRate) => ({ resolution, frameRate });
    for (const stored of [q("720", "60"), q("480", "30"), q("480", "60"), q("1080", "30"), q("0", "15"), undefined]) {
        const before = { screenshareQuality: stored, other: 1 };
        const copy = JSON.stringify(before);
        const next = src.resetQualityOnce(before, true);
        eq({ ...next.screenshareQuality }, q("720", "30"), "reset from " + JSON.stringify(stored));
        eq([next.frameQuality720p30, next.frameDefault720, next.other], [true, true, 1], "both marks, the rest kept");
        eq(JSON.stringify(before), copy, "the old state is not changed: one write, after");
        eq(src.resetQualityOnce(next, true), null, "only once");
        next.screenshareQuality = q("720", "60");
        eq(src.resetQualityOnce(next, true), null, "a later choice stays");
    }
    eq({ ...src.resetQualityOnce({ frameDefault720: true, screenshareQuality: q("720", "60") }, true).screenshareQuality },
        q("720", "30"), "frame.25's mark does not stand for this one");
    eq(src.resetQualityOnce({ screenshareQuality: q("720", "60") }, false), null, "off the Frame nothing changes");
    const next = src.resetQualityOnce({}, true);
    next.screenshareQuality.frameRate = "60";
    eq(src.DEFAULT_QUALITY.frameRate, "30", "the stored object is a copy of the default");
});
test("isFrame() follows VesktopNative.frame.isGamescope; clampQuality's default uses it", () => {
    const saved = window.VesktopNative;
    try {
        window.VesktopNative = { ...saved, frame: { isGamescope: true } };
        eq(src.isFrame(), true, "gamescope");
        eq(src.clampQuality(1080, 15), { resolution: 720, frameRate: 30 }, "clamped on the Frame");
        window.VesktopNative = { ...saved, frame: { isGamescope: false } };
        eq(src.isFrame(), false, "not gamescope");
        eq(src.clampQuality(1080, 15), { resolution: 1080, frameRate: 15 }, "untouched elsewhere");
        window.VesktopNative = { ...saved };
        eq(src.isFrame(), false, "no flag at all (older preload) counts as not the Frame");
    } finally { window.VesktopNative = saved; }
});
test("lite style: setLite inserts one #frame-cord-lite style, kills animations and hides typing dots, Full removes it", () => {
    const pw = window.pw;
    const host = document.createElement("div");
    host.innerHTML = '<div class="typing_abc"><div class="typingDots_x" id="dots" style="animation:spin 2s infinite;transition:all 5s">...</div></div>';
    document.body.append(host);
    try {
        const dots = document.getElementById("dots");
        eq(getComputedStyle(dots).display !== "none", true, "dots visible before");
        pw.setLite(true); pw.setLite(true);
        eq(document.querySelectorAll("#frame-cord-lite").length, 1, "one style, however often it is set");
        eq(getComputedStyle(dots).display, "none", "typing dots hidden");
        const el = document.createElement("div"); el.style.transition = "all 5s"; host.append(el);
        eq(getComputedStyle(el).transitionDuration, "0s", "transitions off");
        pw.setLite(false);
        eq(document.getElementById("frame-cord-lite"), null, "style removed in Full");
        eq(getComputedStyle(dots).display !== "none", true, "dots visible again");
        pw.setLite(false);
    } finally { pw.setLite(false); host.remove(); }
});
test("lite style: a page with no document element yet does not throw; the style lands at DOMContentLoaded", () => {
    const pw = window.pw;
    const doc = document.implementation.createHTMLDocument("x");
    doc.removeChild(doc.documentElement);
    eq(doc.documentElement, null, "empty document like at renderer start");
    pw.setLite(true, doc); // used to throw "Cannot read properties of null (reading 'append')"
    doc.appendChild(doc.createElement("html")).appendChild(doc.createElement("head"));
    doc.dispatchEvent(new Event("DOMContentLoaded"));
    eq(doc.querySelectorAll("#frame-cord-lite").length, 1, "style added once the page exists");
});
test("lite style: nothing is injected off the Frame at import (no listeners, no style)", () => {
    eq(document.getElementById("frame-cord-lite"), null, "no style");
});

// ---- what the dialog showed is what is sent; the press that asked for it ---------------------------
test("1080p: not sent when the dialog did not offer it, though it could be by the time of the pick", () => onFrame(async F => {
    F.ready();
    const asked = [];
    for (const shown of [false, true]) {
        __pickerImpl = async () => {
            // the encoder has answered and the account may
            src.hd.hardware = true;
            return { id: HEAD, hd: shown };
        };
        window.Vencord = { Webpack: { Common: { UserStore: { getCurrentUser: () => ({ premiumType: 2 }) } } } };
        VesktopNative.frameEncoder = { probe: async () => ({ ok: true }) };
        const s = await hv.getHeadsetDisplayMedia(allow1080 => (asked.push(allow1080), { resolution: 240, frameRate: 30 }));
        s.getTracks().forEach(t => t.stop());
        delete VesktopNative.frameEncoder;
    }
    eq(asked, [false, true], "1080p allowed only where it was shown");
    delete window.Vencord;
    src.hd.hardware = false;
}));
test("go-live: the log says how long before the request the last real press was, and nothing about it", () => onFrame(async F => {
    const handlers = {};
    hv.installPressClock({ addEventListener: (type, f, o) => (handlers[type] = [f, o]) });
    eq(Object.keys(handlers), ["pointerdown", "keydown"], "listens to");
    for (const [, o] of Object.values(handlers)) eq(o, { capture: true, passive: true }, "only watches");
    const logs = [], log = console.log;
    console.log = (...a) => logs.push(a.join(" "));
    try {
        const ask = async () => {
            __pickerImpl = () => Promise.reject(new Error("closed"));
            await hv.getHeadsetDisplayMedia(q(240, 30)).catch(() => {});
            return JSON.parse(logs.filter(l => l.includes("go-live requested")).at(-1).replace(/^[^{]*/, ""));
        };
        handlers.keydown[0]({ isTrusted: false, key: "secret" });
        eq(Object.keys(await ask()), ["ms"], "an event the page made itself does not count");
        handlers.pointerdown[0]({ isTrusted: true });
        await sleep(50);
        const after = await ask();
        assert(after.msAfterPress >= 50 && after.msAfterPress < 5000, "time: " + JSON.stringify(after));
        assert(!logs.join().includes("secret"), "no key");
    } finally { console.log = log; }
}));
