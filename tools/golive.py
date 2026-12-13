#!/usr/bin/env python3
"""Frame Cord Go Live bridge.

Makes Discord's "Share screen" (Go Live) send the SteamVR headset view and
the game's sound, instead of the flat desktop that the Steam Frame's screen
share portal provides.

1. Audio: creates a virtual "Frame Cord game audio" device and links every
   game's sound into it (Steam UI, SteamVR, Discord itself and desktop sounds
   are left out, so friends never hear themselves echoed back). The game's
   sound still plays in your headset as before.
2. Video: connects to Vesktop over the Chrome DevTools Protocol (localhost
   only) and replaces getDisplayMedia with a stream built from the SteamVR
   virtual camera (optionally cropped to one eye) plus that audio device.
   Vesktop's files are not modified.

Only the Python standard library is used. Everything it creates is removed
when it stops (Ctrl+C, SIGTERM or Vesktop closing).

Usage: golive.py --port PORT [--eye full|left|right]
"""
import argparse
import base64
import json
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time
import urllib.request

SINK = "framecord_game"
SOURCE = "framecord_game_source"
LABEL = "Frame Cord game audio"

# Streams that are never "the game".
EXCLUDE_BINARIES = {
    "vesktop", "electron", "steamwebhelper", "steam", "vrcompositor", "vrserver",
    "vrmonitor", "plasmashell", "kwin_x11", "kwin_wayland", "pipewire", "wireplumber",
    "xdg-desktop-portal", "speech-dispatcher", "pw-cat", "pw-play", "paplay",
}
EXCLUDE_APP_NAMES = {
    "vesktop", "steamvr audio", "steam", "steam voice settings", "chromium",
    "chromium input", "libcanberra", "plasmashell", "kwin",
}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def run(cmd, check=False):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    if check and r.returncode != 0:
        raise RuntimeError("%s failed: %s" % (" ".join(cmd), r.stderr.strip()))
    return r


# ---------------------------------------------------------------- audio ----

class GameAudio:
    def __init__(self):
        self.modules = []
        self.linked = set()

    def setup(self):
        sinks = run(["pactl", "list", "short", "sinks"]).stdout
        if SINK not in sinks:
            r = run(["pactl", "load-module", "module-null-sink", "sink_name=" + SINK,
                     "sink_properties=device.description=\"%s (sink)\"" % LABEL], check=True)
            self.modules.append(r.stdout.strip())
        sources = run(["pactl", "list", "short", "sources"]).stdout
        if SOURCE not in sources:
            r = run(["pactl", "load-module", "module-remap-source", "master=%s.monitor" % SINK,
                     "source_name=" + SOURCE,
                     "source_properties=device.description=\"%s\"" % LABEL], check=True)
            self.modules.append(r.stdout.strip())
        log("audio: virtual device ready (modules %s)" % (", ".join(self.modules) or "already present"))

    def cleanup(self):
        for m in reversed(self.modules):
            run(["pactl", "unload-module", m])
        if self.modules:
            log("audio: virtual device removed")
        self.modules = []

    @staticmethod
    def _dump():
        out = run(["pw-dump"]).stdout
        try:
            return json.loads(out)
        except ValueError:
            return []

    def sync_links(self):
        objs = self._dump()
        nodes, ports, links = {}, [], set()
        for o in objs:
            t = o.get("type", "")
            info = o.get("info") or {}
            props = info.get("props") or {}
            if t == "PipeWire:Interface:Node":
                nodes[o["id"]] = props
            elif t == "PipeWire:Interface:Port":
                ports.append((o["id"], props))
            elif t == "PipeWire:Interface:Link":
                links.add((info.get("output-port-id"), info.get("input-port-id")))

        sink_id = next((i for i, p in nodes.items() if p.get("node.name") == SINK), None)
        if sink_id is None:
            return
        sink_in = {p.get("audio.channel"): pid for pid, p in ports
                   if p.get("node.id") == sink_id and p.get("port.direction") == "in"}

        for nid, p in nodes.items():
            if p.get("media.class") != "Stream/Output/Audio":
                continue
            binary = str(p.get("application.process.binary", "")).lower()
            app = str(p.get("application.name", "")).lower()
            if binary in EXCLUDE_BINARIES or app in EXCLUDE_APP_NAMES or "framecord" in str(p.get("node.name", "")):
                continue
            outs = [(pid, pp.get("audio.channel")) for pid, pp in ports
                    if pp.get("node.id") == nid and pp.get("port.direction") == "out"]
            for pid, ch in outs:
                targets = [sink_in.get(ch)] if ch in sink_in else list(sink_in.values()) if len(outs) == 1 else []
                for tid in targets:
                    if tid is None or (pid, tid) in links or (pid, tid) in self.linked:
                        continue
                    r = run(["pw-link", str(pid), str(tid)])
                    if r.returncode == 0 or "File exists" in r.stderr:
                        self.linked.add((pid, tid))
                        log("audio: linked %s (%s) channel %s" % (p.get("application.name"), binary or "?", ch))
                    else:
                        log("audio: link failed for %s: %s" % (p.get("application.name"), r.stderr.strip()))


