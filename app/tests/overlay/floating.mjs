// The floating window and the wrist buttons: the real helper against the mock of SteamVR in its "world" mode, where head,
// hands, triggers and buttons are scripted and the laser works like SteamVR's (app/vr-probe/mock/mock_openvr.cpp).
// Usage: node floating.mjs <dir with fc-overlay + mock libopenvr_api.so> [part of a test name]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readPpm, sleep, startSession, texCount, waitFor } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(path.resolve(process.argv[2]), "fc-overlay");
const only = process.argv[3] ?? "";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-float-"));
const results = [];
const test = (name, fn) => results.push([name, fn]);
const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const near = (a, b, d, m) => assert(Math.abs(a - b) <= d, `${m}: expected ${b} (+-${d}), got ${a}`);

// The order in which the helper makes them, after the tab (4096), its thumbnail and the call bar (4098)
const DASH = 4096, WIN = 4099, WBAR = 4100, CORNER = 4101, CHIP = 4102, FRAME = 4103;
const LASER = /^LASER (on|off) (\S+)$/gm;

// Nothing is left running when a test fails while it starts, or when this script is stopped
const children = new Set();
process.on("exit", () => {
    for (const p of children) p.kill("SIGKILL");
    fs.rmSync(work, { recursive: true, force: true });
});
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => process.exit(1));

/** Stands in for SteamVR's web socket. */
async function fakeWeb(dir) {
    const port = path.join(dir, "web-port"), script = path.join(dir, "web-script");
    fs.writeFileSync(script, "");
    const p = spawn("python3", [path.join(here, "../fake-vrserver.py"), port, script], { stdio: "ignore" });
    children.add(p);
    await waitFor(() => fs.existsSync(port) && fs.readFileSync(port, "utf8"), 5000, "fake web socket");
    return { port: fs.readFileSync(port, "utf8"), send: l => fs.appendFileSync(script, l + "\n"), stop: () => p.kill("SIGKILL") };
}

/**
 * A helper with a head at eye height that looks along -z, and both controllers pointing at the floor. The window opens at
 * 0,1.5,-1.2, 1 m wide, facing the head. win: the app's answer to hello (default: nothing is known); null: an old app.
 */
let count = 0;
async function world(o = {}) {
    const id = ++count, dir = path.join(work, "x" + id);
    fs.mkdirSync(dir);
    const web = o.web ? await fakeWeb(dir) : null;
    const dump = path.join(dir, "dump");
    const conf = path.join(work, "s" + id, ".config/frame-cord/overlay-window.conf");
    const s = await startSession(bin, work, "s" + id, { args: ["--bar-dump", dump, ...(o.args ?? [])], env: { OPENVR_MOCK_WORLD: (o.before ?? ["1"]).join(";"), ...(web ? { FC_VRSERVER_PORT: web.port } : {}), ...(o.env ?? {}) } });
    children.add(s.proc);
    s.web = web, s.conf = conf;
    const closeSession = s.close;
    s.close = async () => { web?.stop(); await closeSession(); };
    s.shown = h => { const m = [...s.mocklog().matchAll(new RegExp(`^(Show|Hide)Overlay handle=${h}$`, "gm"))].pop(); return m?.[1] === "Show"; };
    s.laser = (key = "framecord.window") => [...s.mocklog().matchAll(LASER)].filter(m => m[2] === key).map(m => m[1]);
    s.on = key => s.laser(key).at(-1) === "on";
    /** Where an overlay was put last: axes x, y, z and position p. */
    s.pose = h => {
        const m = [...s.mocklog().matchAll(new RegExp(`^SetOverlayTransformAbsolute handle=${h} .* m=(\\S+)$`, "gm"))].pop();
        assert(m, "no pose for " + h);
        const v = m[1].split(/[/,]/).map(Number);
        return { x: [v[0], v[4], v[8]], y: [v[1], v[5], v[9]], z: [v[2], v[6], v[10]], p: [v[3], v[7], v[11]] };
    };
    s.width = h => Number([...s.mocklog().matchAll(new RegExp(`^SetOverlayWidthInMeters handle=${h} width=(\\S+)$`, "gm"))].pop()[1]);
    /** The room position of a point on an overlay's plane, metres right of and above its middle. */
    s.at = (h, x, y) => { const q = s.pose(h); return q.p.map((v, i) => v + q.x[i] * x + q.y[i] * y); };
    s.hands = { left: [-0.15, 1.3, -0.2], right: [0.15, 1.3, -0.2] };
    s.aim = (hand, [x, y, z]) => s.event(`hand ${hand} ${s.hands[hand].join(" ")} ${x} ${y} ${z}`);
    s.point = (hand, x, y) => s.aim(hand, s.at(WIN, x, y));
    s.rest = hand => s.event(`hand ${hand} ${s.hands[hand].join(" ")} ${s.hands[hand][0]} 0 -0.1`);
    s.button = (hand, x, w = 512) => s.aim(hand, s.at(WBAR, (x - w / 2) * 0.075 / 96, 0));  // x: pixels in the window's bar
    /**
     * Pushes the stick of a hand by y for ms, as the real one shows up: the web socket sends the change, SteamVR's laser
     * (when it is that hand's, and on an overlay) a scroll event in every frame. every: ms between those, 0 for none.
     */
    s.stick = async (hand, y, ms, { said = true, every = 11 } = {}) => {
        if (web && said) web.send(`${hand} /input/thumbstick/y ${y}`);
        const t0 = performance.now();
        for (let n = 0, t; (t = performance.now() - t0) < ms; await sleep(4))
            for (; every && n * every <= t; n++) s.event(`stick 0 ${y / 5} ${hand}`);
        if (web && said) web.send(`${hand} /input/thumbstick/y 0`);
        await sleep(250);  // it comes to rest
    };
    s.lit = async (on = true, key, ms = 2500) => waitFor(() => s.on(key) === on, ms, `laser ${on ? "on" : "off"} ${key ?? ""}\n` + s.out.slice(-1500));
    /** A click with the laser: rests there first, as people do. */
    s.click = async (hand = "right") => { s.event(`trigger ${hand} 1`); await sleep(80); s.event(`trigger ${hand} 0`); await sleep(80); };
    s.clickBar = async (x, w) => { s.button("right", x, w); await s.lit(); await sleep(80); await s.click(); };
    s.twice = async press => { for (const v of [1, 0, 1, 0]) { press(v); await sleep(130); } };
    s.show = () => s.twice(v => s.event(`btn left show ${v}`));  // the double press, as an action
    s.state = () => s.msgs.filter(m => m.t === "win").at(-1);
    s.look = async (t, what) => waitFor(() => s.out.includes(`window: ${t} (`) && [...s.out.matchAll(/window: (hidden|open|locked)[^(\n]* \(/g)].at(-1)[0].startsWith(`window: ${t} (`), 3000, `"${t}" ${what ?? ""}\n` + s.out.slice(-1500));
    s.ppm = name => readPpm(`${dump}.${name}`);

    await s.msg(m => m.t === "hello", "hello");
    s.event("head 0 1.6 0");
    s.rest("left"), s.rest("right");
    if (o.call) s.send({ t: "bar", muted: 0, deaf: 0, call: 1 });
    if (o.win !== null) s.send({ t: "win", fresh: 1, ...(o.win ? { fresh: 0, ...o.win } : {}) });
    s.shm.fill(0, 0xff112233), s.shm.fill(1, 0xff112233);
    s.frame = (slot = 0) => s.send(s.shm.publish(slot));
    s.frame();
    // SteamVR is told again and again to send the states of a controller; what counts is that it has said something
    if (web) await waitFor(() => { for (const h of ["left", "right"]) web.send(h + " /input/thumbstick/x 0"); return ["left", "right"].every(h => s.out.includes(`the ${h} controller answers`)); }, 6000, "web socket\n" + s.out);
    if (!o.closed) await waitFor(() => s.shown(WIN), 4000, "window shown\n" + s.out);
    await sleep(60);
    return s;
}
const PIN = 64, BLOCK = 256, CLOSE = 448, YES = 704, NO = 832;  // pixels in the window's bar

test("start: its own overlays after the others, all plain mouse overlays, no laser; it opens straight ahead with the page's image", async () => {
    const s = await world();
    try {
        const m = s.mocklog();
        for (const [h, key] of [[WIN, "window"], [WBAR, "windowbar"], [CORNER, "corner"], [CHIP, "wrist"], [FRAME, "frame"]]) {
            assert(new RegExp(`^CreateOverlay key=framecord\\.${key} .* handle=${h}$`, "m").test(m), key + " created");
            assert(m.includes(`SetOverlayInputMethod handle=${h} method=1`), key + " takes the mouse");
            assert(m.includes(`SetOverlayFlag handle=${h} flag=32768 on=1`), key + " can be used with the menu open");
        }
        assert(m.includes(`SetOverlayFlag handle=${WIN} flag=131072 on=1`), "smooth scroll");
        eq(s.laser(), [], "the laser was not touched");
        const p = s.pose(WIN);
        [0, 1.5, -1.2].forEach((v, i) => near(p.p[i], v, 0.01, "place " + i));
        assert(p.z[2] > 0.99, "faces the head");
        eq(s.width(WIN), 1, "width");
        await waitFor(() => texCount(s.mocklog(), WIN) >= 1, 1000, "texture");
        assert(m.includes(`TEX handle=${WIN} n=1 1280x800`), "the page's image");
        assert(s.shown(WBAR) && !s.shown(CORNER) && !s.shown(CHIP) && !s.shown(FRAME), "bar, but no corner, no frame and no wrist buttons");
        const hello = s.msgs.find(x => x.t === "hello");
        eq([hello.v, hello.window, hello.wrist, hello.bar], [2, 1, 1, 1], "hello");
        await s.msg(x => x.t === "visible" && x.v === 1, "the app paints for the window");
        eq(s.msgs.find(x => x.t === "surface"), { t: "surface", s: "win" }, "surface");
        await waitFor(() => s.state(), 1000, "state report");
        eq([s.state().open, s.state().pin, s.state().lock, s.state().block, s.state().w], [1, 0, 0, 0, 1], "state report");
        eq(s.state().pose.split(",").length, 12, "with the place");
        assert(!/SECRET|serial/i.test(s.out), "no serial number in the log");
        assert(!/^SetOverlayRaw/m.test(m), "SetOverlayRaw is never called");
        assert(/^UpdateActionState .*priority=0/m.test(m), "the actions take nothing from the game");
        assert(/SetActionManifestPath readable=1 .*default_bindings=5/.test(m), "manifest with five controller types");
    } finally { await s.close(); }
});

test("an old app that does not answer: the window opens by itself after about 1.5 s, the app paints as it always did", async () => {
    const s = await world({ win: null, closed: true });
    try {
        await sleep(700);
        assert(!s.shown(WIN), "it waits for the answer first");
        await waitFor(() => s.shown(WIN), 3000, "window");
        await s.msg(m => m.t === "visible" && m.v === 1, "visible");
        const n = texCount(s.mocklog(), WIN);
        s.frame(1);
        await waitFor(() => texCount(s.mocklog(), WIN) > n, 2000, "a new frame reaches the window");
    } finally { await s.close(); }
});

test("switched off: --no-window --no-wrist makes no overlay, reads no pose and no button; --window-hidden waits for the double press", async () => {
    let s = await world({ args: ["--no-window", "--no-wrist"], closed: true });
    try {
        await sleep(1800);
        assert(!/framecord\.(window|corner|wrist)|SetActionManifestPath|LASER \w+ framecord.w/.test(s.mocklog()), "nothing of it\n" + s.mocklog());
        const hello = s.msgs.find(m => m.t === "hello");
        eq([hello.window, hello.wrist], [0, 0], "hello");
        assert(!s.msgs.some(m => m.t === "win" || m.t === "visible"), "nothing reported: " + JSON.stringify(s.msgs));
        assert(!fs.existsSync(path.dirname(s.conf)), "no settings directory");
    } finally { await s.close(); }
    s = await world({ args: ["--window-hidden"], closed: true });
    try {
        await sleep(400);
        assert(!s.shown(WIN), "closed at first");
        await s.show();
        await waitFor(() => s.shown(WIN), 2000, "double press opens it");
    } finally { await s.close(); }
});

test("laser: on only after a hand rested on the window, off 0.3 s after it left; a sweep does not count; clicks and scrolls reach the page", async () => {
    const s = await world();
    try {
        for (let i = 0; i <= 8; i++) { s.point("right", -0.6 + i * 0.15, 0); await sleep(35); }  // about 4 m/s
        s.rest("right");
        await sleep(300);
        eq(s.laser(), [], "a sweep");
        s.point("right", 0.25, 0.125);
        const t0 = Date.now();
        await s.lit();
        assert(Date.now() - t0 >= 140, "rests first");
        await sleep(80);
        await s.click();
        s.event("stick 0 1");
        await s.msg(m => m.t === "scroll" && m.dy === 1, "scroll");
        const down = s.msgs.find(m => m.k === "down"), up = s.msgs.find(m => m.k === "up");
        near(down.x, 960, 8, "x of the click"), near(down.y, 240, 8, "y of the click"), eq([down.b, up.b], [1, 1], "button");
        assert(s.msgs.findIndex(m => m.t === "surface") < s.msgs.indexOf(down), "the surface is known before the click");
        s.rest("right");
        const t1 = Date.now();
        await s.lit(false);
        assert(Date.now() - t1 >= 250, "stays on a moment");
        eq(s.laser(), ["on", "off"], "once on, once off");
        assert(!s.shown(CORNER), "the corner mark goes with it");
    } finally { await s.close(); }
});

test("double press as SteamVR action: hides the window, the laser goes off first; the next one brings it back; long or slow presses do nothing", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0);
        await s.lit();
        await s.show();
        await s.look("hidden");
        assert(!s.shown(WIN) && !s.shown(WBAR) && !s.shown(CORNER), "all hidden");
        const m = s.mocklog();
        assert(m.lastIndexOf("LASER off framecord.window") < m.lastIndexOf(`HideOverlay handle=${WIN}`), "laser off before it hides");
        await waitFor(() => s.msgs.filter(x => x.t === "visible").at(-1).v === 0, 2500, "the app stops painting");
        await waitFor(() => s.state().open === 0, 1000, "reported");
        for (const v of [1, 0]) { s.event(`btn left show ${v}`); await sleep(500); }
        for (const v of [1, 0, 1, 0]) { s.event(`btn left show ${v}`); await sleep(v ? 80 : 600); }
        assert(!s.shown(WIN), "one long press and two slow ones");
        await s.show();
        await waitFor(() => s.shown(WIN), 2000, "back");
        assert(/buttons: the double press comes from a SteamVR action/.test(s.out), "said once which source works");
    } finally { await s.close(); }
});

