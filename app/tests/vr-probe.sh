#!/usr/bin/env bash
# Tests app/vr-probe (the SteamVR overlay probe) against a mock libopenvr_api.so; no headset needed.
#   app/tests/vr-probe.sh
# Builds the probe + mock natively with cmake (needs cmake, g++, python3, curl for the pinned OpenVR
# header), then checks: overlay creation and flags, event logging (mouse with flipped y, scroll,
# keyboard, shown/hidden, quit), KEYBOARD click -> ShowKeyboardForOverlay, clean exit on Quit and
# on SIGINT, the --seconds limit, the VR_Init failure path and the summary. The image goes to the
# overlays as a Vulkan texture (never SetOverlayRaw); the Vulkan path really runs on a software
# device (Mesa lavapipe: apt install mesa-vulkan-drivers libvulkan-dev). Also covered: no Vulkan
# device -> exit 5, 10 consecutive SetOverlayTexture errors -> uploads stop, exit 6.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
probe_src="$here/../vr-probe"

work=$(mktemp -d)
cpids=""
cleanup() {
    local p
    for p in $cpids; do kill "$p" 2>/dev/null; done
    rm -rf "$work"
}
trap cleanup EXIT

fail=0
ok() { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fail=1; }
# has <file> <extended regex> <description>
has() { if grep -Eq -- "$2" "$1"; then ok "$3"; else bad "$3 (no match for: $2)"; fi; }
hasnt() { if grep -Eq -- "$2" "$1"; then bad "$3 (unexpected: $2)"; else ok "$3"; fi; }

echo "--- build probe + mock"
openvr=$("$probe_src/fetch-openvr.sh" --no-lib) || { echo "FAIL cannot fetch OpenVR headers"; exit 1; }
if ! { cmake -S "$probe_src" -B "$work/b" -DVR_PROBE_OPENVR_DIR="$openvr" -DVR_PROBE_MOCK=ON >"$work/cmake.log" 2>&1 \
        && cmake --build "$work/b" >>"$work/cmake.log" 2>&1; }; then
    cat "$work/cmake.log"
    echo "FAIL build"
    exit 1
fi
probe="$work/b/bin/vr-probe"
[ -x "$probe" ] && [ -f "$work/b/bin/libopenvr_api.so" ] && ok "built vr-probe and mock libopenvr_api.so" || { bad "build outputs missing"; exit 1; }
readelf -d "$probe" | grep -Eq 'RUNPATH.*\$ORIGIN|RPATH.*\$ORIGIN' && ok "rpath is \$ORIGIN" || bad "rpath is \$ORIGIN"
readelf -d "$probe" | grep -q 'libstdc++' && bad "libstdc++ is linked statically" || ok "libstdc++ is linked statically"

echo "--- run to VREvent_Quit"
export OPENVR_MOCK_LOG="$work/mock.log"
start=$(date +%s)
"$probe" --seconds 20 --log "$work/probe.log" >"$work/out.txt" 2>&1
rc=$?
elapsed=$(( $(date +%s) - start ))
[ "$rc" -eq 0 ] && ok "exit code 0" || bad "exit code $rc"
[ "$elapsed" -lt 10 ] && ok "ended on Quit, not at --seconds (${elapsed}s)" || bad "did not end on Quit (${elapsed}s)"
cmp -s <(sed 's/^\[ *[0-9.]*\] //' "$work/out.txt") <(sed 's/^\[ *[0-9.]*\] //' "$work/probe.log") && ok "--log file has the same lines as stdout" || bad "--log file differs from stdout"
m="$work/mock.log"
has "$m" 'VR_InitInternal2 type=2$' "VR_Init as VRApplication_Overlay"
has "$m" 'CreateDashboardOverlay key=framecord.probe.dashboard name=Frame Cord probe' "dashboard overlay 'Frame Cord probe' created"
has "$m" 'CreateOverlay key=framecord.probe.world' "world overlay created"
for h in 4096 4098; do
    has "$m" "SetOverlayWidthInMeters handle=$h width=1.00" "overlay $h width 1.0 m"
    has "$m" "SetOverlayInputMethod handle=$h method=1" "overlay $h input method Mouse"
    has "$m" "SetOverlayMouseScale handle=$h scale=1280x800" "overlay $h mouse scale 1280x800"
    has "$m" "SetOverlayFlag handle=$h flag=131072 on=1" "overlay $h flag SendVRSmoothScrollEvents"
    has "$m" "SetOverlayFlag handle=$h flag=134217728 on=1" "overlay $h flag EnableClickStabilization"
    has "$m" "SetOverlayTexture handle=$h type=2 handle_nonnull=1 colorspace=0" "overlay $h SetOverlayTexture with TextureType_Vulkan"
    has "$m" "SetOverlayTexture handle=$h vulkan format=(37|44) size=1280x800 samples=1 image_nonnull=1 device_nonnull=1 instance_nonnull=1 queue_nonnull=1" "overlay $h Vulkan texture 1280x800, R8G8B8A8/B8G8R8A8 UNORM, handles set"
    has "$m" "ClearOverlayTexture handle=$h" "overlay $h texture cleared"
