#!/usr/bin/env bash
# Frame Cord performance check: why does streaming make the game lag?
# Run it on the Steam Frame, in a desktop terminal, while you wear the headset
# or have a game ready:
#   curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/perf-check.sh | bash
#   (or: bash perf-check.sh --minutes 6)
#
# It only reads system information (ps/top, /proc, /sys, pw-dump, the Frame
# Cord log) and writes ~/frame-cord-perf.txt (the old one becomes
# frame-cord-perf-previous.txt). It changes no settings and needs no sudo.
# Phases: play without streaming (1 min), Go Live at 720p, switch to 480p, stop.
#
# Usage: perf-check.sh [--minutes N]   (default 4, minimum 2)
#        perf-check.sh --help

main() {
  set -u
  export LC_ALL=C
  # The script may be piped into bash, so never let a command read stdin.
  exec </dev/null

  MINUTES=4 TICK="${FRAME_CORD_PERF_TICK:-5}"
  while [ $# -gt 0 ]; do
    case "$1" in
      --minutes) MINUTES="${2:-}"; shift 2 || shift ;;
      -h|--help) sed -n '2,15p' "${BASH_SOURCE[0]:-$0}" 2>/dev/null | sed 's/^# \{0,1\}//'; return 0 ;;
      *) echo "Unknown option: $1 (try --help)" >&2; return 2 ;;
    esac
  done
  case "$MINUTES" in ''|*[!0-9]*) echo "--minutes needs a whole number" >&2; return 2 ;; esac
  [ "$MINUTES" -ge 2 ] || MINUTES=2
  case "$TICK" in ''|*[!0-9]*|0) TICK=5 ;; esac

  SYS="${FRAME_CORD_SYSROOT:-}"          # test hook: prefix for /sys
  LOGF="${FRAME_CORD_PERF_APPLOG:-$HOME/.local/share/frame-cord/app.log}"
  OUT="${FRAME_CORD_PERF_OUT:-$HOME/frame-cord-perf.txt}"
  PREV="${OUT%.txt}-previous.txt"

  # Phase lengths in seconds (test hook: FRAME_CORD_PERF_SECONDS = total).
  TOTAL=$((MINUTES * 60)) P1=60 P2=0 P3=0
  [ -n "${FRAME_CORD_PERF_SECONDS:-}" ] && TOTAL="$FRAME_CORD_PERF_SECONDS" && P1=$((TOTAL / 4))
  P2=$(((TOTAL - P1) / 2)); P3=$((TOTAL - P1 - P2))

  have() { command -v "$1" >/dev/null 2>&1; }

  WORK="$(mktemp -d 2>/dev/null)" || WORK="/tmp/frame-cord-perf.$$" && mkdir -p "$WORK"
  SAMPLES="$WORK/samples" DONE=0
  : >"$SAMPLES"
  [ -f "$OUT" ] && mv -f "$OUT" "$PREV"
  : >"$OUT"
  w() { printf '%s\n' "$*" >>"$OUT"; }
  sec() { printf '\n===== %s =====\n' "$1" >>"$OUT"; }

  # ---- embedded helpers --------------------------------------------------
  V4L_PY="" AUDIO_PY=""
  V4L_PY='
import fcntl, glob, os, struct
def _iowr(nr, size): return (3 << 30) | (size << 16) | (ord("V") << 8) | nr
ENUM, GFMT = _iowr(2, 64), _iowr(4, 208)
def fourcc(v): return struct.pack("<I", v).decode("ascii", "replace")
def name_of(dev):
    try:
        with open("/sys/class/video4linux/%s/name" % os.path.basename(dev)) as f: return f.read().strip()
    except OSError: return "?"
def info(dev):
    print("%s  (%s)" % (dev, name_of(dev)))
    try: fd = os.open(dev, os.O_RDONLY | os.O_NONBLOCK)
    except OSError as e:
        print("  cannot open: %s" % e); return
    try:
        for bt, label in ((1, "capture"), (2, "output")):
            buf = bytearray(struct.pack("<I", bt) + bytes(204))
            try: fcntl.ioctl(fd, GFMT, buf)
            except OSError: continue
            w, h, pf, field, bpl, size, cs = struct.unpack_from("<7I", buf, 8)
            print("  %s format: %dx%d %s, bytes/line %d" % (label, w, h, fourcc(pf), bpl))
            fm = []
            for i in range(32):
                eb = bytearray(struct.pack("<II", i, bt) + bytes(56))
                try: fcntl.ioctl(fd, ENUM, eb)
                except OSError: break
                fm.append(fourcc(struct.unpack_from("<I", eb, 44)[0]))
            if fm: print("  %s formats: %s" % (label, ", ".join(fm)))
    finally: os.close(fd)
