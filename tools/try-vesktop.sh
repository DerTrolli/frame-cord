#!/usr/bin/env bash
# Frame Cord Phase 0b: try Vesktop (Discord) on the Steam Frame.
#
# Downloads a pinned, checksum-verified Vesktop ARM64 build into
# ~/.local/share/frame-cord/, adds a "Vesktop (Frame Cord test)" menu entry,
# and starts it. While it runs, it logs audio streams and PipeWire video
# nodes every 15 s. When you close Vesktop, it writes
# ~/frame-cord-vesktop-report.txt for you to send back.
#
# The report covers the whole session: a snapshot every 15 s while Vesktop
# runs, then the portal/PipeWire journal and Vesktop's log when you close it.
#
# Screen share: under gamescope, Chromium only asks the screen-share portal
# (PipeWire) when XDG_SESSION_TYPE=wayland, so we set that and keep drawing
# on X11 with --ozone-platform=x11. Same approach as Steamcord (BSD-3).
#
# Usage:
#   try-vesktop.sh            install if needed, then start with logging
#   try-vesktop.sh --x11      start with the old X11 capture (for comparison)
#   PW_CAMERA=1 try-vesktop.sh  read the camera through PipeWire (experimental)
#   FC_WAYLAND=wayland-0 try-vesktop.sh  previous screen-share setting (crashed)
#   FC_EYE=left|right|full try-vesktop.sh  which part of the headset view Go Live sends
#   FC_GOLIVE=0 try-vesktop.sh  turn the Go Live bridge (golive.py) off
#   try-vesktop.sh --install  install and add the menu entry only
#   try-vesktop.sh --remove   remove the test install and menu entry

set -u
export LC_ALL=C

VESKTOP_VERSION="1.7.2"
VESKTOP_SHA256="a6927995840369edb940b31a0a1ec1c5e3fff8628692627547a9b6bf0122b8eb"
VESKTOP_URL="https://github.com/Vencord/Vesktop/releases/download/v${VESKTOP_VERSION}/vesktop-${VESKTOP_VERSION}-arm64.tar.gz"

BASE="$HOME/.local/share/frame-cord"
APPDIR="$BASE/vesktop-$VESKTOP_VERSION"
DESKTOP_FILE="$HOME/.local/share/applications/frame-cord-vesktop-test.desktop"
SELF="$(readlink -f "$0")"
HERE="$(dirname "$SELF")"
STEP_TIMEOUT=15
REPORT="$HOME/frame-cord-vesktop-report.txt"
LOG="$BASE/vesktop.log"

# ---- helpers shared with probe.sh (kept in sync by tools/check-sync.sh) ----
have() { command -v "$1" >/dev/null 2>&1; }

# Write a section header.
sec() { printf '\n===== %s =====\n' "$1" >>"$REPORT"; }

# Run a command with a timeout and record it and its output.
run() {
  printf '\n$ %s\n' "$*" >>"$REPORT"
  if ! have "${1%% *}"; then
    printf '(not installed)\n' >>"$REPORT"
    return 0
  fi
  timeout "$STEP_TIMEOUT" "$@" >>"$REPORT" 2>&1
  local rc=$?
  [ "$rc" -ne 0 ] && printf '(exit code %s)\n' "$rc" >>"$REPORT"
  return 0
}

# Summarise PipeWire video nodes (game capture candidates).
video_nodes() {
  if ! have pw-dump; then
    echo "(pw-dump not installed)"
    return
  fi
  if have python3; then
    timeout "$STEP_TIMEOUT" pw-dump 2>/dev/null | python3 -I -c '
import json, sys
try:
    objs = json.load(sys.stdin)
except Exception as e:
    print("(could not parse pw-dump: %s)" % e); sys.exit(0)
found = 0
for o in objs:
    if o.get("type") != "PipeWire:Interface:Node":
        continue
    info = o.get("info") or {}
    p = info.get("props") or {}
    mc = p.get("media.class", "")
    if "Video" not in mc and "gamescope" not in str(p.get("node.name", "")).lower():
        continue
    found += 1
    keep = ["node.name", "node.description", "media.class",
            "application.name", "application.process.binary", "object.serial"]  # media.name left out: can hold media titles
    print("node id=%s state=%s" % (o.get("id"), info.get("state")))
    for k in keep:
        if k in p:
            print("  %s = %s" % (k, p[k]))
    for prm in (info.get("params") or {}).get("EnumFormat", [])[:3]:
        print("  format: %s" % json.dumps(prm, sort_keys=True)[:400])
if not found:
    print("(no video nodes right now)")
'
  else
    timeout "$STEP_TIMEOUT" pw-dump 2>/dev/null | grep -iE '"(node.name|media.class|node.description)"' | grep -iE -B1 -A1 'video|gamescope' || echo "(no video nodes right now)"
  fi
}

