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

let AUS, AUS2, AUS3, VAAPI;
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
            clearInterval(fe.timer);
            // a change of quality: what happens with it is the test's to say
            const take = o.take || 0;
            const what = take ? fe.onTake(o) : "ok";
            if (what === "fails") setTimeout(() => fe.onEnded?.(1, "no picture at this size"), 300);
            if (what === "ok") fe.play(o, take);
            return true;
        },
        stop: async id => { fe.stops++; fe.stopIds.push(id); clearInterval(fe.timer); },
        onFrames: (id, u, e) => {
            fe.id = id; fe.onUnit = u; fe.onEnded = e;
            return () => { fe.unsubscribed++; fe.onUnit = null; fe.onEnded = null; };
        }
    };
    fe.onTake = () => "ok";
    /** pictures for a run; a change to 480p gives the smaller set, so the receiver can tell */
    fe.play = (o, take) => {
        clearInterval(fe.timer);
        const units = take && o.height === 480 ? AUS2 : (fe.units ?? AUS);
        fe.i = 0;
        fe.timer = setInterval(() => {
            const au = units[fe.i++ % units.length];
            fe.sent++;
            fe.onUnit?.(au.data.slice(), au.key, take);
            // the main process puts a fresh encoder in the place of one that has lost the camera
            if (fe.lostAfter && fe.sent === fe.lostAfter) {
                clearInterval(fe.timer);
                fe.timer = setTimeout(() => fe.play(o, take), 400);
            }
        }, 1000 / 30);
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

async function setup({ codec = "H264", worker = true, webcam = true, confirmTimeoutMs = 8000, gumFromStart = 0, hwOpts = {}, units, lostAfter } = {}) {
    gumCalls.length = 0; logs.length = 0;
    const S = { msgs: [], cleanup: [] };
    S.fe = fakeEncoder();
    S.fe.units = units;
    S.fe.lostAfter = lostAfter;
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

const covering = () => !!document.getElementById("frame-cord-go-live-cover");
test("H.264: hardware frames reach the receiver at the injected size, worker confirmed", async () => {
    const S = await setup();
    try {
        // as getDisplayMedia's wrapper leaves it: the window stays covered until the picture goes out
        cover.coverUntilLive(true);
        cover.discordHasStream();
        if (!S.has("frameCordConfirmed")) assert(covering(), "Discord having the stream is not enough");
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "worker frameCordConfirmed");
        await waitFor(() => !covering(), 1000, "the cover is gone");
        assert(logs.some(l => /go-live cover off .*"why":"live"/.test(l)), "and says why");
        await waitFor(() => { const v = S.hwVideo(); return v && v.videoWidth === INJ.w; }, 10000, "receiver at 640x360");
        await sleep(1500);
        const a = look(S.hwVideo());
        await sleep(1000);
        const b = look(S.hwVideo());
        eq([b.w, b.h], [INJ.w, INJ.h], "received size (not the placeholder)");
        assert(nonBlack(b), `non-black content: ${JSON.stringify(b)}`);
        assert(b.frames - a.frames >= 10, `frames still flowing: ${a.frames} -> ${b.frames}`);
        assert(logs.some(l => l.includes("streaming with the hardware encoder")), "hwStream logged hardware mode");
        // Chromium only ever encodes the small placeholder; the real size goes to the hardware encoder
        eq([hw.PLACEHOLDER_SIZE.width, hw.PLACEHOLDER_SIZE.height], [288, 162], "placeholder size const");
        const ob = await waitFor(async () => [...(await S.pc1.getStats()).values()].find(r => r.type === "outbound-rtp" && r.kind === "video" && r.mid === "0" && r.frameWidth), 5000, "outbound frameWidth");
        eq([ob.frameWidth, ob.frameHeight], [288, 162], "sent placeholder size (outbound-rtp)");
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
        cover.coverUntilLive(true);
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
        assert(!covering() && logs.some(l => /cover off .*live, encoded in software/.test(l)), "the cover went with the first camera picture");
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
test("the encoder loses the camera after 2 pictures and a fresh one goes on: hardware all the same, and no notice", async () => {
    const S = await setup({ lostAfter: 2 });
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "the encoder's picture at the viewer");
        await sleep(1500);
        const a = look(S.hwVideo()); await sleep(1000); const b = look(S.hwVideo());
        assert(b.frames - a.frames >= 10, `pictures flowing ${a.frames} -> ${b.frames}`);
        eq([S.fallbackGum().length, S.fe.stops, S.fe.starts.length], [0, 0, 1], "camera opened, encoder stopped, starts asked");
        assert(!logs.some(l => l.includes("falling back")), "no fallback: " + logs.join("|"));
    } finally { S.close(); }
});
test("no encryption worker registered: times out and falls back to the camera", async () => {
    const S = await setup({ worker: false, confirmTimeoutMs: 1500 });
    try {
        const marks = async () => ss.summarize(await S.pc1.getStats(), new Map()).map(s => [s.placeholder, s.viewersGet]);
        await waitFor(async () => (await marks()).some(m => m[0]), 1500, "the stand-in is marked before anything of it is swapped");
        eq((await marks()).filter(m => m[0]), [[true, "nothing yet, the stream is starting"]], "what viewers get meanwhile; a camera beside it is not marked");
        await waitFor(() => S.fallbackGum().length >= 1, 8000, "fallback camera");
        await waitFor(() => { const v = S.hwVideo(); return v && nonBlack(look(v)); }, 15000, "camera picture");
        assert(logs.some(l => l.includes("worker never swapped a frame") || l.includes("stream not found")), "timeout reason logged: " + logs.join("|"));
        assert(!(await marks()).some(m => m[0]), "the camera's picture is a real one");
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

/** The picture the streamer sees, the next frame of the track Discord was given: size, darkest and lightest luma. */
async function ownPicture(track) {
    const clone = track.clone();
    const reader = new MediaStreamTrackProcessor({ track: clone }).readable.getReader();
    const { value } = await reader.read();
    const { codedWidth: w, codedHeight: h } = value;
    const data = new Uint8Array(value.allocationSize());
    await value.copyTo(data);
    const luma = data.subarray(0, w * h);
    const r = { size: [w, h], min: Math.min(...luma), max: Math.max(...luma), hash: data.reduce((a, b) => (a * 31 + b) | 0, 0) };
    value.close();
    await reader.cancel();
    clone.stop();
    return r;
}

test("viewers see the camera's colours: red, green, blue and skin", async () => {
    const S = await setup({ units: AUS3 });
    try {
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "viewer");
        const c = document.createElement("canvas");
        c.width = INJ.w; c.height = INJ.h;
        const x = c.getContext("2d", { willReadFrequently: true });
        const seen = () => {
            x.drawImage(S.hwVideo(), 0, 0, INJ.w, INJ.h);
            return [80, 240, 400, 560].map(at => [...x.getImageData(at, 180, 1, 1).data].slice(0, 3)); // the middle of each
        };
        const want = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [200, 150, 120]];
        await waitFor(() => seen().every((p, i) => p.every((v, k) => Math.abs(v - want[i][k]) <= 16)), 8000, "the colours, got " + JSON.stringify(seen()))
            .catch(e => { throw new Error(e.message + ", at the end " + JSON.stringify(seen())); });
    } finally { S.close(); }
});

test("own stream: blank until the swap works, then a still card that says so; viewers get the hardware picture", async () => {
    const S = await setup({ worker: false, confirmTimeoutMs: 60000 });
    try {
        await sleep(600);
        const own = await ownPicture(S.stream.getVideoTracks()[0]);
        eq([own.size, own.min, own.max], [[288, 162], 16, 16], "nothing swaps: nothing that could leak");
    } finally { S.close(); }
    const T = await setup();
    try {
        await waitFor(() => T.has("frameCordConfirmed"), 15000, "confirmed");
        await sleep(600);
        const track = T.stream.getVideoTracks()[0], own = await ownPicture(track);
        eq(own.size, [288, 162], "size");
        assert(own.min >= 16 && own.min < 40 && own.max > 200 && own.max <= 235, "light text on dark: " + JSON.stringify(own));
        await sleep(1500);
        eq((await ownPicture(track)).hash, own.hash, "it does not change");
        await waitFor(() => T.hwVideo()?.videoWidth === INJ.w, 10000, "viewer");
        await waitFor(() => logs.some(l => l.includes("hw-encode sending")), 15000, "what goes out is logged");
    } finally { T.close(); }
});

/** A tile as Discord's web video component makes it (build 701370): it plays again as soon as it hears of a pause. */
function discordTile(stream) {
    const v = Object.assign(document.createElement("video"), { autoplay: true, muted: true, heard: 0 });
    v.addEventListener("pause", () => { v.heard++; v.play().catch(() => {}); });
    document.body.append(v);
    v.srcObject = stream;
    return v;
}
/** How many new pictures an element shows in this time. */
async function pictures(v, ms = 1000) {
    let n = 0, on = true;
    const next = () => v.requestVideoFrameCallback(() => { if (on) { n++; next(); } });
    next();
    await sleep(ms);
    on = false;
    return n;
}

test("own tile: stands still with the card on it, however often Discord makes one; viewers and other tiles play on", async () => {
    const S = await setup();
    try {
        const own = discordTile(S.stream), cam = discordTile(S.cam);
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => own.paused, 3000, "the tile stands still");
        const card = look(own);
        assert(card.w === 288 && card.mean < 60 && card.spread > 100, "it shows the card, not the blank picture from before: " + JSON.stringify(card));
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "viewer");
        const sent = S.fe.sent, seen = look(S.hwVideo()).frames;
        eq(await pictures(own), 0, "pictures drawn for the own tile");
        assert(look(S.hwVideo()).frames - seen >= 20 && S.fe.sent - sent >= 20, "the viewer's picture runs on");
        assert(await pictures(cam) >= 10, "another tile plays");
        eq([own.heard, cam.heard, cam.paused], [0, 0, false], "Discord hears nothing of it");

        const again = discordTile(S.stream);  // the channel left and opened again
        await waitFor(() => again.videoWidth && again.paused, 3000, "a later tile too");
        own.play();                           // Discord starts it again by itself
        await waitFor(() => !own.paused, 1000, "plays");
        await waitFor(() => own.paused, 3000, "and stands still again");
        again.srcObject = null; again.load();
        again.srcObject = S.cam;              // the same element, now for somebody else
        await sleep(1000);
        assert(!again.paused && await pictures(again) >= 10, "somebody else in that element plays");
    } finally { S.close(); }
});
test("own tile: plays again when the camera takes over; Discord hears of pauses again after the stream", async () => {
    const S = await setup({ webcam: false });
    try {
        const own = discordTile(S.stream);
        await waitFor(() => own.paused && S.has("frameCordConfirmed"), 15000, "the tile stands still");
        S.fe.end(1, "gone");
        await waitFor(() => !own.paused && own.videoWidth && own.videoWidth !== 288, 10000, "the camera's picture in the own tile");
        assert(await pictures(own) >= 10, "it plays");
        eq(own.heard, 1, "Discord hears of it once, and plays it");
        own.pause();
        await waitFor(() => own.heard === 2 && !own.paused, 1000, "as Discord has it");
    } finally { S.close(); }
    const T = await setup({ webcam: false });
    try {
        const own = discordTile(T.stream);
        await waitFor(() => own.paused && T.has("frameCordConfirmed"), 15000, "the tile stands still");
        T.stream.getVideoTracks()[0].stop();
        const later = discordTile(T.stream);
        later.dispatchEvent(new Event("pause"));
        eq(later.heard, 1, "nothing of it is left after the stream");
    } finally { T.close(); }
});
test("a placeholder never reaches viewers, also when the worker knows another SSRC than the sender has", async () => {
    const S = await setup({ hwOpts: { pollMs: 60000 } });
    try {
        await waitFor(() => S.has("frameCordConfirmed"), 15000, "confirmed");
        await waitFor(() => S.hwVideo()?.videoWidth === INJ.w, 10000, "injected picture");
        S.worker.postMessage({ frameCordHw: true, ssrc: 1, id: S.fe.starts[0].streamId });
        for (let i = 0; i < 20; i++) {
            await sleep(100);
            eq([S.hwVideo().videoWidth, S.hwVideo().videoHeight], [INJ.w, INJ.h], "what viewers get");
        }
    } finally { S.close(); }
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

// ---- a change of size or frame rate while streaming --------------------------------------------

const SD = { width: 854, height: 480, fps: 30 };
const HD = { width: 1280, height: 720, fps: 30 };

/** A confirmed stream the receiver sees, and what the change listeners were told. */
async function live(hwOpts = {}) {
    const S = await setup({ webcam: false, hwOpts: { changeDelayMs: 200, pollMs: 300, ...hwOpts } });
    S.track = S.stream.getVideoTracks()[0];
    S.changes = [];
    S.off = hw.onQualityChanged((track, running, failed) => S.changes.push({ track, running, failed }));
    await waitFor(() => S.has("frameCordConfirmed"), 15000, "worker frameCordConfirmed");
    await waitFor(() => { const v = S.hwVideo(); return v && v.videoWidth === INJ.w; }, 10000, "receiver at 640x360");
    S.change = size => hw.changeHardwareStream(S.track, size);
    S.end = () => { S.off(); S.close(); };
    return S;
}
const line = text => logs.find(l => l.includes(text));

test("change: several in a row restart the encoder once, for the last one, on the same stream and track", async () => {
    const S = await live();
    try {
        assert(S.change({ width: 1280, height: 720, fps: 60 }), "waits for the encoder");
        assert(S.change(SD), "and again");
        assert(!covering(), "a change during the stream covers nothing");
        await waitFor(() => S.changes.length, 8000, "listeners told");
        eq(S.fe.starts.slice(1), [{ ...SD, streamId: S.fe.id, take: 1 }], "one restart, the last choice, the same stream");
        eq(S.fe.stops, 0, "the camera is not let go: nothing was stopped");
        eq(S.changes, [{ track: S.track, running: SD, failed: null }], "told what runs");
        eq(hw.hardwareSize(S.track), { width: 854, height: 480 }, "the size Discord's limits follow");
        eq(S.track.readyState, "live", "same track");
        await waitFor(() => S.hwVideo().videoWidth === 320, 10000, "viewers get the new picture");
        assert(/changed to 854x480 at 30 fps, \d+ ms without a picture/.test(line("changed to")), "logged: " + line("changed to"));
        eq(S.fallbackGum().length, 0, "no fallback");
    } finally { S.end(); }
});

test("change: the same size and rate again restarts nothing", async () => {
    const S = await live();
    try {
        eq(S.change(HD), false, "nothing to wait for");
        await sleep(700);
        eq(S.fe.starts.length, 1, "no restart");
        eq(S.changes, [], "nobody told");
    } finally { S.end(); }
});

test("change: the placeholder's timestamps follow the new frame rate", async () => {
    const S = await live();
    const reader = new MediaStreamTrackProcessor({ track: S.track.clone() }).readable.getReader();
    const step = async () => {
        const stamps = [];
        while (stamps.length < 2) {
            const { value } = await reader.read();
            stamps.push(value.timestamp);
            value.close();
        }
        return stamps[1] - stamps[0];
    };
    try {
        eq(await step(), 33333, "30 fps");
        S.change({ ...HD, fps: 60 });
        await waitFor(() => S.changes.length, 8000, "changed");
        for (let i = 0; i < 12; i++) await step(); // what was queued before
        eq(await step(), 16667, "60 fps");
    } finally { reader.cancel(); S.end(); }
});

test("change: a setting without a picture goes back to the one that worked, and says which failed", async () => {
    const S = await live();
    try {
        const HD1080 = { width: 1920, height: 1080, fps: 30 };
        S.fe.onTake = o => (o.height === 1080 ? "fails" : "ok");
        S.change(HD1080);
        await waitFor(() => S.changes.length, 8000, "listeners told");
        eq(S.fe.starts.slice(1).map(o => [o.height, o.take]), [[1080, 1], [720, 2]], "tried, then back");
        eq(S.changes[0].running, HD, "what runs");
        eq(S.changes[0].failed, HD1080, "what failed");
        eq(hw.hardwareSize(S.track), { width: 1280, height: 720 }, "limits unchanged");
        const before = S.hwVideo().getVideoPlaybackQuality().totalVideoFrames;
        await waitFor(() => S.hwVideo().getVideoPlaybackQuality().totalVideoFrames > before + 10, 8000, "picture goes on");
        eq(S.fallbackGum().length, 0, "still the hardware encoder");
    } finally { S.end(); }
});

test("change: when the old setting gives no picture either, the camera takes over", async () => {
    const S = await live();
    try {
        S.fe.onTake = () => "fails";
        S.change(SD);
        await waitFor(() => S.fallbackGum().length, 8000, "camera");
        eq(S.fallbackGum()[0].video.height, { ideal: 480, max: 480 }, "at what was asked for");
        eq(S.fe.starts.length, 3, "new setting, old setting, then no more");
        eq(S.changes, [], "nothing runs on the encoder any more");
    } finally { S.end(); }
});

test("change: stopping the stream in the middle ends it, with nothing started afterwards", async () => {
    for (const when of ["before the restart", "during the restart"]) {
        const S = await live();
        try {
            S.fe.onTake = () => "silent";
            S.change(SD);
            if (when === "during the restart") await waitFor(() => S.fe.starts.length === 2, 5000, "restart asked");
            S.track.stop();
            await sleep(800);
            eq(S.fe.starts.length, when === "during the restart" ? 2 : 1, when + ": starts");
            eq(S.fe.stopIds, [S.fe.id], when + ": stopped");
            eq(S.changes, [], when + ": nobody told");
            eq(S.fallbackGum().length, 0, when + ": no camera");
        } finally { S.end(); }
    }
});

test("change: a silent camera is waited for, and the latest choice is not lost meanwhile", async () => {
    const S = await live();
    try {
        S.fe.onTake = o => (o.take === 1 ? "silent" : "ok");
        S.change(SD);
        await waitFor(() => S.fe.starts.length === 2, 5000, "restart asked");
        S.change({ ...SD, fps: 60 });
        await sleep(1500);
        eq(S.fe.starts.length, 2, "one restart at a time");
        eq(S.changes, [], "not judged");
        eq(S.fallbackGum().length, 0, "not given up");
        S.fe.play(SD, 1); // the camera is back
        await waitFor(() => S.changes.length, 8000, "then the next one");
        eq(S.fe.starts.map(o => o.fps), [30, 30, 60], "the newer choice follows");
        eq(S.changes[0].running, { ...SD, fps: 60 }, "runs");
    } finally { S.end(); }
});

test("change: in the camera fallback the camera follows, and Discord's limits are told again", async () => {
    const S = await live();
    const told = [];
    const off = hw.onSoftwareFallback(() => told.push(S.track.getSettings().height));
    try {
        S.fe.end(1, "ffmpeg died");
        await waitFor(() => told.length, 8000, "fallback");
        const camera = () => gumCalls.filter(c => c.video?.deviceId?.exact === S.camId).length;
        eq(S.change(SD), false, "nothing to wait for");
        await waitFor(() => told.length > 1, 8000, "told about the new size");
        await waitFor(() => S.track.getSettings().height === 480, 8000, "the track has it");
        eq(camera(), 1, "the camera was not reopened");
        eq(S.fe.starts.length, 1, "no encoder start");
    } finally { off(); S.end(); }
});

test("sending line: what WebRTC sent is the hardware encoder's bytes; stream-stats marks the placeholder", async () => {
    const S = await live({ since: Date.now() });
    try {
        await waitFor(() => line("hw-encode sending"), 8000, "first line");
        logs.length = 0;
        await waitFor(() => line("hw-encode sending"), 15000, "a full 10 s line");
        const sent = JSON.parse(line("hw-encode sending").replace(/^.*sending /, ""));
        assert(sent.rtpBytes > sent.bytes * 0.7 && sent.rtpBytes < sent.bytes * 1.3, "encoder " + sent.bytes + " vs sent " + sent.rtpBytes);
        eq([sent.pli >= 0, sent.fir >= 0, sent.nack >= 0], [true, true, true], "receiver's requests: " + JSON.stringify(sent));
        assert(sent.lost >= 0, "loss as the receiver reports it: " + JSON.stringify(sent));
        const stats = ss.summarize(await S.pc1.getStats(), new Map());
        eq(stats.map(s => [s.width, s.placeholder, s.viewersGet]), [[288, true, "the hardware encoder's 1280x720 at 30 fps"]], "marked");
        S.track.stop();
        eq(ss.summarize(await S.pc1.getStats(), new Map()).filter(s => s.placeholder), [], "not after the stream");
    } finally { S.end(); }
});

test("times: the first picture and the confirmed swap are logged with the time since the pick", async () => {
    const S = await live({ since: Date.now() - 1000 });
    try {
        for (const what of ["first picture from the encoder", "streaming with the hardware encoder"]) {
            const ms = JSON.parse(line(what).replace(/^[^{]*/, "")).msSincePick;
            assert(ms >= 1000 && ms < 20000, what + ": " + line(what));
        }
    } finally { S.end(); }
});

window.runAll = async only => {
    AUS = (await (await fetch("/aus.json")).json()).map(u => ({ key: u.k, data: Uint8Array.from(atob(u.b), c => c.charCodeAt(0)) }));
    AUS2 = (await (await fetch("/aus2.json")).json()).map(u => ({ key: u.k, data: Uint8Array.from(atob(u.b), c => c.charCodeAt(0)) }));
    AUS3 = (await (await fetch("/aus3.json")).json()).map(u => ({ key: u.k, data: Uint8Array.from(atob(u.b), c => c.charCodeAt(0)) }));
    VAAPI = await (await fetch("/vaapi.js")).text();
    const out = [];
    for (const [name, fn] of cases) {
        if (only && !name.includes(only)) continue;
        try { await fn(); out.push({ name, ok: true }); }
        catch (e) { out.push({ name, ok: false, err: String((e && e.stack) || e).split("\n").slice(0, 3).join("\n") + "\n  logs: " + logs.slice(-4).join(" | ") }); }
    }
    return out;
};
