#!/usr/bin/env python3
"""Which buttons can Frame Cord still read while a VR game runs, and does SteamVR's laser work on our panel there?

Answers questions 1 and 2 of docs/OVERLAY-WINDOW.md ("What the first headset test must answer"). Run it on the headset
while a game runs and press the buttons it names. It compares three ways to read the same press:

  web socket   what SteamVR's own binding page uses (127.0.0.1, undocumented); works whatever program has the input
  actions      SteamVR actions at normal priority, so the game keeps its buttons
  legacy       GetControllerState, in a second process without actions

  tools/game-probe.py [--panel] [--seconds 90] [--bin DIR] [--out FILE]

--panel also shows a test panel 1.2 m ahead with SteamVR's laser, which takes the controllers from the game while it is on.
Needs only the standard library and fc-game-probe (built by app/vr-probe/build.sh). It never starts SteamVR, installs
nothing, changes no setting and stops by itself after --seconds (at most 240). The log contains no serial numbers.
The web socket protocol was worked out by Frametop (input/vrws.py, MIT, Copyright (c) 2026 DeeJanuz).
Exit codes: 0 done, 2 bad option or missing probe, 3 SteamVR does not run, 4 a probe failed.
"""
import argparse
import base64
import json
import os
import re
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.request

HOST = "127.0.0.1"
PORT = int(os.environ.get("FC_VRSERVER_PORT", "27062"))  # only the test changes it
ORIGIN = f"http://{HOST}:{PORT}"
REFERER = f"{ORIGIN}/dashboard/controllerbinding.html"
# The same table as MAPS in app/vr-probe/src/game-probe.cpp
INPUTS = {
    "frame_controller": {"dpad_down": "show", "grip": "grab", "trigger": "trigger"},
    "fht_hand": {"ring_pinch": "show", "grip": "grab", "index_pinch": "trigger"},
    "oculus_touch": {"x": "show", "grip": "grab", "trigger": "trigger"},
    "knuckles": {"a": "show", "grip": "grab", "trigger": "trigger"},
}
NAMES = {"show": "D-pad down (hand tracking: ring pinch)", "grab": "grip (fist)", "trigger": "trigger (index pinch)"}
SAME_PRESS = 0.3  # seconds two routes may differ for the same press


