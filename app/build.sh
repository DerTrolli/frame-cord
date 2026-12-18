#!/usr/bin/env bash
# Builds the Frame Cord app: upstream Vesktop at the pinned tag + our patch queue.
#
#   app/build.sh                 build the ARM64 tarball into app/out/
#   app/build.sh --check         apply patches, run upstream checks and our tests (no package)
#   app/build.sh --keep DIR      leave the patched source tree in DIR (for working on patches)
#   FC_SMOKE=1 app/build.sh      also launch the built app (needs an ARM64 host and xvfb-run)
#   FC_REQUIRE_PROBE=1           fail instead of skipping vr-probe and fc-overlay when they cannot be built here
#
# Tests in app/tests/run.sh need Playwright's Chromium (require('playwright') must resolve).
#
# vr-probe (app/vr-probe, SteamVR overlay probe) is built for ARM64 with cmake and added to the
# tarball next to frame-cord; on a non-arm64 host that needs aarch64-linux-gnu-g++, else it is skipped.
#
# Needs: git, node >= 22, pnpm (corepack enable), cmake + g++ (python3 for the vr-probe test).
# Works on x64 and arm64 hosts:
# electron-builder downloads the ARM64 Electron and Vesktop ships ARM64 prebuilt addons.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=/dev/null
. "$here/UPSTREAM"

mode=package
src=""
while [ $# -gt 0 ]; do
    case "$1" in
        --check) mode=check ;;
        --keep) src="$2"; shift ;;
        -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

if [ -z "$src" ]; then
    src=$(mktemp -d)
    trap 'rm -rf "$src"' EXIT
fi

echo "==> Vesktop $VESKTOP_TAG"
rm -rf "$src"
git -c advice.detachedHead=false clone -q --depth 1 --branch "$VESKTOP_TAG" https://github.com/Vencord/Vesktop.git "$src"
actual=$(git -C "$src" rev-parse HEAD)
if [ "$actual" != "$VESKTOP_COMMIT" ]; then
    echo "Tag $VESKTOP_TAG points to $actual, expected $VESKTOP_COMMIT. Refusing to build." >&2
    exit 1
fi

