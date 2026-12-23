#!/usr/bin/env bash
# Frame Cord bootstrap (Phase 0).
#   curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/get.sh | bash
#
# While the repository is private, set FRAME_CORD_TOKEN to a GitHub
# fine-grained token with read-only "Contents" access to this repository.
#
# Downloads the Frame Cord tools into ~/.local/share/frame-cord-probe, runs the read-only
# device probe, then keeps watching for 15 minutes in the background so a
# game you start meanwhile shows up in the report. No sudo, no system changes.

set -euo pipefail

REPO="${FRAME_CORD_REPO:-DerTrolli/frame-cord}"
REF="${FRAME_CORD_REF:-main}"
# Its own folder: the installed app lives in ~/.local/share/frame-cord and must never be replaced by this.
DEST="$HOME/.local/share/frame-cord-probe"
WATCH_MIN="${FRAME_CORD_WATCH_MIN:-15}"

say() { printf '\033[1m[frame-cord]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[frame-cord] %s\033[0m\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl is missing."
command -v tar  >/dev/null || die "tar is missing."
[ "$(id -u)" -ne 0 ] || die "Run this as your normal user, not with sudo."
case "$WATCH_MIN" in ''|*[!0-9]*) die "FRAME_CORD_WATCH_MIN must be a number of minutes." ;; esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

say "Downloading $REPO ($REF)..."
if [ -n "${FRAME_CORD_TOKEN:-}" ]; then
  # The token goes in a 0600 config file, not on the command line (ps shows arguments).
  ( umask 077; printf 'header = "Authorization: Bearer %s"\n' "$FRAME_CORD_TOKEN" >"$tmp/curl.cfg" )
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 -K "$tmp/curl.cfg" \
    "https://api.github.com/repos/$REPO/tarball/$REF" -o "$tmp/src.tar.gz" \
    || die "Download failed. Check that the token can read $REPO."
else
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/$REF" -o "$tmp/src.tar.gz" \
    || die "Download failed. The repository may be private: set FRAME_CORD_TOKEN, or run tools/probe.sh directly."
fi

mkdir -p "$tmp/src"
# Listed first, so a tar failure stops here; grep reads to the end, since -q would break the pipe
# under pipefail and let an archive with links through.
listing="$(tar -tvzf "$tmp/src.tar.gz")" || die "Could not read the downloaded archive."
if printf '%s\n' "$listing" | grep '^[lh]' >/dev/null; then die "Download holds links; refusing to unpack it."; fi
tar --no-same-owner -xzf "$tmp/src.tar.gz" -C "$tmp/src" --strip-components=1
[ -f "$tmp/src/tools/probe.sh" ] || die "Download looks incomplete (tools/probe.sh missing)."

# Stop a watch left over from an earlier run before replacing files.
systemctl --user stop frame-cord-watch.service >/dev/null 2>&1 || true
rm -rf "$DEST.new"
mkdir -p "$(dirname "$DEST")"
cp -a "$tmp/src" "$DEST.new"
rm -rf "$DEST"
mv "$DEST.new" "$DEST"
chmod +x "$DEST"/tools/*.sh
say "Installed to $DEST"

say "Running the device check (usually under a minute)..."
"$DEST/tools/probe.sh" </dev/null

if command -v systemd-run >/dev/null; then
  if systemd-run --user --quiet --collect --unit=frame-cord-watch \
       --setenv=XDG_SESSION_TYPE --setenv=XDG_CURRENT_DESKTOP --setenv=WAYLAND_DISPLAY \
       "$DEST/tools/probe.sh" --watch "$WATCH_MIN"; then
    say "Watching for $WATCH_MIN minutes in the background."
    say "Start a game now and play for a few minutes."
  else
    say "Could not start background watch; run: $DEST/tools/probe.sh --watch $WATCH_MIN"
  fi
fi

cat <<EOF

Done. When you are finished (after about $WATCH_MIN minutes), send this file in the chat:
  $HOME/frame-cord-report.txt
Your user name and device name are replaced with <user> and <host> in it.
It also lists your installed games and audio devices: read it before you send it.
EOF
