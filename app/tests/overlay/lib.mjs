// Shared bits for the fc-overlay tests: shared memory writer (the documented layout, written
// independently of src/main/frameOverlayCore.ts), mock log helpers.
import fs from "node:fs";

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
