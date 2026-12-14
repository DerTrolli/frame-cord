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
navigator.mediaDevices.getUserMedia = c => { gumCalls.push(c); return origGum(c); };

ss.installStreamStats(window);

let AUS, VAAPI;
const cases = [];
const test = (n, f) => cases.push([n, f]);

function fakeEncoder() {
    const fe = { starts: [], stops: 0, sent: 0, onUnit: null, onEnded: null, timer: null, i: 0 };
    fe.api = {
        probe: async () => ({ ok: true }),
        start: async o => {
            fe.starts.push(o);
            fe.timer = setInterval(() => {
                const au = AUS[fe.i++ % AUS.length];
                fe.sent++;
                fe.onUnit?.(au.data.slice(), au.key);
            }, 1000 / 30);
            return true;
        },
        stop: async () => { fe.stops++; clearInterval(fe.timer); },
        onFrames: (u, e) => { fe.onUnit = u; fe.onEnded = e; }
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

async function setup({ codec = "H264", worker = true, webcam = true, confirmTimeoutMs = 8000, gumFromStart = 0 } = {}) {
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
    S.stream = await hw.startHardwareStream({ width: 1280, height: 720, fps: 30, cameraDeviceId: S.camId, confirmTimeoutMs });
    const mime = c => RTCRtpSender.getCapabilities("video").codecs.filter(x => x.mimeType === "video/" + c);
    const prefs = mime(codec);
    assert(prefs.length, "browser lacks " + codec);
    const hwT = S.pc1.addTransceiver(S.stream.getVideoTracks()[0], { streams: [S.stream] });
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
        eq(S.fe.starts, [{ width: 1280, height: 720, fps: 30 }], "encoder start args");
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
