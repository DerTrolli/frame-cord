#!/usr/bin/env bash
# Stand-in for tools/install.sh in the update tests. FAKE names the folder that steers it: `available` is the
# version online, `gate` lets a download finish, `fail` makes it fail. Every run is noted there.
APPS="$HOME/.local/share/frame-cord/app"
installed() { basename "$(readlink "$APPS/current")"; }
case "$1" in
  --version)
    echo "$0" >>"$FAKE/version-runs"
    printf 'installed=%s\navailable=%s\n' "$(installed)" "$(cat "$FAKE/available" 2>/dev/null || echo unknown)"
    ;;
  --update)
    trap '' PIPE   # like the real one: the app may quit
    echo "$0" >>"$FAKE/update-runs"
    v="$(cat "$FAKE/available")"
    echo "state=downloading version=$v"
    echo "progress=42"
    for _ in $(seq 600); do [ -e "$FAKE/gate" ] && break; sleep 0.05; done
    if [ -e "$FAKE/fail" ]; then echo "error=The download did not finish."; exit 1; fi
    echo "progress=100"
    mkdir -p "$APPS/$v"
    ln -sfn "$(installed)" "$APPS/previous"
    ln -sfn "$v" "$APPS/current"
    echo "state=installed version=$v"
    echo "$v" >>"$FAKE/finished"
    ;;
  *) exit 2 ;;
esac
