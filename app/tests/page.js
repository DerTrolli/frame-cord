// Runs inside Chromium. Test bodies live in cases.js; this is the harness.
window.__cameraLabel = "SteamVR";
window.__gumFail = false;
window.__gumCalls = [];
window.__gumHook = null;
window.__streams = [];
window.__virmicStops = 0;
window.__pickerCalls = [];
const virtmicStop = async () => { window.__virmicStops++; };
window.VesktopNative = { virtmic: { stop: virtmicStop } };

const md = navigator.mediaDevices;
const origEnum = md.enumerateDevices.bind(md);
md.enumerateDevices = async () => {
    const list = await origEnum();
    let first = true;
    return list.map(d => {
        if (d.kind !== "videoinput" || !first) return d;
        first = false;
        return { kind: d.kind, deviceId: d.deviceId, groupId: d.groupId, label: window.__cameraLabel };
    });
};
const origGum = md.getUserMedia.bind(md);
md.getUserMedia = async c => {
    window.__gumCalls.push(c);
    if (window.__gumFail) throw new DOMException("denied", "NotAllowedError");
    // hook(constraints, callIndex) may throw to fail a specific call
    if (window.__gumHook) window.__gumHook(c, window.__gumCalls.length);
    const s = await origGum(c);
    window.__streams.push(s);
    return s;
};
// Make the fake camera real: grant permission first so labels/deviceIds exist
window.__ready = origGum({ video: true }).then(s => s.getTracks().forEach(t => t.stop()));

window.reset = () => {
    window.__cameraLabel = "SteamVR";
    window.__gumFail = false;
    window.__gumCalls = [];
    window.__gumHook = null;
    window.__streams = [];
    window.__virmicStops = 0;
    window.VesktopNative.virtmic.stop = virtmicStop;
    window.__pickerCalls = [];
    window.__pickerImpl = () => Promise.reject(new Error("no picker impl set"));
};
window.pick = (id, extra) => () => Promise.resolve({ id, ...extra });
window.liveCams = () => window.__streams.flatMap(s => s.getTracks()).filter(t => t.readyState === "live").length;
window.sleep = ms => new Promise(r => setTimeout(r, ms));
window.firstFrameSize = async track => {
    const p = new MediaStreamTrackProcessor({ track: track.clone() });
    const reader = p.readable.getReader();
    const { value } = await reader.read();
    const r = { w: value.displayWidth, h: value.displayHeight };
    value.close();
    reader.cancel();
    return r;
};
window.assert = (c, msg) => { if (!c) throw new Error("assertion failed: " + msg); };
window.eq = (a, b, msg) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
window.runAll = async () => {
    await window.__ready;
    const out = [];
    for (const [name, fn] of window.__cases) {
        window.reset();
        try { await fn(); out.push({ name, ok: true }); }
        catch (e) { out.push({ name, ok: false, err: String(e && e.stack || e) }); }
        // release anything the case left running
        window.__streams.forEach(s => s.getTracks().forEach(t => t.stop()));
    }
    return out;
};