done
has "$m" 'SetOverlayTransformAbsolute handle=4098 origin=1 pos=0\.50,1\.60,-1\.00' "world overlay 1.0 m in front of the HMD"
has "$m" 'ShowOverlay handle=4098' "world overlay shown"
has "$m" 'ShowKeyboardForOverlay handle=4096 .*flags=2' "keyboard shown for the dashboard overlay (modal)"
has "$m" 'AcknowledgeQuit_Exiting' "Quit acknowledged"
has "$m" 'DestroyOverlay handle=4096' "dashboard overlay destroyed"
has "$m" 'VR_ShutdownInternal' "VR_Shutdown called"
hasnt "$m" '^SetOverlayRaw' "SetOverlayRaw is never called"
has "$m" 'TOTAL SetOverlayTexture=[0-9]+ errors=0 ClearOverlayTexture=2 SetOverlayRaw=0' "totals: no errors, 2 clears, 0 SetOverlayRaw"
n=$(grep -c 'SetOverlayTexture handle=4096 count=' "$m")
[ "$n" -ge 1 ] && ok "re-uploads continue after the first frame" || bad "no re-uploads"
has "$m" 'GetVulkanInstanceExtensionsRequired' "Vulkan instance extensions asked from the runtime"
has "$m" 'GetVulkanDeviceExtensionsRequired physical_device_nonnull=1' "Vulkan device extensions asked for the chosen device"
has "$m" 'GetOutputDevice type=2 instance_nonnull=1' "GetOutputDevice(TextureType_Vulkan) asked"
# shutdown order: ClearOverlayTexture, DestroyOverlay, VR_Shutdown
lastline() { grep -n -E -- "$1" "$m" | tail -1 | cut -d: -f1; }
c1=$(lastline '^ClearOverlayTexture'); d1=$(lastline '^DestroyOverlay'); v1=$(lastline '^VR_ShutdownInternal')
[ -n "$c1" ] && [ -n "$d1" ] && [ -n "$v1" ] && [ "$c1" -lt "$d1" ] && [ "$d1" -lt "$v1" ] && ok "shutdown order: ClearOverlayTexture, DestroyOverlay, VR_Shutdown" || bad "shutdown order ($c1 $d1 $v1)"
o="$work/out.txt"
has "$o" 'MouseMove overlay=dashboard x=10\.0 y=10\.0 \(flipped y=790\.0\)' "mouse move logged with flipped y"
has "$o" 'MouseDown overlay=dashboard x=640\.0 y=450\.0 \(flipped y=350\.0\) button=1' "mouse down logged"
has "$o" 'MouseUp overlay=dashboard x=640\.0 y=450\.0 \(flipped y=350\.0\) button=1' "mouse up logged"
has "$o" 'ScrollSmooth overlay=dashboard xdelta=0\.250 ydelta=-1\.500' "smooth scroll logged"
has "$o" 'KEYBOARD area clicked on overlay=dashboard' "KEYBOARD area hit test"
has "$o" 'KeyboardCharInput overlay=dashboard text="h"' "keyboard char logged"
has "$o" 'KeyboardDone overlay=dashboard' "keyboard done logged"
has "$o" 'OverlayShown overlay=(dashboard|world)' "OverlayShown logged"
has "$o" 'OverlayHidden overlay=dashboard' "OverlayHidden logged"
has "$o" 'Quit event received' "Quit logged"
has "$o" 'Vulkan device: .+' "Vulkan device name logged"
has "$o" 'Vulkan image format: (B8G8R8A8|R8G8B8A8)_UNORM' "Vulkan format logged"
has "$o" 'SUMMARY SetOverlayTexture ms: avg=[0-9.]+ p95=[0-9.]+ max=[0-9.]+' "summary: SetOverlayTexture avg/p95/max"
hasnt "$o" 'SUMMARY SetOverlayTexture error' "no overlay errors in a normal run"
has "$o" 'SUMMARY CPU% over the run: vr-probe=[0-9.]+' "summary: own CPU%"
has "$o" 'SUMMARY CPU% over the run: vrcompositor=n/a' "summary: vrcompositor n/a when not running"
has "$o" 'Clean exit' "clean exit logged"
# order: the click comes before the keyboard request, which comes before the typed chars
l() { grep -n -E -- "$1" "$o" | head -1 | cut -d: -f1; }
down=$(l 'MouseDown'); kb=$(l 'ShowKeyboardForOverlay returned'); ch=$(l 'KeyboardCharInput')
[ -n "$down" ] && [ -n "$kb" ] && [ -n "$ch" ] && [ "$down" -lt "$kb" ] && [ "$kb" -lt "$ch" ] && ok "click -> keyboard shown -> chars, in that order" || bad "event order (down=$down kb=$kb char=$ch)"

