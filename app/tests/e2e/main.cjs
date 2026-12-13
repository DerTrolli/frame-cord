// Electron main for the hardware Go Live end-to-end test.
// argv: <dir with index.html + assets>. Prints "RESULTS:<json>" and exits.
const { app, BrowserWindow } = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");

const dir = process.argv[process.argv.length - 1];
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
app.commandLine.appendSwitch("no-sandbox");

const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
const server = http.createServer((req, res) => {
    const f = path.join(dir, path.basename(req.url.split("?")[0]) || "index.html");
    if (!fs.existsSync(f)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }).end(fs.readFileSync(f));
});

const bail = (msg, code = 2) => { console.log("RESULTS:" + JSON.stringify({ fatal: msg })); app.exit(code); };
setTimeout(() => bail("global timeout"), 240000).unref();

app.whenReady().then(() => {
    server.listen(0, "127.0.0.1", async () => {
        const win = new BrowserWindow({ show: true, width: 800, height: 600, webPreferences: { sandbox: false, backgroundThrottling: false } });
        win.webContents.on("console-message", (e, ...rest) => {
            const m = typeof e.message === "string" ? e.message : rest[1];
            if (process.env.E2E_VERBOSE) console.log("[page]", m);
        });
        win.webContents.on("render-process-gone", (_, d) => bail("renderer gone " + d.reason));
        await win.loadURL(`http://localhost:${server.address().port}/index.html`);
        try {
            const results = await win.webContents.executeJavaScript("window.runAll(" + JSON.stringify(process.env.E2E_ONLY || "") + ")");
            console.log("RESULTS:" + JSON.stringify(results));
            app.exit(0);
        } catch (e) { bail(String(e)); }
    });
});
