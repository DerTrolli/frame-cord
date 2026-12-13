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
[ -f "$HERE/probe.sh" ] || { echo "probe.sh must be in the same folder as this script." >&2; exit 1; }
# shellcheck source=probe.sh
source "$HERE/probe.sh"
REPORT="$HOME/frame-cord-vesktop-report.txt"
LOG="$BASE/vesktop.log"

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
  [ "$HERE" = "$BASE/tools" ] || cp -f "$HERE/try-vesktop.sh" "$HERE/probe.sh" "$BASE/tools/" 2>/dev/null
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
  say "Removed the test install and menu entry. Your Vesktop login data is in ~/.config/vesktop (delete it to log out)."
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
  while :; do
    {
      printf '\n--- %s ---\n' "$(date -u '+%H:%M:%S')"
      echo "[games and VR]"; game_processes
      echo "[audio playing]"; pactl list short sink-inputs 2>/dev/null
      echo "[audio recording]"; pactl list short source-outputs 2>/dev/null
      echo "[default devices]"; pactl get-default-sink 2>/dev/null; pactl get-default-source 2>/dev/null
      echo "[video nodes]"; video_nodes
    } >>"$REPORT" 2>&1
    redact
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

  monitor &
  MON_PID=$!
  trap 'kill "$MON_PID" 2>/dev/null' EXIT

  local mode="${CAPTURE_MODE:-portal}" started
  started="$(date '+%Y-%m-%d %H:%M:%S')"
  local -a flags=()
  [ "${PW_CAMERA:-0}" = "1" ] && flags+=(--enable-features=WebRtcPipeWireCamera)
  local -a envs=(ELECTRON_ENABLE_LOGGING=1)
  [ -n "$(sandbox_flags)" ] && flags+=("$(sandbox_flags)")
  if [ "$mode" = "portal" ] && [ "${XDG_CURRENT_DESKTOP:-}" = "gamescope" ]; then
    envs+=(XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}")
    flags+=(--ozone-platform=x11)
  fi
  {
    printf 'Capture mode: %s\nEnv: %s\nFlags: %s\n' "$mode" "${envs[*]}" "${flags[*]}"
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