game_processes() {
  ps -eo pid,etimes,comm,args --no-headers 2>/dev/null \
    | grep -iE 'gamescope|vrcompositor|vrserver|vrmonitor|steamwebhelper -|/reaper|proton|fex|wayvr|vesktop|kwin|plasmashell|xdg-desktop-portal|pipewire|wireplumber' \
    | grep -v grep \
    | awk '{ out=$1" "$2" "$3; for (i=4; i<=NF && i<=6; i++) out=out" "$i; print out }' \
    | sed -E 's/((token|key|secret|pass[a-z]*|login|steamid)[=: ]+)[^ ]+/\1<hidden>/Ig' \
    | cut -c1-160
}

# Hide the user name, host name and hardware (MAC) addresses in the report.
redact() {
  local u h
  u="$(id -un 2>/dev/null || true)"
  h="$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || true)"
  # factory default names (e.g. "frame") say nothing about you and would garble "frame-cord"
  case "$h" in frame|steamdeck|steamos|localhost) h="" ;; esac
  sed -i -E 's/([0-9A-Fa-f]{2}[:_-]){5}[0-9A-Fa-f]{2}/<mac>/g' "$REPORT"
  # email addresses (not systemd units such as user@1000.service), Discord invites, Bearer values
  sed -i -E 's/@([A-Za-z0-9_-]*\.(service|socket|scope|slice|mount|timer))([^A-Za-z0-9.-]|\.?$)/\x01\1\3/g; s/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/<email>/g; s/\x01/@/g' "$REPORT"
  sed -i -E 's#(discord\.gg(/invite)?|discord(app)?\.com/invite|discord://[^[:space:]"]*invite)/[A-Za-z0-9_-]+#\1/<invite>#gI; s/\b(bearer)([[:space:]]+)[^[:space:]",;]+/\1\2<hidden>/gI' "$REPORT"
  if [ -n "$u" ] && [ "$u" != "root" ]; then
    u="$(printf '%s' "$u" | sed 's/[][\.*^$/]/\\&/g')"
    sed -i -E "s#/home/$u\b#/home/<user>#g; s#\b(user|User|USER)[=: ]+$u\b#\1 <user>#g" "$REPORT"
    # every other whole-word use too (loginctl and ps print the bare name), except the factory default names,
    # which say nothing about you and would garble "steamos-readonly" and the like
    case "$u" in steamos|deck) ;; *) sed -i -E "s#\b$u\b#<user>#g" "$REPORT" ;; esac
  fi
  if [ -n "$h" ]; then
    h="$(printf '%s' "$h" | sed 's/[][\.*^$/]/\\&/g')"
    sed -i -E "s/\b$h\b/<host>/g" "$REPORT"
  fi
  return 0
}
# ---- end of shared helpers ----