echo "--- no Quit: --seconds limit, vrcompositor CPU"
cp "$(command -v sleep)" "$work/vrcompositor"
"$work/vrcompositor" 60 &
cpids="$!"
: >"$m"
OPENVR_MOCK_NOQUIT=1 "$probe" --seconds 2 >"$work/out2.txt" 2>&1
rc=$?
[ "$rc" -eq 0 ] && ok "exit code 0 at --seconds" || bad "exit code $rc at --seconds"
has "$work/out2.txt" 'SUMMARY run 2\.[0-9] s, (5[0-9]|6[0-9]) frames, ([0-9]+) texture uploads' "about 30 fps for 2 s"
has "$work/out2.txt" 'SUMMARY CPU% over the run: vrcompositor=[0-9.]+ ' "summary: vrcompositor CPU% from /proc"
has "$work/out2.txt" 'Clean exit' "clean exit at --seconds"
kill "$cpids" 2>/dev/null; cpids=""

echo "--- SIGINT"
: >"$m"
OPENVR_MOCK_NOQUIT=1 "$probe" --seconds 30 >"$work/out3.txt" 2>&1 &
pid=$!
cpids="$pid"
sleep 1.5
kill -INT "$pid"
wait "$pid"
rc=$?
cpids=""
[ "$rc" -eq 0 ] && ok "exit code 0 after SIGINT" || bad "exit code $rc after SIGINT"
has "$work/out3.txt" 'Signal received' "SIGINT logged"
has "$work/out3.txt" 'SUMMARY SetOverlayTexture ms' "summary printed after SIGINT"
has "$work/out3.txt" 'Clean exit' "clean exit after SIGINT"
has "$m" 'VR_ShutdownInternal' "VR_Shutdown after SIGINT"

echo "--- VR_Init failure and bad options"
OPENVR_MOCK_INITFAIL=1 "$probe" --seconds 2 >"$work/out4.txt" 2>&1
rc=$?
[ "$rc" -eq 3 ] && ok "exit code 3 when VR_Init fails" || bad "exit code $rc when VR_Init fails"
has "$work/out4.txt" 'VR_Init failed: VRInitError_Init_NoServerForBackgroundApp' "VR_Init error reported"
for t in vr-probe fc-input-probe "fc-game-probe --read legacy"; do
    : >"$m"
    # shellcheck disable=SC2086
    OPENVR_MOCK_NOSERVER=1 "$work/b/bin/"$t --seconds 2 >"$work/noserver.txt" 2>&1
    rc=$?
    [ "$rc" -eq 3 ] && ok "$t: exit code 3 when SteamVR does not run" || bad "$t: exit code $rc when SteamVR does not run"
    hasnt "$m" 'SERVER STARTED' "$t: does not start SteamVR"
done
"$probe" --bogus >/dev/null 2>&1
[ "$?" -eq 2 ] && ok "exit code 2 for a bad option" || bad "exit code for a bad option"
hasnt "$work/out4.txt" 'SUMMARY' "no summary without VR"

