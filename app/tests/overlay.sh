#!/usr/bin/env bash
# Tests the SteamVR overlay (phases 1 and 2): app/fc-overlay (C++ helper), src/main/frameOverlay*.ts and the page side
# (src/renderer/frame/overlay*.ts).
#   app/tests/overlay.sh <patched-source-dir>
# Builds the helper against the mock libopenvr_api.so (needs cmake, g++, python3, curl for the pinned
# OpenVR header, libvulkan-dev; the Vulkan path runs on Mesa lavapipe: apt install mesa-vulkan-drivers),
# then runs, from app/tests/overlay/:
#   core.mjs      pure logic of frameOverlayCore.ts (layout, protocol, backoff, input mapping, keyboard ops, gating)
#   renderer.mjs  the page side in plain Node: focus tracking for the keyboard, Discord lookups for the call bar
#   window-test   the floating window's rules (laser, moving, wrist buttons, settings) and its button strips, in
#                 plain C++ without SteamVR
#   helper.mjs    the helper alone, with a script playing Electron (frames, dirty rectangles, hidden, input,
#                 keyboard, call bar drawing and clicks, restart, exit order, failure exit codes)
#   floating.mjs  the floating window and the wrist buttons: the helper in a scripted world with a head, two hands and a
#                 laser (every state in docs/OVERLAY-WINDOW.md, both button sources, tracking loss, crashes, quitting)
#   e2e.mjs       real Electron (offscreen window, xvfb) + the helper + the mock: frames arrive, a scripted
#                 click and scroll reach the page, keyboard show/hide and typed characters, call bar state and
#                 button actions, restart (also with a hung main process), hidden stops painting, helper death
#                 -> restart, stop
# PARTS="core renderer window helper floating e2e" selects parts. FC_OVERLAY_BIN_DIR=<dir> reuses an existing mock build.
# FC_SANITIZE=1 builds helper, mock and window-test with -fsanitize=address,undefined.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "${1:?usage: overlay.sh <patched vesktop source dir>}" && pwd)
parts=${PARTS:-"core renderer window helper floating e2e"}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

bin=${FC_OVERLAY_BIN_DIR:-}
sanitize=()
[ "${FC_SANITIZE:-0}" = 1 ] && sanitize=("-fsanitize=address,undefined" -fno-sanitize-recover=undefined -g)
case " $parts " in *" helper "*|*" floating "*|*" e2e "*)
    if [ -z "$bin" ]; then
        echo "--- build fc-overlay + mock"
        openvr=$("$here/../vr-probe/fetch-openvr.sh" --no-lib) || { echo "FAIL cannot fetch OpenVR headers"; exit 1; }
        if ! { cmake -S "$here/../fc-overlay" -B "$work/b" -DFC_OVERLAY_OPENVR_DIR="$openvr" -DFC_OVERLAY_MOCK=ON -DCMAKE_CXX_FLAGS="${sanitize[*]}" >"$work/cmake.log" 2>&1 \
                && cmake --build "$work/b" >>"$work/cmake.log" 2>&1; }; then
            cat "$work/cmake.log"
            echo "FAIL build"
            exit 1
        fi
        bin="$work/b/bin"
        [ -x "$bin/fc-overlay" ] && [ -f "$bin/libopenvr_api.so" ] || { echo "FAIL build outputs missing"; exit 1; }
        readelf -d "$bin/fc-overlay" | grep -Eq 'RUNPATH.*\$ORIGIN|RPATH.*\$ORIGIN' && echo "  ok   rpath is \$ORIGIN" || { echo "  FAIL rpath is \$ORIGIN"; exit 1; }
        readelf -d "$bin/fc-overlay" | grep -q 'libstdc++' && { echo "  FAIL libstdc++ is linked statically"; exit 1; } || echo "  ok   libstdc++ is linked statically"
    fi
    ;;
esac

rc=0
for p in $parts; do
    echo "=== overlay $p"
    case $p in
        core) node "$here/overlay/core.mjs" "$src" || rc=1 ;;
        renderer) node "$here/overlay/renderer.mjs" "$src" || rc=1 ;;
        window)
            openvr=$("$here/../vr-probe/fetch-openvr.sh" --no-lib) || { echo "FAIL cannot fetch OpenVR headers"; exit 1; }
            if g++ -std=c++17 -O1 -Wall -Wextra -Werror "${sanitize[@]}" -isystem "$openvr" "$here/overlay/window-test.cpp" -o "$work/window-test"; then
                "$work/window-test" || rc=1
            else
                echo "FAIL build window-test"
                rc=1
            fi
            ;;
        helper) node "$here/overlay/helper.mjs" "$bin" || rc=1 ;;
        floating) node "$here/overlay/floating.mjs" "$bin" || rc=1 ;;
        e2e) node "$here/overlay/e2e.mjs" "$src" "$bin" 2>&1 | grep -v -E 'dbus|ERROR:|agent-proxy|redirector.gvt1|Don.t test which|Use the Read tool|If a host that'; [ "${PIPESTATUS[0]}" -eq 0 ] || rc=1 ;;
        *) echo "unknown overlay part $p"; rc=1 ;;
    esac
done
exit $rc