# ------------------------------------------------------- devtools client ----

class WebSocket:
    """Minimal RFC 6455 client: text frames only, enough for DevTools."""

    def __init__(self, url):
        assert url.startswith("ws://")
        hostport, path = url[5:].split("/", 1)
        host, port = hostport.split(":")
        self.sock = socket.create_connection((host, int(port)), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(("GET /%s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\n"
                           "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
                           "Sec-WebSocket-Version: 13\r\n\r\n" % (path, hostport, key)).encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("websocket handshake closed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError("websocket handshake refused: %r" % head[:200])
        self.buf = head.split(b"\r\n\r\n", 1)[1]

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("websocket closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, text):
        data = text.encode()
        head = bytearray([0x81])
        n = len(data)
        if n < 126:
            head.append(0x80 | n)
        elif n < 65536:
            head.append(0x80 | 126)
            head += struct.pack(">H", n)
        else:
            head.append(0x80 | 127)
            head += struct.pack(">Q", n)
        mask = os.urandom(4)
        self.sock.sendall(bytes(head) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        message = b""
        while True:
            b1, b2 = self._read(2)
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            payload = self._read(n)
            opcode = b1 & 0x0F
            if opcode == 0x8:
                raise ConnectionError("websocket closed by peer")
            if opcode in (0x9, 0xA):
                continue
            message += payload
            if b1 & 0x80:
                return message.decode("utf-8", "replace")


class DevTools:
    def __init__(self, ws_url):
        self.ws = WebSocket(ws_url)
        self.next_id = 0

    def call(self, method, **params):
        self.next_id += 1
        my_id = self.next_id
        self.ws.send(json.dumps({"id": my_id, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == my_id:
                if "error" in msg:
                    raise RuntimeError("%s: %s" % (method, msg["error"]))
                return msg.get("result", {})


def find_discord_page(port, match="discord.com", timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/json/list" % port, timeout=3) as r:
                targets = json.load(r)
            for t in targets:
                if t.get("type") == "page" and match in t.get("url", ""):
                    return t["webSocketDebuggerUrl"]
        except OSError:
            pass
        time.sleep(1)
    return None


INJECT = r"""
(() => {
  const CFG = __CFG__;
  const md = navigator.mediaDevices;
  if (!md) return 'no mediaDevices';
  if (!window.__frameCordOriginalGDM) {
    window.__frameCordOriginalGDM = MediaDevices.prototype.getDisplayMedia;
  }
  const original = window.__frameCordOriginalGDM;

  async function find(kind, re) {
    const list = await md.enumerateDevices();
    return list.find(d => d.kind === kind && re.test(d.label));
  }

  function cropToEye(track, eye) {
    if (typeof MediaStreamTrackProcessor !== 'function') return track;
    const processor = new MediaStreamTrackProcessor({ track });
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    processor.readable.pipeThrough(new TransformStream({
      transform(frame, ctl) {
        try {
          const w = Math.floor(frame.displayWidth / 4) * 2;
          const h = Math.floor(frame.displayHeight / 2) * 2;
          ctl.enqueue(new VideoFrame(frame, { visibleRect: { x: eye === 'right' ? w : 0, y: 0, width: w, height: h } }));
        } finally { frame.close(); }
      }
    })).pipeTo(generator.writable).catch(e => console.warn('[FrameCord] crop stopped', e));
    generator.addEventListener?.('ended', () => track.stop());
    return generator;
  }

  async function headsetView(constraints) {
    const cam = await find('videoinput', new RegExp(CFG.camera, 'i'));
    if (!cam) throw new Error('SteamVR headset view camera not found');
    const video = await md.getUserMedia({ video: { deviceId: { exact: cam.deviceId }, frameRate: { ideal: 30 } } });
    let track = video.getVideoTracks()[0];
    if (CFG.eye === 'left' || CFG.eye === 'right') track = cropToEye(track, CFG.eye);
    try { track.contentHint = 'motion'; } catch (e) {}
    const tracks = [track];
    const audioDev = await find('audioinput', /frame cord game audio/i);
    if (audioDev) {
      const audio = await md.getUserMedia({ audio: {
        deviceId: { exact: audioDev.deviceId }, echoCancellation: false,
        noiseSuppression: false, autoGainControl: false, channelCount: 2 } });
      tracks.push(...audio.getAudioTracks());
    } else {
      console.warn('[FrameCord] game audio device not found, streaming without sound');
    }
    console.log('[FrameCord] Go Live: headset view (' + CFG.eye + '), audio: ' + !!audioDev);
    return new MediaStream(tracks);
  }

  const replacement = async function (constraints) {
    try { return await headsetView(constraints); }
    catch (e) {
      console.warn('[FrameCord] headset view unavailable, using normal screen share:', e);
      return original.call(md, constraints);
    }
  };
  const install = () => {
    try { MediaDevices.prototype.getDisplayMedia = replacement; } catch (e) {}
    try { Object.defineProperty(md, 'getDisplayMedia', { value: replacement, configurable: true, writable: true }); } catch (e) {}
  };
  install();
  [2000, 8000, 20000].forEach(t => setTimeout(install, t));
  return 'installed (' + CFG.eye + ')';
})()
"""


_SESSIONS = []


def inject(port, eye, camera="steamvr", match="discord.com"):
    ws_url = find_discord_page(port, match)
    if not ws_url:
        log("video: Discord page not found on DevTools port %d" % port)
        return False
    source = INJECT.replace("__CFG__", json.dumps({"eye": eye, "camera": camera}))
    dt = DevTools(ws_url)
    # The new-document script only lives as long as this connection, so keep it.
    _SESSIONS.append(dt)
    dt.call("Page.addScriptToEvaluateOnNewDocument", source=source)
    res = dt.call("Runtime.evaluate", expression=source, returnByValue=True)
    log("video: Go Live override %s" % res.get("result", {}).get("value"))
    return True


# ------------------------------------------------------------------ main ----

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", type=int, required=True, help="Vesktop DevTools port")
    ap.add_argument("--eye", choices=("full", "left", "right"), default=os.environ.get("FC_EYE", "full"))
    ap.add_argument("--audio-only", action="store_true", help="only route game audio")
    ap.add_argument("--camera-match", default="steamvr", help="regex for the camera label (testing)")
    ap.add_argument("--page-match", default="discord.com", help="substring of the page URL (testing)")
    args = ap.parse_args()

    for tool in ("pactl", "pw-dump", "pw-link"):
        if not shutil.which(tool):
            log("missing tool: %s" % tool)

    audio = GameAudio()
    stop = {"now": False}

    def on_signal(*_):
        stop["now"] = True
    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    try:
        audio.setup()
    except Exception as e:  # keep going: video can still work
        log("audio: setup failed: %s" % e)

    injected = args.audio_only
    next_inject = 0.0
    try:
        while not stop["now"]:
            try:
                audio.sync_links()
            except Exception as e:
                log("audio: %s" % e)
            if not injected and time.time() >= next_inject:
                try:
                    injected = inject(args.port, args.eye, args.camera_match, args.page_match)
                except Exception as e:
                    log("video: %s" % e)
                next_inject = time.time() + 10
            time.sleep(2)
    finally:
        audio.cleanup()
        log("stopped")


if __name__ == "__main__":
    sys.exit(main())