test("double press from the web socket: D-pad down of the left controller; one press seen by both sources stays one press", async () => {
    const s = await world({ web: true });
    try {
        const dpad = v => s.web.send(`left /input/dpad_down/click ${v}`);
        // the same single press, the action a moment later: together they would look like two
        dpad(1); await sleep(90); dpad(0); s.event("btn left show 1"); await sleep(90); s.event("btn left show 0");
        await sleep(600);
        assert(s.shown(WIN), "one press");
        await s.twice(v => { dpad(v); s.event(`btn left show ${v}`); });
        await s.look("hidden");
        await sleep(500);
        assert(!s.shown(WIN), "one double press, not two");
        await s.twice(dpad);
        await waitFor(() => s.shown(WIN), 2000, "the web socket alone");
        assert(/buttons: the double press comes from the web socket/.test(s.out), "said which source works");
        eq((s.out.match(/buttons: the double press/g) ?? []).length, 1, "once");
        assert(!s.out.includes("SECRET"), "no device path in the log");
    } finally { await s.close(); }
});

test("web socket: strange messages and a lost connection do no harm; it connects again and works; the action helps out meanwhile", async () => {
    const s = await world({ web: true });
    try {
        s.web.send("junk");
        s.web.send("left /input/dpad_down/click 1");  // held when the connection breaks
        await sleep(150);
        s.web.send("drop");
        await waitFor(() => s.out.includes("the connection ended"), 3000, "noticed\n" + s.out);
        await s.show();
        await s.look("hidden", "by action");
        await waitFor(() => { s.web.send("left /input/thumbstick/x 0"); return (s.out.match(/the left controller answers/g) ?? []).length === 2; }, 8000, "connected again\n" + s.out);
        await s.twice(v => s.web.send(`left /input/dpad_down/click ${v}`));
        await waitFor(() => s.shown(WIN), 2000, "shown by the web socket");
        // it breaks while the window is carried: the window stays there
        s.point("right", 0, 0); s.web.send("right /input/thumbstick/x 0"); await s.lit();
        await waitFor(() => { s.web.send("right /input/thumbstick/x 0"); return (s.out.match(/the right controller answers/g) ?? []).length === 2; }, 3000, "right hand");
        s.web.send("right /input/grip/click 1"); await sleep(400);
        s.point("right", 0.2, 0); await sleep(400);
        const x = s.pose(WIN).p[0];
        assert(x > 0.1, "carried");
        s.web.send("drop"); await sleep(300);
        s.point("right", 0.5, 0); await sleep(400);
        near(s.pose(WIN).p[0], x, 0.03, "let go");
    } finally { await s.close(); }
});

test("web socket connected but deaf for this button: after one press the action counts", async () => {
    const s = await world({ web: true });
    try {
        s.event("btn left show 1"); await sleep(80); s.event("btn left show 0");
        await sleep(700);
        await s.show();
        await s.look("hidden");
        await s.show(); await waitFor(() => s.shown(WIN), 2000, "shown");
        // deaf for grab as well: the action moves it
        s.point("right", 0, 0); await s.lit(); await sleep(150);
        s.event("btn right grab 1"); await sleep(350);
        s.aim("right", s.at(WIN, 0.4, 0)); await sleep(500);
        s.event("btn right grab 0"); await sleep(150);
        assert(s.pose(WIN).p[0] > 0.2, "moved by the action: " + s.pose(WIN).p);
    } finally { await s.close(); }
});

test("grab button (web socket and action): the window follows the hand and faces the head, both hands can; it stays where it is put and is remembered", async () => {
    for (const [web, hand] of [[true, "right"], [false, "left"]]) {
        const s = await world({ web });
        try {
            const grip = v => web ? s.web.send(`${hand} /input/grip/click ${v}`) : s.event(`btn ${hand} grab ${v}`);
            const before = s.pose(WIN).p;
            grip(1); await sleep(200);           // held in the game before the laser is there
            s.point(hand, 0.1, 0); await s.lit();
            await sleep(300);
            s.point(hand, 0.3, 0.1); await sleep(400);
            assert(Math.hypot(...s.pose(WIN).p.map((v, i) => v - before[i])) < 0.001, "a button that was down already does not take it");
            grip(0); s.rest(hand); await s.lit(false);
            const mid = s.at(WIN, 0.1, 0);
            for (let i = 0; i < 16; i++) {  // a hand that swings across the window, as in a game, and grabs something there
                s.point(hand, i % 2 ? 0.25 : -0.25, 0); await sleep(35);
                if (i === 6) grip(1);
            }
            s.at(WIN, 0.1, 0).forEach((v, i) => near(v, mid[i], 0.001, "a press before the laser is on does not take it either"));
            grip(0); await sleep(150);
            s.point(hand, 0.1, 0); await s.lit(); await sleep(150);
            grip(1); await sleep(300);
            const reports = s.msgs.filter(m => m.t === "win").length;
            const to = s.at(WIN, 0.7, 0.2);
            s.aim(hand, to); await sleep(900);
            assert(s.on(), "the laser stays on while it is carried");
            assert(!s.shown(CORNER), "no corner mark meanwhile");
            eq(s.msgs.filter(m => m.t === "win").length, reports, "nothing is reported while it moves");
            grip(0); await sleep(250);
            const p = s.pose(WIN);
            assert(p.p[0] - before[0] > 0.4, `${hand}: moved right: ${p.p}`);
            const eye = [0 - p.p[0], 1.6 - p.p[1], 0 - p.p[2]], l = Math.hypot(...eye);
            near(p.z.reduce((a, v, i) => a + v * eye[i] / l, 0), 1, 0.01, "faces the head");
            near(p.x[1], 0, 0.005, "level");
            await waitFor(() => Math.abs(Number(s.state().pose.split(",")[3]) - p.p[0]) < 0.002, 1000, "new place reported");
            assert(/^distance = \d/m.test(fs.readFileSync(s.conf, "utf8")), "remembered");
            s.rest(hand); await s.lit(false);
            eq(s.msgs.filter(m => m.t === "mouse" && m.k !== "move"), [], "no click for the page");
            const show = () => web ? s.twice(v => s.web.send(`left /input/dpad_down/click ${v}`)) : s.show();
            await show(); await s.look("hidden"); await show();
            await waitFor(() => s.shown(WIN), 2000, "shown again");
            s.pose(WIN).p.forEach((v, i) => near(v, p.p[i], 0.001, "in the same place"));
        } finally { await s.close(); }
    }
});

test("grab and stick: forward pushes the window away, and the page does not scroll", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(150);
        s.event("btn right grab 1"); await sleep(300);
        const d0 = -s.pose(WIN).p[2];
        for (let i = 0; i < 25; i++) { s.event("stick 0 0.1"); await sleep(20); }
        const d1 = -s.pose(WIN).p[2];
        assert(d1 - d0 > 0.15, `farther away: ${d0} -> ${d1}`);
        for (let i = 0; i < 40; i++) { s.event("stick 0 -0.1"); await sleep(20); }
        assert(-s.pose(WIN).p[2] < d1 - 0.2, "and closer");
        s.event("btn right grab 0");
        await sleep(100);
        eq(s.msgs.filter(m => m.t === "scroll"), [], "no scroll");
        // the open menu is in front of the window: the button belongs to what the laser is on
        s.point("right", 0, 0); s.event("shown"); s.event("menu 1"); await sleep(300);
        const p = s.pose(WIN).p;
        s.event("btn right grab 1"); await sleep(250); s.point("right", 0.6, 0); await sleep(400); s.event("btn right grab 0");
        eq(s.pose(WIN).p, p, "not through the menu");
        s.event("menu 0"); s.point("right", 0, 0); await sleep(300);
        s.event("btn right grab 1"); await sleep(250); s.point("right", 0.6, 0); await sleep(400); s.event("btn right grab 0");
        assert(s.pose(WIN).p[0] - p[0] > 0.2, "with the menu elsewhere it can be moved");
    } finally { await s.close(); }
});

// Ways in which SteamVR's laser, and with it the scroll events, stay away from a window that is held (Dec 26: "sometimes
// doesn't work"). The grab button comes from the web socket in all of them, so the grab itself works.
const HELD = {
    "the laser is on it": async () => {},
    "the laser is the other hand's": async (s, pull) => pull("right"),
    "taken just beside its edge": async s => { s.point("left", 0.55, 0); await sleep(100); },
    "another overlay is in front of it": async (s, pull, grip) => { grip(1); await sleep(250); s.event("menu 1"); }
};
for (const [name, before] of Object.entries(HELD))
    test("the stick moves a held window, both ways and at the same speed: " + name, async () => {
        const s = await world({ web: true });
        const far = () => -s.pose(WIN).p[2];
        try {
            const grip = v => s.web.send(`left /input/grip/click ${v}`);
            const pull = async hand => { for (const v of [1, 0]) { s.event(`trigger ${hand} ${v}`); await sleep(60); } };
            s.point("left", 0.2, 0); await s.lit();
            await pull("left");  // SteamVR's one laser goes to the hand that pulls the trigger
            await before(s, pull, grip);
            grip(1);
            await waitFor(() => s.out.includes("held by the left hand (grab button, from the web socket)"), 2000, "held\n" + s.out);
            await sleep(300);
            const d0 = far();
            await s.stick("left", 1, 500);
            const d1 = far();
            await s.stick("left", -1, 500);
            const d2 = far();
            grip(0); s.event("menu 0");
            // e^(1.2 * 0.5 s) = 1.8 times as far along the laser, once, whatever comes by both ways
            assert(d1 / d0 > 1.5 && d1 / d0 < 2.1, `away: ${d0} -> ${d1}`);
            near(d2, d0, 0.25, "and back");
            eq(s.msgs.filter(m => m.t === "scroll"), [], "the page does not scroll");
            await waitFor(() => /window: the stick \(from the web socket\) was pushed for 1\.\d s: \d\.\d\d m away, \d\.\d\d m closer; /.test(s.out), 1000, "said\n" + s.out);
            assert(/; (no|\d+) scroll events? came/.exec(s.out)[1] === "no" === (name !== "the laser is on it"), "how many scroll events\n" + s.out);
        } finally { await s.close(); }
    });