devs = sorted(d for d in glob.glob("/dev/video*") if "steamvr" in name_of(d).lower())
for d in devs: info(d)
if not devs: print("(no video device with SteamVR in its name)")
'
  AUDIO_PY='
import json, sys
try: objs = json.load(sys.stdin)
except Exception as e:
    print("(could not parse pw-dump: %s)" % e); sys.exit(0)
nodes = {o["id"]: (o.get("info") or {}).get("props") or {} for o in objs if o.get("type") == "PipeWire:Interface:Node"}
links = {}
for o in objs:
    if o.get("type") == "PipeWire:Interface:Link":
        i = o.get("info") or {}
        links.setdefault(i.get("output-node-id"), set()).add(i.get("input-node-id"))
def nm(i):
    p = nodes.get(i, {}); return "%s [%s] (id %s)" % (p.get("node.name", "?"), p.get("media.class", "?"), i)
def fx(p):
    s = " ".join(str(p.get(k, "")) for k in ("node.name", "node.description", "factory.name", "node.virtual", "media.name")).lower()
    return any(k in s for k in ("spatial", "filter-chain", "effect_", "virtual-surround", "surround", "sofa", "hrtf"))
n = 0
for i, p in sorted(nodes.items(), key=lambda kv: kv[0]):
    if p.get("media.class") != "Stream/Output/Audio": continue
    n += 1
    print("stream id=%s" % i)
    for k in ("media.class", "application.name", "application.process.binary", "node.name", "node.target", "target.object"):
        if k in p: print("  %s = %s" % (k, p[k]))
    seen, frontier, chain, via_fx = {i}, [i], [], False
    for hop in range(5):
        nxt = []
        for a in frontier:
            for b in sorted(x for x in links.get(a, ()) if x is not None):
                if b in seen: continue
                seen.add(b); nxt.append(b)
                f = fx(nodes.get(b, {})); via_fx = via_fx or f
                chain.append("  -> %s%s" % (nm(b), "  <== filter/spatializer" if f else ""))
        frontier = nxt
        if not nxt: break
    print("\n".join(chain) if chain else "  (not linked to anything right now)")
    print("  audio goes via a filter-chain or spatializer node: %s" % ("YES" if via_fx else "no"))
