#!/usr/bin/env bash
# Runs the headsetView browser tests against a patched Vesktop tree.
#   app/tests/run.sh <patched-source-dir>
# Needs node >= 22, the tree's node_modules (esbuild), and playwright with Chromium.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "${1:?usage: run.sh <patched vesktop source dir>}" && pwd)
exec node "$here/run.mjs" "$src"
