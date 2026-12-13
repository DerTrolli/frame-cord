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
  sed -i -E 's/([0-9A-Fa-f]{2}[:_-]){5}[0-9A-Fa-f]{2}/<mac>/g' "$REPORT"
  if [ -n "$u" ] && [ "$u" != "root" ]; then
    u="$(printf '%s' "$u" | sed 's/[][\.*^$/]/\\&/g')"
    sed -i -E "s#/home/$u\b#/home/<user>#g; s#\b(user|User|USER)[=: ]+$u\b#\1 <user>#g" "$REPORT"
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

  say "Starting Vesktop ($mode capture). Close it when you are done testing."
  env "${envs[@]}" "$APPDIR/vesktop" "${flags[@]}" >"$LOG" 2>&1
  local rc=$?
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
    printf '\n===== Vesktop log (errors and warnings, last 300 lines) =====\n'
    grep -aiE 'error|warn|fail|fatal|crash|signal|pipewire|portal|screen|capture|venmic|audio|gpu|vaapi|v4l2|camera|video|sandbox' "$LOG" | tail -300
    printf '\n===== Vesktop log, last 60 lines =====\n'
    tail -60 "$LOG"
  } >>"$REPORT"
  redact
  say "Report written to: $REPORT"
}

case "${1:-}" in
  --install) install_vesktop ;;
  --remove) remove_vesktop ;;
  -h|--help) sed -n '2,22p' "$SELF" | sed 's/^# \{0,1\}//' ;;
  --x11) CAPTURE_MODE=x11 run_vesktop ;;
  "") run_vesktop ;;
  *) die "Unknown option: $1 (try --help)" ;;
esac
