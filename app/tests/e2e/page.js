// Runs inside Electron's Chromium (has H.264 decode). Loopback WebRTC with the real hwStream.ts,
// vaapiH264.js worker, and a stubbed VesktopNative.frameEncoder feeding real libx264 AUs.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
async function waitFor(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + what);
        await sleep(100);
    }
}
const INJ = { w: 640, h: 360 };
const logs = [];
const origLog = console.log.bind(console);
console.log = (...a) => { logs.push(a.join(" ")); origLog(...a); };
const gumCalls = [];
const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
let gumFailsForCamera = false; // fails the fallback's request for the exact headset camera
navigator.mediaDevices.getUserMedia = c => {
    gumCalls.push(c);
    if (gumFailsForCamera && c?.video?.deviceId?.exact) return Promise.reject(new DOMException("denied", "NotAllowedError"));
    return origGum(c);
};

ss.installStreamStats(window);

let AUS, VAAPI;
const cases = [];
const test = (n, f) => cases.push([n, f]);

function fakeEncoder() {
    const fe = { starts: [], stops: 0, stopIds: [], unsubscribed: 0, startOk: true, sent: 0, onUnit: null, onEnded: null, timer: null, i: 0 };
    fe.api = {
        probe: async () => ({ ok: true }),
        start: async o => {
            fe.starts.push(o);
            if (fe.startOk === "throw") throw new Error("ipc failed");
            if (!fe.startOk) return false;
            fe.timer = setInterval(() => {
                const au = AUS[fe.i++ % AUS.length];
                fe.sent++;
                fe.onUnit?.(au.data.slice(), au.key);
            }, 1000 / 30);
            return true;
        },
        stop: async id => { fe.stops++; fe.stopIds.push(id); clearInterval(fe.timer); },
        onFrames: (id, u, e) => {
            fe.id = id; fe.onUnit = u; fe.onEnded = e;
            return () => { fe.unsubscribed++; fe.onUnit = null; fe.onEnded = null; };
        }
    };
    fe.end = (code, err) => { clearInterval(fe.timer); fe.onEnded(code, err); };
    return fe;
}

/** Look at a received video: size, mean luma and luma spread of its current picture. */
function look(video) {
    const c = document.createElement("canvas");
    c.width = 64; c.height = 36;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(video, 0, 0, 64, 36);
    const d = x.getImageData(0, 0, 64, 36).data;
    let sum = 0, min = 255, max = 0;
    for (let i = 0; i < d.length; i += 4) {
        const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        sum += y; min = Math.min(min, y); max = Math.max(max, y);
    }
    return { w: video.videoWidth, h: video.videoHeight, mean: sum / (d.length / 4), spread: max - min,
        frames: video.getVideoPlaybackQuality().totalVideoFrames };
}
const nonBlack = l => l.w > 0 && l.mean > 40 && l.spread > 30;

