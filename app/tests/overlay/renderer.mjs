// Unit tests for the page side of the overlay (src/renderer/frame/overlayKeyboard.ts, overlayCallBar.ts) in plain Node
// with fake elements, a fake document and fake Vencord internals. Usage: node renderer.mjs <patched vesktop source dir>
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import { loader } from "../lib.mjs";

const src = path.resolve(process.argv[2] ?? ".");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-ov-rend-"));
const esbuild = loader(src)("esbuild");
const bundle = async name => {
    const out = path.join(dir, name + ".cjs");
    await esbuild.build({ stdin: { contents: `export * from "./src/renderer/frame/${name}";`, resolveDir: src, loader: "ts" }, bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent" });
    return createRequire(import.meta.url)(out);
};
const kb = await bundle("overlayKeyboard");
const sk = await bundle("overlayScreenKeyboard");
const cb = await bundle("overlayCallBar");

const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const assert = (v, m) => { if (!v) throw new Error("assertion failed: " + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// fake elements: what editableInfo reads
const el = (tag, o = {}) => ({ nodeType: 1, tagName: tag, readOnly: false, disabled: false, maxLength: -1, type: undefined, isContentEditable: false, placeholder: "",
    getAttribute(n) { return o.attrs?.[n] ?? null; }, contains(x) { return x === this; }, ...o });

const typed = rows => rows.map(r => r.map(k => k.text ?? "<" + (k.act ?? "") + ">").join(""));

test("page keyboard: German and English letters, digits, Shift, symbols; the same control keys in both", () => {
    const de = typed(sk.keyboardRows("de", "letters", false)), en = typed(sk.keyboardRows("en", "letters", false));
    eq(de.slice(0, 4), ["1234567890ß", "qwertzuiopü", "asdfghjklöä", "<shift>yxcvbnm,.-\b"], "German");
    eq(en.slice(0, 4), ["1234567890", "qwertyuiop", "asdfghjkl'", "<shift>zxcvbnm,.?\b"], "English");
    eq(en[4], de[4], "the same bottom row");
    eq(de[4], "<page><lang>\t\x1b[D \x1b[C@\n<hide>", "?123, language, Tab, arrows, space, @, Enter, hide");
    eq(typed(sk.keyboardRows("de", "letters", true)).slice(0, 2), ['!"§$%&/()=?', "QWERTZUIOPÜ"], "German with Shift");
    eq(typed(sk.keyboardRows("en", "letters", true))[0], "!@#$%^&*()", "English with Shift");
    const sym = typed(sk.keyboardRows("en", "symbols", false));
    for (const ch of "@#$%&*()[]{}<>/\\!?:;\"'_~^|=+-") assert(sym.join("").includes(ch), "symbol " + ch);
    for (const lang of ["en", "de"]) for (const [page, shift] of [["letters", false], ["letters", true], ["symbols", false]]) {
        const keys = sk.keyboardRows(lang, page, shift).flat();
        assert(keys.every(k => k.label && (k.text === undefined) !== (k.act === undefined)), "every key has a label and either types or does something");
        assert(keys.every(k => k.text === undefined || k.text.length <= 8), "short enough to be accepted by the main process");
    }
});

test("editableInfo: inputs, textareas and contenteditable count; checkboxes, read-only, disabled and plain elements do not", () => {
    eq(kb.editableInfo(el("INPUT", { type: "text", placeholder: "Search" })), { multi: false, max: 256, desc: "Search" }, "text input");
    eq(kb.editableInfo(el("INPUT", { maxLength: 40, attrs: { "aria-label": "Name" }, placeholder: "ignored" })), { multi: false, max: 40, desc: "Name" }, "maxlength and aria-label first");
    for (const t of ["search", "email", "url", "tel", "password", "number", "TEXT"]) assert(kb.editableInfo(el("INPUT", { type: t })), "input type " + t);
    for (const t of ["checkbox", "radio", "button", "submit", "range", "file", "color", "date"]) eq(kb.editableInfo(el("INPUT", { type: t })), null, "input type " + t);
    eq(kb.editableInfo(el("INPUT", { readOnly: true })), null, "readonly");
    eq(kb.editableInfo(el("INPUT", { disabled: true })), null, "disabled");
    eq(kb.editableInfo(el("TEXTAREA", { maxLength: 500, attrs: { title: "Notes" } })), { multi: true, max: 500, desc: "Notes" }, "textarea");
    eq(kb.editableInfo(el("TEXTAREA")).max, 2000, "textarea default");
    eq(kb.editableInfo(el("DIV", { isContentEditable: true, attrs: { "aria-label": "Message #general" } })), { multi: true, max: 2000, desc: "Message #general" }, "Slate-like box");
    eq(kb.editableInfo(el("DIV")), null, "plain div");
    eq(kb.editableInfo(null), null, "null");
    eq(kb.editableInfo({ nodeType: 3 }), null, "text node");
});

function fakeDoc() {
    const d = new EventTarget();
    d.activeElement = null;
    d.body = el("BODY");
    return d;
}
const fire = (d, type, target) => { const e = new Event(type); Object.defineProperty(e, "target", { value: target }); d.dispatchEvent(e); };

test("keyboard tracking: a press is reported as one, also in a window that gets no focus events", async () => {
    const d = fakeDoc(), got = [];
    const off = kb.installOverlayKeyboard(d, r => got.push(r), () => {});
    const a = el("TEXTAREA"), btn = el("BUTTON");
    // no focusin: the window does not have the desktop's focus. The press moved the focus all the same
    d.activeElement = a; fire(d, "pointerup", a);
    await sleep(30);
    eq(got, [{ editing: true, multi: true, max: 2000, desc: "", press: true }], "pressed into the field");
    await sleep(500);
    eq(got.length, 1, "the later look finds nothing new");
    // a press elsewhere that leaves the focus where it is says nothing
    fire(d, "pointerup", btn);
    await sleep(500);
    eq(got.length, 1, "nothing");
    // a press elsewhere that takes the focus away
    d.activeElement = d.body; fire(d, "pointerup", btn);
    await sleep(30);
    eq(got[1], { editing: false }, "left the field");
    // Discord moves the focus into the message box a moment after a click on a channel
    fire(d, "pointerup", btn);
    await sleep(100);
    d.activeElement = a;
    await sleep(450);
    eq(got[2], { editing: true, multi: true, max: 2000, desc: "" }, "found by the later look, not as a press");
    off();
    d.activeElement = d.body; fire(d, "pointerup", btn);
    await sleep(500);
    eq(got.length, 3, "removed");
});

test("keyboard tracking: focus reports, field to field has no blur in between, blur reports after a grace time, tap reports again", async () => {
    const d = fakeDoc(), got = [], logs = [];
    const off = kb.installOverlayKeyboard(d, r => got.push(r), m => logs.push(m));
    const a = el("INPUT", { type: "text", attrs: { "aria-label": "A" } }), b = el("TEXTAREA"), btn = el("BUTTON");
    d.activeElement = a; fire(d, "focusin", a);
    eq(got, [{ editing: true, multi: false, max: 256, desc: "A" }], "focus into the input");
    // focus moves a -> b: focusout, then focusin right away
    d.activeElement = d.body; fire(d, "focusout", a);
    d.activeElement = b; fire(d, "focusin", b);
    await sleep(300);
    eq(got.length, 2, "only the new field was reported, no editing:false in between");
    eq(got[1].multi, true, "textarea");
    // blur to nothing
    d.activeElement = d.body; fire(d, "focusout", b);
    eq(got.length, 2, "not yet (grace time)");
    await sleep(300);
    eq(got[2], { editing: false }, "blur reported after the grace time");
    // focus into a button: reported at once
    d.activeElement = a; fire(d, "focusin", a);
    d.activeElement = btn; fire(d, "focusout", a); fire(d, "focusin", btn);
    eq(got[got.length - 1], { editing: false }, "non-editable focus: editing false");
    // tap into the focused field again (the keyboard may have been closed meanwhile)
    d.activeElement = a; fire(d, "focusin", a);
    const n = got.length;
    fire(d, "pointerdown", a);
    eq(got.length, n + 1, "pointerdown in the focused field reports again");
    fire(d, "pointerdown", b);
    eq(got.length, n + 1, "pointerdown in a field that is not focused: nothing");
    off();
    fire(d, "focusin", a);
    eq(got.length, n + 1, "removed listeners");
    eq(logs, [], "no log noise");
});

test("keyboard tracking: a throwing report is logged, not thrown; an already focused field is reported at install", () => {
    const d = fakeDoc(), logs = [];
    const a = el("INPUT", { type: "text" });
    d.activeElement = a;
    kb.installOverlayKeyboard(d, () => { throw new Error("boom"); }, m => logs.push(m));
    fire(d, "focusin", a);
    assert(logs.length === 2 && /report failed: Error: boom/.test(logs[0]), "logged twice (install + focus): " + logs);
    const got = [];
    kb.installOverlayKeyboard(d, r => got.push(r));
    eq(got.length, 1, "initial focus reported");
});

// fake Vencord.Webpack, the way Discord's modules look
function fakeDiscord(over = {}) {
    const st = { mute: false, deaf: false, ch: null, calls: [], dispatched: [], listeners: [] };
    const emit = () => st.listeners.forEach(f => f());
    const store = o => Object.assign(o, { addChangeListener: f => st.listeners.push(f) });
    const media = store({ isSelfMute: () => st.mute || st.deaf, isSelfDeaf: () => st.deaf });
    const sel = store({ getVoiceChannelId: () => st.ch });
    const actions = { toggleSelfMute() { st.calls.push("mute"); st.mute = !st.mute; emit(); }, toggleSelfDeaf() { st.calls.push("deaf"); st.deaf = !st.deaf; emit(); } };
    const voice = { selectVoiceChannel(id) { st.calls.push("select:" + id); st.ch = id; emit(); } };
    const W = {
        Common: { SelectedChannelStore: sel },
        findStore: n => ({ MediaEngineStore: media }[n]),
        findByProps: (...p) => { if (p.includes("toggleSelfMute")) return actions; if (p.includes("selectVoiceChannel")) return voice; return undefined; },
        ...over
    };
    return { st, V: () => ({ Webpack: W }), W };
}

test("discord call: state from the stores, deafened implies muted, change listeners subscribed once", () => {
    const { st, V } = fakeDiscord();
    const logs = [];
    const c = new cb.DiscordCall(V, () => {}, m => logs.push(m));
    eq(c.state(), { muted: false, deafened: false, inCall: false }, "idle");
    st.deaf = true; st.ch = "5";
    eq(c.state(), { muted: true, deafened: true, inCall: true }, "deafened in a call");
    c.state(); c.state();
    eq(st.listeners.length, 2, "one listener per store");
    assert(c.subscribedAll, "subscribed");
    eq(logs.filter(l => /not found/.test(l)), [], "nothing missing");
    eq(logs, ["[FrameCord] overlay call bar: MediaEngineStore found via findStore", "[FrameCord] overlay call bar: SelectedChannelStore found via Webpack.Common"], "where each store came from, logged once");
});

test("discord call: actions use Discord's own functions; fallbacks to flux actions; leave outside a call is a no-op", () => {
    const { st, V } = fakeDiscord();
    const c = new cb.DiscordCall(V, () => {}, () => {});
    assert(c.toggleMute() && c.toggleDeafen(), "toggles");
    eq(st.calls, ["mute", "deaf"], "MediaEngineActions called");
    assert(c.leave(), "leave outside a call");
    eq(st.calls.length, 2, "no leave call outside a call");
    st.ch = "7";
    assert(c.leave(), "leave in a call");
    eq(st.calls[2], "select:null", "selectVoiceChannel(null)");
    // only the dispatcher is available
    const f = fakeDiscord({ findByProps: () => undefined, Common: { FluxDispatcher: { dispatch: a => f.st.dispatched.push(a) } }, findStore: () => undefined });
    const c2 = new cb.DiscordCall(f.V, () => {}, () => {});
    assert(c2.toggleMute() && c2.toggleDeafen() && c2.leave(), "flux fallbacks");
    eq(f.st.dispatched.map(a => a.type), ["AUDIO_TOGGLE_SELF_MUTE", "AUDIO_TOGGLE_SELF_DEAF", "VOICE_CHANNEL_SELECT"], "flux action types");
    eq(f.st.dispatched[2].channelId, null, "leave dispatches a null channel");
});

test("discord call: nothing found, finders that throw or Vencord missing: no exception, false/null, each miss logged once", () => {
    for (const [name, V] of [["no Vencord", () => undefined], ["no Webpack", () => ({})], ["throwing finders", () => ({ Webpack: { findByProps() { throw new Error("nope"); }, findStore() { throw new Error("nope"); }, get Common() { throw new Error("nope"); } } })]]) {
        const logs = [];
        const c = new cb.DiscordCall(V, () => {}, m => logs.push(m));
        eq(c.state(), null, name + ": state");
        eq([c.toggleMute(), c.toggleDeafen(), c.leave()], [false, false, false], name + ": actions");
        c.state(); c.toggleMute(); c.leave();
        const n = logs.length;
        assert(n >= 4 && new Set(logs).size === n, name + ": each missing piece logged once: " + JSON.stringify(logs));
        assert(logs.every(l => l.startsWith("[FrameCord] overlay call bar:")), name + ": tagged");
    }
});

test("install call bar: state is reported (deduplicated), actions run and the new state follows, unknown actions are harmless", async () => {
    const { st, V } = fakeDiscord();
    const reports = [], logs = [];
    let handler;
    const native = { reportCall: s => reports.push(s), onCallAction: h => { handler = h; } };
    const { push } = cb.installOverlayCallBar(native, V, m => logs.push(m));
    eq(reports, [{ muted: false, deafened: false, inCall: false }], "initial state");
    push(); push();
    eq(reports.length, 1, "same state is not reported again");
    st.ch = "3"; st.listeners.forEach(f => f());
    eq(reports.length, 2, "the store change is reported");
    eq(reports[1].inCall, true, "in a call");
    handler("mute");
    eq(st.calls, ["mute"], "mute action");
    await sleep(200);
    assert(reports.some(r => r.muted), "muted state reported after the action");
    handler("deafen"); handler("leave"); handler("restart"); handler("bogus"); handler(undefined);
    await sleep(200);
    eq(st.calls, ["mute", "deaf", "select:null"], "deafen and leave ran, restart and bogus did not");
    eq(reports[reports.length - 1], { muted: true, deafened: true, inCall: false }, "final state");
    // a reportCall that throws must not break anything
    const bad = cb.installOverlayCallBar({ reportCall() { throw new Error("ipc down"); }, onCallAction() {} }, V, m => logs.push(m));
    bad.push();
    assert(logs.some(l => /state report failed/.test(l)), "logged");
});

test("install call bar: no 'not found' while Vencord is still starting, but a click always says why; the action path is logged once", async () => {
    const f = fakeDiscord();
    let ready = false;
    const logs = [];
    let handler;
    const native = { reportCall() {}, onCallAction: h => { handler = h; } };
    cb.installOverlayCallBar(native, () => (ready ? f.V() : undefined), m => logs.push(m));
    eq(logs, [], "quiet while webpack is not there yet");
    handler("mute");
    assert(logs.some(l => /toggleSelfMute .* not found/.test(l)) && logs.some(l => /mute did nothing/.test(l)), "a click while missing is explained: " + JSON.stringify(logs));
    const n = logs.length;
    ready = true;
    await sleep(1200); // the 1 s retry finds the stores
    assert(logs.slice(n).every(l => !/not found/.test(l)), "no misses logged once found: " + JSON.stringify(logs.slice(n)));
    assert(logs.some(l => /MediaEngineStore found via findStore/.test(l)), "found line");
    handler("mute"); handler("mute");
    eq(logs.filter(l => /mute runs via toggleSelfMute/.test(l)).length, 1, "action path logged once");
});

let failed = 0;
for (const [name, fn] of cases) {
    try { await fn(); console.log("PASS  overlay renderer: " + name); }
    catch (e) { failed++; console.log("FAIL  overlay renderer: " + name + "\n      " + e.message); }
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\noverlay renderer: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