test("the stick from scroll events alone: with a web socket that is deaf for it, and without one; as fast with few events as with many", async () => {
    for (const [web, every] of [[true, 11], [false, 11], [false, 50]]) {
        const s = await world({ web });
        const far = () => -s.pose(WIN).p[2], how = `web ${web}, every ${every} ms`;
        try {
            const grip = v => web ? s.web.send(`left /input/grip/click ${v}`) : s.event(`btn left grab ${v}`);
            if (web) s.web.send("left /input/thumbstick/y 0"), await sleep(1200);  // it has said something about it once
            s.point("left", 0, 0); await s.lit();
            for (const v of [1, 0]) { s.event(`trigger left ${v}`); await sleep(60); }
            grip(1); await sleep(300);
            const d0 = far();
            await s.stick("left", 1, web ? 800 : 500, { said: false, every });
            const d1 = far();
            grip(0);
            assert(d1 / d0 > 1.5 && d1 / d0 < 2.1, `${how}: ${d0} -> ${d1}`);
            await waitFor(() => /window: the stick \(from SteamVR's scroll events\) was pushed for 0\.\d s: \d\.\d\d m away, 0\.00 m closer; \d+ scroll events came/.test(s.out), 1000, how + "\n" + s.out);
        } finally { await s.close(); }
    }
});

test("the stick at the end of the way: held there for longer than SteamVR needs to say nothing new, the log says that it is a limit", async () => {
    const s = await world({ web: true });
    try {
        s.web.send("left /input/thumbstick/y 0");
        s.point("left", 0, 0); await s.lit();
        s.web.send("left /input/grip/click 1"); await sleep(300);
        s.web.send("left /input/thumbstick/y 0.2");  // a small push: three tenths of the way, and nothing more is said
        await waitFor(() => Math.hypot(...s.pose(WIN).p.map((v, i) => v - s.hands.left[i])) > 2.2, 6000, "it goes on\n" + s.out);
        s.web.send("left /input/thumbstick/y 1"); await sleep(1500);
        near(Math.hypot(...s.pose(WIN).p.map((v, i) => v - s.hands.left[i])), 4, 0.02, "4 m from the hand");
        s.web.send("left /input/grip/click 0");
        await waitFor(() => /window: the stick \(from the web socket\) was pushed for \d\.\d s: 2\.\d\d m away, 0\.00 m closer, \d\.\d s of it at a limit, 4\.0 m from the hand, still pushed at the end; no scroll events came/.test(s.out), 1000, "said\n" + s.out);
        // and a grab without the stick says so, too
        s.web.send("left /input/thumbstick/y 0"); await sleep(100);
        s.web.send("left /input/grip/click 1"); await sleep(300); s.web.send("left /input/grip/click 0");
        await waitFor(() => /window: the stick was not pushed; no scroll events came/.test(s.out), 1000, "not pushed\n" + s.out);
    } finally { await s.close(); }
});

test("a controller that falls silent while its stick is pushed does not keep the window going", async () => {
    const s = await world({ web: true });
    const far = () => -s.pose(WIN).p[2];
    try {
        s.web.send("left /input/thumbstick/y 0");
        s.point("left", 0, 0); await s.lit();
        for (const v of [1, 0]) { s.event(`trigger left ${v}`); await sleep(60); }
        s.web.send("left /input/grip/click 1"); await sleep(300);
        s.web.send("left /input/thumbstick/y 0.2"); await sleep(100);
        s.web.send("mute"); await sleep(1900);
        const d = far();
        assert(d > 1.5 && d < 2.5, "it went on for a moment: " + d);
        await sleep(400);
        near(far(), d, 0.001, "and stopped");
        await s.stick("left", -1, 400);
        assert(far() < d * 0.75, `scroll events count then: ${d} -> ${far()}`);
    } finally { await s.close(); }
});

test("the trigger never moves the window, also at its edge and before any grab: it clicks and drags in the page", async () => {
    const s = await world({ before: ["actions 0"] });
    try {
        const p = s.pose(WIN).p;
        s.point("right", 0.49, 0); await s.lit(); await sleep(150);
        s.event("trigger right 1"); await sleep(120);
        near(s.msgs.find(m => m.k === "down").x, 1267, 8, "the press goes to the page at once, where it was");
        await sleep(600);
        s.aim("right", s.at(WIN, 0.3, 0.1)); await sleep(500);
        s.event("trigger right 0");
        await s.msg(m => m.k === "up", "its release");
        await sleep(200);
        eq(s.pose(WIN).p, p, "held for a second at the edge and pulled: the window stays");
        eq(s.msgs.filter(m => m.k === "down" || m.k === "up").length, 2, "one press, one release");
        assert(!/held by/.test(s.out), "nothing was held: " + s.out);
        // and there is a way to hide and show it: the button in the menu tab (640 px wide, Pop out is the last)
        s.rest("right"); s.event("shown");
        await waitFor(() => s.shown(4098), 2000, "call bar");
        for (const [open, what] of [[false, "Put back"], [true, "Pop out"]]) {
            s.event("bar move 576 48"); s.event("bar down 576 48"); s.event("bar up 576 48");
            await waitFor(() => s.shown(WIN) === open, 2000, what);
        }
        assert(s.mocklog().includes("TEX handle=4098 n=1 640x96"), "the call bar has five buttons");
    } finally { await s.close(); }
});

test("corner: the mark appears at the corner nearest to the laser; pulling it resizes with the opposite corner in place, between 0.5 and 2.6 m", async () => {
    const s = await world();
    try {
        s.point("right", 0.3, -0.2); await s.lit();
        await waitFor(() => s.shown(CORNER), 1000, "mark");
        const corner = (sx, sy) => s.at(WIN, sx * s.width(WIN) / 2, sy * s.width(WIN) * 0.3125);
        const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
        assert(dist(s.pose(CORNER).p, corner(1, -1)) < 0.05, "bottom right");
        s.point("right", -0.3, 0.2);
        await waitFor(() => dist(s.pose(CORNER).p, corner(-1, 1)) < 0.05, 1000, "top left");
        const fixed = corner(1, -1);
        s.point("right", -0.515, 0.327); await sleep(300);   // just outside the picture's corner
        assert(s.on(), "the laser stays on out there");
        const n = s.msgs.length;
        s.event("trigger right 1"); await sleep(100);
        s.point("right", -0.815, 0.515); await sleep(300);
        near(s.width(WIN), 1.3, 0.03, "wider");
        assert(dist(corner(1, -1), fixed) < 0.004, "the opposite corner stays: " + dist(corner(1, -1), fixed));
        s.aim("right", s.at(WIN, 0.4, -0.2)); await sleep(300);
        near(s.width(WIN), 0.5, 0.001, "not smaller than 0.5 m");
        for (const f of [1, 1, 1]) { s.aim("right", s.at(WIN, -s.width(WIN) / 2 - f * 0.9, s.width(WIN) * 0.3125 + f * 0.55)); await sleep(200); }
        near(s.width(WIN), 2.6, 0.001, "not larger than 2.6 m");
        assert(s.on(), "laser still on");
        s.event("trigger right 0"); await sleep(200);
        assert(!s.msgs.slice(n).some(m => m.k === "down" || m.k === "up"), "no click for the page");
        eq(/^width = (.*)$/m.exec(fs.readFileSync(s.conf, "utf8"))[1], "2.600", "remembered");
        await waitFor(() => s.state().w === 2.6, 1000, "reported");
        eq(texCount(s.mocklog(), CORNER) < 14, true, "the mark is drawn only when it changes");
    } finally { await s.close(); }
});

test("pinned: a double press locks it, the picture takes clicks, but there is no bar, no corner and no moving; the next one unlocks it in place", async () => {
    const s = await world();
    try {
        await s.clickBar(PIN);
        await s.look("open, pinned");
        await waitFor(() => s.ppm("windowbar")?.at(PIN, 10).join() === "255,153,51", 1000, "Pin is marked");
        const p = s.pose(WIN).p;
        s.point("right", 0, 0); await sleep(200);
        await s.show();
        await s.look("locked");
        assert(s.shown(WIN) && !s.shown(WBAR) && !s.shown(CORNER), "only the picture");
        await s.lit();
        await sleep(100);
        const n = s.msgs.length;
        await s.click();
        assert(s.msgs.slice(n).some(m => m.k === "down") && s.msgs.slice(n).some(m => m.k === "up"), "click goes to the page");
        s.event("btn right grab 1"); await sleep(250); s.point("right", 0.6, 0); await sleep(400); s.event("btn right grab 0");
        eq(s.pose(WIN).p, p, "cannot be moved");
        s.point("right", 0.2, -0.36);
        await s.lit(false);
        await s.show();
        await s.look("open, pinned", "again");
        assert(s.shown(WBAR), "bar is back");
        eq(s.pose(WIN).p, p, "same place");
        eq([s.state().pin, s.state().lock], [1, 0], "reported");
    } finally { await s.close(); }
});

test("pinned, locked and Block input: never a laser, whatever points at it, also with the menu open; unlocking gives everything back", async () => {
    const s = await world();
    try {
        await s.clickBar(BLOCK);
        await sleep(200);
        eq(s.state().block, 0, "only a pinned window can block");
        await s.clickBar(PIN);
        await s.look("open, pinned");
        await sleep(100);
        await s.click();  // still on Pin: unpin and pin again
        await s.look("open");
        await s.click();
        await s.look("open, pinned", "again");
        await s.clickBar(BLOCK);
        await s.look("open, pinned, will block input");
        s.point("right", 0, 0); await sleep(300);
        assert(s.on(), "until it is locked it takes clicks");
        s.event("trigger right 1"); await sleep(150);  // locked in the middle of a press
        await s.show();
        await s.look("locked, input blocked");
        await s.lit(false);
        eq(s.msgs.filter(m => m.t === "mouse" && m.k !== "move").at(-1).k, "up", "the page got its release");
        s.event("trigger right 0");
        assert(s.mocklog().includes(`SetOverlayInputMethod handle=${WIN} method=0`), "takes no mouse");
        const n = s.laser().length, m = s.msgs.filter(x => x.t === "mouse").length;
        s.point("left", 0, 0); s.point("right", 0.1, 0); await sleep(700);
        await s.click("left"); await s.click("right");
        eq(s.laser().length, n, "no laser");
        s.event("shown"); await sleep(200);
        await s.click("right");
        eq(s.msgs.filter(x => x.t === "mouse").length, m, "no click, also with the menu open");
        s.event("hidden");
        await s.show();
        await s.look("open, pinned, will block input", "again");
        await s.lit();
        eq(s.mocklog().match(new RegExp(`SetOverlayInputMethod handle=${WIN} method=\\d`, "g")).at(-1), `SetOverlayInputMethod handle=${WIN} method=1`, "takes the mouse again");
        // Pop out / Unlock in the menu is the other way out
        await s.show(); await s.look("locked, input blocked", "again");
        s.event("shown"); await waitFor(() => s.shown(4098), 2000, "call bar");
        s.event("bar move 576 48"); s.event("bar down 576 48"); s.event("bar up 576 48");
        await s.look("open, pinned, will block input", "by the menu button");
    } finally { await s.close(); }
});

test("X: asks first; a double click answers nothing, No, ten seconds and a double press take the question away; the window stays", async () => {
    const s = await world();
    try {
        const asking = () => s.width(WBAR) === 0.7;
        await s.clickBar(CLOSE);
        await waitFor(asking, 1000, "question");
        s.button("right", YES, 896); await sleep(60);
        await s.click();
        assert(asking() && !s.msgs.some(m => m.t === "quit_app"), "too soon for Yes");
        await sleep(500);
        s.button("right", NO, 896); await sleep(150); await s.click();
        await waitFor(() => !asking(), 1000, "No");
        await sleep(100);
        await s.clickBar(CLOSE); await waitFor(asking, 1000, "question 2");
        await s.show();
        await waitFor(() => !asking(), 1000, "double press");
        assert(s.shown(WIN), "the window stays");
        await s.clickBar(CLOSE); await waitFor(asking, 1000, "question 3");
        const t0 = Date.now();
        await waitFor(() => !asking(), 12000, "no answer");
        near(Date.now() - t0, 10000, 700, "after ten seconds");
        assert(s.shown(WIN) && !s.msgs.some(m => m.t === "quit_app"), "nothing closed");
    } finally { await s.close(); }
});

test("X and Yes: everything goes away, the laser first, and the app is asked to quit; it answers and leaves", async () => {
    const s = await world({ call: true });
    try {
        await s.clickBar(CLOSE);
        await waitFor(() => s.width(WBAR) === 0.7, 1000, "question");
        await sleep(550);
        s.button("right", YES, 896); await sleep(150); await s.click();
        await s.msg(m => m.t === "quit_app", "quit_app");
        s.send({ t: "quit_ack" });
        await waitFor(() => !s.shown(WIN) && !s.shown(WBAR) && !s.shown(CORNER) && !s.on(), 1000, "all gone");
        await s.show(); await sleep(300);
        assert(!s.shown(WIN), "cannot be opened any more");
        await sleep(4900);
        assert(!/ending the/.test(s.out) && s.proc.exitCode === null, "the app has answered: it gets time");
        s.conn.destroy();
        eq((await s.exited).code, 0, "ends with the app");
    } finally { await s.close(); }
});

test("X and Yes with an app that hangs: after 5 s the launcher and the app are ended; a parent that is not the launcher is left alone", async () => {
    // the app is a process of its own here: a small script that listens and never answers. The launcher starts it.
    const run = async known => {
        const dir = fs.mkdtempSync(path.join(work, "hang-"));
        const f = n => path.join(dir, n);
        fs.writeFileSync(f("app.mjs"), `import net from "node:net"; import fs from "node:fs";
            process.on("SIGTERM", () => { fs.appendFileSync(${JSON.stringify(f("log"))}, "app TERM\\n"); setTimeout(() => process.exit(0), 300); });
            net.createServer(c => { c.on("data", d => fs.appendFileSync(${JSON.stringify(f("lines"))}, d)); c.on("error", () => {});
                process.on("SIGUSR1", () => c.write('{"t":"win","fresh":1}\\n' + fs.readFileSync(${JSON.stringify(f("frame"))}))); }).listen(${JSON.stringify(f("sock"))}, () => fs.writeFileSync(${JSON.stringify(f("pid"))}, String(process.pid)));`);
        const launcher = f("frame-cord");
        fs.writeFileSync(launcher, `#!/bin/bash\ntrap 'echo launcher TERM >> "${f("log")}"; exit 0' TERM\n"${process.execPath}" "${f("app.mjs")}" &\nwhile :; do wait $! && exit; sleep 0.1; done\n`, { mode: 0o755 });
        const l = spawn("bash", [launcher], { stdio: "ignore" });
        await waitFor(() => fs.existsSync(f("pid")) && fs.readFileSync(f("pid"), "utf8"), 5000, "app");
        const app = Number(fs.readFileSync(f("pid"), "utf8"));
        const end = { kill: () => { try { process.kill(app, "SIGKILL"); } catch {} } };
        children.add(l), children.add(end);
        const s = { events: f("events") };
        const { createShm } = await import("./lib.mjs");
        const shm = createShm(f("shm"));
        fs.writeFileSync(f("frame"), shm.publish(0)), fs.writeFileSync(s.events, ""), fs.writeFileSync(f("lines"), ""), fs.writeFileSync(f("log"), "");
        let out = "";
        const p = spawn(bin, ["--socket", f("sock"), "--shm", f("shm"), "--launcher", known ? launcher : f("another")], {
            env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: "", XDG_RUNTIME_DIR: dir, FC_VRSERVER_PORT: "1", OPENVR_MOCK_WORLD: "1", OPENVR_MOCK_EVENTS: s.events, OPENVR_MOCK_LOG: f("mock") } });
        children.add(p);
        p.stdout.on("data", d => (out += d));
        const exited = new Promise(r => p.on("close", (code, sig) => r({ code, sig })));
        const ev = l => fs.appendFileSync(s.events, l + "\n");
        try {
            await waitFor(() => fs.readFileSync(f("lines"), "utf8").includes("hello"), 5000, "hello\n" + out);
            ev("head 0 1.6 0");
            process.kill(app, "SIGUSR1");
            await waitFor(() => /window: shown/.test(out), 4000, "window\n" + out);
            for (const e of ["wbar move 448 48", "wbar down 448 48", "wbar up 448 48"]) ev(e);
            await sleep(700);
            for (const e of ["wbar move 704 48", "wbar down 704 48", "wbar up 704 48"]) ev(e);
            await waitFor(() => fs.readFileSync(f("lines"), "utf8").includes("quit_app"), 2000, "quit_app\n" + out);
            const t0 = Date.now();
            await waitFor(() => fs.readFileSync(f("log"), "utf8").includes("app TERM"), 8000, "app ended\n" + out);
            near(Date.now() - t0, 5000, 600, "after 5 s");
            await sleep(300);
            eq(fs.readFileSync(f("log"), "utf8").includes("launcher TERM"), known, "launcher ended");
            assert(out.includes(known ? "ending the launcher and the app" : "ending the app"), "logged\n" + out);
            eq((await exited).code, 0, "the helper leaves when the app is gone");
        } finally { for (const x of [p, l, end]) { x.kill("SIGKILL"); children.delete(x); } shm.close(); }
    };
    await Promise.all([run(true), run(false)]);
});

test("wrist buttons: only in a call and while that wrist is held up; the other hand's laser clicks them; mute and full mute go to the app", async () => {
    const s = await world({ args: ["--window-hidden"], closed: true });
    try {
        s.event("wrist left -0.05 1.5 -0.4"); await sleep(600);
        assert(!s.shown(CHIP), "no call");
        s.send({ t: "bar", muted: 0, deaf: 0, call: 1 });
        await waitFor(() => s.shown(CHIP), 2000, "shown in a call\n" + s.out);
        const m = s.mocklog();
        assert(m.lastIndexOf(`SetOverlayTransformAbsolute handle=${CHIP}`) < m.lastIndexOf(`SetOverlayTransformTrackedDeviceRelative handle=${CHIP} device=1`) && m.includes(`SetOverlayTransformAbsolute handle=${CHIP}`), "first a place in the room, then on the left wrist");
        assert(m.lastIndexOf(`handle=${CHIP} device=1`) < m.lastIndexOf(`ShowOverlay handle=${CHIP}`), "placed before it shows");
        const press = async x => {  // x: metres from the middle
            const p = s.pose(CHIP);
            s.aim("right", p.p.map((v, i) => v + p.x[i] * x)); await s.lit(true, "framecord.wrist"); await sleep(100); await s.click();
        };
        await press(-0.025);
        await s.msg(x => x.t === "bar_click" && x.id === "mute", "mute\n" + s.out);
        await press(0.025);
        await s.msg(x => x.t === "bar_click" && x.id === "deafen", "full mute");
        s.send({ t: "bar", muted: 1, deaf: 0, call: 1 });
        await waitFor(() => s.ppm("wrist")?.at(64, 10).join() === "255,153,51", 1000, "muted is marked");
        eq(s.laser(), [], "the window's laser was not used");
        s.event("wrist left -0.05 1.0 -0.4");
        await s.lit(false, "framecord.wrist");
        await waitFor(() => !s.shown(CHIP), 1000, "hidden when lowered");
        s.event("wrist left -0.05 1.5 -0.4"); await waitFor(() => s.shown(CHIP), 2000, "up again");
        s.event("hand left lost"); await waitFor(() => !s.shown(CHIP), 1000, "hidden without tracking");
        s.event("hand left back"); await waitFor(() => s.shown(CHIP), 1000, "back");
        s.send({ t: "bar", muted: 0, deaf: 0, call: 0 }); await waitFor(() => !s.shown(CHIP), 1000, "hidden after the call");
    } finally { await s.close(); }
    const r = await world({ args: ["--window-hidden", "--wrist", "right"], closed: true, call: true });
    try {
        r.event("wrist left -0.05 1.5 -0.4"); await sleep(500);
        assert(!r.shown(CHIP), "not the left one");
        r.event("wrist right 0.05 1.5 -0.4");
        await waitFor(() => r.shown(CHIP), 1000, "--wrist right");
        assert(r.mocklog().includes(`SetOverlayTransformTrackedDeviceRelative handle=${CHIP} device=2`), "on the right wrist");
        r.event("chip down 64 48"); r.event("chip up 64 48"); await sleep(300);  // from the right hand's laser
        assert(!r.msgs.some(m => m.t === "bar_click"), "the hand that wears them cannot press them");
    } finally { await r.close(); }
});

test("tracking lost with the laser on: a hand that is gone gives it back, a held click is released, a lost head changes nothing", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(100);
        s.event("hand right lost"); await s.lit(false);
        s.event("hand right back"); await s.lit(); await sleep(100);
        s.event("trigger right 1");
        await s.msg(m => m.k === "down", "down");
        s.event("hand right lost");
        const t0 = Date.now();
        await s.msg(m => m.k === "up", "the page gets a release");
        near(Date.now() - t0, 1050, 300, "after a second");
        await s.lit(false);
        s.event("trigger right 0"); s.event("hand right gone"); await sleep(200);
        s.event("hand right back"); await s.lit();
        const vis = s.msgs.filter(m => m.t === "visible").length, p = s.pose(WIN).p;
        s.event("head lost"); await sleep(1500);
        assert(s.shown(WIN), "stays");
        eq(s.msgs.filter(m => m.t === "visible").length, vis, "still painted");
        eq(s.pose(WIN).p, p, "same place");
        s.event("head back");
        // a hand that is carrying the window and gets lost lets go of it
        await sleep(100);
        s.event("btn right grab 1"); await sleep(300); s.event("hand right lost"); await sleep(1300);
        s.aim("right", [0.8, 1.5, -1.2]); s.event("hand right back"); await sleep(400);
        s.pose(WIN).p.forEach((v, i) => near(v, p[i], 0.03, "not carried off"));
    } finally { await s.close(); }
    // the head is not there yet at the start: the window waits, it would open anywhere
    const w = await world({ before: ["head lost"], closed: true });
    try {
        await sleep(600);
        assert(!w.shown(WIN), "waits for the head");
        w.event("head back"); await waitFor(() => w.shown(WIN), 1000, "opens");
    } finally { await w.close(); }
});