async function setup({ codec = "H264", worker = true, webcam = true, confirmTimeoutMs = 8000, gumFromStart = 0, hwOpts = {} } = {}) {
    gumCalls.length = 0; logs.length = 0;
    const S = { msgs: [], cleanup: [] };
    S.fe = fakeEncoder();
    window.VesktopNative = { frameEncoder: S.fe.api };
    const devs = await navigator.mediaDevices.enumerateDevices();
    S.camId = devs.find(d => d.kind === "videoinput").deviceId;
    S.pc1 = new RTCPeerConnection(); S.pc2 = new RTCPeerConnection();
    S.pc1.onicecandidate = e => e.candidate && S.pc2.addIceCandidate(e.candidate);
    S.pc2.onicecandidate = e => e.candidate && S.pc1.addIceCandidate(e.candidate);
    S.recv = {};
    S.pc2.ontrack = e => {
        const v = document.createElement("video");
        v.muted = true; v.autoplay = true; v.playsInline = true;
        v.srcObject = new MediaStream([e.track]);
        document.body.appendChild(v);
        v.play().catch(() => {});
        S.recv[e.transceiver.mid] = v;
    };
    if (worker) {
        const text = `const workerUrl=${JSON.stringify(location.origin + "/stub.js")};\n` + VAAPI;
        S.worker = new Worker(URL.createObjectURL(new Blob([text], { type: "text/javascript" })));
        S.worker.addEventListener("error", e => S.msgs.push({ workerError: e.message }));
        S.worker.addEventListener("message", e => S.msgs.push(e.data)); // spy, runs before registerEncryptionWorker's
        hw.registerEncryptionWorker(S.worker);
    }
    S.stream = await hw.startHardwareStream({ width: 1280, height: 720, fps: 30, cameraDeviceId: S.camId, confirmTimeoutMs, ...hwOpts });
    const mime = c => RTCRtpSender.getCapabilities("video").codecs.filter(x => x.mimeType === "video/" + c);
    const prefs = mime(codec);
    assert(prefs.length, "browser lacks " + codec);
    const hwT = S.hwT = S.pc1.addTransceiver(S.stream.getVideoTracks()[0], { streams: [S.stream] });
    hwT.setCodecPreferences(prefs);
    if (worker) hwT.sender.transform = new RTCRtpScriptTransform(S.worker, { vesktopVideoSender: true });
    if (webcam) {
        S.cam = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } });
        S.camTrack = S.cam.getVideoTracks()[0];
        const t = S.pc1.addTransceiver(S.camTrack, { streams: [S.cam] });
        t.setCodecPreferences(prefs);
        if (worker) t.sender.transform = new RTCRtpScriptTransform(S.worker, { vesktopVideoSender: true });
    }
    S.gumBefore = gumCalls.length; // calls made so far (camera for webcam + none from hwStream yet)
    await S.pc1.setLocalDescription(await S.pc1.createOffer());
    await S.pc2.setRemoteDescription(S.pc1.localDescription);
    await S.pc2.setLocalDescription(await S.pc2.createAnswer());
    await S.pc1.setRemoteDescription(S.pc2.localDescription);
    S.hwVideo = () => S.recv["0"];
    S.camVideo = () => S.recv["1"];
    S.fallbackGum = () => gumCalls.slice(S.gumBefore).filter(c => c.video?.deviceId?.exact === S.camId);
    S.has = k => S.msgs.some(m => m && k in m);
    S.close = () => {
        S.stream.getVideoTracks()[0].stop();
        S.cam?.getTracks().forEach(t => t.stop());
        S.pc1.close(); S.pc2.close();
        S.worker?.terminate();
        document.querySelectorAll("video").forEach(v => v.remove());
        clearInterval(S.fe.timer);
    };
    return S;
}

