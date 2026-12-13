const hv = window.hv;
const cases = (window.__cases = []);
const test = (n, f) => cases.push([n, f]);
const FULL = "framecord:full", LEFT = "framecord:left", RIGHT = "framecord:right", DESK = "framecord:desktop";

test("eyeRect: even sizes", () => {
    eq(hv.eyeRect(1920, 1080, "left"), { x: 0, y: 0, width: 960, height: 1080 }, "left");
    eq(hv.eyeRect(1920, 1080, "right"), { x: 960, y: 0, width: 960, height: 1080 }, "right");
});
test("eyeRect: odd sizes round down to even", () => {
    for (const [w, h] of [[1921, 1081], [1923, 1079], [641, 481], [7, 5]]) {
        for (const eye of ["left", "right"]) {
            const r = hv.eyeRect(w, h, eye);
            assert(r.width % 2 === 0 && r.height % 2 === 0, `even for ${w}x${h} ${eye}: ${JSON.stringify(r)}`);
            assert(r.width <= w / 2 && r.height <= h, `within bounds ${w}x${h}`);
            assert(r.x + r.width <= w, `rect inside frame ${w}x${h} ${eye}`);
            assert(r.width > 0 && r.height > 0, "non-empty");
        }
    }
    eq(hv.eyeRect(1921, 1081, "right"), { x: 960, y: 0, width: 960, height: 1080 }, "1921x1081 right");
    // eyes must not overlap
    const l = hv.eyeRect(1923, 100, "left"), r = hv.eyeRect(1923, 100, "right");
    assert(l.x + l.width <= r.x, "eyes do not overlap");
});
test("no SteamVR camera -> null, picker not opened, camera not opened", async () => {
    window.__cameraLabel = "Integrated Webcam";
    eq(await hv.getHeadsetDisplayMedia(), null, "result");
    eq(__pickerCalls.length, 0, "picker calls");
    eq(__streams.length, 0, "getUserMedia calls");
});
test("picker offers 4 sources, thumbnails for the 3 headset ones", async () => {
    __pickerImpl = pick(DESK);
    await hv.getHeadsetDisplayMedia();
    eq(__pickerCalls.length, 1, "picker calls");
    const s = __pickerCalls[0].sources;
    eq(s.map(x => x.id), [FULL, LEFT, RIGHT, DESK], "ids");
    for (const x of s.slice(0, 3)) {
        assert(x.url.startsWith("data:image/jpeg"), `${x.id} thumbnail is a jpeg data url`);
        assert(x.url.length > 500, `${x.id} thumbnail non-trivial (${x.url.length})`);
    }
    assert(s.every(x => x.name), "all have names");
    eq(__pickerCalls[0].skip, false, "skipPicker");
});
test("full -> track at camera size, contentHint default motion", async () => {
    __pickerImpl = pick(FULL);
    const ms = await hv.getHeadsetDisplayMedia();
    assert(ms instanceof MediaStream, "returns MediaStream");
    const tr = ms.getVideoTracks();
    eq(tr.length, 1, "one track");
    const st = tr[0].getSettings();
    const camTrack = __streams[0].getVideoTracks()[0];
    eq([st.width, st.height], [camTrack.getSettings().width, camTrack.getSettings().height], "size matches camera");
    eq(tr[0].contentHint, "motion", "contentHint");
    const f = await firstFrameSize(tr[0]);
    eq([f.w, f.h], [st.width, st.height], "frame size");
});
test("contentHint from picker is honoured", async () => {
    __pickerImpl = pick(FULL, { contentHint: "detail" });
    const ms = await hv.getHeadsetDisplayMedia();
    eq(ms.getVideoTracks()[0].contentHint, "detail", "contentHint");
});
for (const eye of ["left", "right"]) {
    test(`${eye} -> output frames are half width`, async () => {
        __pickerImpl = pick("framecord:" + eye);
        const ms = await hv.getHeadsetDisplayMedia();
        const cam = __streams[0].getVideoTracks()[0].getSettings();
        const f = await firstFrameSize(ms.getVideoTracks()[0]);
        const exp = hv.eyeRect(cam.width, cam.height, eye);
        eq([f.w, f.h], [exp.width, exp.height], "frame size");
        assert(f.w * 2 <= cam.width && f.w * 2 >= cam.width - 3, "about half of camera width");
        eq(ms.getVideoTracks()[0].contentHint, "motion", "contentHint");
    });
}
test("picker rejection -> throws, camera tracks stopped", async () => {
    __pickerImpl = () => Promise.reject(new Error("closed"));
    let err;
    try { await hv.getHeadsetDisplayMedia(); } catch (e) { err = e; }
    assert(err && err.message === "closed", "rethrows picker error");
    assert(__streams.length >= 1, "camera was opened");
    eq(liveCams(), 0, "live camera tracks");
});
test("desktop pick -> null, virtmic.stop called, camera stopped", async () => {
    __pickerImpl = pick(DESK);
    eq(await hv.getHeadsetDisplayMedia(), null, "result");
    eq(__virmicStops, 1, "virtmic.stop calls");
    eq(liveCams(), 0, "live camera tracks");
});
test("desktop pick tolerates virtmic.stop rejecting", async () => {
    VesktopNative.virtmic.stop = () => Promise.reject(new Error("boom"));
    __pickerImpl = pick(DESK);
    eq(await hv.getHeadsetDisplayMedia(), null, "result");
    eq(liveCams(), 0, "live camera tracks");
});
test("getUserMedia failure -> null, picker not opened", async () => {
    __gumFail = true;
    eq(await hv.getHeadsetDisplayMedia(), null, "result");
    eq(__pickerCalls.length, 0, "picker calls");
});
test("stopping returned full track stops the camera", async () => {
    __pickerImpl = pick(FULL);
    const ms = await hv.getHeadsetDisplayMedia();
    assert(liveCams() >= 1, "camera live while sharing");
    ms.getVideoTracks()[0].stop();
    eq(liveCams(), 0, "live camera tracks");
});
for (const eye of ["left", "right"]) {
    test(`stopping returned ${eye} eye track stops the camera`, async () => {
        __pickerImpl = pick("framecord:" + eye);
        const ms = await hv.getHeadsetDisplayMedia();
        assert(liveCams() >= 1, "camera live while sharing");
        ms.getVideoTracks()[0].stop();
        await sleep(100);
        eq(liveCams(), 0, "live camera tracks");
    });
}
test("camera disappearing ends the eye track", async () => {
    __pickerImpl = pick(LEFT);
    const ms = await hv.getHeadsetDisplayMedia();
    const cam = __streams[0].getVideoTracks()[0];
    cam.stop(); // stop() fires no 'ended'; simulate device loss
    cam.dispatchEvent(new Event("ended"));
    await sleep(100);
    eq(ms.getVideoTracks()[0].readyState, "ended", "eye track state");
});