test("a release that SteamVR did not deliver: the web socket's trigger ends the press, and the laser goes off again", async () => {
    const s = await world({ web: true });
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(100);
        s.event("win down 640 400"); s.web.send("right /input/index_pinch/click 1");
        await s.msg(m => m.k === "down", "down");
        await sleep(300);
        s.web.send("right /input/index_pinch/click 0");  // and no "up" from SteamVR
        await s.msg(m => m.k === "up", "release for the page", 1000);
        s.rest("right"); await s.lit(false);
    } finally { await s.close(); }
});

test("standby: the laser goes off, nothing is painted; everything is back after it", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0); await s.lit();
        s.event("level 3");
        await s.lit(false);
        await waitFor(() => s.msgs.filter(m => m.t === "visible").at(-1).v === 0, 600, "painting stops at once");
        await sleep(500);
        assert(!s.on(), "stays off");
        s.event("level 1");
        await waitFor(() => s.msgs.filter(m => m.t === "visible").at(-1).v === 1, 1000, "painting again");
        await s.lit();
        s.event("level 0"); await sleep(400);
        assert(s.on(), "sitting still is not standby");
    } finally { await s.close(); }
});

test("nobody looks at it: painting stops after a second and comes back at once; the menu tab and the window share one picture", async () => {
    const s = await world();
    try {
        const vis = () => s.msgs.filter(m => m.t === "visible").map(m => m.v);
        await waitFor(() => vis().at(-1) === 1, 1000, "seen");
        s.event("head 0 1.6 0 180");
        await waitFor(() => vis().at(-1) === 0, 2500, "looking away");
        assert(s.shown(WIN), "it stays where it is");
        s.event("head 0 1.6 0");
        await waitFor(() => vis().at(-1) === 1, 300, "looking back");
        const n = vis().length, tab = texCount(s.mocklog(), DASH);
        s.frame(1); await sleep(200);
        eq(texCount(s.mocklog(), DASH), tab, "a closed tab gets no texture");
        s.event("shown");
        await waitFor(() => texCount(s.mocklog(), DASH) === tab + 1, 1000, "the opened tab gets the newest picture");
        const win = texCount(s.mocklog(), WIN);
        s.frame(0);
        await waitFor(() => texCount(s.mocklog(), DASH) === tab + 2 && texCount(s.mocklog(), WIN) === win + 1, 1000, "both get the next one");
        s.event("move 100 100"); s.event("down 100 100"); s.event("up 100 100");
        await waitFor(() => s.msgs.filter(m => m.t === "surface").at(-1).s === "tab", 1000, "pressed in the tab");
        s.event("down 100 100"); s.event("hidden");
        await waitFor(() => s.msgs.filter(m => m.t === "mouse" && m.k !== "move").map(m => m.k).join() === "down,up,down,up", 1000, "a press is let go when the menu closes");
        await waitFor(() => s.msgs.filter(m => m.t === "surface").at(-1).s === "win", 1000, "only the window is left");
        eq(vis().length, n, "the app was not told to stop in between");
    } finally { await s.close(); }
});

test("leaving with the laser on (SIGTERM, SteamVR quits, socket closed): the laser goes off before anything else, then hide, clear, destroy, disconnect", async () => {
    for (const how of ["term", "quit", "socket"]) {
        const s = await world();
        try {
            s.point("right", 0, 0); await s.lit(); await sleep(100);
            s.event("trigger right 1"); await sleep(120);
            if (how === "term") s.proc.kill("SIGTERM"); else if (how === "quit") s.event("quit"); else s.conn.destroy();
            eq((await Promise.race([s.exited, sleep(5000).then(() => "timeout")])), { code: 0, sig: null }, how);
            const m = s.mocklog();
            const order = ["LASER off framecord.window", `HideOverlay handle=${WIN}`, `HideOverlay handle=${DASH}`, `ClearOverlayTexture handle=${DASH}`, `ClearOverlayTexture handle=${WIN}`, `DestroyOverlay handle=${WIN}`, `DestroyOverlay handle=${DASH}`, "\nVR_ShutdownInternal"].map(x => m.lastIndexOf(x));
            assert(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), how + " order " + order);
            for (const h of [WBAR, CORNER, CHIP]) assert(m.includes(`DestroyOverlay handle=${h}`), "destroyed " + h);
            if (how === "quit") eq(s.msgs.filter(x => x.t === "visible").at(-1).v, 0, "painting stops");
            if (how !== "socket") eq(s.msgs.filter(x => x.t === "mouse" && x.k !== "move").at(-1).k, "up", "the page gets its release");
        } finally { await s.close(); }
    }
});

test("helper killed with the laser on: the next one gets the state back and shows the window as it was, or keeps it locked and blocked", async () => {
    const s = await world();
    let state;
    try {
        s.point("right", 0.1, 0); await s.lit(); await sleep(150);
        s.event("btn right grab 1"); await sleep(300); s.aim("right", s.at(WIN, 0.6, 0.1)); await sleep(700); s.event("btn right grab 0"); await sleep(200);
        await s.clickBar(PIN); await s.look("open, pinned");
        await sleep(100);
        state = s.state();
        s.point("right", 0, 0); await sleep(200); assert(s.on(), "laser on");
        s.proc.kill("SIGKILL");
        eq((await s.exited).sig, "SIGKILL", "killed");
    } finally { await s.close(); }
    const n = await world({ win: state });
    try {
        eq(n.state() ?? state, state, "the same state");
        await n.look("open, pinned");
        const want = state.pose.split(",").map(Number);
        n.pose(WIN).p.forEach((v, i) => near(v, want[i * 4 + 3], 0.001, "same place"));
        eq(n.laser(), [], "no laser by itself");
    } finally { await n.close(); }
    const l = await world({ win: { ...state, lock: 1, block: 1 } });
    try {
        await l.look("locked, input blocked");
        l.point("right", 0, 0); await sleep(500);
        eq(l.laser(), [], "a game keeps its controllers");
        await l.show(); await l.look("open, pinned, will block input");
    } finally { await l.close(); }
    const c = await world({ win: { ...state, open: 0 }, closed: true });
    try { await sleep(1800); assert(!c.shown(WIN), "a hidden window stays hidden"); } finally { await c.close(); }
    const g = await world({ win: { open: 1, pin: 0, lock: 1, block: 1, w: 77, pose: "nan,1,2,3,4,5,6,7,8,9,1,2" } });
    try {
        await g.look("open");
        eq(g.width(WIN), 2.6, "width within limits");
        near(g.pose(WIN).p[2], -1.2, 0.05, "nonsense for a place: it opens in front");
    } finally { await g.close(); }
});

test("watchdog: the loop hangs with the laser on: it goes off within a second, and works again afterwards", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(100);
        const t0 = Date.now();
        s.event("stall 2500");
        await waitFor(() => s.mocklog().includes("STALL"), 1000, "stalled");
        await s.lit(false, undefined, 1200);
        assert(Date.now() - t0 < 1200 && !s.out.includes("laser off after"), "while the loop hangs");
        assert(/the helper's loop does not answer/.test(s.out), "logged");
        await waitFor(() => s.on(), 5000, "on again when the loop runs and the hand is still there");
    } finally { await s.close(); }
    const h = await world();
    try {
        h.point("right", 0, 0); await h.lit(); await sleep(100);
        h.event("hang 30000"); h.event("stall 30000");
        eq((await Promise.race([h.exited, sleep(8000).then(() => "timeout")])), { code: 8, sig: null }, "SteamVR does not answer at all: the process ends");
    } finally { await h.close(); }
    const m = await world();
    try {
        await m.clickBar(PIN); await m.look("open, pinned");
        await m.clickBar(BLOCK); await m.look("open, pinned, will block input");
        m.event("hangmouse 30000"); m.show();
        eq((await Promise.race([m.exited, sleep(8000).then(() => "timeout")])), { code: 8, sig: null }, "nor when the window takes no mouse any more");
    } finally { await m.close(); }
});

test("SteamVR moves its room: the window stays where it is in the real room", async () => {
    const s = await world();
    try {
        const p = s.pose(WIN);
        s.event("zero 0.5 0 -0.3 90");
        await waitFor(() => /the room has a new origin/.test(s.out), 1500, "noticed\n" + s.out);
        await sleep(100);
        const q = s.pose(WIN), a = Math.PI / 2;
        const want = [0.5 + p.p[0] * Math.cos(a) + p.p[2] * Math.sin(a), p.p[1], -0.3 - p.p[0] * Math.sin(a) + p.p[2] * Math.cos(a)];
        q.p.forEach((v, i) => near(v, want[i], 0.003, "place " + i));
        near(q.z[0], p.z[2], 0.01, "turned with it");
        // walking and turning is not a new origin
        const n = (s.out.match(/new origin/g) ?? []).length;
        s.event("head 1 1.6 1 40"); await sleep(400);
        eq((s.out.match(/new origin/g) ?? []).length, n, "walking");
    } finally { await s.close(); }
});

test("aim: from SteamVR's pose action; without it from the render model; without both from the last known offset, which keeps the laser until the hand leaves", async () => {
    const s = await world({ before: ["tips 0"] });
    try {
        s.point("right", 0, 0); await s.lit();
        assert(/the right hand points with the render model/.test(s.out), "render model\n" + s.out);
    } finally { await s.close(); }
    const h = await world({ before: ["model 0"] });
    try {
        h.point("right", 0, 0); await h.lit();
        assert(/the right hand points with the pose action/.test(h.out), "pose action\n" + h.out);
        h.event("tips 0"); await sleep(600);
        assert(h.on(), "still on");
        assert(/the right hand points with the last known offset/.test(h.out), "offset\n" + h.out);
        h.rest("right"); await h.lit(false);
    } finally { await h.close(); }
    const n = await world({ before: ["model 0", "tips 0"] });
    try { n.point("right", 0, 0); await sleep(600); eq(n.laser(), [], "nothing known: no laser"); } finally { await n.close(); }
});

test("tracked hands: ring finger pinch twice for the window, a fist to move it", async () => {
    const s = await world({ web: true, before: ["type left fht_hand", "type right fht_hand"] });
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(150);
        s.web.send("right /input/grip/click 1"); await sleep(300);
        const x = s.pose(WIN).p[0];
        s.aim("right", s.at(WIN, 0.5, 0)); await sleep(700); s.web.send("right /input/grip/click 0"); await sleep(150);
        assert(s.pose(WIN).p[0] - x > 0.3, "fist");
        const b = JSON.parse(fs.readFileSync(path.join(s.dir, "frame-cord-overlay/bindings_fht_hand.json"), "utf8")).bindings["/actions/framecord"];
        assert(b.sources.some(q => q.path === "/user/hand/left/input/ring_pinch" && q.inputs.click.output === "/actions/framecord/in/show_left"), "default binding");
    } finally { await s.close(); }
});

