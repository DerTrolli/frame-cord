// Shared bits for the fc-overlay tests: shared memory writer (the documented layout, written
// independently of src/main/frameOverlayCore.ts), mock log helpers.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const W = 1280, H = 800, STRIDE = W * 4, HDR = 4096;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Creates the shared memory file the way Electron does (header + 2 slots). */
export function createShm(path) {
    const fd = fs.openSync(path, "w+", 0o600);
    fs.ftruncateSync(fd, HDR + 2 * STRIDE * H);
    const h = Buffer.alloc(64);
    h.write("FCOV", 0, "latin1");
    h.writeUInt32LE(1, 4);
    h.writeUInt32LE(W, 8);
    h.writeUInt32LE(H, 12);
    h.writeUInt32LE(STRIDE, 16);
    h.writeUInt32LE(2, 20);
    fs.writeSync(fd, h, 0, 64, 0);
    let counter = 0;
    return {
        fd,
        /** Fills slot with one BGRA color (0xAARRGGBB), or only a rectangle of it. */
        fill(slot, color, rect) {
            const [x, y, w, h2] = rect ?? [0, 0, W, H];
            const row = Buffer.alloc(w * 4);
            for (let i = 0; i < w; i++) row.writeUInt32LE(color >>> 0, i * 4);
            for (let r = 0; r < h2; r++) fs.writeSync(fd, row, 0, row.length, HDR + slot * STRIDE * H + (y + r) * STRIDE + x * 4);
        },
        /** Publishes the slot (header) and returns the notification line for the helper. */
        publish(slot, rect = [0, 0, W, H]) {
            counter++;
            const b = Buffer.alloc(32);
            b.writeBigUInt64LE(BigInt(counter), 0);
            b.writeUInt32LE(slot, 8);
            b.writeUInt32LE(0, 12);
            for (let i = 0; i < 4; i++) b.writeUInt32LE(rect[i], 16 + i * 4);
            fs.writeSync(fd, b, 0, 32, 24);
            return JSON.stringify({ t: "frame", n: counter, slot, x: rect[0], y: rect[1], w: rect[2], h: rect[3] }) + "\n";
        },
        close() { fs.closeSync(fd); }
    };
}

export const readLog = p => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
export const texCount = (log, handle) => log.split("\n").filter(l => l.startsWith(`TEX handle=${handle} `)).length;

export async function waitFor(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + what);
        await sleep(20);
    }
}

/** A --bar-dump picture, or null while the helper is still writing it. */
export function readPpm(p) {
    const b = fs.readFileSync(p);
    const m = /^P6\n(\d+) (\d+)\n255\n/.exec(b.toString("latin1", 0, 30));
    const off = m?.[0].length;
    if (!m || b.length < off + m[1] * m[2] * 3) return null;
    return { w: +m[1], h: +m[2], at: (x, y) => [...b.subarray(off + (y * +m[1] + x) * 3, off + (y * +m[1] + x) * 3 + 3)] };
}

/**
 * A listening socket (the Electron side) + a spawned helper, in the directory work/name.
 * The helper gets a home of its own there: it writes its settings and action files, and must never touch the real ones.
 */
export async function startSession(bin, work, name, { env = {}, args = [], noServer = false, shm = true } = {}) {
    const dir = path.join(work, name);
    fs.mkdirSync(dir);
    const s = { dir, sock: path.join(dir, "s.sock"), shmPath: path.join(dir, "shm"), mock: path.join(dir, "mock.log"), events: path.join(dir, "events"),
        log: path.join(dir, "helper.log"), msgs: [], conn: null, out: "" };
    fs.writeFileSync(s.events, "");
    s.shm = shm ? createShm(s.shmPath) : null;
    if (!noServer) {
        s.server = net.createServer(c => {
            s.conn = c;
            let buf = "";
            c.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { s.msgs.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
            c.on("error", () => {});
        });
        await new Promise(r => s.server.listen(s.sock, r));
    }
    s.proc = spawn(bin, ["--socket", s.sock, "--shm", s.shmPath, "--log", s.log, ...args], {
        env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: "", XDG_RUNTIME_DIR: dir, FC_VRSERVER_PORT: "1", OPENVR_MOCK_LOG: s.mock, OPENVR_MOCK_EVENTS: s.events, OPENVR_MOCK_TEXLOG: "1", FC_OVERLAY_DEBUG: "1", ...env }
    });
    s.proc.stdout.on("data", d => (s.out += d));
    s.proc.stderr.on("data", d => (s.out += d));
    s.exited = new Promise(r => s.proc.on("close", (code, sig) => r({ code, sig })));
    s.send = o => s.conn.write(typeof o === "string" ? o : JSON.stringify(o) + "\n");
    s.event = line => fs.appendFileSync(s.events, line + "\n");
    s.msg = async (pred, what, ms = 5000) => waitFor(() => s.msgs.find(pred), ms, what);
    s.mocklog = () => readLog(s.mock);
    s.close = async () => { try { s.conn?.destroy(); } catch {} try { s.proc.kill("SIGKILL"); } catch {} s.server?.close(); s.shm?.close(); };
    return s;
}
