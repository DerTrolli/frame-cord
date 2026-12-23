#!/usr/bin/env bash
# Update the pinned Vesktop version in tools/try-vesktop.sh (version + tarball
# checksum) and app/UPSTREAM (tag + commit) to the newest release (or the
# version given as $1). Prints the new version, or nothing if both pins are
# already current. Used by the weekly CI job.
set -euo pipefail

cd "$(dirname "$0")/.."
FILE="tools/try-vesktop.sh"
UPSTREAM="app/UPSTREAM"
current="$(sed -n 's/^VESKTOP_VERSION="\(.*\)"/\1/p' "$FILE")"
current_tag="$(sed -n 's/^VESKTOP_TAG=//p' "$UPSTREAM")"

if [ -n "${1:-}" ]; then
  latest="$1"
else
  latest="$(git ls-remote --tags --refs https://github.com/Vencord/Vesktop.git 'v*' \
    | sed 's|.*refs/tags/v||' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
fi
[ -n "$latest" ] || { echo "Could not find the latest Vesktop version." >&2; exit 1; }
if [ "$latest" = "$current" ] && [ "v$latest" = "$current_tag" ]; then exit 0; fi

# Resolve the tag to a commit (the peeled ^{} entry for annotated tags).
commit="$(git ls-remote https://github.com/Vencord/Vesktop.git "refs/tags/v$latest^{}" "refs/tags/v$latest" \
  | awk '$2 ~ /\^\{\}$/ {p=$1} $2 !~ /\^\{\}$/ {t=$1} END {print p ? p : t}')"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Could not resolve tag v$latest to a commit." >&2; exit 1; }

if [ "$latest" != "$current" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --retry 3 -o "$tmp/v.tgz" \
    "https://github.com/Vencord/Vesktop/releases/download/v$latest/vesktop-$latest-arm64.tar.gz" \
    || { echo "Vesktop v$latest is out, but its ARM64 file cannot be downloaded (yet)." >&2; exit 1; }
  tar -tzf "$tmp/v.tgz" "vesktop-$latest-arm64/vesktop" >/dev/null
  sha="$(sha256sum "$tmp/v.tgz" | cut -d' ' -f1)"
  sed -i "s/^VESKTOP_VERSION=.*/VESKTOP_VERSION=\"$latest\"/; s/^VESKTOP_SHA256=.*/VESKTOP_SHA256=\"$sha\"/" "$FILE"
fi

sed -i "s/^VESKTOP_TAG=.*/VESKTOP_TAG=v$latest/; s/^VESKTOP_COMMIT=.*/VESKTOP_COMMIT=$commit/" "$UPSTREAM"
echo "$latest"