// The owner, Dec 26: "in hand tracking mode there's no gesture for me to grab it". SteamVR sends a pinch of any hand to
// the overlay under its laser, so this needs no name of a type or a button. silent, model 0: as with hands on the Frame
test("tracked hands: a pinch on the frame around the window moves it, whatever type the hand is", async () => {
    for (const type of ["fht_hand", "ft_pointer", "hand_of_tomorrow"]) {
        const s = await world({ before: ["model 0", "silent 1", `type right ${type}`] });
        try {
            await sleep(100);
            const before = s.pose(WIN).p;
            s.point("right", -0.54, 0.05); await s.lit();  // straight there, 4 cm beside the picture
            await waitFor(() => s.shown(FRAME), 1000, "the frame");
            await waitFor(() => texCount(s.mocklog(), FRAME) === 2, 1000, "lit under the laser");
            near(s.width(FRAME), 1.16, 0.001, "around the window");
            s.pose(FRAME).p.forEach((v, i) => near(v, before[i] - s.pose(WIN).z[i] * 0.008, 0.001, "behind it"));
            await s.click();
            eq(s.pose(WIN).p, before, "a short pinch does not nudge it");
            s.event("trigger right 1"); await sleep(250);
            s.aim("right", s.at(WIN, 0.1, 0.25)); await sleep(900);
            assert(s.on() && s.shown(FRAME) && !s.shown(CORNER), "laser and frame stay while it is held, the corner mark does not");
            s.event("trigger right 0"); await sleep(150);
            const p = s.pose(WIN).p;
            assert(p[0] - before[0] > 0.4 && p[1] - before[1] > 0.1, `${type}: moved: ${before} -> ${p}\n` + s.out);
            assert(/window: held by the right hand \(pinch on the frame\)/.test(s.out) && /window: let go after \d+\.\d s: the trigger was let go/.test(s.out), "in the log\n" + s.out);
            s.point("right", -0.2, 0); await sleep(400);
            eq(s.pose(WIN).p, p, "stays where it was put");
            eq(s.msgs.filter(m => m.k === "down" || m.k === "up"), [], "no click for the page");
            s.rest("right"); await s.lit(false);
            assert(!s.shown(FRAME), "the frame goes with the laser");
        } finally { await s.close(); }
    }
});

test("tracked hands: a pinch in the picture never moves the window, also at its edge; a corner still resizes, a fist still moves; no frame when locked", async () => {
    const s = await world({ before: ["type right fht_hand"] });
    try {
        const p = s.pose(WIN).p;
        s.point("right", 0.49, 0); await s.lit(); await sleep(150);
        s.event("trigger right 1"); await sleep(400);
        s.aim("right", s.at(WIN, 0.56, 0.1)); await sleep(500);  // pulled out onto the frame
        s.event("trigger right 0");
        await s.msg(m => m.k === "up", "its release");
        eq(s.pose(WIN).p, p, "the window stays");
        eq(s.msgs.filter(m => m.k === "down" || m.k === "up").length, 2, "one press, one release, both for the page");
        s.point("right", 0.515, -0.327); await sleep(200);
        s.event("trigger right 1"); await sleep(150); s.aim("right", s.at(WIN, 0.7, -0.44)); await sleep(400); s.event("trigger right 0"); await sleep(100);
        assert(s.width(WIN) > 1.1, "resized: " + s.width(WIN));
        near(s.width(FRAME), s.width(WIN) * 1.16, 0.02, "the frame goes with it");
        const x = s.pose(WIN).p[0];
        s.point("right", 0, 0); await sleep(200);
        s.event("btn right grab 1"); await sleep(250);
        assert(!s.shown(FRAME), "a fist holds it: no frame");
        s.aim("right", s.at(WIN, 0.4, 0)); await sleep(600); s.event("btn right grab 0"); await sleep(150);
        assert(s.pose(WIN).p[0] - x > 0.25, "fist");
        s.rest("right"); await s.lit(false);
        await s.clickBar(PIN); await s.look("open, pinned");
        await s.show(); await s.look("locked");
        s.point("right", 0, 0); await s.lit();
        const q = s.pose(WIN).p;
        s.point("right", -s.width(WIN) / 2 - 0.05, 0); await sleep(200);
        s.event("trigger right 1"); await sleep(250); s.point("right", 0.3, 0); await sleep(400); s.event("trigger right 0");
        assert(!s.shown(FRAME), "locked: no frame");
        eq(s.pose(WIN).p, q, "locked: it stays");
    } finally { await s.close(); }
});

test("a controller gets no frame: beside the window there is no laser for it, and its trigger moves nothing", async () => {
    const s = await world();
    try {
        const p = s.pose(WIN).p;
        s.point("right", -0.55, 0); await sleep(700);
        eq(s.laser(), [], "no laser beside the picture");
        s.point("right", -0.45, 0); await s.lit(); await sleep(150);
        s.point("right", -0.55, 0); await sleep(150);
        assert(s.on(), "it stays on this near");
        s.event("trigger right 1"); await sleep(250); s.point("right", 0.2, 0); await sleep(400); s.event("trigger right 0"); await sleep(100);
        eq(s.pose(WIN).p, p, "not moved");
        assert(!s.mocklog().includes(`ShowOverlay handle=${FRAME}`), "the frame was never there");
    } finally { await s.close(); }
});

test("a pinch on the frame whose release gets lost: the web socket ends it, or the next pinch, or the hand going away", async () => {
    const take = async s => {
        s.point("right", 0.54, 0); await s.lit(); await sleep(150);
        s.event("trigger right 1"); await sleep(300);
        assert(/held by the right hand \(pinch on the frame\)/.test(s.out), "held\n" + s.out);
    };
    const free = async (s, what) => {
        const x = s.pose(WIN).p[0];
        s.point("right", 0.2, 0); await sleep(500);
        near(s.pose(WIN).p[0], x, 0.001, what);
    };
    const s = await world({ web: true, before: ["type right fht_hand"] });
    try {
        s.point("right", 0.54, 0); await s.lit();
        s.web.send("right /input/index_pinch/click 1"); await take(s);
        s.web.send("right /input/index_pinch/click 0");
        await waitFor(() => /let go after \d+\.\d s: the release got lost/.test(s.out), 2000, "web socket\n" + s.out);
        await free(s, "web socket");
    } finally { await s.close(); }
    const n = await world({ before: ["type right hand_of_tomorrow"] });
    try {
        await take(n);
        n.event("trigger right 1"); await sleep(80); n.event("trigger right 0");
        await waitFor(() => /let go after \d+\.\d s: the trigger was let go/.test(n.out), 1000, "next pinch\n" + n.out);
        await free(n, "next pinch");
        n.event("trigger right 1"); await sleep(50); n.event("trigger right 0");
        n.rest("right"); await n.lit(false);
        await take(n);
        n.event("hand right lost");
        await waitFor(() => /let go after \d+\.\d s: the hand was lost/.test(n.out), 2500, "hand lost\n" + n.out);
        await n.lit(false);
        // the other way out: a controller in that hand, which has no fingers to open
        n.event("hand right back"); await sleep(100);
        await take(n);
        n.event("type right frame_controller"); n.event("hand right back");
        await waitFor(() => (n.out.match(/let go after \d+\.\d s: the hand was lost/g) ?? []).length === 2, 1000, "a controller\n" + n.out);
        await free(n, "a controller");
    } finally { await n.close(); }
});

test("tracked hands: a window pulled close, where it turns away from the laser, stays held until the fingers open", async () => {
    const s = await world({ before: ["model 0", "silent 1", "type right hand_of_tomorrow"] });
    try {
        const from = s.hands.right = [0.2, 1.3, -0.45], to = s.at(WIN, -0.54, 0);
        await sleep(100);
        s.aim("right", to); await s.lit(); await sleep(200);
        s.event("trigger right 1"); await sleep(300);
        for (let i = 1; i <= 50; i++) {  // 25 cm along the laser
            const back = 0.25 * i / 50 / Math.hypot(...to.map((v, k) => v - from[k]));
            s.event("hand right " + [from, to].flatMap(p => p.map((v, k) => v - (to[k] - from[k]) * back)).join(" ")); await sleep(14);
        }
        await sleep(1800);
        const p = s.pose(WIN).p;
        assert(Math.hypot(p[0], p[1] - 1.6, p[2]) < 0.6, "close: " + p);
        assert(s.on() && !/let go/.test(s.out), "held\n" + s.out);
        s.event("trigger right 0");
        await waitFor(() => /let go after \d+\.\d s: the trigger was let go/.test(s.out), 1000, "let go\n" + s.out);
    } finally { await s.close(); }
});

test("settings: size, distance and the button come from the file; another button works", async () => {
    const conf = path.join(work, "own.conf");
    fs.writeFileSync(conf, "width = 1.5\ndistance = 0.9\nheight = 0.0\nbutton = dpad_up\n");
    const s = await world({ web: true, args: ["--state", conf] });
    try {
        eq(s.width(WIN), 1.5, "width");
        near(s.pose(WIN).p[2], -0.9, 0.01, "distance");
        await s.twice(v => s.web.send(`left /input/dpad_down/click ${v}`)); await sleep(300);
        assert(s.shown(WIN), "D-pad down is the game's now");
        await s.twice(v => s.web.send(`left /input/dpad_up/click ${v}`));
        await s.look("hidden");
        const b = fs.readFileSync(path.join(s.dir, "frame-cord-overlay/bindings_frame_controller.json"), "utf8");
        assert(b.includes("/input/dpad_up") && !b.includes("/input/dpad_down"), "in the default binding too");
        assert(!fs.existsSync(s.conf), "--state: the usual file is not touched");
    } finally { await s.close(); }
});

// ---- hands that move like real ones, and what the log says when there is no laser -------------------------------

/** Keeps a hand aimed for ms: at(seconds) gives the point in the window, metres right of and above its middle. */
const follow = async (s, hand, ms, at) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(12)) s.point(hand, ...at((Date.now() - t0) / 1000));
};

test("a trembling hand on a window 3 m away gets the laser and keeps it", async () => {
    const conf = path.join(work, "far.conf");
    fs.writeFileSync(conf, "distance = 3.0\n");
    const s = await world({ args: ["--state", conf] });
    try {
        const shake = 2.8 * 1.2 / 57.3;  // 1.2 degrees, seen from 2.8 m away
        await follow(s, "right", 1500, t => [shake * Math.sin(50 * t), shake * Math.sin(58 * t + 1)]);
        assert(s.on(), "on\n" + s.out);
        await follow(s, "right", 1500, t => [shake * Math.sin(50 * t), shake * Math.sin(58 * t + 1)]);
        eq(s.laser(), ["on"], "and stays on");
    } finally { await s.close(); }
});

test("after a move the laser waits for the hand: let go while still moving and point beside the window", async () => {
    const s = await world();
    try {
        s.point("right", 0, 0); await s.lit(); await sleep(150);
        s.event("btn right grab 1"); await sleep(250);
        for (let i = 1; i <= 12; i++) { s.point("right", i * 0.04, 0); await sleep(30); }
        s.point("right", 0.75, 0);
        s.event("btn right grab 0");
        const t0 = Date.now();
        await sleep(700);
        assert(s.on(), "still on 0.7 s after the release\n" + s.out);
        s.point("right", 0, 0); await sleep(700);
        eq(s.laser(), ["on"], "and never went off for a hand that came back");
        s.event("btn right grab 1"); await sleep(250); s.point("right", 0.1, 0); await sleep(250); s.event("btn right grab 0");
        s.rest("right");
        await s.lit(false);
        assert(Date.now() - t0 > 1500, "it goes off again once the hand is gone");
        assert(/window: held by the right hand \(grab button, from a SteamVR action\)/.test(s.out) && /window: let go after \d+\.\d s/.test(s.out), "moves are logged\n" + s.out);
        assert(/laser off after \d+\.\d s: the hand left the window/.test(s.out), "why it went off\n" + s.out);
    } finally { await s.close(); }
});

test("the log says why a hand on the window has no laser, once: too fast, not this hand, a grip too soon, no ray", async () => {
    const s = await world();
    try {
        // to and fro at 2 m/s without leaving it, as in a game
        await follow(s, "right", 1600, t => [Math.abs((t * 2) % 1.6 - 0.8) - 0.4, 0]);
        eq(s.laser(), [], "no laser");
        eq((s.out.match(/no laser: the right hand points at the window, but the hand moves too fast/g) ?? []).length, 1, "said once\n" + s.out);
        s.rest("right"); await sleep(200);
        s.event("btn right grab 1"); await sleep(50);
        s.point("right", 0, 0); await sleep(50);
        s.event("btn right grab 0"); await sleep(50);
        s.event("btn right grab 1"); await sleep(50);
        assert(/the right grab button does not move it: the laser was not on it yet/.test(s.out), "grip\n" + s.out);
        s.event("btn right grab 0");
        // SteamVR's one laser is with the right hand until the left one pulls its trigger
        s.rest("right"); await s.lit(false);
        s.point("left", 0, 0); await s.lit(); await sleep(900);
        assert(/the left hand points at the window, but SteamVR's laser is not on it/.test(s.out), "other hand\n" + s.out);
    } finally { await s.close(); }
    const n = await world({ before: ["model 0", "tips 0"] });
    try {
        await sleep(2400);
        assert(/no laser: nothing says where the right hand points/.test(n.out), "no ray\n" + n.out);
    } finally { await n.close(); }
});

test("wrist buttons that stay away say why: no call, too low, turned away", async () => {
    for (const [call, line, why] of [[false, "wrist left -0.05 1.5 -0.4", /only there during a call/], [true, "wrist left -0.05 1.3 -0.5", /the wrist is too low/], [true, "hand left -0.05 1.5 -0.4 -0.05 0.5 -0.8", /not turned to the face \(\d+ degrees/]]) {
        const s = await world({ call, args: ["--window-hidden"], closed: true });
        try {
            s.event(line);
            await waitFor(() => why.test(s.out), 3000, "why " + why + "\n" + s.out);
            assert(!s.shown(CHIP), "not shown");
        } finally { await s.close(); }
    }
});

// ---- the aim when SteamVR silences the action, and what the log says when a laser goes -------------------------

const times = (s, re) => (s.out.match(new RegExp(re, "g")) ?? []).length;

test("SteamVR silences the action while its laser is on and the model's tip points elsewhere: the laser stays", async () => {
    const s = await world({ before: ["silent 1", "modeltip -12"] });
    try {
        await sleep(400);  // the offset is learned from the resting hand
        s.point("right", 0.45, 0); await s.lit();  // the model's tip would be off the window from here
        await sleep(2000);
        eq(s.laser(), ["on"], "on, and stays on\n" + s.out);
        assert(/the right hand points with the last known offset \(the pose action is silent\), the ray moved 0\.\d degrees/.test(s.out), "said why\n" + s.out);
        assert(times(s, "aim: the right hand") <= 3, "no flood\n" + s.out);
    } finally { await s.close(); }
});

test("a bad last sample before the action falls silent does not move a controller's aim; a tracked hand follows its newest", async () => {
    for (const type of ["frame_controller", "fht_hand"]) {
        const s = await world({ before: ["model 0", `type right ${type}`] });
        try {
            s.point("right", 0.4, 0); await s.lit(); await sleep(400);
            s.event("glitch right -25");
            await sleep(900);
            assert(s.out.includes("last known offset (the pose action is silent)"), "silent\n" + s.out);
            if (type === "fht_hand") {
                eq(s.laser(), ["on", "off"], "a hand's tip is not rigid: the last one counts");
                await waitFor(() => /laser off after \d+\.\d s: the hand left the window, aimed with the last known offset\n/.test(s.out), 1000, "nothing jumped at the change of source\n" + s.out);
            } else eq(s.laser(), ["on"], "the steady offset\n" + s.out);
        } finally { await s.close(); }
    }
});

// The log of Dec 24: three times off and back within 0.2 s, each with a tracked hand on its last known offset
test("a tracked hand whose last offset has gone stale keeps the laser while SteamVR's own is on the window, and loses it after", async () => {
    const s = await world({ call: true, before: ["model 0", "silent 1", "type right fht_hand"] });
    const shaky = async (ms, x) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) s.point("right", x + 0.01 * (Date.now() % 2), 0);
    };
    try {
        s.point("right", 0.4, 0); await s.lit(); await sleep(100);
        s.event("silent 0"); s.event("glitch right -25");  // the last offset we heard is 25 degrees off
        await shaky(2500, 0.4);
        eq(s.laser(), ["on"], "SteamVR's laser is on it all the time\n" + s.out);
        const t0 = Date.now();
        await shaky(300, 2);
        await s.lit(false);
        assert(Date.now() - t0 < 1500, `off after ${Date.now() - t0} ms`);
    } finally { await s.close(); }
});

