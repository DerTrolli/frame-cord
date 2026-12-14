#!/usr/bin/env bash
# Fetches the pinned OpenVR SDK files (headers/openvr.h, bin/linuxarm64/libopenvr_api.so, LICENSE)
# into a cache dir, verifying sha256, and prints that dir on stdout.
#   app/vr-probe/fetch-openvr.sh [--no-lib]    --no-lib: headers + license only (tests, x86 hosts)
# Cache: $FC_CACHE_DIR or ~/.cache/frame-cord (layout: openvr-<tag>/{openvr.h,libopenvr_api.so,LICENSE}).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=/dev/null
. "$here/OPENVR"
want_lib=1
[ "${1:-}" = "--no-lib" ] && want_lib=0

dir="${FC_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/frame-cord}/openvr-$OPENVR_TAG"
mkdir -p "$dir"
base="https://raw.githubusercontent.com/ValveSoftware/openvr/$OPENVR_TAG"

# fetch <url path> <file> <sha256>
fetch() {
    local f="$dir/$2"
    if [ -f "$f" ] && [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$3" ]; then return 0; fi
    curl -fsSL --retry 3 -o "$f.tmp" "$base/$1" >&2
    if [ "$(sha256sum "$f.tmp" | cut -d' ' -f1)" != "$3" ]; then
        rm -f "$f.tmp"
        echo "sha256 mismatch for $1 at OpenVR $OPENVR_TAG; refusing to use it." >&2
        exit 1
    fi
    mv "$f.tmp" "$f"
}
fetch headers/openvr.h openvr.h "$OPENVR_SHA_HEADER"
fetch LICENSE LICENSE "$OPENVR_SHA_LICENSE"
[ "$want_lib" = 1 ] && fetch bin/linuxarm64/libopenvr_api.so libopenvr_api.so "$OPENVR_SHA_LIB_ARM64"
echo "$dir"
