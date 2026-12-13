#!/usr/bin/env bash
# Update the pinned Vesktop version in tools/try-vesktop.sh to the newest
# release (or the version given as $1). Prints the new version, or nothing
# if the pin is already current. Used by the weekly CI job.
set -euo pipefail

cd "$(dirname "$0")/.."
FILE="tools/try-vesktop.sh"
current="$(sed -n 's/^VESKTOP_VERSION="\(.*\)"/\1/p' "$FILE")"

if [ -n "${1:-}" ]; then
  latest="$1"
else
  latest="$(git ls-remote --tags --refs https://github.com/Vencord/Vesktop.git 'v*' \
    | sed 's|.*refs/tags/v||' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
fi
[ -n "$latest" ] || { echo "Could not find the latest Vesktop version." >&2; exit 1; }
[ "$latest" != "$current" ] || exit 0

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/v.tgz" \
  "https://github.com/Vencord/Vesktop/releases/download/v$latest/vesktop-$latest-arm64.tar.gz"
tar -tzf "$tmp/v.tgz" "vesktop-$latest-arm64/vesktop" >/dev/null
sha="$(sha256sum "$tmp/v.tgz" | cut -d' ' -f1)"

sed -i "s/^VESKTOP_VERSION=.*/VESKTOP_VERSION=\"$latest\"/; s/^VESKTOP_SHA256=.*/VESKTOP_SHA256=\"$sha\"/" "$FILE"
echo "$latest"