test("a ray that jumps to another source does not take the laser at once, and the line says what it was", async () => {
    const s = await world({ before: ["tips 0", "modeltip 12"] });
    try {
        s.point("right", 0.65, 0); await s.lit();  // the model's tip is left of that: on the window
        await sleep(200);
        const t0 = Date.now();
        s.event("tips 1");
        await sleep(550);
        assert(s.on(), "a moment's grace\n" + s.out);
        await s.lit(false);
        assert(Date.now() - t0 < 1700, "then it goes");
        assert(/the right hand points with the pose action \(the pose action is back\), the ray moved \d+\.\d degrees/.test(s.out), "why\n" + s.out);
        await waitFor(() => /laser off after \d+\.\d s: the hand left the window \(\d\.\d s after the aim jumped \d+ degrees\)/.test(s.out), 1000, "off\n" + s.out);
    } finally { await s.close(); }
});

test("every laser off says why and for how long; every grab and resize says how it began and ended", async () => {
    const s = await world();
    const on = async () => { s.point("right", 0, 0); await s.lit(); await sleep(120); };
    const off = why => waitFor(() => new RegExp(`laser off after \\d+\\.\\d s: ${why}`).test(s.out), 2500, why + "\n" + s.out.slice(-1500));
    const said = re => waitFor(() => re.test(s.out), 2500, re + "\n" + s.out.slice(-1500));
    const grip = async () => { s.event("btn right grab 1"); await sleep(250); };
    try {
        await on(); await s.show(); await off("the window is hidden");
        await s.show(); await waitFor(() => s.shown(WIN), 2000, "shown");
        await on(); s.event("level 3"); await off("the headset is in standby"); s.event("level 1");
        await on(); s.event("hand right lost"); await off("the hand is not tracked"); s.event("hand right back");
        await on(); s.event("hand right gone"); await off("the controller is gone or not tracked"); s.event("hand right back");

        await on(); await grip(); s.event("btn right grab 0");
        await said(/window: let go after \d+\.\d s: the grab button was let go, \d\.\d m from the head/);
        await on(); await grip(); await s.show(); await said(/let go after \d+\.\d s: the window is hidden/); s.event("btn right grab 0");
        await s.show(); await waitFor(() => s.shown(WIN), 2000, "shown");
        await on(); await grip(); s.event("level 3"); await said(/let go after \d+\.\d s: the headset is in standby/); s.event("btn right grab 0"); s.event("level 1");
        await on(); await grip(); s.event("hand right lost"); await said(/let go after \d+\.\d s: the hand was lost/); s.event("btn right grab 0"); s.event("hand right back");
        await on(); await grip(); s.event("zero 0.3 0 -0.2 20"); await said(/let go after \d+\.\d s: the room has a new origin/); s.event("btn right grab 0");
        s.event("zero 0 0 0"); await sleep(300);

        s.point("right", 0.515, -0.327); await s.lit(); await sleep(150);
        s.event("trigger right 1"); await said(/window: resizing with the right hand \(trigger on a corner\)/);
        await sleep(200); s.event("trigger right 0");
        await said(/window: resize ended after \d+\.\d s: the trigger was let go, \d\.\d\d m wide/);

        await on(); s.proc.kill("SIGTERM"); await s.exited; await off("the helper is leaving SteamVR");
        eq(times(s, "laser on: the"), times(s, "laser off after"), "each on has its off with a reason\n" + s.out);
        assert(!s.out.includes("no reason"), s.out);
    } finally { await s.close(); }
});

test("a game's grip presses do not fill the log: one line about a refused grab in ten seconds", async () => {
    const s = await world();
    try {
        for (let i = 0; i < 4; i++) {
            s.point("right", 0, 0); await sleep(40); s.event("btn right grab 1"); await sleep(80);
            s.event("btn right grab 0"); s.rest("right"); await sleep(120);
        }
        eq(times(s, "grab button does not move it"), 1, s.out);
    } finally { await s.close(); }
});

// ---- the wrist buttons on the back of the hand ------------------------------------------------------------------

/** How the buttons sit on their controller, as SteamVR was told last: axes and position in the controller's own. */
const worn = s => {
    const m = [...s.mocklog().matchAll(new RegExp(`^SetOverlayTransformTrackedDeviceRelative handle=${CHIP} .* m=(\\S+)$`, "gm"))].pop();
    assert(m, "not on a controller");
    const v = m[1].split(/[/,]/).map(Number);
    return { x: [v[0], v[4], v[8]], y: [v[1], v[5], v[9]], z: [v[2], v[6], v[10]], p: [v[3], v[7], v[11]] };
};
const vec = (a, b, m) => a.forEach((v, i) => near(a[i], b[i], 0.002, `${m} ${i}: ${a}`));
const AT = [-0.05, 1.5, -0.4];  // where the buttons are held up, for the left hand

test("wrist buttons: on the back of either hand, upright however the arm is held, still there when turned a little, never in the lap", async () => {
    for (const [hand, side, x] of [["left", -1, -0.05], ["right", 1, 0.05]]) {
        const s = await world({ call: true, args: ["--window-hidden", "--wrist", hand], closed: true });
        const hold = (y, roll = 0, turn = 0) => s.event(`wrist ${hand} ${x} ${y} -0.4 ${roll} ${turn}`);
        const down = async () => { hold(1.0); await waitFor(() => !s.shown(CHIP), 1500, "lowered\n" + s.out.slice(-800)); };
        const up = async (roll, turn) => { hold(1.5, roll, turn); await waitFor(() => s.shown(CHIP), 1500, `shown ${roll} ${turn}\n` + s.out.slice(-800)); };
        try {
            const tops = new Set();
            for (const roll of [0, 90, 180, 270]) {
                await up(roll, 0);
                const p = s.pose(CHIP);
                assert(p.y[1] > 0.9, `${hand} upright with the arm turned ${roll}: top ${p.y}`);
                vec(p.p, [x, 1.5, -0.4], "in the room");
                vec(worn(s).z, [side, 0, 0], "outward from the back of the hand");
                vec(worn(s).p, [side * 0.06, -0.03, 0.09], "beside the handgrip, toward the arm");
                tops.add(worn(s).y.map(Math.round).join());
                await down();
            }
            eq(tops.size, 4, "another quarter turn for each");
            // turned while they are shown: the top follows, they do not go
            await up(0, 0);
            const first = worn(s).y.map(Math.round).join();
            hold(1.5, 90); await waitFor(() => worn(s).y.map(Math.round).join() !== first, 1500, "turned over\n" + s.out.slice(-800));
            assert(s.shown(CHIP), "stays");
            // 50 degrees away still shows, 70 stays, 85 goes
            await down(); await up(0, 50);
            hold(1.5, 0, 70); await sleep(500);
            assert(s.shown(CHIP), "70 degrees: stays\n" + s.out.slice(-800));
            hold(1.5, 0, 85); await waitFor(() => !s.shown(CHIP), 1500, "85 degrees: gone");
            await waitFor(() => /wrist buttons: hidden: the wrist is not turned to the face \(8\d degrees off\)/.test(s.out), 1000, "why\n" + s.out.slice(-800));
            hold(1.5, 0, 70); await sleep(600);
            assert(!s.shown(CHIP), "70 degrees: does not come back");
            hold(1.0, 0, 0); await sleep(600);
            assert(!s.shown(CHIP), "never in the lap");
        } finally { await s.close(); }
    }
});