test("H.264: hardware frames reach the receiver at the injected size, worker confirmed", async () => {
    const S = await setup();
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "worker frameCordConfirmed");
        await waitFor(() => { const v = S.hwVideo(); return v && v.videoWidth === INJ.w; }, 10000, "receiver at 640x360");
        await sleep(1500);
        const a = look(S.hwVideo());
        await sleep(1000);
        const b = look(S.hwVideo());
        eq([b.w, b.h], [INJ.w, INJ.h], "received size (not the 128x72 placeholder)");
        assert(nonBlack(b), `non-black content: ${JSON.stringify(b)}`);
        assert(b.frames - a.frames >= 10, `frames still flowing: ${a.frames} -> ${b.frames}`);
        assert(logs.some(l => l.includes("streaming with the hardware encoder")), "hwStream logged hardware mode");
        // Chromium only ever encodes the small placeholder; the real size goes to the hardware encoder
        eq([hw.PLACEHOLDER_SIZE.width, hw.PLACEHOLDER_SIZE.height], [128, 72], "placeholder size const");
        const ob = await waitFor(async () => [...(await S.pc1.getStats()).values()].find(r => r.type === "outbound-rtp" && r.kind === "video" && r.mid === "0" && r.frameWidth), 5000, "outbound frameWidth");
        eq([ob.frameWidth, ob.frameHeight], [128, 72], "sent placeholder size (outbound-rtp)");
        assert(/^hw/.test(S.fe.starts[0].streamId), "start carries a stream id: " + JSON.stringify(S.fe.starts));
        eq({ ...S.fe.starts[0], streamId: "-" }, { width: 1280, height: 720, fps: 30, streamId: "-" }, "encoder start args");
        eq(S.fe.stops, 0, "encoder not stopped");
        eq(S.fallbackGum().length, 0, "camera not opened for fallback");
        assert(!S.has("frameCordCodec"), "no codec complaint");
    } finally { S.close(); }
});
test("H.264: a webcam-like second sender in the same connection/worker is NOT swapped", async () => {
    const S = await setup();
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.camVideo() && S.camVideo().videoWidth > 0, 10000, "webcam receiver");
        await sleep(1000);
        const own = S.camTrack.getSettings();
        const first = look(S.camVideo());
        // sample for 2 s: the webcam must keep its own size and picture the whole time
        const samples = [];
        for (let i = 0; i < 20; i++) { samples.push(look(S.camVideo())); await sleep(100); }
        const last = samples[samples.length - 1];
        for (const c of samples) {
            assert(!(c.w === INJ.w && c.h === INJ.h), `webcam received at injected size: ${JSON.stringify(c)}`);
            assert(Math.abs(c.w * own.height - c.h * own.width) < 4 * c.w, `webcam aspect ${c.w}x${c.h} matches its own ${own.width}x${own.height}`);
        }
        assert(nonBlack(last), `webcam content non-black: ${JSON.stringify(last)}`);
        assert(last.frames - first.frames >= 30, `webcam keeps flowing (not dropped): ${first.frames} -> ${last.frames}`);
        const st = [...(await S.pc2.getStats()).values()].filter(r => r.type === "inbound-rtp" && r.kind === "video");
        assert(st.length === 2 && st.every(r => r.framesDecoded > 0), "both receivers decode");
        // and the hw receiver is still on the hardware picture at the same time
        eq([S.hwVideo().videoWidth, S.hwVideo().videoHeight], [INJ.w, INJ.h], "hw receiver still injected");
    } finally { S.close(); }
});
test("VP8 forced: worker reports frameCordCodec, encoder stopped, stream continues from the camera", async () => {
    const S = await setup({ codec: "VP8" });
    try {
        await waitFor(() => S.msgs.find(m => m && m.frameCordCodec), 15000, "frameCordCodec");
        eq(S.msgs.find(m => m && m.frameCordCodec).frameCordCodec, "video/VP8", "codec reported");
        await waitFor(() => S.fe.stops >= 1, 5000, "hardware encoder stop");
        await waitFor(() => S.fallbackGum().length >= 1, 5000, "fallback getUserMedia(exact camera)");
        await waitFor(() => { const v = S.hwVideo(); return v && nonBlack(look(v)); }, 15000, "non-black camera picture");
        const l = look(S.hwVideo());
        assert(!(l.w === INJ.w && l.h === INJ.h), "not the injected size: " + JSON.stringify(l));
        assert(!S.has("frameCordConfirmed"), "never confirmed");
        assert(logs.some(l => l.includes("falling back to software encoding")), "fallback logged");
        const a = look(S.hwVideo()); await sleep(1000); const b = look(S.hwVideo());
        assert(b.frames - a.frames >= 10, `frames flowing after fallback ${a.frames} -> ${b.frames}`);
        eq(S.fe.sent < 400, true, "sanity");
    } finally { S.close(); }
});
test("encoder ends mid-stream: falls back to the camera, receiver leaves the injected picture", async () => {
    const S = await setup();
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "injected picture");
        S.fe.end(1, "ffmpeg died: boom");
        await waitFor(() => S.fallbackGum().length >= 1, 5000, "fallback camera opened");
        await waitFor(() => { const l = look(S.hwVideo()); return nonBlack(l) && !(l.w === INJ.w && l.h === INJ.h); }, 15000, "camera picture (not 640x360)");
        const a = look(S.hwVideo()); await sleep(1000); const b = look(S.hwVideo());
        assert(b.frames - a.frames >= 10, `frames flowing ${a.frames} -> ${b.frames}`);
        assert(S.fe.stops >= 1, "encoder stop requested");
        assert(logs.some(l => l.includes("encoder stopped (exit 1)")), "reason logged");
    } finally { S.close(); }
});
test("no encryption worker registered: times out and falls back to the camera", async () => {
    const S = await setup({ worker: false, confirmTimeoutMs: 1500 });
    try {
        await waitFor(() => S.fallbackGum().length >= 1, 8000, "fallback camera");
        await waitFor(() => { const v = S.hwVideo(); return v && nonBlack(look(v)); }, 15000, "camera picture");
        assert(logs.some(l => l.includes("worker never swapped a frame") || l.includes("stream not found")), "timeout reason logged: " + logs.join("|"));
    } finally { S.close(); }
});
test("stopping the stream stops the encoder and does not open the camera", async () => {
    const S = await setup();
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        S.stream.getVideoTracks()[0].stop();
        await sleep(500);
        eq(S.fe.stops, 1, "encoder stops");
        eq(S.fallbackGum().length, 0, "no fallback camera");
    } finally { S.close(); }
});