echo "--- SetOverlayTexture keeps failing (error 23): stop after 10 consecutive errors"
: >"$m"
OPENVR_MOCK_NOQUIT=1 OPENVR_MOCK_TEXTURE_ERROR=23 "$probe" --seconds 20 >"$work/out5.txt" 2>&1
rc=$?
[ "$rc" -eq 6 ] && ok "exit code 6 after repeated errors" || bad "exit code $rc after repeated errors"
has "$m" 'TOTAL SetOverlayTexture=10 errors=10 ClearOverlayTexture=2 SetOverlayRaw=0' "exactly 10 attempts, no hammering"
n=$(grep -c 'SetOverlayTexture overlay=.* failed: 23' "$work/out5.txt")
[ "$n" -eq 1 ] && ok "error 23 logged once" || bad "error 23 logged $n times"
has "$work/out5.txt" 'SUMMARY SetOverlayTexture error 23 \(.*\): 10 times' "error count summarized"
has "$work/out5.txt" '10 consecutive SetOverlayTexture errors .*stopping uploads' "stop reason logged"
has "$work/out5.txt" 'Clean exit' "clean exit after giving up"
has "$m" 'VR_ShutdownInternal' "VR_Shutdown after giving up"

echo "--- no Vulkan device: clear exit code, no crash"
: >"$m"
VK_DRIVER_FILES=/nonexistent VK_ICD_FILENAMES=/nonexistent OPENVR_MOCK_NOQUIT=1 "$probe" --seconds 5 >"$work/out6.txt" 2>&1
rc=$?
[ "$rc" -eq 5 ] && ok "exit code 5 without a Vulkan device" || bad "exit code $rc without a Vulkan device"
has "$work/out6.txt" 'No usable Vulkan device' "clear error message"
hasnt "$work/out6.txt" 'SUMMARY' "no summary without Vulkan"
has "$m" 'VR_ShutdownInternal' "VR_Shutdown called on the Vulkan failure path"
hasnt "$m" 'CreateOverlay|CreateDashboardOverlay' "no overlays created without Vulkan"

echo "--- fc-input-probe: hands, finger curls, legacy buttons, head-relative positions"
ip="$work/b/bin/fc-input-probe"
[ -x "$ip" ] && ok "built fc-input-probe" || { bad "fc-input-probe missing"; exit 1; }
readelf -d "$ip" | grep -q 'libstdc++' && bad "fc-input-probe: libstdc++ is linked statically" || ok "fc-input-probe: libstdc++ is linked statically"
: >"$m"
mkdir -p "$work/iptmp"
start=$(date +%s)
TMPDIR="$work/iptmp" OPENVR_MOCK_HANDS=1 "$ip" --seconds 3 --log "$work/ip.log" >"$work/ip.out" 2>&1
rc=$?
elapsed=$(( $(date +%s) - start ))
[ "$rc" -eq 0 ] && ok "exit code 0" || bad "exit code $rc"
[ "$elapsed" -le 5 ] && ok "--seconds 3 respected (${elapsed} s)" || bad "--seconds 3 took ${elapsed} s"
cmp -s "$work/ip.log" "$work/ip.out" && ok "--log file matches stdout" || bad "--log file differs from stdout"
has "$m" 'VR_InitInternal2 type=2' "overlay application type (never a scene app)"
has "$work/ip.out" 'found device 1: class=controller role=left .*type=mock_hand .*profile=\{mock\}/input/mock_profile.json' "devices listed with type and input profile"
has "$work/ip.out" 'model="Mock  hand  model"' "quotes and newlines in properties cannot break a log line"
has "$m" 'SetActionManifestPath readable=1 skeleton=1 default_bindings=2' "manifest with skeleton actions and a binding per controller type"
has "$work/ip.out" 'skeleton left: summary -> 0 \(finger curls available\)' "left finger curls read"
has "$work/ip.out" 'skeleton left: tracking level 1' "tracking level logged"
has "$work/ip.out" 'skeleton left: curl .*FIST' "fist recognized in the log"
has "$work/ip.out" 'skeleton right: summary -> 13' "missing skeleton data logged with its error"
n=$(grep -c 'skeleton right: summary' "$work/ip.out")
[ "$n" -eq 1 ] && ok "an unchanged error is logged once" || bad "right summary error logged $n times"
has "$work/ip.out" 'device 1: legacy controller state NOT readable' "unreadable legacy state logged"
has "$work/ip.out" 'device 2 \(right\): buttons pressed=0x4' "button press seen through legacy state"
has "$work/ip.out" 'near face: device 1 \(left\) 0.20 m, right \+0.00 up \+0.00 forward \+0.20' "hand position relative to the head"
hasnt "$work/ip.out" 'near face: device 2' "far hand not logged as near"
n=$(grep -c 'near face: device 1' "$work/ip.out")
[ "$n" -le 7 ] && ok "near-face lines rate limited ($n in 3 s)" || bad "near-face lines not rate limited ($n in 3 s)"
n=$(grep -c 'GetDeviceToAbsoluteTrackingPose' "$m")
[ "$n" -ge 25 ] && [ "$n" -le 32 ] && ok "polls at 10 Hz ($n pose reads in 3 s)" || bad "unexpected poll count $n in 3 s"
has "$work/ip.out" "summary skeleton left: $n samples" "summary counts every poll ($n)"  # one fewer on a busy machine
has "$work/ip.out" 'summary device 2: .*buttons seen 0x4' "summary with buttons seen"
has "$work/ip.out" 'clean exit' "clean exit"
has "$m" 'VR_ShutdownInternal' "VR_Shutdown called"
[ -z "$(ls -A "$work/iptmp")" ] && ok "manifest files removed" || bad "left files behind: $(ls "$work/iptmp")"