test("wrist buttons: the log says where they are, on what controller model, and why they come and go", async () => {
    const s = await world({ call: true, args: ["--window-hidden"], closed: true });
    const said = re => waitFor(() => re.test(s.out), 2500, re + "\n" + s.out.slice(-1500));
    try {
        s.event(`wrist left ${AT.join(" ")}`);
        await said(/wrist buttons: shown: in a call, the left wrist is raised, turned to the face and looked at/);
        await said(/wrist buttons: on the left hand, -6\.0,-3\.0,9\.0 cm from the controller \(right, up, back\), face turned -90 degrees about up, top turned \d+ degrees, from the model's handgrip/);
        assert(/left controller model: tip 0\.0,-2\.0,-6\.0 cm, 40 degrees off forward; handgrip 0\.0,-3\.0,6\.0 cm, 20 degrees off forward/.test(s.out), s.out);
        eq(times(s, "left controller model:"), 1, "once");
        s.event("wrist left -0.05 1.0 -0.4"); await said(/wrist buttons: hidden: the wrist is too low \(\d+ cm under the eyes\)/);
        s.event(`wrist left ${AT.join(" ")}`); await waitFor(() => s.shown(CHIP), 2000, "up");
        s.event("head 0 1.6 0 90"); await said(/hidden: it is not looked at \(\d+ degrees off\)/);
        s.event("head 0 1.6 0"); await waitFor(() => s.shown(CHIP), 2000, "up");
        s.event("hand left lost"); await said(/hidden: the controller is gone or not tracked/);
        s.event("hand left back"); await waitFor(() => s.shown(CHIP), 2000, "up");
        s.event("level 3"); await said(/hidden: the headset is in standby/);
        s.event("level 1"); await waitFor(() => s.shown(CHIP), 2000, "up");
        eq(times(s, "wrist buttons: on the left hand"), 1, "the place is said again only when it changes\n" + s.out);
        s.send({ t: "bar", muted: 0, deaf: 0, call: 0 }); await said(/hidden: there is no call/);
        s.send({ t: "bar", muted: 0, deaf: 0, call: 1 }); await waitFor(() => times(s, "wrist buttons: on the left hand") === 2, 2000, "again in the next call\n" + s.out);
        eq(times(s, "wrist buttons: shown"), times(s, "wrist buttons: hidden") + 1, "each show and hide");
    } finally { await s.close(); }
    // The model does not know the hand's middle: the Frame's grip is 8 cm behind the tracked point (the owner saw it there)
    for (const [type, from, place] of [["frame_controller", "the grip's usual place", [-0.06, 0.01, 0.11]], ["fht_hand", "the device pose", [-0.06, 0, 0.03]]]) {
        const n = await world({ call: true, args: ["--window-hidden"], closed: true, before: ["handgrip 0", `type left ${type}`] });
        try {
            n.event(`wrist left ${AT.join(" ")}`);
            await waitFor(() => new RegExp(`cm from the controller.*from ${from}`).test(n.out), 2500, "no handgrip\n" + n.out);
            vec(worn(n).p, place, type);
            assert(/handgrip none/.test(n.out), n.out);
        } finally { await n.close(); }
    }
});

test("wrist buttons: nothing moves them on the hand: grab does nothing to them or to the window behind them; a place saved by 0.27.0 is ignored and goes", async () => {
    for (const web of [false, true]) {
        const conf = path.join(work, `wrist-${web}.conf`);
        fs.writeFileSync(conf, "width = 1.000\ndistance = 1.200\nheight = -0.100\nbutton = dpad_down\nwrist_left = 0.2000,0.1000,-0.1000\nwrist_left_hand = 0.1,0.1,0.1\n");
        const s = await world({ call: true, web, args: ["--state", conf] });
        try {
            const grip = v => web ? s.web.send(`right /input/grip/click ${v}`) : s.event(`btn right grab ${v}`);
            s.hands.right = [0, 1.5, -0.1];  // from here the window is behind the buttons
            s.event(`wrist left ${AT.join(" ")}`);
            await waitFor(() => s.shown(CHIP), 2000, "shown\n" + s.out);
            s.aim("right", AT); await s.lit(true, "framecord.wrist"); await s.lit(); await sleep(100);
            const was = worn(s), win = s.pose(WIN).p;
            vec(was.p, [-0.06, -0.03, 0.09], "the usual place, not the saved one");
            grip(1); await sleep(200);
            s.aim("right", [AT[0], AT[1] + 0.08, AT[2]]); await sleep(300);
            vec(worn(s).p, was.p, "not taken along");
            grip(0); await sleep(200);
            vec(worn(s).p, was.p, "nor put elsewhere");
            eq(s.pose(WIN).p, win, "the window behind them stays");
            assert(!/held by/.test(s.out), "nothing was held\n" + s.out);
            // they still work afterwards
            const p = s.pose(CHIP);
            s.aim("right", p.p.map((v, i) => v - p.x[i] * 0.025)); await s.lit(true, "framecord.wrist"); await sleep(100); await s.click();
            await s.msg(x => x.t === "bar_click" && x.id === "mute", "mute\n" + s.out);
        } finally { await s.close(); }
    }
});

// ---- SteamVR's keyboard for a field in the window (keyboard.hpp) ----------------------------------------------

const ask = (s, o = {}) => s.send({ t: "kbd", show: 1, win: 1, multi: 1, max: 2000, desc: "Message", ...o });
const lines = (s, re) => [...s.mocklog().matchAll(new RegExp(re, "gm"))].length;
const asked = s => lines(s, "^ShowKeyboard ");
const askedOverlay = s => lines(s, "^ShowKeyboardForOverlay ");
const hidden = s => lines(s, "^HideKeyboard$");
const placed = s => lines(s, "^SetKeyboardTransformAbsolute ");
const got = (s, t) => s.msgs.filter(m => m.t === t).length;
/** The room position of a point of the keyboard, metres right of and above its middle. */
const onKeyboard = (s, x, y) => {
    const m = [...s.mocklog().matchAll(/^SetKeyboardTransformAbsolute origin=1 m=(\S+)$/gm)].pop();
    const v = m[1].split(/[/,]/).map(Number);
    return [0, 1, 2].map(i => v[i * 4 + 3] + v[i * 4] * x + v[i * 4 + 1] * y);
};
/** Which call brings a keyboard; waits until the mock has read it. */
const mode = async (s, m) => {
    s.event("kb " + m);
    await waitFor(() => s.mocklog().includes("EVENTS script: kb " + m), 2000, "kb " + m);
};
const opened = async s => { ask(s); await waitFor(() => placed(s) === 1, 3000, "keyboard\n" + s.out.slice(-1500)); };

test("keyboard: ShowKeyboard with a value of our own, placed once under the window, tilted; another field keeps it", async () => {
    const s = await world();
    try {
        eq(s.msgs.find(m => m.t === "hello").kbd, 1, "hello says that win is understood");
        await opened(s);
        assert(/^ShowKeyboard mode=0 line=1 flags=5 desc=Message max=2000 text= uv=\d{15,}$/m.test(s.mocklog()), "minimal, not modal\n" + s.mocklog());
        const k = onKeyboard(s, 0, 0), top = onKeyboard(s, 0, 0.1);
        near(k[0], 0, 0.01, "in the middle"), assert(k[1] < 1.5 - 0.3125 - 0.2, "under the lower edge: " + k), assert(k[2] > -1.2 + 0.1, "nearer: " + k);
        assert(top[1] > k[1] && top[2] < k[2] - 0.03, "the top leans away, like a desk: " + top);
        ask(s, { multi: 0, max: 100, desc: "Search" });
        await sleep(400);
        eq([asked(s), askedOverlay(s), placed(s), hidden(s), got(s, "kbd_none"), got(s, "kbd_closed")], [1, 0, 1, 0, 0, 0], "stays as it is");
        s.send({ t: "kbd", show: 0 });
        await waitFor(() => hidden(s) === 1, 1000, "HideKeyboard when the field is left");
        await sleep(200);
        eq(got(s, "kbd_closed"), 0, "the app knows already");
    } finally { await s.close(); }
});

test("keyboard: only ShowKeyboardForOverlay brings one: tried after 1.5 s, and first from then on", async () => {
    const s = await world();
    try {
        await mode(s, "overlay");
        const t0 = Date.now();
        ask(s);
        await waitFor(() => placed(s) === 1, 4000, "keyboard\n" + s.out);
        assert(Date.now() - t0 >= 1400, "the first call had its time");
        const m = s.mocklog();
        assert(m.indexOf("ShowKeyboard mode") < m.indexOf("HideKeyboard") && m.indexOf("HideKeyboard") < m.indexOf("ShowKeyboardForOverlay"), "hidden in between\n" + m);
        assert(new RegExp(`^ShowKeyboardForOverlay handle=${WIN} mode=0 line=1 flags=5 `, "m").test(m), "for the window");
        s.send({ t: "kbd", show: 0 });
        await waitFor(() => hidden(s) === 2, 1000, "closed");
        ask(s);
        await waitFor(() => placed(s) === 2, 1000, "again, at once");
        eq([asked(s), askedOverlay(s), got(s, "kbd_none")], [1, 2, 0], "the way that worked comes first");
    } finally { await s.close(); }
});

test("keyboard: ShowKeyboard fails: the overlay call at once", async () => {
    const s = await world();
    try {
        await mode(s, "error");
        const t0 = Date.now();
        await opened(s);
        assert(Date.now() - t0 < 1400, "no waiting for a call that failed");
        eq([asked(s), askedOverlay(s), got(s, "kbd_none")], [1, 1, 0], "calls");
    } finally { await s.close(); }
});

test("keyboard: neither call brings one: kbd_none for that field, after a second one at once for the rest of the run", async () => {
    const s = await world();
    try {
        await mode(s, "never");
        const t0 = Date.now();
        ask(s);
        eq((await s.msg(m => m.t === "kbd_none", "kbd_none", 6000)).once, 1, "it may only have been slow");
        assert(Date.now() - t0 >= 2900, "both calls had their time");
        eq([asked(s), askedOverlay(s), placed(s), hidden(s), got(s, "kbd_closed")], [1, 1, 0, 2, 0], "calls");
        ask(s);
        await waitFor(() => got(s, "kbd_none") === 2, 6000, "the second field");
        ask(s);
        await waitFor(() => got(s, "kbd_none") === 3, 500, "at once");
        eq([asked(s), askedOverlay(s)], [2, 2], "not asked again");
        eq(s.msgs.filter(m => m.t === "kbd_none").map(m => m.once), [1, undefined, undefined], "for good");
    } finally { await s.close(); }
});

test("keyboard: it comes after both calls were given up: closed again, and the next field gets it", async () => {
    const s = await world();
    try {
        await mode(s, "never");
        ask(s);
        await s.msg(m => m.t === "kbd_none", "kbd_none", 6000);
        s.event("kbshow");
        await waitFor(() => hidden(s) === 3, 1500, "closed\n" + s.out.slice(-1500));
        s.event("kbshow");  // only once: this one is somebody else's
        await sleep(400);
        eq([hidden(s), got(s, "key"), s.laser()], [3, 0, []], "left alone");
        s.event("kbgone");
        await mode(s, "plain");
        await opened(s);
        eq(got(s, "kbd_none"), 1, "a slow first time does not count for good");
    } finally { await s.close(); }
});

test("keyboard: another program's is open: not asked for, moved, pointed at or closed", async () => {
    const s = await world();
    try {
        s.event("kbshow");
        await sleep(200);
        ask(s);
        eq((await s.msg(m => m.t === "kbd_none", "kbd_none", 500)).once, 1, "for this field only");
        s.send({ t: "kbd", show: 0 });
        await sleep(300);
        eq([asked(s), askedOverlay(s), placed(s), hidden(s)], [0, 0, 0, 0], "calls");
        s.event("kbgone");
        await sleep(200);
        await opened(s);
    } finally { await s.close(); }
});

test("keyboard: SteamVR refuses because one is in use: nothing to close, and it is asked again for every field", async () => {
    const s = await world();
    try {
        await mode(s, "busy");
        for (let i = 1; i <= 3; i++) {
            ask(s);
            await waitFor(() => got(s, "kbd_none") === i, 500, "at once");
        }
        eq([asked(s), askedOverlay(s), hidden(s), s.msgs.filter(m => m.t === "kbd_none" && m.once).length], [3, 3, 0, 3], "calls");
        await mode(s, "plain");
        await opened(s);
    } finally { await s.close(); }
});

test("keyboard: closed at once while SteamVR goes on calling it visible: closed for us too, and no laser there", async () => {
    const s = await world();
    try {
        await mode(s, "stuck");
        await opened(s);
        s.event("kbclosed global");
        await s.msg(m => m.t === "kbd_closed", "closed", 2500);
        s.aim("right", onKeyboard(s, 0, 0));
        await sleep(600);
        eq(s.laser(), [], "no laser");
    } finally { await s.close(); }
});

test("keyboard: gone without an event: the field pressed right after brings a new one", async () => {
    const s = await world();
    try {
        await opened(s);
        s.event("kbgone");
        await sleep(250);
        ask(s);
        await waitFor(() => placed(s) === 2, 700, "asked again\n" + s.out.slice(-1500));
        await sleep(1200);
        eq([asked(s), got(s, "kbd_closed")], [2, 0], "and it stays");
    } finally { await s.close(); }
});

test("keyboard: SteamVR's is closed at once and a replacement is there: that is not closed; it closes when nothing is visible", async () => {
    const s = await world();
    try {
        await mode(s, "replaced");
        ask(s);
        await sleep(600);
        eq([asked(s), got(s, "kbd_closed"), got(s, "kbd_none"), askedOverlay(s), hidden(s), placed(s)], [1, 0, 0, 0, 0, 0], "still open, in its own place");
        s.event("kbclosed global");  // a second one, right after: the replacement is visible
        await sleep(300);
        eq(got(s, "kbd_closed"), 0, "still open");
        s.event("kbgone");
        const t0 = Date.now();
        await s.msg(m => m.t === "kbd_closed", "closed", 3000);
        assert(Date.now() - t0 >= 900, "not at the first look");
    } finally { await s.close(); }
});

/** Which of the two keyboards is visible, by the mock. */
const visible = s => [...s.mocklog().matchAll(/^KEYBOARD (.*)$/gm)].pop()?.[1];

test("keyboard: a replacement takes over during the press: the press's second request does not bring SteamVR's back", async () => {
    const s = await world();
    try {
        await mode(s, "takeover 40 400");
        s.aim("right", [0, 1.5, -1.2]);
        await waitFor(() => s.laser().length === 1, 2000, "laser");
        s.event("trigger right 1");
        await s.msg(m => m.t === "mouse" && m.k === "down", "press");
        ask(s);
        await waitFor(() => visible(s) === "steam=0 replacement=0", 1000, "SteamVR's is closed");
        await sleep(60);
        s.event("trigger right 0");
        await s.msg(m => m.t === "mouse" && m.k === "up", "release");
        ask(s);
        await waitFor(() => /replacement=1/.test(visible(s)), 1500, "the replacement");
        await sleep(300);
        eq([visible(s), asked(s), askedOverlay(s), hidden(s), got(s, "kbd_none"), got(s, "kbd_closed")], ["steam=0 replacement=1", 1, 0, 0, 0, 0], "it stays, alone");
        for (const l of ["wanted, before it: .*gamepadui.keyboard hidden.*; game: none, Steam menu closed", "gamepadui.keyboard visible", "s placed", "SteamVR says closed, for no overlay, with our value", "the same press asks again", "org.framekeyboard.panel visible, valve.steam.gamepadui.keyboard hidden"])
            assert(new RegExp("window keyboard: .*" + l).test(s.out), "in the log: " + l + "\n" + s.out.slice(-2500));
        s.event("kbchar global 68");
        await s.msg(m => m.t === "key", "its text");
    } finally { await s.close(); }
});

test("keyboard: a replacement comes before SteamVR's is closed, and that one still counts as visible: closed with the replacement", async () => {
    const s = await world();
    try {
        await opened(s);
        s.event("kbother 1");
        await sleep(120);
        s.event("kbclosed global");
        await sleep(2100);
        eq(got(s, "kbd_closed"), 0, "the replacement is there");
        s.event("kbother 0");
        await s.msg(m => m.t === "kbd_closed", "closed", 2500);
        s.aim("right", onKeyboard(s, 0, 0));
        await sleep(600);
        eq(s.laser(), [], "no laser where nothing is");
    } finally { await s.close(); }
});

test("keyboard: another press while none is visible asks at once", async () => {
    const s = await world();
    try {
        await mode(s, "takeover 40 9000");
        s.aim("right", [0, 1.5, -1.2]);
        await waitFor(() => s.laser().length === 1, 2000, "laser");
        await s.click(), ask(s);
        await waitFor(() => visible(s) === "steam=0 replacement=0", 1000, "SteamVR's is closed");
        await s.click(), ask(s);
        await waitFor(() => asked(s) === 2, 300, "asked again\n" + s.out.slice(-1500));
    } finally { await s.close(); }
});

test("keyboard: its text goes to the app once, also when two queues bring it; another program's is ignored", async () => {
    const s = await world();
    try {
        await opened(s);
        for (const l of ["kbchar both 6c", "kbchar both 6c", "kbchar global 58 foreign", "kbchar global e282ac", "kbdone both", "kbdone global"]) s.event(l);
        await waitFor(() => got(s, "kbd_done") === 2, 2000, "done");
        await sleep(200);
        eq(s.msgs.filter(m => m.t === "key").map(m => m.h), ["6c", "6c", "e282ac"], "two l, not four, and no X");
        await sleep(2100);
        s.event("kbclosed both");
        await s.msg(m => m.t === "kbd_closed", "closed by the user");
        await sleep(200);
        eq([got(s, "kbd_closed"), hidden(s)], [1, 0], "once, and nothing left to hide");
        s.event("kbchar global 61");
        await sleep(200);
        eq(got(s, "key"), 3, "nothing after it is closed");
    } finally { await s.close(); }
});

test("keyboard from the window's own queue: ShowKeyboardForOverlay's text arrives there", async () => {
    const s = await world();
    try {
        await mode(s, "overlay");
        await opened(s);
        s.event("kbchar window 68");
        await s.msg(m => m.t === "key", "a character");
        s.event("kbchar both 69"), s.event("kbdone window");
        await s.msg(m => m.t === "kbd_done", "done");
        eq(s.msgs.filter(m => m.t === "key").map(m => m.h), ["68", "69"], "each once");
    } finally { await s.close(); }
});

test("keyboard and laser: on while a hand points at the keyboard, off beside it; open alone keeps nothing; no grab there", async () => {
    const s = await world();
    try {
        await opened(s);
        await sleep(500);
        eq(s.laser(), [], "an open keyboard alone");
        s.aim("right", onKeyboard(s, 0.2, 0));
        await s.lit();
        await sleep(600);
        assert(s.on(), "stays on");
        assert(!s.shown(CORNER), "no corner mark for the keyboard");
        const p = s.pose(WIN).p;
        s.event("btn right grab 1"); await sleep(250); s.aim("right", onKeyboard(s, -0.2, 0)); await sleep(400); s.event("btn right grab 0");
        eq(s.pose(WIN).p, p, "the keyboard does not take the window along");
        eq(placed(s), 1, "and is not placed again");
        s.aim("right", onKeyboard(s, 0.9, 0));
        await s.lit(false);
        s.aim("right", onKeyboard(s, 0, 0));
        await s.lit();
        s.event("kbgone");
        await s.lit(false);
        eq(s.laser(), ["on", "off", "on", "off"], "the one switch, on the window");
    } finally { await s.close(); }
});

test("keyboard: hidden or locked window, standby, the menu tab and quitting all close it", async () => {
    const open = async () => {
        const s = await world();
        await opened(s);
        return s;
    };
    const closed = async (s, what) => {
        await waitFor(() => got(s, "kbd_closed") === 1 && hidden(s) === 1, 2000, what + "\n" + s.out.slice(-1500));
    };
    const refused = async (s, what) => {
        ask(s);
        await waitFor(() => got(s, "kbd_closed") === 2, 1000, "refused: " + what);
        eq([asked(s), askedOverlay(s)], [1, 0], "not asked for: " + what);
    };
    // Locked, but it takes clicks: the page is told to open its own keyboard
    const own = async (s, what) => {
        ask(s);
        await waitFor(() => got(s, "kbd_none") === 1, 1000, "own keyboard: " + what);
        eq([asked(s), askedOverlay(s), got(s, "kbd_closed"), s.msgs.find(m => m.t === "kbd_none").once], [1, 0, 1, 1], what);
    };
    const cases = {
        hidden: async s => { await s.show(); },
        locked: async s => { await s.clickBar(PIN); await s.look("open, pinned"); s.rest("right"); await sleep(200); await s.show(); },
        standby: async s => { s.event("level 3"); },
        "menu tab": async s => { s.event("shown"); s.event("move 100 100"); s.event("down 100 100"); s.event("up 100 100"); }
    };
    for (const [what, act] of Object.entries(cases)) {
        const s = await open();
        try {
            await act(s);
            await closed(s, what);
            await (what === "locked" ? own : refused)(s, what);
        } finally { await s.close(); }
    }
    for (const how of ["term", "quit"]) {
        const s = await open();
        try {
            s.aim("right", onKeyboard(s, 0, 0)); await s.lit();
            if (how === "term") s.proc.kill("SIGTERM"); else s.event("quit");
            await s.exited;
            await closed(s, how);
            const m = s.mocklog(), order = ["LASER off framecord.window", "\nHideKeyboard", `HideOverlay handle=${WIN}`, "\nVR_ShutdownInternal"].map(x => m.lastIndexOf(x));
            assert(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), how + " order " + order);
        } finally { await s.close(); }
    }
});