if not n: print("(no audio playback streams right now)")
'

  say_snapshot() {   # $1 = title; v4l2 format + audio streams
    sec "$1"
    w "-- v4l2: camera with SteamVR in its name"
    if have python3; then timeout 15 python3 -I -c "$V4L_PY" >>"$OUT" 2>&1 || w "(v4l2 query failed)"
    else w "(python3 not installed: skipped)"; fi
    w "-- audio playback streams (pw-dump)"
    if ! have pw-dump; then w "(pw-dump not installed: skipped)"
    elif ! have python3; then w "(python3 not installed: skipped)"
    else timeout 15 pw-dump 2>/dev/null | python3 -I -c "$AUDIO_PY" >>"$OUT" 2>&1 || w "(audio query failed)"; fi
  }

  cpu_top() {   # prints "comm cpu" for the 12 busiest processes (current usage)
    if have top; then
      top -b -n 2 -d 1 -w 512 2>/dev/null | awk '
        /^ *PID +USER/ { n++; i=0; next }
        n==2 && NF>=12 && i<12 { i++; c=$12; if (NF>12) c=$12; print c, $9 }' && return 0
    fi
    return 1
  }
  cpu_ps() {    # fallback: lifetime average, flagged in the report
    ps -eo pcpu,comm --sort=-pcpu --no-headers 2>/dev/null | head -12 | awk '{print $2, $1}'
  }

  freqs() {
    local f out="" c
    for f in "$SYS"/sys/devices/system/cpu/cpu[0-9]*/cpufreq/scaling_cur_freq; do
      [ -r "$f" ] || continue
      c="${f%/cpufreq/*}"; c="${c##*/}"
      out="$out $c=$(( $(cat "$f" 2>/dev/null || echo 0) / 1000 ))MHz"
    done
    echo "${out:- (no cpufreq)}"
  }
  thermals() {
    local z out="" t
    for z in "$SYS"/sys/class/thermal/thermal_zone*; do
      [ -r "$z/temp" ] || continue
      t="$(cat "$z/temp" 2>/dev/null || echo 0)"
      out="$out $(cat "$z/type" 2>/dev/null || echo "${z##*/}")=$((t / 1000))C"
    done
    echo "${out:- (no thermal zones)}"
  }
  gpu() {
    local k="$SYS/sys/class/kgsl/kgsl-3d0" d out=""
    if [ -r "$k/gpu_busy_percentage" ]; then
      echo "kgsl busy=$(tr -d '\n ' <"$k/gpu_busy_percentage")% clock=$(cat "$k/gpuclk" 2>/dev/null || echo ?)"; return
    fi
    for d in "$SYS"/sys/class/devfreq/*; do
      [ -r "$d/cur_freq" ] || continue
      out="$out ${d##*/}=$(( $(cat "$d/cur_freq" 2>/dev/null || echo 0) / 1000000 ))MHz"
      [ -r "$d/load" ] && out="$out(load $(cat "$d/load"))"
    done
    echo "${out:-(no GPU busy counter: kgsl/devfreq not found)}"
  }

  # New Frame Cord log lines since the last call, reduced to the message.
  LOGPOS=0
  [ -f "$LOGF" ] && LOGPOS="$(wc -l <"$LOGF" 2>/dev/null || echo 0)"
  newlog() {
    [ -f "$LOGF" ] || { echo "(no app.log yet)"; return; }
    local n; n="$(wc -l <"$LOGF" 2>/dev/null || echo 0)"
    [ "$n" -lt "$LOGPOS" ] && LOGPOS=0          # rotated by a restart
    tail -n +"$((LOGPOS + 1))" "$LOGF" 2>/dev/null | grep -F '[FrameCord]' \
      | sed -E 's/.*\[FrameCord\] ?//; s/", source: .*$//; s/"$//' | cut -c1-300
    LOGPOS="$n"
  }

  redact() {
    local u h
    u="$(id -un 2>/dev/null || true)"; h="$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || true)"
    # factory default names (e.g. "frame") say nothing about you and would garble "frame-cord"
    case "$h" in frame|steamdeck|steamos|localhost) h="" ;; esac
    sed -i -E 's/([0-9A-Fa-f]{2}[:_-]){5}[0-9A-Fa-f]{2}/<mac>/g; s/[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/<token>/g; s/((token|key|secret|pass[a-z]*|login|steamid|authorization)[=: ]+)[^ ]+/\1<hidden>/Ig' "$OUT"
    if [ -n "$u" ] && [ "$u" != root ]; then
      u="$(printf '%s' "$u" | sed 's/[][\.*^$/]/\\&/g')"
      sed -i -E "s#/home/$u\b#/home/<user>#g; s#\b(user|User|USER)[=: ]+$u\b#\1 <user>#g" "$OUT"
    fi
    if [ -n "$h" ]; then
      h="$(printf '%s' "$h" | sed 's/[][\.*^$/]/\\&/g')"
      sed -i -E "s/\b$h\b/<host>/g" "$OUT"
    fi
    return 0
  }

  finish() {
    [ "$DONE" = 1 ] && return; DONE=1
    trap - EXIT INT TERM
    sec "Phase summary: average CPU% per process (top 12 per sample; absent counts as 0; 100% = one core)"
    if [ -s "$SAMPLES" ]; then
      awk -F'|' '
        $1=="T" { ticks[$2]++; if (!($2 in seen)) { seen[$2]=1; order[++np]=$2 } next }
        $1=="C" { sum[$2 SUBSEP $3]+=$4; names[$3]=1; ph[$2]=1 }
        END {
          for (p=1; p<=np; p++) {
            ph_=order[p]; printf "\n[%s]  samples: %d\n", ph_, ticks[ph_]
            k=0; delete a
            for (n in names) if ((ph_ SUBSEP n) in sum) a[n]=sum[ph_ SUBSEP n]/ticks[ph_]
            for (i=1; i<=8; i++) {
              best=""; bv=-1
              for (n in a) if (a[n]>bv) { bv=a[n]; best=n }
              if (best=="") break
              printf "  %-28s %6.1f\n", best, bv; delete a[best]
            }
          }
        }' "$SAMPLES" >>"$OUT"
    else w "(no samples collected)"; fi
    redact
    echo
    echo "Done. Report written to: $OUT"
    echo "Please share that file."
    rm -rf "$WORK"
  }
  trap finish EXIT
  trap 'echo; echo "Interrupted, writing what was collected."; exit 130' INT TERM

  # ---- header ------------------------------------------------------------
  w "Frame Cord perf check"
  w "Date (UTC): $(date -u '+%Y-%m-%d %H:%M:%S')   total ${TOTAL}s: baseline ${P1}s, 720p ${P2}s, 480p ${P3}s, tick ${TICK}s"
  w "Kernel: $(uname -srm 2>/dev/null)   nproc: $(nproc 2>/dev/null || echo ?)"
  have top || w "Note: top not installed; CPU numbers come from ps (lifetime average, much less useful)."
  [ -r "$SYS/sys/class/thermal/thermal_zone0/temp" ] || w "Note: no thermal zones readable."
  [ -f "$LOGF" ] || w "Note: $LOGF not found (start Frame Cord from the menu once after updating, then rerun)."
  say_snapshot "Snapshot 1: before streaming"
  sec "Samples (every ${TICK}s)"

  # ---- phases ------------------------------------------------------------
  names=("baseline (not streaming)" "streaming 720p" "streaming 480p")
  keys=("baseline" "stream-720p" "stream-480p")
  lens=("$P1" "$P2" "$P3")
  prompts=(
    "PLAY your game now. Do NOT stream. (just play normally)"
    "Start Go Live at 720p now (keep playing)."
    "Switch the stream to 480p now (keep playing)."
  )
  snap=0
  echo "Frame Cord perf check: $MINUTES minutes. Keep this terminal open."
  for ph in 0 1 2; do
    printf '\a\n>>> PHASE %d/3 (%ss): %s\n' "$((ph + 1))" "${lens[$ph]}" "${prompts[$ph]}"
    w ""; w "--- phase: ${names[$ph]} ---"
    t0="$(date +%s)"
    while :; do
      now="$(date +%s)"; elapsed=$((now - t0))
      [ "$elapsed" -ge "${lens[$ph]}" ] && break
      printf 'T|%s\n' "${keys[$ph]}" >>"$SAMPLES"
      w ""; w "[$(date '+%H:%M:%S') ${keys[$ph]} +${elapsed}s]"
      if src="$(cpu_top)" && [ -n "$src" ]; then w "cpu (top, current %):"
      else src="$(cpu_ps)"; w "cpu (ps, lifetime avg %):"; fi
      if [ -n "$src" ]; then
        printf '%s\n' "$src" | while read -r line; do
          cpu="${line##* }"; w "  $line"; printf 'C|%s|%s|%s\n' "${keys[$ph]}" "${line% *}" "$cpu" >>"$SAMPLES"
        done
      else w "  (no process data)"; fi
      w "loadavg: $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo '?')"
      w "cpufreq:$(freqs)"
      w "thermal:$(thermals)"
      w "gpu: $(gpu)"
      line="$(newlog)"
      [ -n "$line" ] && { w "app.log:"; printf '%s\n' "$line" | sed 's/^/  /' >>"$OUT"; }
      left=$((${lens[$ph]} - elapsed))
      printf '  [%s] %3ds left in this phase (%s)\n' "${keys[$ph]}" "$left" "$(date '+%H:%M:%S')"
      # One extra snapshot about halfway through the 720p phase.
      if [ "$ph" = 1 ] && [ "$snap" = 0 ] && [ "$elapsed" -ge $((${lens[1]} / 2)) ]; then
        snap=1; say_snapshot "Snapshot 2: while streaming (720p)"
      fi
      rem=$((TICK - ($(date +%s) - now)))
      [ "$rem" -gt 0 ] && { [ "$((left))" -lt "$rem" ] && rem="$left"; sleep "$rem"; }
    done
  done
  [ "$snap" = 1 ] || say_snapshot "Snapshot 2: while streaming (720p)"
  printf '\a\n>>> STOP: end the stream. Done collecting.\n'
  return 0
}

main "$@"