echo "--- fc-input-probe: no IVRInput, signals, bad options, no SteamVR"
: >"$m"
TMPDIR="$work/iptmp" "$ip" --seconds 1 >"$work/ip2.out" 2>&1
rc=$?
[ "$rc" -eq 0 ] && ok "runs without IVRInput or devices" || bad "exit code $rc without IVRInput"
has "$work/ip2.out" 'IVRInput: not available' "missing IVRInput logged"
TMPDIR="$work/iptmp" OPENVR_MOCK_HANDS=1 "$ip" --seconds 30 >"$work/ip3.out" 2>&1 &
p=$!; cpids="$cpids $p"
sleep 1; kill -TERM "$p"; wait "$p"; rc=$?
[ "$rc" -eq 0 ] && ok "SIGTERM: exit code 0" || bad "SIGTERM: exit code $rc"
has "$work/ip3.out" 'stopped by signal' "SIGTERM: summary says so"
has "$work/ip3.out" 'clean exit' "SIGTERM: clean exit"
for args in "--seconds 0" "--seconds 601" "--hz 31" "--bogus"; do
    # shellcheck disable=SC2086
    "$ip" $args >/dev/null 2>&1; rc=$?
    [ "$rc" -eq 2 ] && ok "rejects $args" || bad "$args: exit code $rc"
done
OPENVR_MOCK_INITFAIL=1 "$ip" --seconds 1 >"$work/ip4.out" 2>&1; rc=$?
[ "$rc" -eq 3 ] && ok "VR_Init failure: exit code 3" || bad "VR_Init failure: exit code $rc"
has "$work/ip4.out" 'VR_Init failed: VRInitError_Init_NoServerForBackgroundApp' "VR_Init failure explained"

echo "--- fc-game-probe and tools/game-probe.py: buttons, aim and laser during a game"
gp="$work/b/bin/fc-game-probe"
readelf -d "$gp" | grep -q 'libstdc++' && bad "fc-game-probe: libstdc++ is linked statically" || ok "fc-game-probe: libstdc++ is linked statically"
for args in "" "--read legacy --panel" "--read action --seconds 301" "--read x"; do
    # shellcheck disable=SC2086
    "$gp" $args >/dev/null 2>&1; rc=$?
    [ "$rc" -eq 2 ] && ok "rejects '$args'" || bad "'$args': exit code $rc"
done
py="$here/../../tools/game-probe.py"
python3 "$py" --bin "$work/b/bin" >"$work/gp0.out" 2>&1; rc=$?
[ "$rc" -eq 3 ] && ok "game-probe.py: exit code 3 when SteamVR does not run" || bad "game-probe.py without SteamVR: exit code $rc"
cp "$(command -v sleep)" "$work/vrserver"
"$work/vrserver" 60 & server=$!
: >"$work/ws.script"; : >"$work/events"; : >"$m"; mkdir -p "$work/gptmp"
python3 "$here/fake-vrserver.py" "$work/port" "$work/ws.script" & ws=$!
cpids="$cpids $server $ws"
wait_for() { for _ in $(seq 100); do grep -Eq -- "$2" "$1" 2>/dev/null && return 0; sleep 0.1; done; bad "timed out waiting for: $2"; return 1; }
wait_for "$work/port" '^[0-9]+$'
TMPDIR="$work/gptmp" OPENVR_MOCK_HANDS=1 OPENVR_MOCK_NOQUIT=1 OPENVR_MOCK_EVENTS="$work/events" FC_VRSERVER_PORT="$(cat "$work/port")" \
    python3 "$py" --panel --seconds 30 --bin "$work/b/bin" --out "$work/gp.log" >"$work/gp.out" 2>&1 & gpid=$!