test("hardware start fails (false or an IPC error): its listeners are removed, the encoder told to stop, nothing left running", async () => {
    for (const startOk of [false, "throw"]) {
        const fe = fakeEncoder(); fe.startOk = startOk;
        window.VesktopNative = { frameEncoder: fe.api };
        let err = null;
        try { await hw.startHardwareStream({ width: 1280, height: 720, fps: 30, cameraDeviceId: "x" }); } catch (e) { err = e; }
        assert(err, `${startOk}: start throws`);
        eq(fe.unsubscribed, 1, `${startOk}: frame listeners removed`);
        eq(fe.onUnit, null, `${startOk}: no listener left`);
        eq(fe.stopIds, [fe.starts[0].streamId], `${startOk}: encoder stop for this stream`);
        eq(fe.sent, 0, `${startOk}: nothing was started`);
    }
});

test("SSRC change mid-stream is re-broadcast; a worker registered later gets the current state; a worker that errored is dropped; stop tells the workers", async () => {
    const fe = fakeEncoder(); window.VesktopNative = { frameEncoder: fe.api };
    const mock = () => { const m = { posts: [], addEventListener: (t, f) => { if (t === "error") m.fireError = f; }, postMessage: x => m.posts.push(x) }; return m; };
    const w1 = mock(); hw.registerEncryptionWorker(w1);
    let cur = { ssrc: 1111, framesEncoded: 0 };
    const stream = await hw.startHardwareStream({ width: 1280, height: 720, fps: 30, cameraDeviceId: "x", pollMs: 150, confirmTimeoutMs: 60000, find: async () => cur });
    try {
        const on = w => w.posts.filter(m => "frameCordHw" in m);
        await waitFor(() => on(w1).some(m => m.frameCordHw && m.ssrc === 1111), 3000, "first broadcast");
        const id = on(w1)[0].id;
        eq(id, fe.starts[0].streamId, "broadcast carries the stream id");
        const n = on(w1).length; await sleep(600);
        eq(on(w1).length, n, "no re-broadcast while the SSRC is unchanged");
        cur = { ssrc: 2222, framesEncoded: 0 };
        await waitFor(() => on(w1).some(m => m.ssrc === 2222), 3000, "re-broadcast with the new SSRC");
        const w2 = mock(); hw.registerEncryptionWorker(w2);
        eq(w2.posts, [{ frameCordHw: true, ssrc: 2222, id }], "a new worker is told the current state at once");
        const w3 = mock(); hw.registerEncryptionWorker(w3); w3.fireError();
        const before = w3.posts.length;
        await sleep(300); // AUs keep coming
        eq(w3.posts.length, before, "a worker that reported an error gets nothing more");
        assert(w2.posts.some(m => m.frameCordAu), "healthy worker still receives units");
        stream.getVideoTracks()[0].stop();
        await sleep(100);
        eq(on(w1).at(-1), { frameCordHw: false, id }, "stop tells the workers");
        const w4 = mock(); hw.registerEncryptionWorker(w4);
        eq(w4.posts, [], "after the stream, a new worker is told nothing");
    } finally { stream.getVideoTracks()[0].stop(); }
});

test("a re-created encryption worker mid-stream is told the stream and keeps the hardware picture flowing", async () => {
    const S = await setup({ hwOpts: { stallMs: 2500 } });
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "injected picture");
        const text = `const workerUrl=${JSON.stringify(location.origin + "/stub.js")};\n` + VAAPI;
        const w2 = new Worker(URL.createObjectURL(new Blob([text], { type: "text/javascript" })));
        const msgs2 = [];
        w2.addEventListener("message", e => msgs2.push(e.data));
        hw.registerEncryptionWorker(w2);
        S.hwT.sender.transform = new RTCRtpScriptTransform(w2, { vesktopVideoSender: true });
        S.worker.terminate();
        await waitFor(() => msgs2.some(m => m && m.frameCordConfirmed), 10000, "new worker swapped its first frame");
        await sleep(2500);
        const a = look(S.hwVideo()); await sleep(1000); const b = look(S.hwVideo());
        eq([b.w, b.h], [INJ.w, INJ.h], "still the hardware picture, not the placeholder");
        assert(b.frames - a.frames >= 10, `frames flowing ${a.frames} -> ${b.frames}`);
        eq(S.fallbackGum().length, 0, "no fallback to the camera");
        w2.terminate();
    } finally { S.close(); }
});

