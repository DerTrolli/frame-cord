#!/usr/bin/env bash
# Frame Cord device probe (Phase 0).
# It only reads system information and writes one report file. It installs
# nothing, needs no sudo and changes no settings. It may wake the desktop
# portal service and checks that discord.com and github.com are reachable.
#
# Usage:
#   probe.sh                 run all checks once, write the report
#   probe.sh --watch MIN     for MIN minutes, every 15 s, log PipeWire video
#                            nodes and running games (start a game meanwhile)
#   probe.sh --help

set -u
export LC_ALL=C
exec </dev/null

VERSION="0.1.0"
REPORT_DIR="${FRAME_CORD_REPORT_DIR:-$HOME}"
REPORT="$REPORT_DIR/frame-cord-report.txt"
STEP_TIMEOUT=15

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

# Run a shell snippet (for pipes) with a timeout.
run_sh() {
  printf '\n$ %s\n' "$1" >>"$REPORT"
  timeout "$STEP_TIMEOUT" bash -c "$1" >>"$REPORT" 2>&1
  local rc=$?
  [ "$rc" -ne 0 ] && printf '(exit code %s)\n' "$rc" >>"$REPORT"
  return 0
}

steam_root() {
  local d
  for d in "$HOME/.local/share/Steam" "$HOME/.steam/steam" "$HOME/.steam/root"; do
    [ -d "$d" ] && { readlink -f "$d"; return; }
  done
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

full_probe() {
  : >"$REPORT"
  printf 'Frame Cord probe %s\nDate (UTC): %s\n' "$VERSION" "$(date -u '+%Y-%m-%d %H:%M:%S')" >>"$REPORT"

  sec "1. System"
  run uname -a
  run_sh 'cat /etc/os-release'
  run_sh 'cat /etc/steamos-release 2>/dev/null; ls /etc | grep -i -E "steamos|holo" || true'
  run_sh 'grep -m1 -iE "model name|hardware|cpu part" /proc/cpuinfo; nproc'
  run_sh 'cat /sys/firmware/devicetree/base/model 2>/dev/null; echo'
  run free -h
  run_sh 'df -h / "$HOME"'
  run_sh 'findmnt -no TARGET,FSTYPE,OPTIONS / /usr /etc /var 2>/dev/null'

  sec "2. Session and display"
  run_sh 'env | grep -E "^(XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|XDG_SESSION_DESKTOP|WAYLAND_DISPLAY|DISPLAY|XDG_RUNTIME_DIR|DESKTOP_SESSION|GAMESCOPE_WAYLAND_DISPLAY|SteamDeck|STEAM_.*)=" | sort'
  run_sh 'loginctl list-sessions --no-legend 2>/dev/null; loginctl show-user "$(id -un)" -p Linger -p State 2>/dev/null'
  run_sh 'ls -la "$XDG_RUNTIME_DIR" 2>/dev/null | grep -E "wayland|pipewire|pulse|gamescope|bus" '
  sec "2b. Relevant processes"
  printf '\n$ ps (filtered)\n' >>"$REPORT"; game_processes >>"$REPORT" 2>&1

  sec "3. Audio"
  run pipewire --version
  run pactl info
  run wpctl status
  run_sh 'pactl list short sinks; echo; pactl list short sources'
  run_sh 'pactl list short modules | grep -iE "echo|loopback|null|remap" || echo "(no echo-cancel/loopback modules loaded)"'
  run_sh 'ls ~/.config/pipewire ~/.config/wireplumber /usr/share/pipewire/pipewire.conf.d 2>/dev/null'

  sec "4. PipeWire video nodes (game capture)"
  printf '\n$ pw-dump (video nodes only)\n' >>"$REPORT"; video_nodes >>"$REPORT" 2>&1

  sec "5. Screen-share portal"
  run_sh 'ls /usr/share/xdg-desktop-portal/portals/ 2>/dev/null; ls /usr/share/xdg-desktop-portal/*.conf 2>/dev/null'
  run_sh 'systemctl --user --no-pager --plain list-units "xdg-desktop-portal*" 2>/dev/null'
  run_sh 'busctl --user --no-pager get-property org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop org.freedesktop.portal.ScreenCast version 2>&1; busctl --user --no-pager get-property org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop org.freedesktop.portal.ScreenCast AvailableSourceTypes 2>&1'

  sec "6. GPU and video encode"
  run_sh 'ls -la /dev/dri 2>/dev/null; ls /dev/video* 2>/dev/null || echo "(no /dev/video*)"'
  run_sh 'if command -v vulkaninfo >/dev/null; then vulkaninfo --summary 2>/dev/null | head -40; else echo "(vulkaninfo not available)"; fi'
  run_sh 'if command -v glxinfo >/dev/null; then glxinfo -B 2>/dev/null | head -20; elif command -v eglinfo >/dev/null; then eglinfo -B 2>/dev/null | head -20; else echo "(glxinfo/eglinfo not available)"; fi'
  run vainfo
  run_sh 'lsmod 2>/dev/null | grep -iE "v4l2loopback|venus|iris|qcom" || echo "(none of v4l2loopback/venus/iris loaded)"'
  run_sh 'modinfo v4l2loopback 2>&1 | head -3'
  run_sh 'ls /dev/fuse 2>/dev/null; command -v fusermount3 fusermount 2>/dev/null || echo "(no fusermount: AppImages need --appimage-extract)"'

  sec "7. Tools available"
  local t
  for t in flatpak curl git jq python3 node npm cmake make gcc g++ ffmpeg gst-launch-1.0 gst-inspect-1.0 gamescopectl pw-dump pw-cli pactl wpctl busctl systemd-run konsole; do
    printf '%-16s %s\n' "$t" "$(command -v "$t" 2>/dev/null || echo '-')" >>"$REPORT"
  done
  run_sh 'gst-inspect-1.0 2>/dev/null | grep -iE "pipewiresrc|v4l2.*enc|x264enc|openh264|vaapi|videocrop" || echo "(no matching GStreamer elements)"'
  run_sh 'ffmpeg -hide_banner -encoders 2>/dev/null | grep -iE "h264|vp8|v4l2m2m" || true'

  sec "8. Flatpak"
  run_sh 'flatpak --version; flatpak remotes --columns=name,url 2>/dev/null; flatpak list --app --columns=application,arch,version 2>/dev/null'

  sec "9. SteamVR and drivers"
  local sr
  sr="$(steam_root)"
  printf 'Steam root: %s\n' "${sr:-not found}" >>"$REPORT"
  if [ -n "$sr" ]; then
    run_sh "ls '$sr/steamapps/common' 2>/dev/null"
    run_sh "ls '$sr/steamapps/common/SteamVR/drivers' '$sr/steamapps/common/SteamVR/bin' 2>/dev/null | head -60"
    run_sh "cat '$sr/steamapps/common/SteamVR/bin/version.txt' 2>/dev/null"
    run_sh "ls '$sr/config' 2>/dev/null | head -40"
  fi
  run_sh 'cat ~/.config/openvr/openvrpaths.vrpath 2>/dev/null || echo "(no openvrpaths.vrpath)"'
  run_sh 'ls ~/.local/share/babble-frame-runtime 2>/dev/null && echo "(Babble found)"'
  run_sh 'ls ~/.config/autostart ~/.config/systemd/user 2>/dev/null'
  run_sh 'systemctl --user --no-pager --plain list-units --type=service --state=running 2>/dev/null | head -60'
  run_sh 'ls ~/.local/share/applications 2>/dev/null | head -40'

  sec "10. Network reachability (no data sent)"
  run_sh 'curl -sS -o /dev/null -w "discord.com %{http_code} %{time_total}s\n" --max-time 8 https://discord.com/api/v10/gateway'
  run_sh 'curl -sS -o /dev/null -w "github.com %{http_code} %{time_total}s\n" --max-time 8 https://github.com'

  printf '\n===== end of single probe =====\n' >>"$REPORT"
}

watch_probe() {
  local minutes="$1" end
  end=$(( $(date +%s) + minutes * 60 ))
  trap redact EXIT
  printf '\n===== 11. Watch mode: %s minutes, every 15 s =====\n' "$minutes" >>"$REPORT"
  while [ "$(date +%s)" -lt "$end" ]; do
    {
      printf '\n--- %s ---\n' "$(date -u '+%H:%M:%S')"
      printf 'session: %s / %s\n' "${XDG_SESSION_TYPE:-?}" "${XDG_CURRENT_DESKTOP:-?}"
      game_processes
      echo
      video_nodes
    } >>"$REPORT" 2>&1
    redact
    sleep 15
  done
  printf '\n===== end of watch mode =====\n' >>"$REPORT"
}

usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; }

# Allow other scripts to reuse the functions above with `source probe.sh`.
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0

case "${1:-}" in
  -h|--help) usage ;;
  --watch)
    m="${2:-10}"
    case "$m" in ''|*[!0-9]*) echo "--watch needs a number of minutes" >&2; exit 2 ;; esac
    watch_probe "$m" ;;
  "")
    full_probe
    redact
    echo "Report written to: $REPORT" ;;
  *) usage; exit 2 ;;
esac