echo "==> Applying patches"
for p in "$here"/patches/*.patch; do
    echo "    $(basename "$p")"
    git -C "$src" apply --index --whitespace=nowarn "$p"
done

cd "$src"
# Our release version (app/VERSION) wins over the one in the patches
FC_VERSION=$(cat "$here/VERSION") node -e '
const fs = require("fs"); const p = JSON.parse(fs.readFileSync("package.json"));
p.version = process.env.FC_VERSION; fs.writeFileSync("package.json", JSON.stringify(p, null, 4) + "\n");'
echo "==> Frame Cord $(cat "$here/VERSION")"
echo "==> Installing dependencies"
pnpm install --frozen-lockfile --reporter=silent

echo "==> Upstream checks (lint, format, types)"
pnpm test

# The end-to-end tests run in Electron's own Chromium (it decodes H.264)
[ -x node_modules/electron/dist/electron ] || node node_modules/electron/install.js
echo "==> Frame Cord tests (headset view, hardware Go Live unit + end to end)"
"$here/tests/run.sh" "$src"

[ "$mode" = check ] && { echo "==> Patches apply and pass checks"; exit 0; }

echo "==> Building"
pnpm build
pnpm electron-builder --linux tar.gz --arm64 --publish never

echo "==> Bundling the installer (the app refreshes an old launcher from it)"
# Next to the frame-cord binary, as frame-cord-install.sh; see src/main/frameLauncher.ts.
bundle_tmp=$(mktemp -d)
for tb in dist/*-arm64.tar.gz; do
    tar -xzpf "$tb" -C "$bundle_tmp"
    top=$(find "$bundle_tmp" -mindepth 1 -maxdepth 1 -type d)
    [ "$(echo "$top" | wc -l)" -eq 1 ] && [ -e "$top/frame-cord" ] || { echo "unexpected tarball layout" >&2; exit 1; }
    install -m 755 "$here/../tools/install.sh" "$top/frame-cord-install.sh"
    install -m 644 "$here/assets/frame-cord.png" "$top/frame-cord.png"   # menu/Steam icon
    # Licences travel with the app: ours, the third-party list, and Electron's own files.
    install -m 644 "$here/../LICENSE" "$top/LICENSE.frame-cord.txt"
    install -m 644 "$here/../THIRD-PARTY-NOTICES.md" "$top/THIRD-PARTY-NOTICES.md"
    for lic in LICENSE.electron.txt LICENSES.chromium.html; do
        [ -e "$top/$lic" ] || { echo "$lic missing from the Electron build" >&2; exit 1; }
    done
    tar -C "$bundle_tmp" --owner=0 --group=0 -czf "$bundle_tmp/new.tar.gz" "$(basename "$top")"
    mv "$bundle_tmp/new.tar.gz" "$tb"
    tar -tzf "$tb" | grep -x "$(basename "$top")/frame-cord-install.sh" >/dev/null || { echo "installer missing from $tb" >&2; exit 1; }
    tar -tzf "$tb" | grep -x "$(basename "$top")/frame-cord.png" >/dev/null || { echo "icon missing from $tb" >&2; exit 1; }
    tar -tzf "$tb" | grep -x "$(basename "$top")/THIRD-PARTY-NOTICES.md" >/dev/null || { echo "notices missing from $tb" >&2; exit 1; }
done
rm -rf "$bundle_tmp"

echo "==> vr-probe (SteamVR overlay probe)"
probe_out=$(mktemp -d)
probe_rc=0
"$here/vr-probe/build.sh" "$probe_out" || probe_rc=$?
if [ "$probe_rc" -eq 0 ]; then
    "$here/vr-probe/add-to-tarball.sh" dist/*-arm64.tar.gz "$probe_out"
elif [ "$probe_rc" -eq 10 ] && [ -z "${FC_REQUIRE_PROBE:-}" ]; then
    echo "WARNING: vr-probe skipped; this tarball does not contain it" >&2
else
    echo "vr-probe build failed" >&2
    exit 1
fi
rm -rf "$probe_out"

echo "==> fc-overlay (SteamVR overlay helper)"
overlay_out=$(mktemp -d)
overlay_rc=0
"$here/fc-overlay/build.sh" "$overlay_out" || overlay_rc=$?
if [ "$overlay_rc" -eq 0 ]; then
    "$here/fc-overlay/add-to-tarball.sh" dist/*-arm64.tar.gz "$overlay_out"
elif [ "$overlay_rc" -eq 10 ] && [ -z "${FC_REQUIRE_PROBE:-}" ]; then
    echo "WARNING: fc-overlay skipped; this tarball does not contain it" >&2
else
    echo "fc-overlay build failed" >&2
    exit 1
fi
rm -rf "$overlay_out"

if [ -n "${FC_SMOKE:-}" ]; then
    echo "==> Launch test of the built app"
    # Run it without and with lean mode to see what lean mode saves
    FC_SMOKE_SKIP_LITE=1 FRAME_CORD_LEAN=0 FC_MEM_OUT="$src/mem-full" "$here/tests/smoke.sh" "$src/dist/linux-arm64-unpacked"
    FC_MEM_OUT="$src/mem-lean" FC_MEM_BUDGET_MB="${FC_MEM_BUDGET_MB:-1200}" \
        "$here/tests/smoke.sh" "$src/dist/linux-arm64-unpacked"
    read -r full_mb full_n <"$src/mem-full"
    read -r lean_mb lean_n <"$src/mem-lean"
    echo "==> Memory at the Discord login screen: $full_mb MB / $full_n processes without lean mode, $lean_mb MB / $lean_n processes with it"
fi

version=$(node -p 'require("./package.json").version')
mkdir -p "$here/out"
out="$here/out/frame-cord-$version-arm64.tar.gz"
cp dist/*-arm64.tar.gz "$out"
(cd "$here/out" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
echo "==> $out"
cat "$out.sha256"
