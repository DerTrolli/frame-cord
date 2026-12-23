#!/usr/bin/env bash
# Builds the ARM64 vr-probe with the pinned OpenVR SDK.
#   app/vr-probe/build.sh <outdir>
# Writes vr-probe, fc-input-probe, fc-game-probe, libopenvr_api.so (ARM64, from the SDK) and LICENSE.openvr.txt to <outdir>.
# Native on an arm64 host; cross-compiled with aarch64-linux-gnu-g++ elsewhere. Without a usable
# compiler it exits 10 (nothing built) so that the caller can decide whether that is fatal.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:?usage: build.sh <outdir>}

cross=()
if [ "$(uname -m)" != aarch64 ]; then
    if command -v aarch64-linux-gnu-g++ >/dev/null 2>&1; then
        cross=(-DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_CXX_COMPILER=aarch64-linux-gnu-g++)
    else
        echo "vr-probe: not an arm64 host and no aarch64-linux-gnu-g++ for cross-compiling" >&2
        exit 10
    fi
fi
command -v cmake >/dev/null 2>&1 || { echo "vr-probe: cmake not found" >&2; exit 10; }

openvr=$("$here/fetch-openvr.sh")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cmake -S "$here" -B "$work" -DVR_PROBE_OPENVR_DIR="$openvr" "${cross[@]}" >"$work/cmake.log" 2>&1 \
    && cmake --build "$work" >>"$work/cmake.log" 2>&1 || { cat "$work/cmake.log" >&2; exit 1; }

mkdir -p "$out"
cp "$work/bin/vr-probe" "$out/vr-probe"
cp "$work/bin/fc-input-probe" "$out/fc-input-probe"
cp "$work/bin/fc-game-probe" "$out/fc-game-probe"   # for tests on the headset, not part of the release
cp "$openvr/libopenvr_api.so" "$out/libopenvr_api.so"
cp "$openvr/LICENSE" "$out/LICENSE.openvr.txt"
file_out=$(file -b "$out/vr-probe" 2>/dev/null || true)
echo "vr-probe built: ${file_out:-$out/vr-probe}"
