// Unit tests for the update button's logic: src/main/frameUpdateCore.ts (version order, installer output, which
// installer, states, timer) and src/renderer/frame/updateStore.ts (clicks, calls, the notice, the words).
// Usage: node core.mjs <patched vesktop source dir>
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { loader } from "../lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fc-update-"));
await loader(src)("esbuild").build({
    stdin: { contents: `export * from "./src/main/frameUpdateCore"; export * from "./src/renderer/frame/updateStore";`, resolveDir: src, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", outfile: path.join(work, "core.cjs"), logLevel: "silent"
});
const c = createRequire(import.meta.url)(path.join(work, "core.cjs"));
fs.rmSync(work, { recursive: true, force: true });

// the store's call poll runs on a timer: drive it by hand
const intervals = new Map();
let intervalId = 0;
globalThis.setInterval = fn => (intervals.set(++intervalId, fn), intervalId);
globalThis.clearInterval = id => intervals.delete(id);
const poll = () => [...intervals.values()].forEach(fn => fn());
const settle = () => new Promise(r => setImmediate(r));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---- versions, installer output, installer choice ---------------------------------------------------

test("version order: frame numbers as numbers, the Vesktop version first", () => {
    const ordered = ["1.7.2-frame.9", "1.7.2-frame.10", "1.7.2-frame.24", "1.7.3", "1.7.3-frame.1", "1.7.3-frame.25", "1.7.10-frame.1"];
    for (let i = 1; i < ordered.length; i++) {
        assert.equal(c.compareVersions(ordered[i - 1], ordered[i]), -1, `${ordered[i - 1]} < ${ordered[i]}`);
        assert.equal(c.compareVersions(ordered[i], ordered[i - 1]), 1);
    }
    assert.equal(c.compareVersions("1.7.3-frame.25", "1.7.3-frame.25"), 0);
});

test("versions are validated", () => {
    for (const v of ["1.0.0", "1.7.3-frame.26", "2.0.0+x_1"]) assert.ok(c.validVersion(v), v);
    for (const v of ["", "v1", ".1", "1/2", "1..2", "1 2", "1;rm", "1\n2", "1".repeat(80)])
        assert.ok(!c.validVersion(v), JSON.stringify(v));
});

test("--version output: exactly the two lines", () => {
    assert.deepEqual(c.parseVersionOutput("installed=1.0.0\navailable=1.1.0\n"), { installed: "1.0.0", available: "1.1.0" });
    assert.deepEqual(c.parseVersionOutput("installed=none\navailable=unknown\n"), { installed: null, available: null });
    for (const bad of ["", "<html>", "installed=1.0.0\n", "available=1.1.0\ninstalled=1.0.0\n", "installed=1.0.0\navailable=\n",
        "installed=1.0.0\navailable=../x\n", "note\ninstalled=1.0.0\navailable=1.1.0\n", "installed=1.0.0\navailable=1.1.0\nmore\n"])
        assert.equal(c.parseVersionOutput(bad), null, JSON.stringify(bad));
});

test("--update lines: only the known ones, with valid values", () => {
    assert.deepEqual(c.parseUpdateLine("state=downloading version=1.1.0"), { kind: "downloading", version: "1.1.0" });
    assert.deepEqual(c.parseUpdateLine("state=installed version=1.1.0"), { kind: "installed", version: "1.1.0" });
    assert.deepEqual(c.parseUpdateLine("state=current version=1.1.0"), { kind: "current", version: "1.1.0" });
    assert.deepEqual(c.parseUpdateLine("progress=0"), { kind: "progress", percent: 0 });
    assert.deepEqual(c.parseUpdateLine("progress=100"), { kind: "progress", percent: 100 });
    assert.deepEqual(c.parseUpdateLine("error=The download did not finish."), { kind: "error", message: "The download did not finish." });
    for (const bad of ["", "state=ready version=1.1.0", "state=installed version=../x", "state=installed version=1.1.0 x",
        "progress=101", "progress=-1", "progress=5%", " progress=5", "error=", "error=a\u001b[31m", "error=" + "a".repeat(201), "[frame-cord] Done."])
        assert.equal(c.parseUpdateLine(bad), null, JSON.stringify(bad));
});

test("installer: the copy if it knows --update, else the bundled one", () => {
    const knows = "#!/bin/bash\n  case $1 in\n      --update) mode=update ;;\n";
    const old = "#!/bin/bash\n# no update button yet (--update)\n";
    const copy = text => ({ file: "/copy", text });
    const bundled = text => ({ file: "/bundled", text });
    assert.deepEqual(c.chooseInstaller(copy(knows), bundled(knows)), { file: "/copy", update: true });
    assert.deepEqual(c.chooseInstaller(copy(old), bundled(knows)), { file: "/bundled", update: true });
    assert.deepEqual(c.chooseInstaller(copy(null), bundled(knows)), { file: "/bundled", update: true });
    assert.deepEqual(c.chooseInstaller(copy(old), bundled(null)), { file: "/copy", update: false });
    assert.equal(c.chooseInstaller(copy(null), bundled(null)), null);
});

test("installed app: only from ~/.local/share/frame-cord/app/<version>/ on Linux", () => {
    const same = p => p;
    const exe = "/home/u/.local/share/frame-cord/app/1.0.0/frame-cord";
    assert.ok(c.runsInstalled("linux", exe, "/home/u", same));
    assert.ok(!c.runsInstalled("win32", exe, "/home/u", same));
    assert.ok(!c.runsInstalled("linux", "/tmp/build/linux-unpacked/frame-cord", "/home/u", same));
    assert.ok(!c.runsInstalled("linux", "/home/u/.local/share/frame-cord/app/frame-cord", "/home/u", same));
    assert.ok(!c.runsInstalled("linux", "/home/u/.local/share/frame-cord/app/1.0.0/sub/frame-cord", "/home/u", same));
    // a home that is a symlink
    const real = p => p.replace(/^\/home\/u(?=\/|$)/, "/var/home/u");
    assert.ok(c.runsInstalled("linux", "/var/home/u/.local/share/frame-cord/app/1.0.0/frame-cord", "/home/u", real));
    assert.ok(!c.runsInstalled("linux", exe, "/home/u", () => { throw new Error("ENOENT"); }));
});

// ---- the state machine ----------------------------------------------------------------------------

function world({ running = "1.0.0-frame.9", installed = running, previous = null, skipped = null, available = null } = {}) {
    const w = { running, disk: { installed, previous, skipped }, available, timers: [], published: [], updates: 0, restarts: 0, checks: 0, logs: [] };
    w.io = {
        running,
        disk: () => ({ ...w.disk }),
        checkVersion: async () => (w.checks++, w.versionOutput ?? `installed=${w.disk.installed}\navailable=${w.available ?? "unknown"}\n`),
        runUpdate: line => (w.updates++, new Promise(resolve => {
            w.line = line;
            w.exit = code => resolve(code);
        })),
        restart: async () => {
            w.restarts++;
            if (w.restartError) throw new Error(w.restartError);
        },
        after: (ms, fn) => w.timers.push({ ms, fn }),
        publish: s => w.published.push(s),
        log: m => w.logs.push(m)
    };
    w.model = new c.UpdateModel(w.io);
    w.finish = (version, code = 0) => {
        w.line(`state=downloading version=${version}`);
        w.line("progress=100");
        w.disk = { ...w.disk, previous: w.disk.installed, installed: version };
        w.line(`state=installed version=${version}`);
        w.exit(code);
    };
    w.fire = ms => {
        const due = w.timers.filter(t => t.ms === ms);
        w.timers = w.timers.filter(t => t.ms !== ms);
        due.forEach(t => t.fn());
        return due.length;
    };
    return w;
}
const phase = w => w.model.state().phase;

test("states: not checked, up to date, available, offline", async () => {
    const w = world();
    assert.equal(phase(w), "unknown");
    w.available = "1.0.0-frame.9";
    assert.equal((await w.model.check(true)).phase, "current");
    w.available = "1.0.0-frame.10";
    const s = await w.model.check(true);
    assert.equal(s.phase, "available");
    assert.equal(s.version, "1.0.0-frame.10");
    assert.equal(s.offer, true);

    const off = world();
    const o = await off.model.check(true);
    assert.equal(o.phase, "offline");
    assert.equal(o.checkFailed, true);
    // offline after it knew of a version: keep offering it
    w.available = null;
    const k = await w.model.check(true);
    assert.equal(k.phase, "available");
    assert.equal(k.checkFailed, true);
});

test("states: bad installer output counts as could not check", async () => {
    const w = world();
    w.versionOutput = "installed=1.0.0-frame.9\navailable=<b>\n";
    assert.equal((await w.model.check(true)).phase, "offline");
    w.io.checkVersion = async () => { throw new Error("spawn bash ENOENT"); };
    assert.equal((await w.model.check(true)).phase, "offline");
    w.io.checkVersion = async () => null;
    assert.equal((await w.model.check(true)).phase, "offline");
});

test("states: installed newer than running is ready, also offline; older is not", async () => {
    const w = world({ running: "1.0.0-frame.9", installed: "1.0.0-frame.10" });
    assert.equal((await w.model.check(true)).phase, "ready");
    assert.equal(w.model.state().version, "1.0.0-frame.10");
    w.available = "1.0.0-frame.10";
    assert.equal((await w.model.check(true)).phase, "ready");
    w.available = "1.0.0-frame.11";
    assert.equal((await w.model.check(true)).phase, "available");
    // rolled back, not restarted yet
    const b = world({ running: "1.0.0-frame.9", installed: "1.0.0-frame.8", previous: "1.0.0-frame.9", available: "1.0.0-frame.9" });
    assert.equal((await b.model.check(true)).phase, "current");
});

test("a rolled back version is offered in the settings only", async () => {
    for (const disk of [{ previous: "1.0.0-frame.10" }, { skipped: "1.0.0-frame.10" }]) {
        const w = world({ ...disk, available: "1.0.0-frame.10" });
        const s = await w.model.check(true);
        assert.deepEqual([s.phase, s.version, s.offer], ["available", "1.0.0-frame.10", false]);
        w.available = "1.0.0-frame.11";
        assert.equal((await w.model.check(true)).offer, true);
    }
});

test("update: progress, then ready; a second call starts nothing", async () => {
    const w = world({ available: "1.0.0-frame.10" });
    await w.model.check(true);
    const done = w.model.update();
    void w.model.update();
    assert.equal(w.updates, 1);
    assert.equal(phase(w), "downloading");
    w.line("progress=42");
    assert.deepEqual([w.model.state().percent, w.model.state().version], [42, "1.0.0-frame.10"]);
    await w.model.check(true); // a check meanwhile changes nothing
    assert.equal(w.checks, 1);
    await w.model.restart(); // no restart while it downloads
    assert.equal(w.restarts, 0);
    w.finish("1.0.0-frame.10");
    await done;
    assert.equal(phase(w), "ready");
    assert.equal(w.published.at(-1).phase, "ready");
});

test("update: errors become one sentence that can be tried again", async () => {
    const w = world({ available: "1.0.0-frame.10" });
    await w.model.check(true);
    let done = w.model.update();
    w.line("state=downloading version=1.0.0-frame.10");
    w.line("error=The download did not finish.");
    w.exit(1);
    await done;
    assert.deepEqual([phase(w), w.model.state().error], ["failed", "The download did not finish."]);
    await w.model.check(false); // an automatic check keeps the message
    assert.equal(phase(w), "failed");
    await w.model.check(true); // a manual one starts over
    assert.equal(phase(w), "available");

    done = w.model.update();
    w.exit(130); // died without a word
    await done;
    assert.equal(w.model.state().error, "The update did not finish.");

    done = w.model.update();
    w.line("state=installed version=1.0.0-frame.10"); // says so, but the disk does not
    w.exit(0);
    await done;
    assert.equal(phase(w), "failed");

    w.io.runUpdate = async () => { throw new Error("spawn bash ENOENT"); };
    await w.model.update();
    assert.equal(phase(w), "failed");

    // the background update installs it after all
    w.disk.installed = "1.0.0-frame.10";
    w.model.refresh();
    assert.equal(phase(w), "ready");
});

test("update: already done by the background update", async () => {
    const w = world({ available: "1.0.0-frame.10" });
    await w.model.check(true);
    const done = w.model.update();
    w.disk.installed = "1.0.0-frame.10";
    w.line("state=current version=1.0.0-frame.10");
    w.exit(0);
    await done;
    assert.equal(phase(w), "ready");
});

test("restart: only when ready, once, and a failure can be tried again", async () => {
    const w = world({ available: "1.0.0-frame.10" });
    await w.model.check(true);
    await w.model.restart();
    assert.equal(w.restarts, 0);
    w.disk.installed = "1.0.0-frame.10";
    w.restartError = "spawn ENOENT";
    await w.model.restart();
    assert.deepEqual([phase(w), w.model.state().error], ["ready", "Frame Cord could not restart. Start it again from the menu."]);
    w.restartError = null;
    await w.model.restart();
    await w.model.restart();
    assert.equal(w.restarts, 2);
    assert.equal(phase(w), "restarting");
    assert.equal(w.fire(20_000), 1); // still running: it did not happen
    assert.deepEqual([phase(w), w.model.state().error], ["ready", "Frame Cord did not restart."]);
    await w.model.restart();
    assert.equal(w.restarts, 3);
});

test("timer: after 15 s, then every 4 hours; the installed version every minute", async () => {
    const w = world({ available: "1.0.0-frame.9" });
    w.model.startAutomatic();
    assert.equal(w.checks, 0);
    assert.deepEqual(w.timers.map(t => t.ms).sort((a, b) => a - b), [15_000, 60_000]);
    w.fire(15_000);
    await settle();
    assert.equal(w.checks, 1);
    assert.equal(w.fire(4 * 3600_000), 1);
    await settle();
    assert.equal(w.checks, 2);
    assert.equal(w.timers.filter(t => t.ms === 4 * 3600_000).length, 1);
    w.disk.installed = "1.0.0-frame.10";
    w.fire(60_000);
    assert.equal(w.published.at(-1).phase, "ready");
    assert.equal(w.timers.filter(t => t.ms === 60_000).length, 1);
    assert.equal(w.checks, 2);
});

// ---- the page side --------------------------------------------------------------------------------

const S = (phase, extra = {}) => ({ supported: true, phase, running: "1.0.0", version: "1.1.0", percent: null, error: null, checking: false, checkFailed: false, offer: true, ...extra });

function page({ call = false, initial, slowStart = false } = {}) {
    intervals.clear();
    const p = { call, up: false, shows: 0, asked: [], updates: 0, restarts: 0 };
    const native = {
        get: () => (initial ? Promise.resolve(initial) : new Promise(() => {})),
        check: async () => S("current"),
        // slowStart: the main process has not answered yet
        update: () => (p.updates++, slowStart ? new Promise(() => {}) : Promise.resolve()),
        restart: async () => void p.restarts++,
        onChange: cb => (p.push = cb)
    };
    p.ui = {
        inCall: () => p.call,
        ask: (unsure, now, later) => (p.asked.push({ unsure, now, later }), true),
        notice: { isUp: () => p.up, show: () => (p.shows++, (p.up = true)), remove: () => (p.up = false) }
    };
    p.store = new c.UpdateStore(native, p.ui);
    p.store.start();
    return p;
}

test("the state is read when the page starts", async () => {
    const p = page({ initial: S("ready") });
    let redraws = 0;
    p.store.subscribe(() => redraws++);
    await settle();
    assert.equal(p.store.state.phase, "ready");
    assert.equal(p.shows, 1);
    assert.equal(redraws, 1);
});

test("notice: once per version, closing it lasts; a newer version gets its own", async () => {
    const p = page();
    p.push(S("available"));
    assert.equal(p.shows, 1);
    p.push(S("available", { checkFailed: true }));
    p.up = false; // closed with the X
    p.push(S("available"));
    p.push(S("ready"));
    assert.equal(p.shows, 1);
    p.push(S("available", { version: "1.2.0" }));
    assert.equal(p.shows, 2);
});

test("notice: none for a rolled back version, none when there is nothing", async () => {
    const p = page();
    for (const s of [S("current"), S("offline"), S("unknown"), S("available", { offer: false }), S("downloading"), S("available", { supported: false })])
        p.push(s);
    assert.equal(p.shows, 0);
    p.push(S("ready"));
    assert.equal(p.shows, 1);
    p.push(S("current"));
    assert.equal(p.up, false);
});

test("one click: download, then restart, once however often it is pressed", async () => {
    const p = page();
    p.push(S("available"));
    p.store.press();
    p.store.press();
    await settle();
    assert.equal(p.restarts, 0);
    p.push(S("downloading", { percent: 50 }));
    p.store.press(); // nothing to do while it downloads
    p.push(S("ready"));
    p.push(S("ready"));
    assert.equal(p.restarts, 1);
    assert.equal(p.asked.length, 0);
});

test("one click: already installed only restarts", async () => {
    const p = page();
    p.push(S("ready"));
    p.store.press();
    assert.deepEqual([p.updates, p.restarts], [0, 1]);
});

test("a ready that was on its way before the download started does not restart", async () => {
    const p = page();
    p.push(S("available"));
    p.store.press();
    p.push(S("ready", { version: "1.0.5" })); // before the main process answered
    assert.equal(p.restarts, 0);
    p.push(S("downloading"));
    await settle();
    p.push(S("ready"));
    assert.equal(p.restarts, 1);
});

test("in a call, after the call: downloads, never restarts unasked, notice when the call ended", async () => {
    const p = page({ call: true });
    p.push(S("available"));
    assert.equal(p.shows, 1);
    p.store.press();
    assert.equal(p.asked.length, 1);
    assert.equal(p.asked[0].unsure, false);
    assert.equal(p.updates, 0);
    p.asked[0].later();
    await settle();
    assert.equal(p.updates, 1);
    assert.equal(p.up, false);
    assert.equal(p.store.waiting, true);
    p.push(S("downloading"));
    poll();
    p.push(S("ready"));
    poll();
    assert.equal(p.up, false, "no notice during the call");
    p.call = false;
    poll();
    assert.equal(p.up, true);
    assert.equal(p.store.waiting, false);
    assert.equal(intervals.size, 0);
    assert.equal(p.restarts, 0);
    p.store.press();
    assert.equal(p.restarts, 1);
});

test("in a call, update now: restarts", async () => {
    const p = page({ call: true });
    p.push(S("available"));
    p.store.press();
    p.asked[0].now();
    await settle();
    p.push(S("ready"));
    assert.equal(p.updates, 1);
    assert.equal(p.restarts, 1);
    assert.equal(p.asked.length, 1, "asked once");
});

test("in a call, ready: restart only on update now", async () => {
    const p = page({ call: true });
    p.push(S("ready"));
    p.store.press();
    assert.equal(p.restarts, 0);
    p.asked[0].later();
    assert.equal(p.store.waiting, true);
    p.store.press();
    p.asked[1].now();
    assert.equal(p.restarts, 1);
    assert.equal(p.store.waiting, false);
});

test("a call that starts during the download: no restart, a notice after it", async () => {
    const p = page();
    p.push(S("available"));
    p.store.press();
    await settle();
    p.push(S("downloading"));
    p.call = true;
    p.push(S("ready"));
    assert.equal(p.restarts, 0);
    assert.equal(p.store.waiting, true);
    assert.equal(p.up, false);
    p.call = false;
    poll();
    assert.equal(p.up, true);
    assert.equal(p.restarts, 0);
});

/** In a call with 1.1.0 on offer, "After the call" answered and the download started. */
async function afterTheCall(first = S("available")) {
    const p = page({ call: true });
    p.push(first);
    p.store.press();
    p.asked[0].later();
    await settle();
    p.push(S("downloading"));
    return p;
}
function endCall(p) {
    p.call = false;
    poll();
    assert.equal(p.store.waiting, false, "still waiting after the call");
    assert.equal(intervals.size, 0, "the call poll still runs");
}

test("after the call: a newer release found meanwhile gets the notice", async () => {
    const p = await afterTheCall();
    p.push(S("ready"));
    p.push(S("available", { version: "1.2.0" }));
    assert.equal(p.up, false, "no notice during the call");
    endCall(p);
    assert.equal(p.up, true);
});

test("after the call: a failure that a check cleared meanwhile still ends the wait", async () => {
    const p = await afterTheCall();
    p.push(S("failed", { error: "The download did not finish." }));
    p.push(S("available"));
    endCall(p);
    assert.equal(p.up, true);
    assert.equal(p.restarts, 0);
});

test("after the call: the call ends before the download has started", async () => {
    const p = page({ call: true, slowStart: true });
    p.push(S("available"));
    p.store.press();
    p.asked[0].later();
    p.call = false;
    poll();
    assert.equal(p.up, false, "no notice for a download that is on its way");
    assert.equal(p.store.waiting, true);
});

test("after the call: closing that notice lasts too", async () => {
    // rolled back, so it had no notice before this one
    const p = await afterTheCall(S("available", { offer: false }));
    p.push(S("ready"));
    endCall(p);
    assert.equal(p.shows, 1);
    p.up = false; // closed with the X
    p.push(S("ready", { checking: true }));
    assert.equal(p.shows, 1);
});

test("no way to ask: nothing restarts; unknown call state: asks, and says it is not sure", async () => {
    const p = page({ call: true });
    p.ui.ask = () => false;
    p.push(S("ready"));
    p.store.press();
    assert.equal(p.restarts, 0);
    assert.equal(p.store.waiting, true);

    const q = page({ call: undefined });
    q.call = undefined;
    q.push(S("ready"));
    q.store.press();
    assert.equal(q.restarts, 0);
    assert.equal(q.asked[0].unsure, true);
});

test("failed: the same button tries again; after the call a failure is shown too", async () => {
    const p = page();
    p.push(S("available"));
    p.store.press();
    await settle();
    p.push(S("failed", { error: "The download did not finish." }));
    p.push(S("ready")); // later, by the background update: the click is used up
    assert.equal(p.restarts, 0);
    p.push(S("failed", { error: "x." }));
    p.store.press();
    await settle();
    assert.equal(p.updates, 2);

    const q = page({ call: true });
    q.push(S("available"));
    q.store.press();
    q.asked[0].later();
    await settle();
    q.push(S("failed", { error: "The download did not finish." }));
    q.call = false;
    poll();
    assert.equal(q.up, true);
});

test("words: every state has a line, one label for the one button, no exclamation marks", () => {
    const states = [S("unknown"), S("current"), S("current", { checkFailed: true }), S("offline", { checkFailed: true }), S("available"),
        S("available", { offer: false }), S("downloading"), S("downloading", { percent: 42 }), S("downloading", { version: null }),
        S("ready"), S("ready", { error: "Frame Cord did not restart." }), S("restarting"), S("failed", { error: "The download did not finish." }),
        S("current", { checking: true })];
    for (const s of states) for (const text of [c.statusText(s), c.noticeText(s), c.actionLabel(s) ?? ""]) {
        assert.ok(!/!|\bnull\b|undefined/.test(text), `${s.phase}: ${text}`);
    }
    assert.equal(c.noticeText(S("available")), "Frame Cord 1.1.0 is available.");
    assert.equal(c.noticeText(S("ready")), "Frame Cord 1.1.0 is ready.");
    assert.equal(c.noticeText(S("downloading", { percent: 42 })), "Downloading Frame Cord 1.1.0: 42 %.");
    assert.equal(c.statusText(S("downloading", { version: null })), "Downloading the update.");
    assert.equal(c.statusText(S("current", { checkFailed: true })), "Could not check for updates. Check your connection.");
    assert.deepEqual(["available", "ready", "failed", "current"].map(p => c.actionLabel(S(p))), ["Update", "Restart now", "Try again", null]);
});

// ---- wiring ---------------------------------------------------------------------------------------

// the end-to-end test registers and mounts the parts itself: this is what keeps them in the app
test("wired into the app: main registers it, the page loads it, the settings show the card", () => {
    const read = file => fs.readFileSync(path.join(src, "src", file), "utf8");
    assert.match(read("main/main.ts"), /registerFrameUpdate\(\{\s*isAllowed: isMainWindowSender,/);
    assert.match(read("renderer/index.ts"), /^import "\.\/frame\/update";$/m);
    assert.match(read("renderer/components/settings/Settings.tsx"), /^\s*<FrameUpdateCard \/>$/m);
});

let failed = 0;
for (const t of tests) {
    try {
        await t.fn();
        console.log("PASS  update: " + t.name);
    } catch (e) {
        failed++;
        console.log("FAIL  update: " + t.name + "\n      " + String(e.stack || e).split("\n").slice(0, 6).join("\n      "));
    }
}
console.log(`\nupdate core: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