test("swaps stall while Chromium keeps encoding and units keep coming: falls back to the camera (a healthy stream does not)", async () => {
    const S = await setup({ hwOpts: { pollMs: 300, stallMs: 2000 } });
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "injected picture");
        await sleep(3500);
        eq(S.fallbackGum().length, 0, "healthy: no fallback (worker reports keep it alive)");
        assert(S.msgs.some(m => m && "frameCordSwaps" in m), "worker reported swap progress");
        // the worker stops swapping (as if it had been re-created without knowing the stream)
        S.worker.postMessage({ frameCordHw: true, ssrc: 1, id: S.fe.starts[0].streamId });
        await waitFor(() => S.fallbackGum().length >= 1, 10000, "fallback camera opened");
        assert(logs.some(l => l.includes("not being swapped in")), "reason logged: " + logs.slice(-3).join("|"));
        await waitFor(() => { const l = look(S.hwVideo()); return nonBlack(l) && !(l.w === INJ.w && l.h === INJ.h); }, 15000, "camera picture");
        assert(S.fe.stops >= 1, "encoder stopped");
    } finally { S.close(); }
});

test("fallback camera fails: the stream ends (track ended, listeners gone) instead of freezing on the last frame", async () => {
    const S = await setup();
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        const track = S.stream.getVideoTracks()[0];
        let ended = false; track.addEventListener("ended", () => (ended = true));
        gumFailsForCamera = true;
        S.fe.end(1, "ffmpeg died");
        await waitFor(() => track.readyState === "ended", 5000, "track ended");
        await sleep(50);
        assert(ended, "ended event fired for the consumers");
        eq(S.fe.unsubscribed, 1, "frame listeners removed");
        assert(logs.some(l => l.includes("fallback camera failed")), "logged");
    } finally { gumFailsForCamera = false; S.close(); }
});

test("backpressure: frames are written while the queue is short (desiredSize 0/-1), skipped only when badly backed up", async () => {
    const Real = window.MediaStreamTrackGenerator, writes = []; let room = -hw.MAX_QUEUED_PLACEHOLDERS;
    window.MediaStreamTrackGenerator = function (init) {
        const g = new Real(init), rw = g.writable.getWriter();
        Object.defineProperty(g, "writable", { value: { getWriter: () => ({ get desiredSize() { return room; }, write: f => { writes.push(f); return rw.write(f); } }) } });
        return g;
    };
    const fe = fakeEncoder(); window.VesktopNative = { frameEncoder: fe.api };
    let stream;
    try {
        stream = await hw.startHardwareStream({ width: 1280, height: 720, fps: 30, cameraDeviceId: "x", confirmTimeoutMs: 60000, find: async () => null });
        await sleep(700);
        assert(fe.sent >= 10, "units arrived: " + fe.sent);
        eq(writes.length, 0, "no frame written while the queue is " + hw.MAX_QUEUED_PLACEHOLDERS + " behind");
        room = 0; // one frame in flight: normal, must keep writing (skipping loses access units)
        await waitFor(() => writes.length >= 3, 3000, "frames written at desiredSize 0");
        const n = writes.length; room = -1;
        await waitFor(() => writes.length >= n + 3, 3000, "frames written at desiredSize -1");
    } finally { window.MediaStreamTrackGenerator = Real; stream?.getVideoTracks()[0].stop(); }
});

const toasts = [];
/** The headset view on a Frame with a Nitro account; the encoder behaves per the size asked for. */
async function headsetView({ quality, delivers, premiumType = 2, firstFrameMs = 2500 }) {
    toasts.length = 0; logs.length = 0; gumCalls.length = 0;
    Object.assign(sources.hd, { hardware: false, failed: false, live: false });
    window.Vencord = { Webpack: { Common: {
        showToast: t => toasts.push(t.text),
        UserStore: { getCurrentUser: () => ({ premiumType }) }
    } } };
    const fe = (window.__fe = fakeEncoder()), start = fe.api.start;
    fe.api.start = async o => {
        const ok = await start(o);
        if (!delivers(o)) clearInterval(fe.timer); // started, but no picture comes
        return ok;
    };
    window.VesktopNative = { frame: { isGamescope: true }, frameEncoder: fe.api, virtmic: { stop: async () => {} } };
    // the fake camera stands in for SteamVR's
    const md = navigator.mediaDevices, enumerate = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => (await enumerate()).map(d => ({ kind: d.kind, deviceId: d.deviceId, label: d.kind === "videoinput" ? "SteamVR" : d.label }));
    window.__pickerCalls = []; window.liveCams = () => 0;
    window.__pickerImpl = () => Promise.resolve({ id: "framecord:headset" });
    const asked = [];
    const getQuality = allow1080 => { asked.push(allow1080); return sources.clampQuality(...quality, true, allow1080); };
    try {
        const stream = await hv.getHeadsetDisplayMedia(getQuality, firstFrameMs);
        return { fe, stream, asked, close: () => { stream.getVideoTracks()[0].stop(); clearInterval(fe.timer); delete window.Vencord; } };
    } finally { md.enumerateDevices = enumerate; }
}
const sizes = fe => fe.starts.map(o => `${o.width}x${o.height}@${o.fps}`);