say() { printf '\033[1m[frame-cord]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[frame-cord] %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || die "Run this as your normal user, not with sudo."
[ "$(uname -m)" = "aarch64" ] || say "Warning: this is not an ARM64 system; the download is the ARM64 build."

install_vesktop() {
  if [ -x "$APPDIR/vesktop" ]; then
    say "Vesktop $VESKTOP_VERSION is already installed."
  else
    local tmp
    tmp="$(mktemp -d)"
    say "Downloading Vesktop $VESKTOP_VERSION (about 120 MB)..."
    curl -fL --retry 3 --progress-bar "$VESKTOP_URL" -o "$tmp/v.tgz" || { rm -rf "$tmp"; die "Download failed."; }
    echo "$VESKTOP_SHA256  $tmp/v.tgz" | sha256sum -c --quiet - || { rm -rf "$tmp"; die "Checksum mismatch, download discarded."; }
    mkdir -p "$BASE"
    tar -xzf "$tmp/v.tgz" -C "$tmp" || { rm -rf "$tmp"; die "Could not unpack."; }
    rm -rf "$APPDIR"
    mv "$tmp/vesktop-$VESKTOP_VERSION-arm64" "$APPDIR"
    rm -rf "$tmp"
    find "$BASE" -maxdepth 1 -type d -name 'vesktop-[0-9]*' ! -path "$APPDIR" -exec rm -rf {} +
    say "Installed to $APPDIR"
  fi
  # Keep a copy of the scripts next to the install so the menu entry works.
  mkdir -p "$BASE/tools"
  [ "$HERE" = "$BASE/tools" ] || cp -f "$SELF" "$BASE/tools/try-vesktop.sh"
  # Go Live bridge, embedded so one downloaded file is enough (source: tools/golive.py).
  cat >"$BASE/tools/golive.py" <<'GOLIVE_PY'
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
GOLIVE_PY
  chmod +x "$BASE/tools/"*.sh 2>/dev/null
  mkdir -p "$(dirname "$DESKTOP_FILE")"
  cat >"$DESKTOP_FILE" <<DESK
[Desktop Entry]
Type=Application
Name=Vesktop (Frame Cord test)
Comment=Discord test build for Steam Frame
Exec=$BASE/tools/try-vesktop.sh
Icon=discord
Terminal=false
Categories=Network;InstantMessaging;
DESK
  say "Added menu entry: Vesktop (Frame Cord test)"
}

remove_vesktop() {
  rm -rf "$BASE"/vesktop-[0-9]* "$DESKTOP_FILE" "$LOG"
  [ -f "$AUTOSTART_BACKUP" ] && mv -f "$AUTOSTART_BACKUP" "$AUTOSTART" && say "Restored Vesktop's own autostart entry."
  say "Removed the test install and menu entry. Your Vesktop login data is in ~/.config/vesktop (delete it to log out)."
}

# Vesktop allows only one instance; a running copy would swallow our launch.
stop_running_vesktop() {
  pgrep -u "$(id -u)" -x vesktop >/dev/null || return 0
  say "Vesktop is already running. Closing it so the test version can start..."
  echo "Closed an already running Vesktop before the test." >>"$REPORT"
  pkill -TERM -u "$(id -u)" -x vesktop
  for _ in $(seq 1 20); do
    pgrep -u "$(id -u)" -x vesktop >/dev/null || return 0
    sleep 0.5
  done
  die "Vesktop did not close. Quit it from its tray icon or menu, then run this again."
}

# Vesktop's own "Start with system" entry launches it without our settings.
AUTOSTART="$HOME/.config/autostart/vesktop.desktop"
AUTOSTART_BACKUP="$AUTOSTART.frame-cord-disabled"
check_autostart() {
  [ -f "$AUTOSTART" ] || return 0
  { echo "Autostart entry found:"; grep -E '^(Exec|Hidden|X-GNOME-Autostart-enabled)=' "$AUTOSTART"; } >>"$REPORT"
  mv -f "$AUTOSTART" "$AUTOSTART_BACKUP"
  say "Turned off Vesktop's own autostart (backup: $AUTOSTART_BACKUP). --remove puts it back."
}

sandbox_flags() {
  # Chromium's sandbox needs unprivileged user namespaces when chrome-sandbox is not setuid.
  if unshare -Ur true 2>/dev/null; then
    echo ""
  else
    echo "--no-sandbox"
  fi
}

monitor() {
  local parent="$1" flag="$2"
  while [ -e "$flag" ] && kill -0 "$parent" 2>/dev/null; do
    {
      printf '\n--- %s ---\n' "$(date -u '+%H:%M:%S')"
      echo "[games and VR]"; game_processes
      echo "[audio playing]"; pactl list short sink-inputs 2>/dev/null
      echo "[audio recording]"; pactl list short source-outputs 2>/dev/null
      echo "[default devices]"; pactl get-default-sink 2>/dev/null; pactl get-default-source 2>/dev/null
      echo "[video nodes]"; video_nodes
    } >>"$REPORT" 2>&1
    # No redact here: sed -i swaps the file and writes still open elsewhere
    # would be lost. The report is redacted once, when the test ends.
    sleep 15
  done
}

run_vesktop() {
  install_vesktop
  # Keep the previous report instead of overwriting it.
  [ -s "$REPORT" ] && mv -f "$REPORT" "${REPORT%.txt}-previous.txt"
  : >"$REPORT"
  {
    printf 'Frame Cord Vesktop test, Vesktop %s\nStarted (UTC): %s\n' "$VESKTOP_VERSION" "$(date -u '+%Y-%m-%d %H:%M:%S')"
    printf 'Session: %s / %s, DISPLAY=%s, WAYLAND_DISPLAY=%s\n' "${XDG_SESSION_TYPE:-?}" "${XDG_CURRENT_DESKTOP:-?}" "${DISPLAY:-}" "${WAYLAND_DISPLAY:-}"
    printf 'Sandbox flag: %s\n' "$(sandbox_flags)"
  } >>"$REPORT"

  stop_running_vesktop
  check_autostart

  RUN_FLAG="$(mktemp)"
  monitor "$$" "$RUN_FLAG" &
  MON_PID=$!
  trap 'rm -f "$RUN_FLAG"; kill "$MON_PID" 2>/dev/null; redact' EXIT

  local mode="${CAPTURE_MODE:-portal}" started
  started="$(date '+%Y-%m-%d %H:%M:%S')"
  local -a flags=()
  [ "${PW_CAMERA:-0}" = "1" ] && flags+=(--enable-features=WebRtcPipeWireCamera)
  local -a envs=(ELECTRON_ENABLE_LOGGING=1)
  [ -n "$(sandbox_flags)" ] && flags+=("$(sandbox_flags)")
  if [ "$mode" = "portal" ] && [ "${XDG_CURRENT_DESKTOP:-}" = "gamescope" ]; then
    # Chromium imports the shared frames through EGL on a Wayland display. With
    # no real display it crashes (EGL_NOT_INITIALIZED, then SIGSEGV), so point it
    # at gamescope's own Wayland socket. FC_WAYLAND overrides this for testing.
    local wl="${FC_WAYLAND:-}"
    if [ -z "$wl" ]; then
      if [ -S "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/${GAMESCOPE_WAYLAND_DISPLAY:-gamescope-0}" ]; then
        wl="${GAMESCOPE_WAYLAND_DISPLAY:-gamescope-0}"
      else
        wl="wayland-0"
      fi
    fi
    envs+=(XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY="$wl")
    flags+=(--ozone-platform=x11)
  fi
  {
    printf 'Capture mode: %s\nEnv: %s\nFlags: %s\n' "$mode" "${envs[*]}" "${flags[*]}"
    printf '\n===== Virtual camera (SteamVR headset view) =====\n'
    python3 -I - <<'PYV4L2' 2>&1
#!/usr/bin/env python3
"""Print name, current format and supported formats of V4L2 devices.

Read-only: opens each device, asks for its format with VIDIOC_G_FMT and
VIDIOC_ENUM_FMT, and closes it. Usage: v4l2-info.py [/dev/videoN ...]
"""
import fcntl
import glob
import os
import struct
import sys

def _iowr(nr, size):
    return (3 << 30) | (size << 16) | (ord("V") << 8) | nr

VIDIOC_ENUM_FMT = _iowr(2, 64)
VIDIOC_G_FMT = _iowr(4, 208)
CAPTURE, OUTPUT = 1, 2

def fourcc(v):
    return struct.pack("<I", v).decode("ascii", "replace")

def name_of(dev):
    try:
        with open("/sys/class/video4linux/%s/name" % os.path.basename(dev)) as f:
            return f.read().strip()
    except OSError:
        return "?"

def info(dev):
    print("%s  (%s)" % (dev, name_of(dev)))
    try:
        fd = os.open(dev, os.O_RDONLY | os.O_NONBLOCK)
    except OSError as e:
        print("  cannot open: %s" % e)
        return
    try:
        for buftype, label in ((CAPTURE, "capture"), (OUTPUT, "output")):
            buf = bytearray(struct.pack("<I", buftype) + bytes(204))
            try:
                fcntl.ioctl(fd, VIDIOC_G_FMT, buf)
            except OSError:
                continue
            w, h, pf, field, bpl, size, cs = struct.unpack_from("<7I", buf, 8)
            print("  %s format: %dx%d %s, bytes/line %d, colorspace %d" % (label, w, h, fourcc(pf), bpl, cs))
            fmts = []
            for i in range(32):
                eb = bytearray(struct.pack("<II", i, buftype) + bytes(56))
                try:
                    fcntl.ioctl(fd, VIDIOC_ENUM_FMT, eb)
                except OSError:
                    break
                desc = eb[12:44].split(b"\0")[0].decode("ascii", "replace")
                fmts.append("%s (%s)" % (fourcc(struct.unpack_from("<I", eb, 44)[0]), desc))
            if fmts:
                print("  %s formats: %s" % (label, ", ".join(fmts)))
    finally:
        os.close(fd)

devs = sys.argv[1:] or sorted(d for d in glob.glob("/dev/video*") if "SteamVR" in name_of(d) or "loopback" in name_of(d).lower() or d.endswith("99"))
for d in devs:
    info(d)
if not devs:
    print("(no SteamVR or loopback video devices found)")
PYV4L2
    printf '\n===== Portal setup =====\n'
    ls /usr/share/xdg-desktop-portal/portals/ 2>&1
    for f in /usr/share/xdg-desktop-portal/*.conf /etc/xdg-desktop-portal/*.conf "$HOME"/.config/xdg-desktop-portal/*.conf; do
      [ -f "$f" ] && { echo "--- $f"; cat "$f"; }
    done
    systemctl --user --no-pager --plain list-units 'xdg-desktop-portal*' 2>&1 | head -12
  } >>"$REPORT" 2>&1

  # Go Live bridge: headset view + game audio (tools/golive.py).
  local golive_pid="" port eye="${FC_EYE:-full}"
  if [ "${FC_GOLIVE:-1}" = "1" ] && [ -f "$BASE/tools/golive.py" ] && have python3; then
    port="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
    flags+=(--remote-debugging-port="$port" --remote-debugging-address=127.0.0.1)
    python3 -I "$BASE/tools/golive.py" --port "$port" --eye "$eye" >"$BASE/golive.log" 2>&1 &
    golive_pid=$!
    printf 'Go Live bridge: on (eye: %s)\n' "$eye" >>"$REPORT"
  else
    printf 'Go Live bridge: off\n' >>"$REPORT"
  fi

  say "Starting Vesktop ($mode capture). Close it when you are done testing."
  env "${envs[@]}" "$APPDIR/vesktop" "${flags[@]}" >"$LOG" 2>&1
  local rc=$?
  if [ -n "$golive_pid" ]; then
    kill "$golive_pid" 2>/dev/null
    wait "$golive_pid" 2>/dev/null
    { printf '\n===== Go Live bridge log =====\n'; cat "$BASE/golive.log"; } >>"$REPORT" 2>&1
  fi
  {
    printf '\n===== Portal and PipeWire journal during the test =====\n'
    journalctl --user --no-pager -o short-monotonic --since "$started" \
      -u 'xdg-desktop-portal*' -u pipewire -u wireplumber -u steamvr-v4l2cam 2>&1 | tail -200
  } >>"$REPORT" 2>&1

  rm -f "$RUN_FLAG"
  kill "$MON_PID" 2>/dev/null
  wait "$MON_PID" 2>/dev/null
  {
    printf '\n===== Vesktop exited with code %s at %s =====\n' "$rc" "$(date -u '+%H:%M:%S')"
    # The Discord page's console lines can name channels, people and media: only the lines
    # vlog_public lets through go into the report.
    printf '\n===== Vesktop log (errors and warnings, last 300 lines, Discord page console left out) =====\n'
    vlog_public | grep -aiE 'error|warn|fail|fatal|crash|signal|pipewire|portal|screen|capture|venmic|audio|gpu|vaapi|v4l2|camera|video|sandbox|FrameCord' | tail -300
    printf '\n===== Vesktop log, last 60 lines (Discord page console left out) =====\n'
    vlog_public | tail -60
  } >>"$REPORT"
  redact
  say "Report written to: $REPORT"
}

# The Vesktop log without the Discord page's console output (see the report step). An allow
# list, the same as app_log_public in install.sh: our [FrameCord] console lines (first line
# only), "[main ...]" lines and Chromium's own "[pid:date:LEVEL:" lines. Page messages go on
# over lines without any prefix, so everything else is dropped.
vlog_public() {
  { tr -d '\000' <"$LOG" | LC_ALL=C awk '
    # The end of a console message names its source: a web address is the page, whatever the text says.
    function ends() { return $0 ~ /", source: .*\([0-9]+\)$/ }
    function emit() { if (ours != "" && $0 !~ /", source: https?:/) print ours; ours = "" }
    # inside a message that has not ended yet: nothing of it may pass
    inmsg { if (ends()) { inmsg = 0; emit() } next }
    /^\[[0-9]+:([0-9]+:)?[0-9]+\/[0-9.]+:[A-Z]+[0-9]*:CONSOLE[:(]/ {
      ours = $0 ~ /^[^]]*\] "\[FrameCord\]/ ? $0 : ""
      if (ends()) emit(); else inmsg = 1
      next
    }
    /^\[[0-9]+:([0-9]+:)?[0-9]+\/[0-9.]+:[A-Z]+[0-9]*:/ || /^\[main [0-9][0-9TZ:.-]* (log|info|warn|error)\] / { print }'
  } 2>/dev/null || true
}

case "${1:-}" in
  --install) install_vesktop ;;
  --remove) remove_vesktop ;;
  -h|--help) sed -n '2,22p' "$SELF" | sed 's/^# \{0,1\}//' ;;
  --x11) CAPTURE_MODE=x11 run_vesktop ;;
  "") run_vesktop ;;
  *) die "Unknown option: $1 (try --help)" ;;
esac