cpids="$cpids $gpid"
wait_for "$work/gp.log" 'PANEL shown'; wait_for "$work/gp.log" 'web +left hand'; wait_for "$work/gp.log" 'legacy +CTX'
sleep 1.3   # the left hand's first subscription is ignored, so the script has to ask again
press() { echo "btn $1 $2 1" >>"$work/events"; echo "$1 $3 1" >>"$work/ws.script"; sleep 0.15; echo "btn $1 $2 0" >>"$work/events"; echo "$1 $3 0" >>"$work/ws.script"; sleep 0.45; }
echo "scene 4242" >>"$work/events"; sleep 0.1
press left show /input/dpad_down/click
press left show /input/dpad_down/click
press right trigger /input/index_pinch/click
echo "aim left 1" >>"$work/events"; wait_for "$work/gp.log" 'LASER on left'
echo "actions 0" >>"$work/events"; press left show /input/dpad_down/click      # the laser has the input: actions go quiet
printf 'panel move 5 5\npanel down 10 20\npanel up 10 20\naim left 0\nactions 1\n' >>"$work/events"; wait_for "$work/gp.log" 'LASER off'
kill -TERM "$gpid"; wait "$gpid"; rc=$?
g="$work/gp.out"
[ "$rc" -eq 0 ] && ok "SIGTERM: both probes stop, exit code 0" || { bad "game-probe.py: exit code $rc"; cat "$g"; }
has "$g" '^  in the game +left D-pad down .* 2 +2 +0$' "in the game: 2 presses on web socket and actions, none on legacy"
has "$g" '^  in the game +right trigger .* 1 +1 +0$' "the tracked hand's pinch counts as the trigger"
has "$g" '^  in the game, laser on +left D-pad down .* 1 +0 +0$' "with the laser on only the web socket sees the press"
has "$g" '^Web socket: connected$' "web socket state in the summary"
has "$g" '^Aim: AIM works, left hand, ray from the pose action' "aim: hit found, source of the ray named"
has "$g" 'SUMMARY panel: laser 1 times, .* 1 mouse moves, 1 presses' "laser and panel events counted"
has "$work/gp.log" 'PANEL press button=1 .*at 10,20' "press on the panel logged"
hasnt "$work/gp.log" 'SECRET-SERIAL|MOCK-[0-9]' "no serial number in the log"
has "$m" 'UpdateActionState .*priority=0' "actions at normal priority: the game keeps its buttons"
[ "$(grep -c '^SetActionManifestPath' "$m")" -eq 1 ] && ok "the legacy process never loads an action manifest" || bad "action manifest loaded $(grep -c '^SetActionManifestPath' "$m") times"
has "$m" 'SetOverlayFlag handle=[0-9]+ flag=65536 on=1' "laser switched on for the panel"
hasnt "$m" '^SetOverlayRaw' "SetOverlayRaw is never called"
hasnt "$m" 'CreateDashboardOverlay' "no dashboard tab"
c1=$(lastline 'SetOverlayFlag handle=[0-9]+ flag=65536 on=0'); d1=$(lastline '^DestroyOverlay'); v1=$(lastline '^VR_ShutdownInternal')
[ -n "$c1" ] && [ -n "$d1" ] && [ "$c1" -lt "$d1" ] && [ "$d1" -lt "$v1" ] && ok "laser off, panel gone, then disconnect" || bad "teardown order ($c1 $d1 $v1)"
[ -z "$(ls -A "$work/gptmp")" ] && ok "manifest files removed" || bad "left files behind: $(ls "$work/gptmp")"

echo "--- fc-game-probe: SteamVR's server dies"
TMPDIR="$work/gptmp" OPENVR_MOCK_HANDS=1 OPENVR_MOCK_NOQUIT=1 "$gp" --read action --panel --seconds 20 >"$work/gp2.out" 2>&1 & p=$!
cpids="$cpids $p"
wait_for "$work/gp2.out" 'PANEL shown'
kill "$server"; wait "$server" 2>/dev/null; wait "$p"; rc=$?
[ "$rc" -eq 0 ] && ok "exit code 0" || bad "exit code $rc"
has "$work/gp2.out" "server is gone" "noticed and logged"
kill "$ws" 2>/dev/null

[ "$fail" -eq 0 ] && echo "vr-probe: all checks passed" || echo "vr-probe: FAILED"
exit "$fail"