class WebSocket:
    """A small RFC 6455 client: text messages, ping, close."""

    def __init__(self):
        self.sock = socket.create_connection((HOST, PORT), timeout=3)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET / HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nOrigin: {ORIGIN}\r\n"
                           f"Referer: {REFERER}\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise OSError("connection closed in the handshake")
            head += chunk
        head, rest = head.split(b"\r\n\r\n", 1)
        if b" 101" not in head.split(b"\r\n", 1)[0]:
            raise OSError("web socket refused: " + head.split(b"\r\n", 1)[0].decode(errors="replace"))
        self.buf, self.part = bytearray(rest), b""

    def frame(self, opcode, data):
        n, mask = len(data), os.urandom(4)
        size = bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n)
        self.sock.sendall(bytes([0x80 | opcode]) + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def send(self, text):
        self.frame(1, text.encode())

    def messages(self, timeout):
        if not select.select([self.sock], [], [], timeout)[0]:
            return []
        chunk = self.sock.recv(65536)
        if not chunk:
            raise OSError("connection closed")
        self.buf += chunk
        out, b = [], self.buf
        while len(b) >= 2:
            n, at = b[1] & 127, 2
            if n == 126:
                n, at = struct.unpack(">H", b[2:4])[0] if len(b) >= 4 else 1 << 40, 4
            elif n == 127:
                n, at = struct.unpack(">Q", b[2:10])[0] if len(b) >= 10 else 1 << 40, 10
            if len(b) < at + n:
                break
            op, final, data = b[0] & 15, b[0] & 128, bytes(b[at:at + n])
            del b[:at + n]
            if op == 8:
                raise OSError("connection closed")
            if op == 9:
                self.frame(10, data)
            elif op in (0, 1):
                self.part += data
                if final:
                    out.append(self.part.decode(errors="replace"))
                    self.part = b""
        return out


class Recorder:
    """Collects events of all routes: (time, route, side, button, down) and the moments (CTX, LASER)."""

    def __init__(self, path):
        self.lock, self.file = threading.Lock(), open(path, "w", encoding="utf-8")
        self.events, self.moments, self.lines, self.routes = [], [], [], {}

    def line(self, t, source, text, show=True):
        with self.lock:
            self.file.write(f"{t:.3f} {source:7} {text}\n")
            self.file.flush()
            self.lines.append((t, source, text))
            if show:
                print(f"  {source:7} {text}", flush=True)

    def button(self, t, route, side, name, down):
        with self.lock:
            self.events.append((t, route, side, name, down))


def running(name):
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/comm", encoding="utf-8") as f:
                if f.read().strip() == name[:15]:
                    return int(pid)
        except OSError:
            pass
    return 0


def devices():
    req = urllib.request.Request(f"{ORIGIN}/input/getstate.json", headers={"Referer": REFERER})
    with urllib.request.urlopen(req, timeout=3) as r:
        found = json.load(r).get("devices", [])
    return {d["root_path"]: (d["side"], d.get("controller_type", "")) for d in found
            if d.get("root_path") and d.get("side") in ("left", "right") and d.get("controller_type") in INPUTS}


def listen(rec, stop):
    """The web socket. A device that says nothing for a second is asked for again: a request can go unanswered."""
    known, heard, looked, last = {}, {}, 0.0, {}
    try:
        ws = WebSocket()
        box = f"framecord_probe_{os.getpid()}"
        ws.send(f"mailbox_open {box}")
        rec.routes["web"] = "connected"
        while not stop.is_set():
            now = time.monotonic()
            if now - looked >= 1:
                looked = now
                for path, (side, kind) in devices().items():
                    if known.get(path) != (side, kind):
                        known[path] = (side, kind)
                        rec.line(now, "web", f"{side} hand: type {kind}")
                    if now - heard.get(path, 0) >= 1:
                        ws.send("mailbox_send input_server " + json.dumps(
                            {"type": "request_input_state_updates", "device_path": path, "returnAddress": box}))
            for text in ws.messages(0.2):
                try:
                    m = json.loads(text)
                except ValueError:
                    continue
                path = m.get("device") if isinstance(m, dict) else None
                if path not in known:
                    continue
                t = time.monotonic()
                heard[path] = t
                side, kind = known[path]
                for comp, value in (m.get("components") or {}).items():
                    hit = re.fullmatch(r"/input/(\w+)/click", comp)
                    name = INPUTS[kind].get(hit.group(1)) if hit else None
                    if name and last.get((side, name), False) != bool(value):
                        last[side, name] = bool(value)
                        rec.button(t, "web", side, name, bool(value))
                        rec.line(t, "web", f"BTN {side} {name} {'down' if value else 'up'}")
        ws.sock.close()
        if not heard:
            rec.routes["web"] = "connected, but no controller sent anything"
    except (OSError, ValueError) as e:
        rec.routes["web"] = f"failed: {e}"
        rec.line(time.monotonic(), "web", f"failed: {e}")


def follow(rec, route, proc):
    for raw in proc.stdout:
        m = re.match(r"(\d+\.\d+) (.*)", raw.rstrip())
        if not m:
            continue
        t, text = float(m.group(1)), m.group(2)
        rec.line(t, route, text)
        w = text.split()
        if w[0] == "BTN":
            rec.button(t, route, w[1], w[2], w[3] == "down")
        elif w[0] == "CTX" and route == "action":
            rec.moments.append((t, "ctx", dict(x.split("=") for x in w[1:])))
        elif w[0] == "LASER":
            rec.moments.append((t, "laser", w[1] == "on"))


def moment(rec, t):
    """What was going on at time t, as one of the table's groups."""
    ctx, laser = {}, False
    for at, kind, value in rec.moments:
        if at > t:
            break
        if kind == "ctx":
            ctx = value
        else:
            laser = value
    if ctx.get("dashboard") == "1":
        return "SteamVR menu open"
    if ctx.get("scene", "0") == "0":
        return "no game"
    return "in the game, laser on" if laser else "in the game"


def presses(rec):
    """Groups the presses of all routes: {(moment, side, button): [set of routes, one per press]}"""
    out = {}
    for t, route, side, name, down in sorted(rec.events):
        if not down:
            continue
        group = out.setdefault((side, name), [])
        for p in group:
            if t - p[0] <= SAME_PRESS and route not in p[1]:
                p[1].add(route)
                break
        else:
            group.append((t, {route}))
    table = {}
    for (side, name), group in out.items():
        for t, routes in group:
            table.setdefault((moment(rec, t), side, name), []).append(routes)
    return table


def report(rec, panel):
    text = ["", "Presses seen by each route:", f"  {'when':22} {'button':44} {'web':>4} {'action':>7} {'legacy':>7}"]
    table = presses(rec)
    for (when, side, name), group in sorted(table.items()):
        n = [sum(r in p for p in group) for r in ("web", "action", "legacy")]
        text.append(f"  {when:22} {side + ' ' + NAMES[name]:44} {n[0]:4} {n[1]:7} {n[2]:7}")
    if not table:
        text.append("  none: was a controller awake, and was a button pressed?")
    text.append(f"Web socket: {rec.routes.get('web', 'no answer')}")
    aim = [x for _, s, x in rec.lines if s == "action" and x.startswith("AIM works")]
    if panel:
        text.append("Aim: " + (aim[0] if aim else "never hit the panel"))
        text += ["Laser: " + x for _, s, x in rec.lines if s == "action" and x.startswith("SUMMARY panel")]
    return "\n".join(text)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--panel", action="store_true", help="also show the test panel with SteamVR's laser")
    ap.add_argument("--seconds", type=int, default=90, help="stop after this time (3 to 240, default 90)")
    ap.add_argument("--bin", default=os.path.dirname(os.path.abspath(__file__)), help="folder with fc-game-probe (default: next to this script)")
    ap.add_argument("--out", default=None, help="log file (default: ./game-probe-<time>.log)")
    a = ap.parse_args()
    probe = os.path.join(a.bin, "fc-game-probe")
    if not 3 <= a.seconds <= 240 or not os.access(probe, os.X_OK):
        print(f"--seconds must be 3 to 240, and {probe} must exist", file=sys.stderr)
        return 2
    if not running("vrserver"):
        print("SteamVR does not run; this script never starts it.", file=sys.stderr)
        return 3
    if running("fc-game-probe"):
        print("fc-game-probe already runs.", file=sys.stderr)
        return 2
    out = a.out or time.strftime("game-probe-%H%M%S.log")
    rec, stop = Recorder(out), threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(s, lambda *_: stop.set())
    print(f"Running for {a.seconds} s. In the game, press each of these 5 times, slowly, first left, then right:")
    for n in NAMES.values():
        print(f"  - {n}")
    if a.panel:
        print("  - then point at the panel for a second, press the trigger on it, and scroll with the stick")
    procs = {}
    try:
        for route in ("action", "legacy"):
            args = [probe, "--read", route, "--seconds", str(a.seconds)] + (["--panel"] if a.panel and route == "action" else [])
            procs[route] = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        threads = [threading.Thread(target=follow, args=(rec, r, p)) for r, p in procs.items()]
        threads.append(threading.Thread(target=listen, args=(rec, stop)))
        for t in threads:
            t.start()
        while not stop.is_set() and any(p.poll() is None for p in procs.values()):
            time.sleep(0.1)
    finally:
        stop.set()
        for p in procs.values():
            if p.poll() is None:
                p.terminate()  # it takes the panel down and disconnects by itself
    for p in procs.values():
        try:
            p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            print("a probe did not stop in 10 s; it was left alone", file=sys.stderr)
            return 4
    for t in threads:
        t.join(timeout=5)
    summary = report(rec, a.panel)
    print(summary)
    rec.file.write(summary + "\n")
    print(f"\nLog: {out}")
    return 4 if any(p.returncode for p in procs.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