test("1080p: the hardware encoder delivers, the stream is 1080p30 and nothing is said", async () => {
    const S = await headsetView({ quality: [1080, 30], delivers: () => true });
    try {
        eq(sizes(S.fe), ["1920x1080@30"], "encoder sizes");
        eq([sources.hd.hardware, sources.hd.live, sources.hd.failed], [true, true, false], "state");
        eq(hw.hardwareSize(S.stream.getVideoTracks()[0]), { width: 1920, height: 1080 }, "size behind the placeholder");
        eq(toasts, [], "no toast");
    } finally { S.close(); }
});

test("1080p without a picture: hardware 720p instead, said once, not offered again in this run", async () => {
    const S = await headsetView({ quality: [1080, 30], delivers: o => o.height <= 720 });
    try {
        eq(sizes(S.fe), ["1920x1080@30", "1280x720@30"], "encoder sizes");
        eq(S.fe.stopIds, [S.fe.starts[0].streamId], "the silent 1080p encoder is stopped");
        eq(toasts, ["1080p did not work. Streaming at 720p."], "one short sentence");
        eq([sources.hd.failed, sources.hd.live], [true, false], "state");
        eq(sources.offers1080(true), false, "not offered again");
        eq(S.asked, [true, false], "asked for the quality again, without 1080p");
        await waitFor(() => S.fe.sent > 0, 3000, "720p units");
        eq(gumCalls.filter(c => c.video?.height?.max > 720).length, 0, "the camera never at 1080p");
    } finally { S.close(); }
});

test("1080p: an encoder that does not start or ends before a picture also leads to 720p", async () => {
    for (const how of ["false", "ended"]) {
        const S = await headsetView({
            quality: [1080, 30],
            firstFrameMs: 60000,
            delivers: o => {
                if (o.height <= 720) return true;
                if (how === "ended") setTimeout(() => window.__fe.end(1, "no 1080p"), 100);
                return false;
            }
        });
        try {
            eq(sizes(S.fe).at(-1), "1280x720@30", how);
            eq(sources.hd.failed, true, how);
        } finally { S.close(); }
    }
});

test("1080p stored but the account may not: 720p, the encoder is never asked for 1080p", async () => {
    const S = await headsetView({ quality: [1080, 30], premiumType: 0, delivers: () => true });
    try {
        eq(sizes(S.fe), ["1280x720@30"], "encoder sizes");
        eq(sources.hd.live, false, "state");
        eq(toasts, [], "no toast");
    } finally { S.close(); }
});

test("the encoder gives up during a stream: camera at 720p at most, said once", async () => {
    const S = await headsetView({ quality: [1080, 30], delivers: () => true });
    const changed = [];
    const off = hw.onSoftwareFallback(t => changed.push(t));
    const track = S.stream.getVideoTracks()[0];
    try {
        S.fe.end(1, "ffmpeg died");
        S.fe.onEnded?.(1, "again");
        await waitFor(() => changed.length, 8000, "fallback told");
        eq(changed.length, 1, "told once");
        eq(changed[0], track, "for this track");
        eq(hw.hardwareSize(track), undefined, "no hardware picture anymore");
        eq(toasts, ["Streaming without the hardware encoder. Games may stutter."], "one toast");
        eq(gumCalls.filter(c => c.video?.height?.max).at(-1).video.height, { ideal: 720, max: 720 }, "software never at 1080p");
    } finally { off(); S.close(); }
});

window.runAll = async only => {
    AUS = (await (await fetch("/aus.json")).json()).map(u => ({ key: u.k, data: Uint8Array.from(atob(u.b), c => c.charCodeAt(0)) }));
    VAAPI = await (await fetch("/vaapi.js")).text();
    const out = [];
    for (const [name, fn] of cases) {
        if (only && !name.includes(only)) continue;
        try { await fn(); out.push({ name, ok: true }); }
        catch (e) { out.push({ name, ok: false, err: String((e && e.stack) || e).split("\n").slice(0, 3).join("\n") + "\n  logs: " + logs.slice(-4).join(" | ") }); }
    }
    return out;
};
