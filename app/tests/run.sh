#!/usr/bin/env bash
# Runs the Frame Cord tests against a patched Vesktop tree.
#   app/tests/run.sh <patched-source-dir>
# 1. run.mjs   headsetView browser tests (Playwright Chromium)
# 2. unit.mjs  hardware Go Live: ffmpeg args, Annex B splitter, camera finder, encoder retry, worker logic
# 3. e2e.mjs   hardware Go Live end to end in Electron's Chromium (H.264) under xvfb
# Needs node >= 22, the tree's node_modules (esbuild, electron), ffmpeg with libx264, xvfb-run, playwright.
# 4. vr-probe.sh  the SteamVR overlay probe (app/vr-probe) against a mock libopenvr_api.so; needs cmake, g++, python3
# 5. overlay.sh  the SteamVR overlay helper (app/fc-overlay) + src/main/frameOverlay*.ts: unit, helper against the mock, Electron end to end
# 6. firstlaunch.mjs  the Frame Cord first-launch screen (static/views/first-launch.html) in Playwright Chromium
# 7. update/     the update button: core.mjs (version order, installer output, states, timer, clicks, calls, notice),
#                e2e.mjs (the real main module, preload and UI in Electron under xvfb, fake installer and launcher)
# 8. screens.mjs  settings page, Go Live picker, launch screen and About from the real files, in Playwright Chromium
# 9. launch.mjs   the launch screen in the real main process (Electron under xvfb, a local stand-in for discord.com); needs openssl
# 10. detail     detailed logging: detail-core.mjs (what may be written, made-up /proc and /sys, folding, figures of a call),
#                detail.mjs (the real app in Electron under xvfb with the switch on, a call with itself, made-up private data)
# Only run one part with PARTS="unit e2e" etc.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "${1:?usage: run.sh <patched vesktop source dir>}" && pwd)
parts=${PARTS:-"headset unit e2e probe overlay firstlaunch update screens launch detail"}
# these confuse Electron / the Node test processes
unset NODE_OPTIONS
rc=0
for p in $parts; do
    echo "=== $p"
    case $p in
        headset) node "$here/run.mjs" "$src" ;;
        unit) node "$here/unit.mjs" "$src" 2>&1 | grep -v '^\[FrameCord\]' ; [ "${PIPESTATUS[0]}" -eq 0 ] ;;
        e2e) node "$here/e2e.mjs" "$src" 2>&1 | grep -v -E 'dbus|ERROR:|agent-proxy|redirector.gvt1|Don.t test which|Use the Read tool|If a host that' ; [ "${PIPESTATUS[0]}" -eq 0 ] ;;
        probe) "$here/vr-probe.sh" ;;
        overlay) "$here/overlay.sh" "$src" ;;
        firstlaunch) node "$here/firstlaunch.mjs" "$src" ;;
        update)
            node "$here/update/core.mjs" "$src"
            u=$?
            node "$here/update/e2e.mjs" "$src" 2>&1 | grep -v -E 'dbus|ERROR:'
            [ "${PIPESTATUS[0]}" -eq 0 ] && [ "$u" -eq 0 ]
            ;;
        screens) node "$here/screens.mjs" "$src" ;;
        launch) node "$here/launch.mjs" "$src" ;;
        detail) node "$here/detail-core.mjs" "$src" && node "$here/detail.mjs" "$src" ;;
        *) echo "unknown part $p"; false ;;
    esac || rc=1
done
exit $rc
