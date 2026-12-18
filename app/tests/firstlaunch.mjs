// Frame Cord first-launch screen (static/views/first-launch.html) in Playwright Chromium.
// Usage: node firstlaunch.mjs <patched vesktop source dir>   (FC_SHOT=/path.png saves a 720x620 screenshot)
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.argv[2] ?? ".");
const load = name => {
    for (const r of [createRequire(path.join(src, "package.json")), createRequire(import.meta.url)]) { try { return r(name); } catch {} }
    throw new Error(`Cannot find module '${name}'`);
};
const { chromium } = load("playwright");
const file = path.join(src, "static/views/first-launch.html");
if (!fs.existsSync(file)) { console.error("missing " + file); process.exit(2); }

const assert = (c, m) => { if (!c) throw new Error("assertion failed: " + m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failed = 0, total = 0;
const test = async (name, fn) => {
    total++;
    const page = await browser.newPage({ viewport: { width: 720, height: 620 }, deviceScaleFactor: 1 });
    const msgs = [];
    page.on("console", m => msgs.push(m.text()));
    page.on("pageerror", e => msgs.push("PAGEERROR " + e.message));
    try {
        await page.goto("file://" + file);
        await fn(page, msgs);
        console.log("PASS  " + name);
    } catch (e) { failed++; console.log("FAIL  " + name + "\n      " + e.message); }
    await page.close();
};

try {
    await test("text is Frame Cord, no Vesktop in visible text or title", async page => {
        const text = await page.evaluate(() => document.body.innerText);
        assert(!/vesktop/i.test(text.replace("Trolli Tools · based on Vesktop", "")), "visible text names Vesktop: " + text);
        assert(text.includes("Trolli Tools · based on Vesktop"), "footer credit missing");
        for (const s of ["Welcome to Frame Cord", "Discord for your Steam Frame.", "Show what you play (Rich Presence)", "Off saves battery.", "Start", "Quit"])
            assert(text.includes(s), "missing text: " + s);
        assert(!/vesktop/i.test(await page.title()), "title names Vesktop");
        for (const gone of ["Discord Branch", "Start with System", "Import Settings", "Minimise to Tray"]) assert(!text.includes(gone), "old option still shown: " + gone);
        eq(await page.locator("select").count(), 0, "no branch select");
    });

    await test("only one toggle, default off", async page => {
        eq(await page.locator("input").count(), 1, "inputs");
        assert(!(await page.locator("input[name=richPresence]").isChecked()), "rich presence must default off");
    });

    await test("everything fits 720x620 and important text is 28 px or more", async page => {
        const r = await page.evaluate(() => ({
            sh: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth,
            bottom: document.querySelector("footer").getBoundingClientRect().bottom,
            small: [...document.querySelectorAll("h1,.lead,li,label,.hint,button")].filter(e => parseFloat(getComputedStyle(e).fontSize) < 28).map(e => e.textContent.trim())
        }));
        assert(r.sh <= 620 && r.sw <= 720 && r.bottom <= 620, `overflow: ${JSON.stringify(r)}`);
        eq(r.small, [], "text under 28 px");
    });

    await test("Quit sends cancel", async (page, msgs) => {
        await page.click("#cancel");
        eq(msgs.filter(m => m === "cancel" || m.startsWith("form:")), ["cancel"], "messages");
    });

    await test("Start with the toggle off sends an empty form", async (page, msgs) => {
        await page.click("#submit");
        eq(msgs.filter(m => m === "cancel" || m.startsWith("form:")), ["form:{}"], "messages");
    });

    await test("Start with the toggle on sends richPresence", async (page, msgs) => {
        await page.click("input[name=richPresence]");
        await page.click("#submit");
        const f = msgs.filter(m => m.startsWith("form:"));
        eq(f.length, 1, "form messages");
        eq(JSON.parse(f[0].slice(5)), { richPresence: "on" }, "form data");
    });

    await test("clicking the label text toggles it, a second click turns it off again", async (page, msgs) => {
        await page.click("text=Show what you play");
        assert(await page.locator("input").isChecked(), "on after click");
        await page.click("text=Show what you play");
        await page.click("#submit");
        eq(msgs.filter(m => m.startsWith("form:")), ["form:{}"], "messages");
    });

    await test("primary button is ACCENT with INK text, secondary CARD with TEXT, nothing red", async page => {
        const c = await page.evaluate(() => {
            const s = id => getComputedStyle(document.getElementById(id));
            return { sb: s("submit").backgroundColor, st: s("submit").color, cb: s("cancel").backgroundColor, ct: s("cancel").color };
        });
        eq(c, { sb: "rgb(255, 153, 51)", st: "rgb(22, 24, 30)", cb: "rgb(46, 50, 60)", ct: "rgb(242, 243, 246)" }, "button colours");
        assert(!/214, 64, 64/.test(fs.readFileSync(file, "utf8")), "red used");
    });

    if (process.env.FC_SHOT) await test("screenshot", async page => { await page.screenshot({ path: process.env.FC_SHOT }); });
} finally {
    await browser.close();
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