test("keyboard: the menu tab's own request closes the window's, and the tab keyboard sends each key too", async () => {
    const s = await world();
    try {
        await opened(s);
        s.event("shown");
        await waitFor(() => /dashboard overlay visible/.test(s.out), 2000, "tab\n" + s.out);
        s.send({ t: "kbd", show: 1, multi: 0, max: 30, desc: "Tab field" });
        await waitFor(() => /^ShowKeyboardForOverlay handle=4096 mode=0 line=0 flags=5 desc=Tab field max=30 text= uv=0$/m.test(s.mocklog()), 2000, "tab keyboard\n" + s.mocklog());
        assert(s.mocklog().indexOf("HideKeyboard") < s.mocklog().indexOf("desc=Tab field"), "the window's is closed first");
        eq(got(s, "kbd_closed"), 0, "the app asked for another one, nothing to tell");
    } finally { await s.close(); }
});

test("--no-tab: no tab and no call bar in SteamVR's menu; the window works, and the settings' buttons show, unlock and put it back", async () => {
    const s = await world({ args: ["--no-tab"], closed: true });
    try {
        const handle = key => Number(new RegExp(`^CreateOverlay key=framecord\\.${key} .* handle=(\\d+)$`, "m").exec(s.mocklog())[1]);
        const win = handle("window");
        await waitFor(() => s.shown(win), 4000, "window shown\n" + s.out);
        assert(!/CreateDashboardOverlay|framecord\.callbar/.test(s.mocklog()), "no tab, no call bar\n" + s.mocklog());
        const hello = s.msgs.find(x => x.t === "hello");
        eq([hello.dashboard, hello.bar, hello.window], [0, 0, 1], "hello");
        await s.msg(x => x.t === "visible" && x.v === 1, "the app paints for the window");
        await waitFor(() => texCount(s.mocklog(), win) >= 1, 2000, "the page's image");
        const press = what => s.send({ t: "window", do: what });
        press("put_back");
        await waitFor(() => !s.shown(win), 2000, "put back");
        await waitFor(() => s.state()?.open === 0, 1000, "reported");
        press("show");
        await waitFor(() => s.shown(win), 2000, "shown again");
        // pinned and locked by the double press: show unlocks it
        const bar = handle("windowbar");
        s.aim("right", s.at(win, 0, 0));
        const q = s.pose(bar);
        s.aim("right", q.p.map((v, i) => v + q.x[i] * (PIN - 256) * 0.075 / 96));
        await s.lit(); await sleep(80); await s.click();
        await waitFor(() => s.state()?.pin === 1, 2000, "pinned");
        s.rest("right");
        await s.show();
        await waitFor(() => s.state()?.lock === 1, 2000, "locked");
        press("show");
        await waitFor(() => s.state()?.lock === 0 && s.state()?.open === 1, 2000, "unlocked");
        assert(/window: show asked for in the settings/.test(s.out), "logged");
        assert(!/SetOverlayTexture failed/.test(s.out), s.out);
        s.send({ t: "quit" });
        eq(await Promise.race([s.exited, sleep(5000).then(() => "timeout")]), { code: 0, sig: null }, "clean exit");
    } finally { await s.close(); }
});

test("--no-tab with the window closed at the start: it has a picture and shows when asked", async () => {
    const s = await world({ args: ["--no-tab", "--window-hidden"], closed: true });
    try {
        const win = Number(/^CreateOverlay key=framecord\.window .* handle=(\d+)$/m.exec(s.mocklog())[1]);
        await waitFor(() => texCount(s.mocklog(), win) >= 1, 3000, "a picture while hidden\n" + s.out);
        assert(!s.shown(win), "stays closed");
        s.send({ t: "window", do: "show" });
        await waitFor(() => s.shown(win), 2000, "shown\n" + s.out);
        assert(!/SetOverlayTexture failed/.test(s.out), s.out);
    } finally { await s.close(); }
});

// ---- while a game runs: it keeps the controllers for as long as it is played --------------------------------------

const OURS = [WIN, WBAR, CORNER, CHIP, FRAME];
/** Which of our overlays take the mouse, as SteamVR was told last. */
const takers = s => OURS.filter(h => [...s.mocklog().matchAll(new RegExp(`^SetOverlayInputMethod handle=${h} method=(\\d)$`, "gm"))].at(-1)[1] === "1");
/** The same all the time from a place in the log on: whether one was shown and took the mouse with no laser of ours on. */
const exposed = (s, from) => {
    const shown = new Set(), mouse = new Set(), lit = new Set();
    const set = (to, h, on) => (on ? to.add(h) : to.delete(h));
    let at = 0;
    for (const l of s.mocklog().split("\n")) {
        let m;
        if ((m = /^(Show|Hide)Overlay handle=(\d+)$/.exec(l))) set(shown, +m[2], m[1] === "Show");
        else if ((m = /^SetOverlayInputMethod handle=(\d+) method=(\d)$/.exec(l))) set(mouse, +m[1], m[2] === "1");
        else if ((m = /^LASER (on|off) (\S+)$/.exec(l))) set(lit, m[2], m[1] === "on");
        at += l.length + 1;
        const h = at > from && !lit.size && OURS.find(o => shown.has(o) && mouse.has(o));
        if (h) return `${h} takes the mouse after "${l}"`;
    }
    return null;
};
const game = async (s, on) => {
    s.event("scene " + (on ? 1234 : 0));
    await waitFor(() => s.out.includes("game: running") && [...s.out.matchAll(/game: (\w+)$/gm)].at(-1)[1] === (on ? "running" : "none"), 2000, "game " + on + "\n" + s.out);
    await waitFor(() => takers(s).length === (on ? 0 : OURS.length), 1000, "the mouse, game " + on);
};
/** Both sabres (or one) up and down, about 900 degrees per second in the middle of a swing. */
const swing = async (s, ms, hands = ["left", "right"]) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(12)) {
        const a = 1.2 * Math.sin((Date.now() - t0) / 77);
        for (const h of hands) s.aim(h, [s.hands[h][0], s.hands[h][1] + Math.sin(a), s.hands[h][2] - Math.cos(a)]);
    }
};
/** Where a hand points that hangs down: not behind itself like rest(), or the way up from there would turn it over. */
const down = (s, hand) => [s.hands[hand][0], 0, -0.5];
/** A hand that turns there in no hurry, from where it hangs or from a place before. */
const reach = async (s, hand, to, from = down(s, hand)) => {
    for (let i = 1; i <= 50; i++) { s.aim(hand, to.map((v, k) => from[k] + (v - from[k]) * i / 50)); await sleep(16); }
};
const calm = async s => { s.aim("left", down(s, "left")), s.aim("right", down(s, "right")); await sleep(4300); };

test("a game that is played keeps the controllers: no laser for sabres that swing and stop at the window, and nothing of ours takes the mouse", async () => {
    const s = await world();
    try {
        await game(s, true);
        const from = s.mocklog().length;
        for (const [x, y, hands] of [[0, 0, ["left", "right"]], [0.2, 0.1, ["right"]], [0.52, 0.33, ["left"]]]) {
            await swing(s, 700, hands);
            s.point("right", x, y), s.point("left", -x, y);
            await sleep(1500);
        }
        eq(s.laser(), [], "no laser\n" + s.out);
        eq(exposed(s, from), null, "seen by SteamVR");
        assert(/no laser: the \w+ hand points at the window, but a game runs and the hands moved fast a moment ago/.test(s.out), "the log says why\n" + s.out);
        // the wearer wants the window: calm hands, and one of them rests on the picture. What lies around it is not enough.
        await calm(s);
        await reach(s, "right", s.at(WIN, 0.52, 0.33));
        await sleep(1000);
        eq(s.laser(), [], "a corner alone");
        await waitFor(() => /no laser: the right hand points at the window, but during a game only the picture turns it on/.test(s.out), 2500, "the log says why\n" + s.out);
        await reach(s, "right", s.at(WIN, 0.1, 0.05), s.at(WIN, 0.52, 0.33));
        await s.lit();
        eq(takers(s), OURS, "takes the mouse with the laser on");
        assert(s.mocklog().lastIndexOf(`SetOverlayInputMethod handle=${WIN} method=1`) < s.mocklog().lastIndexOf("LASER on"), "before the laser");
        await sleep(80);
        await s.click();
        assert(s.msgs.some(m => m.k === "down") && s.msgs.some(m => m.k === "up"), "clicks reach the page");
        s.button("right", PIN); await sleep(150);  // now the bar can be reached
        await s.click();
        await s.look("open, pinned");
        s.point("right", 0, 0); await sleep(200);
        assert(s.on(), "still on");
        // it goes on: the controllers are the game's again at once, although a hand still points at the window
        await swing(s, 500, ["left"]);
        eq(s.laser(), ["on", "off"], "off");
        assert(/laser off after \d+\.\d s: a game runs and the hands move fast/.test(s.out), "why\n" + s.out);
        await sleep(600);
        eq(s.laser(), ["on", "off"], "and stays off");
        eq(exposed(s, from), null, "seen by SteamVR, to the end");
        await game(s, false);
        await s.lit();
    } finally { await s.close(); }
});

test("a game and the Steam menu, and a locked window: with the menu open it is used as always; locked it waits for calm hands, with Block input it never takes any", async () => {
    const s = await world();
    try {
        await s.clickBar(PIN);
        await s.look("open, pinned");
        s.rest("right"); await s.lit(false);
        await s.show();
        await s.look("locked");
        await game(s, true);
        const from = s.mocklog().length;
        await swing(s, 600);
        s.point("right", 0, 0); await sleep(900);
        eq(s.laser(), ["on", "off"], "locked, right after a swing");
        eq(exposed(s, from), null, "seen by SteamVR");
        s.event("shown");
        await s.lit();
        eq(takers(s), OURS, "with the menu open");
        assert(/game: running, the Steam menu is open/.test(s.out), "logged\n" + s.out);
        s.event("hidden");
        await s.lit(false);
        await waitFor(() => takers(s).length === 0, 1000, "the menu closed: the game's again");
        await calm(s);
        await reach(s, "right", s.at(WIN, 0, 0));
        await s.lit();
        s.rest("right"); await s.lit(false);
        await s.show(); await s.look("open, pinned", "unlocked");
        await calm(s);
        await reach(s, "right", s.at(WIN, 0, 0)); await s.lit();
        s.button("right", BLOCK); await sleep(150); await s.click();
        await s.look("open, pinned, will block input");
        await s.show(); await s.look("locked, input blocked");
        await s.lit(false);
        const n = s.laser().length;
        await calm(s);
        await reach(s, "right", s.at(WIN, 0, 0)); await sleep(1200);
        s.event("shown"); await sleep(400);
        eq([s.laser().length, takers(s).includes(WIN)], [n, false], "Block input: nothing, also with the menu open");
    } finally { await s.close(); }
});

test("a laser from before the game started, or from the open Steam menu, does not stay in the game; what is held stays held", async () => {
    const s = await world();
    try {
        const lost = n => waitFor(() => (s.out.match(/laser off after \d+\.\d s: a game got the controllers back/g) ?? []).length === n, 1000, "off " + n + "\n" + s.out);
        s.point("right", 0, 0); await s.lit(); await sleep(4300);
        s.event("head 0 1.6 0 90"); await sleep(100);
        s.event("scene 1234"); await lost(1);
        await sleep(1500);
        assert(!s.on() && !takers(s).length, "it stays with the game while the head looks away\n" + s.out);
        s.event("shown"); await s.lit();
        s.event("hidden"); await lost(2);
        await sleep(1500);
        assert(!s.on() && !takers(s).length, "the same after the menu\n" + s.out);
        s.event("head 0 1.6 0"); await s.lit();  // looked at: the strict rule
        s.event("shown"); await sleep(300);
        s.event("btn right grab 1"); await sleep(300);
        const n = s.laser().length;
        s.event("hidden"); await sleep(900);
        assert(s.laser().length === n && !/let go/.test(s.out), "held through the end of the menu\n" + s.out);
        s.event("btn right grab 0");
    } finally { await s.close(); }
});

test("wrist buttons in a game: no laser and no mouse while it is played; calm hands can press them", async () => {
    const s = await world({ call: true, args: ["--window-hidden"], closed: true });
    try {
        await game(s, true);
        const from = s.mocklog().length;
        s.event("wrist left -0.05 1.5 -0.4");
        await waitFor(() => s.shown(CHIP), 2000, "shown\n" + s.out);
        await swing(s, 600, ["right"]);
        const mute = () => { const p = s.pose(CHIP); return p.p.map((v, i) => v + p.x[i] * -0.025); };
        s.aim("right", mute()); await sleep(1500);
        eq(s.laser("framecord.wrist"), [], "after a swing\n" + s.out);
        eq(exposed(s, from), null, "seen by SteamVR");
        s.aim("right", down(s, "right")); await sleep(4300);
        await reach(s, "right", mute());
        await s.lit(true, "framecord.wrist");
        await sleep(80); await s.click();
        await s.msg(x => x.t === "bar_click" && x.id === "mute", "mute\n" + s.out);
        s.rest("right"); await s.lit(false, "framecord.wrist");
        await sleep(60);
        eq(takers(s), [], "nothing takes the mouse afterwards");
    } finally { await s.close(); }
});

let failed = 0, ran = 0;
const queue = results.filter(r => r[0].includes(only));
// Several at a time: most of the time they wait. FC_JOBS=1 when the machine is too busy for that.
await Promise.all(Array.from({ length: Number(process.env.FC_JOBS ?? 3) }, async () => {
    for (let r; (r = queue.shift()); ran++) {
        try { await r[1](); console.log("PASS  floating: " + r[0]); }
        catch (e) { failed++; console.log("FAIL  floating: " + r[0] + "\n      " + String(e.message).split("\n").join("\n      ")); }
    }
}));
console.log(`\nfloating: ${ran - failed}/${ran} passed`);
process.exit(failed ? 1 : 0);
