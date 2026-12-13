#!/usr/bin/env bash
# Builds the Frame Cord app: upstream Vesktop at the pinned tag + our patch queue.
#
#   app/build.sh                 build the ARM64 tarball into app/out/
#   app/build.sh --check         apply patches and run upstream's tests only (no package)
#   app/build.sh --keep DIR      leave the patched source tree in DIR (for working on patches)
#
# Needs: git, node >= 22, pnpm (corepack enable). Works on x64 and arm64 hosts:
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
        -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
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

[ "$mode" = check ] && { echo "==> Patches apply and pass checks"; exit 0; }

echo "==> Building"
pnpm build
pnpm electron-builder --linux tar.gz --arm64 --publish never

version=$(node -p 'require("./package.json").version')
mkdir -p "$here/out"
out="$here/out/frame-cord-$version-arm64.tar.gz"
cp dist/*-arm64.tar.gz "$out"
(cd "$here/out" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
echo "==> $out"
cat "$out.sha256"
