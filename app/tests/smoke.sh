#!/usr/bin/env bash
# Launch test for a built Frame Cord app: starts it under a virtual X server with a
# throwaway HOME, pretends to be inside gamescope like on the Frame, and checks that
#   - the main process starts and logs as Frame Cord,
#   - it keeps its data in ~/.config/frame-cord, not Vesktop's folder,
#   - the Discord window loads Vencord and our renderer code,
#   - it is still running after 30 s (no crash on start).
#
#   app/tests/smoke.sh <unpacked app dir containing frame-cord>
set -euo pipefail

appdir=$(cd "${1:?usage: smoke.sh <app dir>}" && pwd)
exe="$appdir/frame-cord"
[ -x "$exe" ] || { echo "FAIL no executable at $exe"; exit 1; }

work=$(mktemp -d)
pid=""
cleanup() {
    local rc=$?
    if [ -n "$pid" ]; then
        # The app runs in its own process group (setsid), so this ends Xvfb, Electron and its helpers
        kill -TERM -- "-$pid" 2>/dev/null || true
        sleep 2
        kill -KILL -- "-$pid" 2>/dev/null || true
    fi
    rm -rf "$work" || true
    exit "$rc"
}
trap cleanup EXIT

port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
log="$work/app.log"
mkdir -p "$work/home/.config/frame-cord"
# Skip the first-launch setup window so the Discord window opens, like on a used install
echo '{"firstLaunch": false}' > "$work/home/.config/frame-cord/state.json"

sandbox=()
[ "$(id -u)" = 0 ] && sandbox=(--no-sandbox)
# CI runners can't use the setuid sandbox helper either
[ -n "${CI:-}" ] && sandbox=(--no-sandbox)

# No battery on CI runners and dev machines: point the power detector at an empty tree
mkdir -p "$work/sysfs"
HOME="$work/home" XDG_CONFIG_HOME="$work/home/.config" XDG_CURRENT_DESKTOP=gamescope FRAME_CORD_SYSFS="$work/sysfs" \
    setsid xvfb-run -a -s "-screen 0 1920x1080x24" \
    "$exe" "${sandbox[@]}" --ozone-platform=x11 --disable-gpu \
    --remote-debugging-port="$port" --remote-debugging-address=127.0.0.1 >"$log" 2>&1 &
pid=$!

fail=0
check() { if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fail=1; fi; }

# Wait for a Discord page to appear on the DevTools port
page_ws=""
for _ in $(seq 60); do
    page_ws=$(curl -s "http://127.0.0.1:$port/json" 2>/dev/null | python3 -c '
import json,sys
try: pages=json.load(sys.stdin)
except Exception: sys.exit()
for p in pages:
    if p.get("type")=="page" and "discord" in p.get("url",""): print(p["webSocketDebuggerUrl"]); break
' || true)
    [ -n "$page_ws" ] && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
done

check "main process logs as Frame Cord" 'grep -q "Frame Cord v" "$log"'
# shellcheck disable=SC2034 # used inside the check strings (eval)
applog="$work/home/.local/share/frame-cord/app.log"
check "app.log written without the launcher" '[ -s "$applog" ]'
check "app.log has main-process lines" 'grep -q "\] Frame Cord v" "$applog"'
check "GPU feature status is logged to app.log" 'grep -q "\[FrameCord\] gpu {" "$applog"'
check "GPU info is logged to app.log" 'grep -q "\[FrameCord\] gpu-info" "$applog"'
check "GPU acceleration state is logged" 'grep -q "\[FrameCord\] gpu-accel {" "$applog"'
check "power profile is logged (no battery -> full)" 'grep -q "\[FrameCord\] power electron=.* battery=none cap=n/a profile=full" "$applog"'
check "own data folder (~/.config/frame-cord), not Vesktop's" '[ -d "$work/home/.config/frame-cord/settings" ] && [ ! -e "$work/home/.config/vesktop" ]'
check "Discord window opened" '[ -n "$page_ws" ]'

# Tiny DevTools client: cdp.py <page websocket> <expression> prints the value
cat >"$work/cdp.py" <<'PY'
import json, sys, base64, os, socket, struct, urllib.parse
u = urllib.parse.urlparse(sys.argv[1])
s = socket.create_connection((u.hostname, u.port), timeout=10)
key = base64.b64encode(os.urandom(16)).decode()
s.sendall((f"GET {u.path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\n"
           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
buf = b""
while b"\r\n\r\n" not in buf: buf += s.recv(4096)
expr = sys.argv[2]
msg = json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True}}).encode()
mask = os.urandom(4)
hdr = bytes([0x81]) + (bytes([0x80 | len(msg)]) if len(msg) < 126 else bytes([0x80 | 126]) + struct.pack(">H", len(msg)))
s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(msg)))
data = b""
while True:
    chunk = s.recv(65536)
    if not chunk: break
    data += chunk
    if b'"id":1' in data and data.rstrip().endswith(b"}"): break
start = data.find(b"{")
print(json.loads(data[start:].decode(errors="replace"))["result"]["result"].get("value", ""))
PY
STATE_EXPR="JSON.stringify({vencord: typeof Vencord !== 'undefined', native: typeof VesktopNative !== 'undefined'})"

