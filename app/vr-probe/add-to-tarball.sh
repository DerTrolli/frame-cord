#!/usr/bin/env bash
# Adds vr-probe, libopenvr_api.so and the OpenVR license next to the frame-cord binary inside the
# electron-builder tarball (its single top directory), in place, then checks the tarball lists them.
#   app/vr-probe/add-to-tarball.sh <tarball.tar.gz> <dir with the vr-probe build outputs>
set -euo pipefail
tarball=$(readlink -f "${1:?usage: add-to-tarball.sh <tarball> <probe dir>}")
probe=$(cd "${2:?usage: add-to-tarball.sh <tarball> <probe dir>}" && pwd)
files="vr-probe fc-input-probe libopenvr_api.so LICENSE.openvr.txt"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzpf "$tarball" -C "$work"
top=$(find "$work" -mindepth 1 -maxdepth 1 -type d)
[ "$(echo "$top" | wc -l)" -eq 1 ] && [ -e "$top/frame-cord" ] || { echo "unexpected tarball layout" >&2; exit 1; }
for f in $files; do cp "$probe/$f" "$top/$f"; done
chmod 755 "$top/vr-probe" "$top/fc-input-probe"
chmod 644 "$top/libopenvr_api.so" "$top/LICENSE.openvr.txt"
tar -C "$work" --owner=0 --group=0 -czf "$work/new.tar.gz" "$(basename "$top")"
mv "$work/new.tar.gz" "$tarball"

listing=$(tar -tzf "$tarball")
for f in $files; do
    echo "$listing" | grep -x "$(basename "$top")/$f" >/dev/null || { echo "$f missing from $tarball" >&2; exit 1; }
done
echo "vr-probe files are in $(basename "$tarball")"