if [ -n "$page_ws" ]; then
    # Give Discord + Vencord time to load, then ask the page what it has
    state=""
    for _ in $(seq 30); do
        state=$(python3 "$work/cdp.py" "$page_ws" "$STATE_EXPR" || true)
        echo "$state" | grep -q '"vencord":true' && break
        sleep 2
    done
    echo "      page state: ${state:-<none>}"
    check "Vencord loaded in the Discord window" 'echo "$state" | grep -q "\"vencord\":true"'
    check "VesktopNative bridge present" 'echo "$state" | grep -q "\"native\":true"'
fi

sleep_left=$((30 - SECONDS))
[ "$sleep_left" -gt 0 ] && sleep "$sleep_left"
check "still running after 30 s" 'kill -0 "$pid" 2>/dev/null'
check "late GPU status is logged" 'grep -q "\[FrameCord\] gpu-late {" "$applog"'
check "app.log has renderer console lines" 'grep -q "INFO:CONSOLE" "$applog"'

# Memory of the whole app (Electron + helpers), as PSS so shared pages are counted once
mem_kb=0 nproc=0
for p in $(pgrep -g "$pid" 2>/dev/null); do
    case "$(cat "/proc/$p/comm" 2>/dev/null)" in Xvfb|xvfb-run|sh|bash) continue ;; esac
    kb=$(awk '/^Pss:/ {print $2}' "/proc/$p/smaps_rollup" 2>/dev/null || true)
    [ -n "$kb" ] || continue
    mem_kb=$((mem_kb + kb)); nproc=$((nproc + 1))
done
mem_mb=$((mem_kb / 1024))
echo "      memory: $mem_mb MB in $nproc processes (lean mode: ${FRAME_CORD_LEAN:-default})"
[ -n "${FC_MEM_OUT:-}" ] && echo "$mem_mb $nproc" >"$FC_MEM_OUT"
if [ -n "${FC_MEM_BUDGET_MB:-}" ]; then
    check "memory under ${FC_MEM_BUDGET_MB} MB" '[ "$mem_mb" -le "$FC_MEM_BUDGET_MB" ]'
fi

# On the Frame there is no tray, so closing the window must quit the app (gamescope mode)
if [ -n "$page_ws" ] && kill -0 "$pid" 2>/dev/null; then
    python3 "$work/cdp.py" "$page_ws" "setTimeout(() => window.close(), 200); 'closing'" >/dev/null 2>&1 || true
    for _ in $(seq 20); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    check "closing the window quits the app" '! kill -0 "$pid" 2>/dev/null'
fi

# ---- second run: FRAME_CORD_PROFILE=lite must log profile=lite, inject the Lite style and still open Discord
if [ "${FC_SMOKE_SKIP_LITE:-}" != 1 ]; then
    kill -TERM -- "-$pid" 2>/dev/null || true; sleep 2; kill -KILL -- "-$pid" 2>/dev/null || true
    lhome="$work/home-lite"; mkdir -p "$lhome/.config/frame-cord"
    echo '{"firstLaunch": false}' > "$lhome/.config/frame-cord/state.json"
    lport=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
    llog="$work/lite.log"
    HOME="$lhome" XDG_CONFIG_HOME="$lhome/.config" XDG_CURRENT_DESKTOP=gamescope FRAME_CORD_SYSFS="$work/sysfs" \
        FRAME_CORD_PROFILE=lite setsid xvfb-run -a -s "-screen 0 1920x1080x24" \
        "$exe" "${sandbox[@]}" --ozone-platform=x11 --disable-gpu \
        --remote-debugging-port="$lport" --remote-debugging-address=127.0.0.1 >"$llog" 2>&1 &
    pid=$!
    lite_ws=""
    for _ in $(seq 60); do
        lite_ws=$(curl -s "http://127.0.0.1:$lport/json" 2>/dev/null | python3 -c '
import json,sys
try: pages=json.load(sys.stdin)
except Exception: sys.exit()
for p in pages:
    if p.get("type")=="page" and "discord" in p.get("url",""): print(p["webSocketDebuggerUrl"]); break
' || true)
        [ -n "$lite_ws" ] && break
        kill -0 "$pid" 2>/dev/null || break
        sleep 1
    done
    # shellcheck disable=SC2034 # used inside the check strings (eval)
    lapplog="$lhome/.local/share/frame-cord/app.log"
    check "lite run: Discord window opened" '[ -n "$lite_ws" ]'
    check "lite run: power log says profile=lite" 'grep -q "\[FrameCord\] power electron=.* profile=lite" "$lapplog"'
    if [ -n "$lite_ws" ]; then
        LITE_EXPR="JSON.stringify({style: !!document.getElementById('frame-cord-lite'), rm: matchMedia('(prefers-reduced-motion: reduce)').matches})"
        lstate=""
        for _ in $(seq 30); do
            lstate=$(python3 "$work/cdp.py" "$lite_ws" "$LITE_EXPR" || true)
            echo "$lstate" | grep -q '"style":true' && break
            sleep 2
        done
        echo "      lite page state: ${lstate:-<none>}"
        check "lite run: Lite style injected into the page" 'echo "$lstate" | grep -q "\"style\":true"'
        check "lite run: prefers-reduced-motion emulated" 'echo "$lstate" | grep -q "\"rm\":true"'
    fi
    check "lite run: app still running" 'kill -0 "$pid" 2>/dev/null'
    [ "$fail" != 0 ] && { echo "---- lite app log (last 40 lines) ----"; tail -40 "$llog"; }
fi

if [ "$fail" != 0 ]; then
    echo "---- app log (last 80 lines) ----"
    tail -80 "$log"
fi
exit "$fail"
