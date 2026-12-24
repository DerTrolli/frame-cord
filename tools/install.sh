#!/usr/bin/env bash
# Frame Cord installer and launcher setup for the Steam Frame (SteamOS ARM64).
#
# Installs the latest Frame Cord release from GitHub, keeps the previous
# version for rollback, and writes a launcher (~/.local/bin/frame-cord) that
# checks for updates in the background each time it starts.
#
# Usage:
#   install.sh                 install or update to the latest release
#   install.sh --from FILE     install a local frame-cord-<version>-arm64.tar.gz
#                              (uses FILE.sha256 next to it, if present)
#   install.sh --rollback      switch back to the previous version
#   install.sh --no-autostart  do not start Frame Cord at login
#   install.sh --autostart     start Frame Cord at login again (a first install does that anyway;
#                              later runs keep your choice)
#   install.sh --update        what the app's Update button runs: not interactive, no colours, keeps
#                              your autostart choice, also installs a version you rolled back from.
#                              Prints "state=downloading version=X", "progress=0..100",
#                              "state=installed version=X", "state=current version=X" or
#                              "error=<sentence>"; exit 0 or 1.
#   install.sh --remove        remove everything this script added
#   install.sh --check         health report to paste into a GitHub issue (read-only,
#                              works offline; common personal data is removed, names can
#                              remain). Also saved to ~/.local/share/frame-cord/check.txt.
#                              Exit 1 on a problem.
#   install.sh --window-check  start test of the SteamVR window (beta), for before you use it in
#                              the headset: SteamVR must run and no call. Starts Frame Cord with the
#                              window for 45 s, closes it and says "Passed" or "Problem: ...".
#                              Never starts SteamVR. Exit 1 on a problem.
#   install.sh --version       print "installed=<version|none>" and "available=<version|unknown>"
#                              (a quick release check, offline-safe; for the Trolli Tools menu and the app)
#   install.sh --yes           non-interactive (for the Trolli Tools menu): no banner,
#                              no next-steps block, never reads stdin
#
# While the repository is private, set FRAME_CORD_TOKEN to a GitHub token with
# read access to it. It is saved (mode 600) so the launcher can check for
# updates. Other settings:
#   FRAME_CORD_REPO     default DerTrolli/frame-cord
#   FRAME_CORD_API      default https://api.github.com
#   FRAME_CORD_UPDATE=0 stop the launcher from checking for updates
#   NO_COLOR / FRAME_CORD_NO_COLOR=1  plain output (colour is used on a terminal only)
#
# Layout under ~/.local/share/frame-cord:
#   app/<version>/  installed versions    app/current, app/previous  symlinks
#   install.sh      copy of this script (used by the launcher to update)
#   token           saved token (mode 600)       launcher.log   log file
#   check.txt       last --check report

set -u
export LC_ALL=C
# Started from Steam we inherit its library paths; curl, python3 and ffmpeg are the system's.
unset LD_LIBRARY_PATH LD_PRELOAD

REPO="${FRAME_CORD_REPO:-DerTrolli/frame-cord}"
API="${FRAME_CORD_API:-https://api.github.com}"
API="${API%/}"

BASE="$HOME/.local/share/frame-cord"
APPS="$BASE/app"
TOKEN_FILE="$BASE/token"
SKIP_FILE="$BASE/skip-version"
LOG="$BASE/launcher.log"
SELF_COPY="$BASE/install.sh"
BIN="$HOME/.local/bin/frame-cord"
MENU_FILE="$HOME/.local/share/applications/frame-cord.desktop"
AUTOSTART_FILE="$HOME/.config/autostart/frame-cord.desktop"
# Same names as tools/try-vesktop.sh uses, so --remove from either restores it.
OLD_AUTOSTART="$HOME/.config/autostart/vesktop.desktop"
OLD_AUTOSTART_BACKUP="$OLD_AUTOSTART.frame-cord-disabled"

# Temp dirs removed on any exit (die, signal, normal return).
CLEAN_DL=""
CLEAN_UNPACK=""
cleanup() {
  [ -n "$CLEAN_DL" ] && rm -rf "$CLEAN_DL"
  [ -n "$CLEAN_UNPACK" ] && rm -rf "$CLEAN_UNPACK"
  [ -n "$METER_PID" ] && kill "$METER_PID" 2>/dev/null
  return 0
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

QUIET=0
UPDATE=0       # --update: the app reads stdout, see emit()
METER_PID=""   # the progress printer of --update
# Output follows the Trolli Tools terminal style (frame-hand-tests docs/STYLE.md, section 14).
# The block between the markers is a verbatim copy of frame-hand-tests trolli-tools/lib/style.sh
# (this installer runs as one file through curl | bash, so it cannot source it). Change it there, then copy.
TT_TAG=frame-cord
[ "${FRAME_CORD_NO_COLOR:-}" = 1 ] && TT_NO_COLOR=1
# >>> trolli-tools style v1
TT_STYLE_VERSION=1
: "${TT_TAG:=trolli-tools}"

tt_style_init() {
  TT_B='' TT_D='' TT_A='' TT_G='' TT_N=''
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TT_NO_COLOR:-0}" != 1 ] && [ "${TERM:-dumb}" != dumb ]; then
    TT_B=$'\033[1m'; TT_D=$'\033[2m'; TT_N=$'\033[0m'
    case "${COLORTERM:-}" in
      truecolor|24bit) TT_A=$'\033[38;2;255;153;51m'; TT_G=$'\033[38;2;62;168;104m' ;;
      *)               TT_A=$'\033[38;5;215m';        TT_G=$'\033[38;5;71m' ;;   # nearest 256-colour entries
    esac
  fi
}
tt_style_init

tt_say()  { printf '%s\n' "$*"; }
tt_head() { printf '%s%s%s%s\n' "$TT_B" "$TT_A" "$*" "$TT_N"; }
tt_info() { printf '%s[%s]%s %s\n' "$TT_B" "$TT_TAG" "$TT_N" "$*"; }
tt_dim()  { printf '%s%s%s\n' "$TT_D" "$*" "$TT_N"; }
tt_ok()   { printf '%s[%s]%s %sDone:%s %s\n' "$TT_B" "$TT_TAG" "$TT_N" "$TT_G" "$TT_N" "$*"; }
tt_warn() { printf '%s[%s]%s %sNote:%s %s\n' "$TT_B" "$TT_TAG" "$TT_N" "$TT_A" "$TT_N" "$*" >&2; }
tt_die()  { printf '%s[%s]%s %s%sProblem:%s %s\n' "$TT_B" "$TT_TAG" "$TT_N" "$TT_B" "$TT_A" "$TT_N" "$*" >&2; exit 1; }
tt_ask()  { printf '%s%s%s' "$TT_A" "$*" "$TT_N"; }
# <<< trolli-tools style v1
: "$TT_STYLE_VERSION"   # read by check-sync tooling; keeps shellcheck quiet outside the block
ACC="$TT_A" GRN="$TT_G" DIM="$TT_D" RST="$TT_N"
say() { [ "$QUIET" = 1 ] || tt_info "$*"; }
ok() { [ "$QUIET" = 1 ] || tt_ok "$*"; }
warn() { [ "$QUIET" = 1 ] || tt_warn "$*"; }
dim() { [ "$QUIET" = 1 ] || tt_dim "$*"; }
# A line for the app (--update). The app may be gone: a failed write must not end the install.
emit() { printf '%s\n' "$*" 2>/dev/null; return 0; }
# die MESSAGE [SENTENCE]: SENTENCE is what --update reports when MESSAGE names a path or is longer.
die() {
  log "ERROR: $1"
  [ "$UPDATE" = 1 ] && emit "error=${2:-$1}"
  tt_die "$1"
}
log() {
  mkdir -p "$BASE" 2>/dev/null || return 0
  if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 200000 ]; then
    tail -n 500 "$LOG" >"$LOG.tmp" 2>/dev/null && mv -f "$LOG.tmp" "$LOG"
  fi
  printf '%s installer: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG" 2>/dev/null
  return 0
}
have() { command -v "$1" >/dev/null 2>&1; }

# ---- version and symlink helpers -------------------------------------------

valid_version() {
  case "$1" in
    ''|*[!0-9A-Za-z._+-]*|.*|*..*) return 1 ;;
    [0-9]*) return 0 ;;
  esac
  return 1
}

# Up to frame.25 a version was called after Vesktop's (1.7.3-frame.25). Since then we count on
# our own (0.26.0), so an old name counts as 0.N.0; otherwise 0.26.0 would look older.
version_key() {
  case "$1" in
    *-frame.[0-9]*) printf '%s\n' "$1" | sed -E 's/^.*-frame\.([0-9]+)/0.\1.0/' ;;
    *) printf '%s\n' "$1" ;;
  esac
}

# version_gt A B: true when A is strictly newer than B (version sort, so 0.10.0 is newer than 0.9.0).
version_gt() {
  local a b
  a="$(version_key "$1")" b="$(version_key "$2")"
  [ "$a" != "$b" ] || return 1
  [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -n 1)" = "$a" ]
}

previous_version() {
  local t
  t="$(readlink "$APPS/previous" 2>/dev/null)" || return 1
  basename "$t"
}

current_version() {
  local t
  t="$(readlink "$APPS/current" 2>/dev/null)" || return 1
  basename "$t"
}

# Point symlink $1 at version $2 atomically.
set_link() {
  local name="$1" ver="$2"
  ln -sfn "$ver" "$APPS/.$name.new" && mv -T -f "$APPS/.$name.new" "$APPS/$name"
}

# The version folders that a process of yours runs from (the app, its helpers, the overlay).
running_versions() {
  local root exe
  root="$(readlink -f "$APPS")" || return 0
  readlink /proc/[0-9]*/exe 2>/dev/null | while IFS= read -r exe; do
    case "$exe" in "$root"/[!.]*/*) exe="${exe#"$root"/}"; printf '%s\n' "${exe%%/*}" ;; esac
  done | sort -u
}

# Make version $1 the current one; the old current becomes "previous".
activate() {
  local new="$1" old keep running v
  old="$(current_version || true)"
  running="$(running_versions)"
  if [ -n "$old" ] && [ "$old" != "$new" ]; then
    # A second install while the app runs: the outgoing version never started, so rollback stays
    # with the one that runs (unless that is one you rolled back from).
    keep="$old"
    if ! printf '%s\n' "$running" | grep -qxF -- "$old"; then
      for v in $running; do
        [ "$v" = "$new" ] || [ "$v" = "$(cat "$SKIP_FILE" 2>/dev/null)" ] || keep="$v"
      done
    fi
    set_link previous "$keep" || return 1
  fi
  set_link current "$new" || return 1
  # Remove stale unpack dirs from interrupted installs (we hold the lock and
  # our own unpack dir is already gone).
  local keep_prev d
  for d in "$APPS"/.unpack.*; do
    [ -d "$d" ] && rm -rf "$d"
  done
  # Keep only current, previous and what is running right now: the app restarts its helpers from its
  # folder (this also drops any leftover $ver.old).
  keep_prev="$(basename "$(readlink "$APPS/previous" 2>/dev/null || echo .)")"
  for d in "$APPS"/*; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    d="$(basename "$d")"
    [ "$d" = "$new" ] || [ "$d" = "$keep_prev" ] || printf '%s\n' "$running" | grep -qxF -- "$d" \
      || rm -rf "${APPS:?}/$d"
  done
  log "now on version $new (previous: ${old:-none})"
  return 0
}

# ---- installing a tarball ---------------------------------------------------

# install_tarball TARBALL EXPECTED_SHA256_OR_EMPTY VERSION
install_tarball() {
  local tarball="$1" want="$2" ver="$3" got tmp top
  valid_version "$ver" || die "Unsafe version string: $ver" "The downloaded version name is not valid."
  if [ -n "$want" ]; then
    got="$(sha256sum "$tarball" | cut -d' ' -f1)"
    [ "$got" = "$want" ] || die "Checksum mismatch for version $ver, download discarded." \
      "The download was damaged, so it was not installed."
    ok "Checksum OK."
  else
    warn "No checksum available, skipping verification."
  fi
  if tar -tzf "$tarball" 2>/dev/null | grep -qE '(^/|(^|/)\.\.(/|$))'; then
    die "Tarball contains unsafe paths, refusing to unpack." "The downloaded update is not safe to unpack."
  fi
  mkdir -p "$APPS"
  tmp="$(mktemp -d "$APPS/.unpack.XXXXXX")" || die "Cannot create a temporary directory in $APPS." "Frame Cord could not write to its folder."
  CLEAN_UNPACK="$tmp"
  tar -xzf "$tarball" -C "$tmp" || die "Could not unpack the tarball." "The downloaded update could not be unpacked."
  top="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [ -z "$top" ] || [ ! -f "$top/frame-cord" ]; then
    die "The tarball has no frame-cord executable in its top directory." "The downloaded update is not complete."
  fi
  chmod +x "$top/frame-cord"
  # Move any existing copy aside; it is deleted only after activation worked.
  local aside=""
  rm -rf "${APPS:?}/$ver.old"
  if [ -e "$APPS/$ver" ] || [ -L "$APPS/$ver" ]; then
    aside="$APPS/$ver.old"
    mv "$APPS/$ver" "$aside" || die "Could not move the existing version $ver aside." "Frame Cord could not write to its folder."
  fi
  if ! mv "$top" "$APPS/$ver"; then
    [ -n "$aside" ] && mv "$aside" "$APPS/$ver"
    die "Could not move the new version into place." "Frame Cord could not write to its folder."
  fi
  rm -rf "$tmp"
  CLEAN_UNPACK=""
  if ! activate "$ver"; then
    rm -rf "${APPS:?}/$ver"
    [ -n "$aside" ] && mv "$aside" "$APPS/$ver"
    die "Could not switch to version $ver; kept the old one." "Frame Cord could not switch to the new version."
  fi
  [ -z "$aside" ] || rm -rf "$aside"
  ok "Installed version $ver."
}

# ---- GitHub access ----------------------------------------------------------

load_token() {
  if [ -z "${FRAME_CORD_TOKEN:-}" ] && [ -r "$TOKEN_FILE" ]; then
    FRAME_CORD_TOKEN="$(head -n 1 "$TOKEN_FILE")"
  fi
  return 0
}

# gh_get URL OUTFILE ACCEPT MAXTIME   (the token never appears on the command line)
gh_get() {
  local url="$1" out="$2" accept="$3" max="$4"
  local cfg
  cfg="$(mktemp)" || return 1
  {
    printf 'header = "Accept: %s"\n' "$accept"
    printf 'header = "X-GitHub-Api-Version: 2022-11-28"\n'
    [ -n "${FRAME_CORD_TOKEN:-}" ] && printf 'header = "Authorization: Bearer %s"\n' "$FRAME_CORD_TOKEN"
  } >"$cfg"
  # 9>&-: a killed installer must not leave its update lock held by a lingering curl
  # https only (the token header must never go out in clear), http only for a loopback test server
  local proto="=https"
  case "$API" in http://127.0.0.1:*|http://localhost:*) proto="=http,https" ;; esac
  curl -fsSL --proto "$proto" --proto-redir "$proto" --connect-timeout 5 --max-time "$max" -K "$cfg" "$url" -o "$out" 2>/dev/null 9>&-
  local rc=$?
  rm -f "$cfg"
  return $rc
}

# Download tools/install.sh from the repo into SELF_COPY (used when piped into bash).
fetch_self() {
  local max="${1:-30}" tmp
  # Same directory as SELF_COPY so the mv is an atomic rename (/tmp is another filesystem
  # on SteamOS, where mv would rewrite the running script in place).
  mkdir -p "$BASE" && tmp="$(mktemp "$BASE/.install.sh.XXXXXX")" || return 1
  if gh_get "$API/repos/$REPO/contents/tools/install.sh" "$tmp" "application/vnd.github.raw" "$max" \
    && head -n 1 "$tmp" | grep -q '^#!' && bash -n "$tmp" \
    && bash "$tmp" --help </dev/null >/dev/null 2>&1; then
    chmod 755 "$tmp" && mv -f "$tmp" "$SELF_COPY"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# Fill LATEST_VERSION, LATEST_TARBALL_URL, LATEST_SHA_URL, LATEST_SIZE for the newest app-v release.
find_latest() {
  local dir="$1" max="$2" rel
  rel="$dir/release.json"
  gh_get "$API/repos/$REPO/releases/latest" "$rel" "application/vnd.github+json" "$max" || return 1
  if ! parse_release "$rel"; then
    # "latest" can be a different kind of release; look through the list.
    gh_get "$API/repos/$REPO/releases?per_page=30" "$rel" "application/vnd.github+json" "$max" || return 1
    parse_release "$rel" || return 1
  fi
  return 0
}

parse_release() {
  have python3 || return 1
  local out
  out="$(python3 -I -c '
import json, sys
try:
    data = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(1)
rels = data if isinstance(data, list) else [data]
for r in rels:
    tag = str(r.get("tag_name", ""))
    if not tag.startswith("app-v") or r.get("draft") or r.get("prerelease"):
        continue
    ver = tag[5:]
    tar = sha = ""
    size = 0
    for a in r.get("assets", []):
        if a.get("name") == "frame-cord-%s-arm64.tar.gz" % ver:
            tar = a.get("url", "")
            size = a.get("size") if isinstance(a.get("size"), int) else 0
        elif a.get("name") == "frame-cord-%s-arm64.tar.gz.sha256" % ver:
            sha = a.get("url", "")
    if tar:
        print(ver); print(tar); print(sha); print(size)
        sys.exit(0)
sys.exit(1)
' "$1")" || return 1
  LATEST_VERSION="$(printf '%s\n' "$out" | sed -n 1p)"
  LATEST_TARBALL_URL="$(printf '%s\n' "$out" | sed -n 2p)"
  LATEST_SHA_URL="$(printf '%s\n' "$out" | sed -n 3p)"
  LATEST_SIZE="$(printf '%s\n' "$out" | sed -n 4p)"
  valid_version "$LATEST_VERSION"
}

# --update: print "progress=N" (0..99) while FILE grows towards TOTAL bytes.
progress_meter() {
  local file="$1" total="$2" got p last=""
  while kill -0 "$$" 2>/dev/null; do
    got="$(stat -c %s "$file" 2>/dev/null || echo 0)"
    p=$((got * 100 / total))
    [ "$p" -le 99 ] || p=99
    [ "$p" = "$last" ] || { emit "progress=$p"; last="$p"; }
    sleep 0.3
  done
}

# Download the release tarball to $1, with progress lines for --update.
download_tarball() {
  local out="$1" rc size="${LATEST_SIZE:-0}"
  case "$size" in ''|*[!0-9]*) size=0 ;; esac
  if [ "$UPDATE" = 1 ] && [ "$size" -gt 0 ]; then
    progress_meter "$out" "$size" 9>&- &
    METER_PID=$!
  fi
  gh_get "$LATEST_TARBALL_URL" "$out" "application/octet-stream" 900
  rc=$?
  if [ -n "$METER_PID" ]; then
    kill "$METER_PID" 2>/dev/null
    wait "$METER_PID" 2>/dev/null
    METER_PID=""
    [ "$rc" != 0 ] || emit "progress=100"
  fi
  return $rc
}

# Download and install the latest release. $1 = max seconds for the metadata call.
# $2 = "background" for quiet mode (returns instead of exiting on "no network"), "update" for --update.
# Sets INSTALL_RESULT (installed or current) and INSTALL_VERSION.
install_latest() {
  local meta_max="$1" mode="$2" tmp want cur prev
  INSTALL_RESULT="" INSTALL_VERSION=""
  have curl || die "curl is missing."
  have python3 || die "python3 is missing."
  load_token
  tmp="$(mktemp -d)" || die "Cannot create a temporary directory."
  CLEAN_DL="$tmp"
  if ! find_latest "$tmp" "$meta_max"; then
    if [ "$mode" = background ]; then
      log "update check: no release information (offline, no access, or none published)"
      return 0
    fi
    die "Could not read the latest release of $REPO. If it is private, set FRAME_CORD_TOKEN." \
      "Could not reach the download server. Check your connection."
  fi
  cur="$(current_version || true)"
  if [ -n "$cur" ] && ! version_gt "$LATEST_VERSION" "$cur"; then
    say "Already up to date ($cur; latest release is $LATEST_VERSION)."
    log "update check: on $cur, latest is $LATEST_VERSION, nothing newer"
    INSTALL_RESULT=current INSTALL_VERSION="$cur"
    return 0
  fi
  if [ "$mode" = background ]; then
    prev="$(previous_version || true)"
    if [ "$prev" = "$LATEST_VERSION" ] || { [ -f "$SKIP_FILE" ] && [ "$(cat "$SKIP_FILE")" = "$LATEST_VERSION" ]; }; then
      log "update check: $LATEST_VERSION was rolled back from, not reinstalling"
      return 0
    fi
  fi
  if ! need_space; then
    [ "$mode" = background ] && { log "update check: $NEED_SPACE_MSG"; return 0; }
    die "$NEED_SPACE_MSG" "Not enough free space for the update."
  fi
  say "Downloading version $LATEST_VERSION..."
  [ "$UPDATE" != 1 ] || emit "state=downloading version=$LATEST_VERSION"
  log "downloading $LATEST_VERSION (current: ${cur:-none})"
  download_tarball "$tmp/app.tar.gz" \
    || { [ "$mode" = background ] && { log "download failed"; return 0; }; die "Download failed." "The download did not finish."; }
  want=""
  if [ -n "$LATEST_SHA_URL" ]; then
    gh_get "$LATEST_SHA_URL" "$tmp/app.sha256" "application/octet-stream" 60 \
      || { [ "$mode" = background ] && { log "checksum download failed"; return 0; }; die "Checksum download failed." "The checksum could not be downloaded."; }
    want="$(awk 'NF{print tolower($1); exit}' "$tmp/app.sha256")"
    case "$want" in
      *[!0-9a-f]*|'') die "The checksum file is not valid." ;;
    esac
    [ "${#want}" = 64 ] || die "The checksum file is not valid."
  else
    [ "$mode" = background ] && { log "no checksum asset, not installing"; return 0; }
    die "The release has no .sha256 asset." "The release has no checksum, so it was not installed."
  fi
  install_tarball "$tmp/app.tar.gz" "$want" "$LATEST_VERSION"
  rm -f "$SKIP_FILE"
  INSTALL_RESULT=installed INSTALL_VERSION="$LATEST_VERSION"
}

# After an update in the background or from the app: keep the installer copy and the launcher
# current too (fixes reach existing installs).
refresh_self_and_launcher() {
  if fetch_self 5; then
    log "installer copy refreshed"
    "$SELF_COPY" --refresh-launcher </dev/null >/dev/null 2>&1 9>&- && log "launcher refreshed"
  else
    log "installer copy not refreshed"
  fi
}

# ---- launcher and desktop entries ------------------------------------------

write_launcher() {
  mkdir -p "$(dirname "$BIN")"
  cat >"$BIN.new" <<'LAUNCHER'
#!/usr/bin/env bash
# frame-cord-launcher-version: 8
# Frame Cord launcher (written by install.sh). Starts the installed version and
# looks for a newer one in the background; it never waits for the network.

# Steam starts programs with its own LD_LIBRARY_PATH (and LD_PRELOAD). With it the system's ffmpeg
# loads Steam's smaller libavformat and does not start, so Go Live ran without the hardware encoder.
# Nothing of ours needs them: over SSH, where app, camera and helper were tested, neither is set.
STEAM_LIBS="${LD_LIBRARY_PATH:-}${LD_PRELOAD:-}"
unset LD_LIBRARY_PATH LD_PRELOAD

BASE="$HOME/.local/share/frame-cord"
LOG="$BASE/launcher.log"
APP="$BASE/app/current/frame-cord"
mkdir -p "$BASE"
# Match only running installed copies (never .unpack.* dirs mid-install). The app
# runs via the symlink target, so match the resolved paths as well.
rx() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }
PAT="$(rx "$BASE/app/current/")"
add_versions() {
  local l r
  for l in current previous; do
    r="$(readlink -f "$BASE/app/$l" 2>/dev/null)"
    [ -n "$r" ] || continue
    r="$(rx "$r/")"
    case "|$PAT|" in *"|$r|"*) ;; *) PAT="$PAT|$r" ;; esac
  done
}
add_versions
note() { printf '%s launcher: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG" 2>/dev/null; }
# The app cannot see any more that Steam started it, and then its window is in Steam's menu already.
[ -z "$STEAM_LIBS" ] || { note "started by Steam: left its library paths out"; export FRAME_CORD_STEAM=1; }

# Camera on demand: the app may stop SteamVR's camera feed (steamvr-v4l2cam) while nobody
# uses it and leaves this marker. The app starts it again when it quits normally; this is the
# backstop for crashes and kills. Runs on every way out of the launcher, once the app is gone.
CAM_MARKER="$BASE/camera-stopped"
# A main app process. Not one of a dying instance's --type= helper processes or its crash
# handler, not the overlay helper (it takes a moment to close), our probes or the launcher
# refresh the app runs at its start.
other_main_running() {
  local p c
  for p in $(pgrep -u "$(id -u)" -f "$PAT" 2>/dev/null); do
    c="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" || continue
    case "$c" in
      ''|*--type=*|*crashpad_handler*) ;;
      */fc-overlay\ *|*/vr-probe\ *|*/fc-input-probe\ *|*/fc-game-probe\ *|*/frame-cord-install.sh\ *) ;;
      *) return 0 ;;
    esac
  done
  return 1
}
# Of the PIDs given, those that are (still) the overlay helper of an installed version.
overlay_pids() {
  local p c
  for p; do
    c="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" || continue
    case "$c" in *--type=*) ;; */fc-overlay\ *) echo "$p" ;; esac
  done
}
TO=""; command -v timeout >/dev/null 2>&1 && TO="timeout 20"   # never hang holding launch.lock
restore_camera() {
  [ -e "$CAM_MARKER" ] || return 0
  # a newer instance is running and manages the camera itself
  other_main_running && return 0
  if command -v systemctl >/dev/null 2>&1; then
    if $TO systemctl --user start steamvr-v4l2cam >/dev/null 2>&1; then
      note "camera: started steamvr-v4l2cam again"
    else
      # keep the marker so the next launch (or exit) tries again
      note "camera: could not start steamvr-v4l2cam"
      return 0
    fi
  fi
  rm -f "$CAM_MARKER"
}
TIMER=""
on_exit() { [ -n "$TIMER" ] && kill "$TIMER" 2>/dev/null; restore_camera; }
trap on_exit EXIT

# Started outside the desktop session (e.g. over SSH): borrow the session's display variables
# from the systemd user manager, so the app finds the screen and knows it runs in gamescope.
# (Also when only XDG_CURRENT_DESKTOP is missing: without it the app doesn't know it runs in
# gamescope and turns its Frame features off.)
if { { [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; } || [ -z "${XDG_CURRENT_DESKTOP:-}" ]; } && command -v systemctl >/dev/null 2>&1; then
  while IFS='=' read -r k v; do
    case "$k" in
      DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)
        [ -n "$(printenv "$k")" ] || export "$k=$v" ;;
    esac
  done < <($TO systemctl --user show-environment 2>/dev/null)
  note "outside the desktop session: filled in its variables (DISPLAY=${DISPLAY:-} XDG_CURRENT_DESKTOP=${XDG_CURRENT_DESKTOP:-})"
fi
if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  note "no display found, not starting"
  echo "Frame Cord needs a display: start it from the Frame's desktop or set DISPLAY." >&2
  exit 1
fi

if [ ! -x "$APP" ]; then
  note "no installed version at $APP"
  echo "Frame Cord is not installed. Run install.sh again." >&2
  exit 1
fi

# Two launches at once must not both kill and start: serialize this section. The lock
# (fd 8) is released once the app is up and is never inherited by the app or updater.
if command -v flock >/dev/null 2>&1; then
  exec 8>"$BASE/launch.lock"
  if ! flock -n 8; then
    note "another launch is in progress"
    trap - EXIT
    exit 0
  fi
fi

# One instance only: a running copy would swallow this launch. TERM goes to main
# processes only: Chromium helpers (--type=renderer/gpu/zygote/utility) exit with their
# main, and killing them first makes the browser process hit a CHECK (SIGTRAP core dump).
inst_pids() { # inst_pids main|all
  local p c
  for p in $(pgrep -u "$(id -u)" -f "$PAT" 2>/dev/null) $(pgrep -u "$(id -u)" -x vesktop 2>/dev/null); do
    [ "$p" = "$$" ] && continue
    if [ "$1" = main ]; then
      c="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" || continue
      [ -n "$c" ] || continue
      case "$c" in *--type=*) continue ;; esac
    fi
    echo "$p"
  done
}
wait_gone() { # wait_gone HALF_SECONDS
  local i
  for ((i = 0; i < $1; i++)); do
    [ -z "$(inst_pids all)" ] && return 0
    sleep 0.5
  done
  return 1
}
if [ -n "$(inst_pids all)" ]; then
  note "closing a running instance"
  mains="$(inst_pids main)"
  # shellcheck disable=SC2086
  [ -z "$mains" ] || kill -TERM $mains 2>/dev/null
  if ! wait_gone 20; then
    # Still there after ~10 s: TERM what is left (helpers of a main that died, or a main ignoring TERM).
    left="$(inst_pids all)"
    # shellcheck disable=SC2086
    [ -z "$left" ] || kill -TERM $left 2>/dev/null
    if ! wait_gone 6; then
      # Still there: force it.
      note "old instance ignored TERM, killing it"
      pkill -KILL -u "$(id -u)" -f "$PAT" 2>/dev/null
      pkill -KILL -u "$(id -u)" -x vesktop 2>/dev/null
      sleep 0.5
    fi
  fi
fi
# Nobody is running now: bring the camera back if a dead launcher left the marker.
restore_camera

# Update check: detached, short network timeout, installs for the next start.
if [ "${FRAME_CORD_UPDATE:-1}" != 0 ] && [ -x "$BASE/install.sh" ]; then
  ( setsid "$BASE/install.sh" --background-update </dev/null >/dev/null 2>&1 8>&- & ) 2>/dev/null
fi

# Lower priority (default nice level 5) so the game wins CPU; FRAME_CORD_NICE=0 disables.
# It is the level to reach, not a step: the Restart button starts us from the niced app.
NICE="${FRAME_CORD_NICE:-5}"
case "$NICE" in ''|*[!0-9]*) NICE=5 ;; esac
NICE=$((10#$NICE))
run_app() {
  local add=0 now
  if [ "$NICE" != 0 ] && command -v nice >/dev/null 2>&1; then
    now="$(nice 2>/dev/null)"
    case "$now" in ''|*[!0-9-]*) now=0 ;; esac
    add=$((NICE - now))
  fi
  if [ "$add" -gt 0 ]; then
    exec nice -n "$add" "$APP" --ozone-platform=x11 --enable-logging=file "--log-file=$BASE/app.log" "$@"
  else
    exec "$APP" --ozone-platform=x11 --enable-logging=file "--log-file=$BASE/app.log" "$@"
  fi
}

# Crash recovery: if the app dies on its own (a crash such as the SIGTRAP seen
# when SteamVR restarts), start it again after a short wait. A normal exit
# (window closed) or a stop request (TERM/INT/HUP, e.g. a new launch or logout)
# ends the launcher. At most FRAME_CORD_RESTARTS restarts (default 5) in a row;
# a run that lasted 10 minutes resets the count.
MAX="${FRAME_CORD_RESTARTS:-5}"
case "$MAX" in ''|*[!0-9]*) MAX=5 ;; esac
DELAY="${FRAME_CORD_RESTART_DELAY:-3}"
case "$DELAY" in ''|*[!0-9.]*) DELAY=3 ;; esac
STOP=0 CHILD=""
on_stop() { STOP=1; [ -n "$CHILD" ] && kill -TERM "$CHILD" 2>/dev/null; }
trap on_stop TERM INT HUP
# Time box for tests (FRAME_CORD_STOP_AFTER=seconds): stop the app the normal way (TERM to the
# main process only) once the time is up, so a test run always ends by itself.
case "${FRAME_CORD_STOP_AFTER:-}" in
  ''|*[!0-9]*) ;;
  *)
    note "time box: stopping after ${FRAME_CORD_STOP_AFTER} s"
    ( sleep "$FRAME_CORD_STOP_AFTER"; kill -TERM $$ 2>/dev/null ) 8>&- 9>&- </dev/null >/dev/null 2>&1 &
    TIMER=$!
    ;;
esac
tries=0
while :; do
  [ "$STOP" = 1 ] && { note "stopped"; exit 0; }
  add_versions   # an update may have come in since the launcher started
  note "starting $(basename "$(readlink "$BASE/app/current")")"
  # Keep this run's log (and the previous one) where tools/perf-check.sh finds it.
  # Keep the last 5 runs (app.log.1 = previous) so short test runs don't push out the one that matters.
  if [ -f "$BASE/app.log" ]; then
    for n in 4 3 2 1; do [ -f "$BASE/app.log.$n" ] && mv -f "$BASE/app.log.$n" "$BASE/app.log.$((n + 1))" 2>/dev/null; done
    mv -f "$BASE/app.log" "$BASE/app.log.1" 2>/dev/null
  fi
  t0="$(date +%s)"
  # run_app execs, so CHILD is the app itself (via nice) and TERM reaches it.
  ( run_app "$@" ) 8>&- &
  CHILD=$!
  exec 8>&-   # launch section done: let the next launch in
  # A stop that arrived before CHILD was set would otherwise be lost.
  # (twice: the first may hit the child before it has exec'd and reset its traps)
  if [ "$STOP" = 1 ]; then
    kill -TERM "$CHILD" 2>/dev/null; sleep 0.3; kill -TERM "$CHILD" 2>/dev/null
  fi
  wait "$CHILD"; rc=$?
  # wait returns early when a trapped signal arrives; collect the real status.
  while kill -0 "$CHILD" 2>/dev/null; do wait "$CHILD"; rc=$?; done
  CHILD=""
  if [ "$STOP" = 1 ]; then note "stopped"; exit 0; fi
  case "$rc" in
    0) note "app exited normally"; exit 0 ;;
    129|130|143) note "app was asked to stop (status $rc)"; exit 0 ;;
  esac
  if [ "$rc" -gt 128 ]; then why="signal $((rc - 128))"; else why="exit status $rc"; fi
  # Killed by a newer launch (it escalates to KILL): that instance owns app.log now.
  if other_main_running; then note "app ended ($why); another instance took over"; exit 0; fi
  # The dead app's overlay helper may still be closing. Noted now, so a newer instance's is never touched.
  # shellcheck disable=SC2046 # one word per PID
  old_helpers="$(overlay_pids $(pgrep -u "$(id -u)" -f "$PAT" 2>/dev/null))"
  [ -f "$BASE/app.log" ] && cp -f "$BASE/app.log" "$BASE/app.crash.log" 2>/dev/null
  [ $(( $(date +%s) - t0 )) -ge 600 ] && tries=0
  tries=$((tries + 1))
  if [ "$tries" -gt "$MAX" ]; then
    note "app died ($why); gave up after $MAX restarts"
    exit "$rc"
  fi
  note "app died ($why); restart $tries of $MAX"
  # Back off a little more each time (3, 6, 9 ... s) so SteamVR can come back.
  w="$(awk -v d="$DELAY" -v n="$tries" 'BEGIN { print d * n }')"
  sleep "$w" & CHILD=$!; wait "$CHILD"; CHILD=""
  [ "$STOP" = 1 ] && { note "stopped"; exit 0; }
  # A new launch may have replaced us meanwhile; then leave it be. One that is still closing
  # things holds the launch lock; we take it until our app is started.
  if command -v flock >/dev/null 2>&1; then
    exec 8>"$BASE/launch.lock"
    if ! flock -n 8; then note "another launch is in progress"; exit 0; fi
  fi
  # Its overlay key would clash with the new one: give the old helper 3 s to leave, then TERM
  # it and give it 2 s more. A newer instance that shows up closes it itself.
  for ((i = 0; i < 10; i++)); do
    other_main_running && break
    # shellcheck disable=SC2086
    left="$(overlay_pids $old_helpers)"
    { [ -n "$left" ] && [ "$STOP" != 1 ]; } || break
    # shellcheck disable=SC2086
    [ "$i" != 6 ] || kill -TERM $left 2>/dev/null
    sleep 0.5
  done
  if other_main_running; then note "another instance is running"; exit 0; fi
  [ -x "$APP" ] || { note "no installed version at $APP"; exit 1; }
done
LAUNCHER
  if ! bash -n "$BIN.new" 2>/dev/null; then
    rm -f "$BIN.new"
    log "new launcher failed the syntax check; kept the old one"
    return 1
  fi
  [ -f "$BIN" ] && cp -f "$BIN" "$BIN.prev"
  chmod +x "$BIN.new" && mv -f "$BIN.new" "$BIN"
  say "Wrote launcher $BIN"
}

# Exec value for a .desktop file: quoted per the Desktop Entry spec when needed.
desktop_exec() {
  local s="${1//%/%%}"
  case "$s" in
    *[!A-Za-z0-9_./+:@%-]*)
      s="${s//\\/\\\\\\\\}"
      s="${s//\"/\\\\\"}"
      s="${s//\`/\\\\\`}"
      s="${s//\$/\\\\\$}"
      s="\"$s\"" ;;
  esac
  printf '%s' "$s"
}

# The app ships frame-cord.png next to its binary; install it as a themed icon so menus,
# Steam and gamescope can show it (Icon=frame-cord).
install_icon() {
  local src="$APPS/current/frame-cord.png" dir="$HOME/.local/share/icons/hicolor/256x256/apps"
  [ -f "$src" ] || return 0
  mkdir -p "$dir" && cp -f "$src" "$dir/frame-cord.png.new" && mv -f "$dir/frame-cord.png.new" "$dir/frame-cord.png"
}

write_entries() {
  local autostart="$1" exec_line icon=discord
  exec_line="$(desktop_exec "$BIN")"
  install_icon && [ -f "$HOME/.local/share/icons/hicolor/256x256/apps/frame-cord.png" ] && icon=frame-cord
  mkdir -p "$(dirname "$MENU_FILE")"
  cat >"$MENU_FILE.new" <<DESK
[Desktop Entry]
Type=Application
Name=Frame Cord
Comment=Discord for Steam Frame
Exec=$exec_line
Icon=$icon
StartupWMClass=frame-cord
Terminal=false
Categories=Network;InstantMessaging;
DESK
  mv -f "$MENU_FILE.new" "$MENU_FILE"
  say "Added menu entry: Frame Cord"
  if [ "$autostart" = 1 ]; then
    mkdir -p "$(dirname "$AUTOSTART_FILE")"
    cat >"$AUTOSTART_FILE.new" <<DESK
[Desktop Entry]
Type=Application
Name=Frame Cord
Exec=$exec_line
Icon=$icon
StartupWMClass=frame-cord
Terminal=false
X-GNOME-Autostart-enabled=true
DESK
    mv -f "$AUTOSTART_FILE.new" "$AUTOSTART_FILE"
    say "Frame Cord will start at login (use --no-autostart to skip)."
    if [ -f "$OLD_AUTOSTART" ]; then
      if entry_target_exists "$OLD_AUTOSTART"; then
        mv -f "$OLD_AUTOSTART" "$OLD_AUTOSTART_BACKUP"
        say "Turned off Vesktop's own autostart (backup: $OLD_AUTOSTART_BACKUP). --remove puts it back."
      else
        rm -f "$OLD_AUTOSTART"
        say "Removed a leftover Vesktop autostart entry (that Vesktop is no longer installed)."
      fi
    fi
  else
    rm -f "$AUTOSTART_FILE"
  fi
}

# True if the program a .desktop entry starts still exists (skips "env VAR=x" prefixes).
entry_target_exists() {
  local cmd
  cmd="$(sed -n 's/^Exec=//p' "$1" | head -n 1)"
  # shellcheck disable=SC2086 # split the Exec line into words on purpose
  set -- $cmd
  while [ "${1:-}" = env ] || case "${1:-}" in *=*) true ;; *) false ;; esac; do shift; done
  [ -n "${1:-}" ] || return 1
  case "$1" in
    /*) [ -x "$1" ] ;;
    *) have "$1" ;;
  esac
}

# ---- commands ---------------------------------------------------------------

# Stop the launcher and any running copy of the app, so nothing restarts it or keeps
# its files open while they are deleted.
stop_everything() {
  local pat l r mains p c
  rx() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }
  pat="$(rx "$APPS/current/")"
  for l in current previous; do
    r="$(readlink -f "$APPS/$l" 2>/dev/null)"
    [ -n "$r" ] && pat="$pat|$(rx "$r/")"
  done
  have pkill || return 0
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $(rx "$BIN")( |\$)" 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    pgrep -u "$(id -u)" -f "(^|/)bash $(rx "$BIN")( |\$)" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -KILL -u "$(id -u)" -f "(^|/)bash $(rx "$BIN")( |\$)" 2>/dev/null
  # Main processes first: Chromium helpers die with their main; TERMing them first makes
  # the browser process crash (SIGTRAP).
  mains=""
  for p in $(pgrep -u "$(id -u)" -f "$pat" 2>/dev/null); do
    c="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" || continue
    case "$c" in ''|*--type=*) ;; *) mains="$mains $p" ;; esac
  done
  # shellcheck disable=SC2086
  [ -z "$mains" ] || kill -TERM $mains 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    pgrep -u "$(id -u)" -f "$pat" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -TERM -u "$(id -u)" -f "$pat" 2>/dev/null
  for _ in 1 2 3 4 5 6; do
    pgrep -u "$(id -u)" -f "$pat" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -KILL -u "$(id -u)" -f "$pat" 2>/dev/null
  return 0
}

do_remove() {
  if [ -d "$BASE" ] && have flock; then
    exec 9>"$BASE/.lock"
    flock -w 120 9 || die "Another install is running."
  fi
  stop_everything
  # The camera feed may have been stopped by the app; give it back.
  if [ -e "$BASE/camera-stopped" ] && have systemctl; then
    systemctl --user start steamvr-v4l2cam >/dev/null 2>&1 || true
  fi
  rm -f "$BIN" "$BIN.prev" "$BIN.new" "$MENU_FILE" "$MENU_FILE.new" "$AUTOSTART_FILE" "$AUTOSTART_FILE.new" "$HOME/.local/share/icons/hicolor/256x256/apps/frame-cord.png"
  rm -rf "$BASE"
  if [ -f "$OLD_AUTOSTART_BACKUP" ]; then
    if entry_target_exists "$OLD_AUTOSTART_BACKUP"; then
      mv -f "$OLD_AUTOSTART_BACKUP" "$OLD_AUTOSTART" && say "Restored Vesktop's own autostart entry."
    else
      rm -f "$OLD_AUTOSTART_BACKUP"
    fi
  fi
  say "Removed Frame Cord. Your login data is in ~/.config/frame-cord (delete it to log out)."
}

do_rollback() {
  local cur prev
  cur="$(current_version || true)"
  prev="$(basename "$(readlink "$APPS/previous" 2>/dev/null || true)")"
  { [ -n "$prev" ] && [ -x "$APPS/$prev/frame-cord" ]; } || die "There is no previous version to roll back to."
  set_link previous "$cur" || die "Could not update the previous link."
  set_link current "$prev" || die "Could not switch the current link."
  # Do not let the next start immediately update to the version just left.
  [ -n "$cur" ] && printf '%s\n' "$cur" >"$SKIP_FILE"
  log "rolled back from $cur to $prev"
  say "Rolled back to version $prev (was $cur). Run install.sh again to update."
}

# Version from frame-cord-<version>-arm64.tar.gz.
version_from_name() {
  local n
  n="$(basename "$1")"
  case "$n" in
    frame-cord-*-arm64.tar.gz) ;;
    *) return 0 ;;
  esac
  n="${n#frame-cord-}"
  n="${n%-arm64.tar.gz}"
  printf '%s' "$n"
}

do_from() {
  local f="$1" ver want=""
  [ -f "$f" ] || die "File not found: $f"
  ver="$(version_from_name "$f")"
  valid_version "$ver" || die "Cannot read a version from the name $(basename "$f") (expected frame-cord-<version>-arm64.tar.gz)."
  if [ -f "$f.sha256" ]; then
    want="$(awk 'NF{print tolower($1); exit}' "$f.sha256")"
    case "$want" in
      *[!0-9a-f]*|'') die "The checksum file $f.sha256 is not valid (need 64 hex digits)." ;;
    esac
    [ "${#want}" = 64 ] || die "The checksum file $f.sha256 is not valid (need 64 hex digits)."
  fi
  need_space || die "$NEED_SPACE_MSG"
  install_tarball "$f" "$want" "$ver"
  rm -f "$SKIP_FILE"
}

# ---- system facts, preflight and --check -------------------------------------

OS_RELEASE="${FRAME_CORD_OS_RELEASE:-/etc/os-release}"
MIN_FREE_MB=600

# os_field KEY: value of KEY from os-release, without quotes.
os_field() {
  [ -r "$OS_RELEASE" ] || return 0
  sed -n "s/^$1=//p" "$OS_RELEASE" | head -n 1 | sed 's/^"\(.*\)"$/\1/; s/^'"'"'\(.*\)'"'"'$/\1/'
}

# Free megabytes where the app is installed (FRAME_CORD_TEST_FREE_MB overrides, for tests).
free_mb() {
  local d="$HOME/.local/share" kb
  if [ -n "${FRAME_CORD_TEST_FREE_MB:-}" ]; then
    case "$FRAME_CORD_TEST_FREE_MB" in *[!0-9]*) ;; *) echo "$FRAME_CORD_TEST_FREE_MB"; return 0 ;; esac
  fi
  while [ ! -d "$d" ] && [ "$d" != / ]; do d="$(dirname "$d")"; done
  kb="$(df -Pk "$d" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$kb" in ''|*[!0-9]*) return 1 ;; esac
  echo $((kb / 1024))
}

# Friendly one-line checks before installing. $1 = 1 to chat (interactive), 0 to stay quiet.
# Low disk space is only reported here; need_space stops right before a download or unpack,
# so a re-run that only repairs the launcher still works on a nearly full disk.
preflight() {
  local chat="$1" mb
  [ "$chat" = 1 ] || return 0
  [ "$(os_field ID)" = steamos ] || dim "This is not SteamOS ($(os_field PRETTY_NAME || true)). Frame Cord is made for the Steam Frame."
  if mb="$(free_mb)" && [ "$mb" -lt "$MIN_FREE_MB" ]; then
    warn "Only $mb MB free. A new version needs $MIN_FREE_MB MB."
  else
    ok "System looks ready (${mb:-?} MB free)."
  fi
  return 0
}

# need_space: 0 when there is room for a new version (or the free space cannot be read).
need_space() {
  local mb
  mb="$(free_mb)" || return 0
  [ "$mb" -ge "$MIN_FREE_MB" ] && return 0
  NEED_SPACE_MSG="Not enough free space: $mb MB free, $MIN_FREE_MB MB needed. Free some space and run this again."
  return 1
}

banner() {
  tt_head "Frame Cord · Trolli Tools"
  printf '%sDiscord for your Steam Frame%s\n\n' "$DIM" "$RST"
}

next_steps() {
  printf '\n'; tt_head "Next steps"
  printf '  1. Open Frame Cord from the app menu (or run: frame-cord).\n'
  printf '  2. Log in with the QR code. Use the Discord app on your phone.\n'
  printf '  3. To stream your game, click Go Live and pick "Headset view".\n'
  printf '%sProblems? Run: ~/.local/share/frame-cord/install.sh --check%s\n' "$DIM" "$RST"
}

# Escape a string for use inside a sed -E regex.
sed_escape() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|/]/\\&/g'; }

# common_word NAME: true for names that are not personal (default SteamOS names, our own words).
common_word() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    deck|steamdeck|frame|steamframe|steam|steamos|localhost|linux|user|root|cord|frame-cord) return 0 ;;
  esac
  return 1
}

# Remove common personal data from stdin: paths, user and host names, addresses, mail,
# tokens and other secrets, URL queries, Discord invites. Other names can remain.
redact() {
  local home_re user host script=""
  home_re="$(sed_escape "$HOME")"
  user="$(id -un 2>/dev/null || true)"
  host="$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null || true)"
  host="${host%%.*}"
  # Secrets first, so nothing below can leave half of one behind.
  script="s/(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]+/<token>/g
s/github_pat_[A-Za-z0-9_]+/<token>/g
s/mfa\\.[A-Za-z0-9_-]{20,}/<token>/g
s/[MNO][A-Za-z0-9_-]{23,28}\\.[A-Za-z0-9_-]{6,7}\\.[A-Za-z0-9_-]{27,}/<token>/g
s/[A-Za-z0-9+=_-]{32,}/<token>/g
s/\\b(bearer)([[:space:]]+)[^[:space:]\"',;]+/\\1\\2<hidden>/gI
s/(authorization[\"']?[[:space:]]*[:=][[:space:]]*[\"']?)((bearer|basic|bot|token)[[:space:]]+)?[^[:space:]\"',;]+/\\1\\2<hidden>/gI
s/(FRAME_CORD_TOKEN): set\$/\\1\\x01set/
s/((token|key|secret|pass(word|wd|phrase|code)?)[\"']?[[:space:]]*[=:][[:space:]]*\")[^\"]+\"/\\1<hidden>\"/gI
s/((token|key|secret|pass(word|wd|phrase|code)?)[\"']?[[:space:]]*[=:][[:space:]]*')[^']+'/\\1<hidden>'/gI
s/((token|key|secret|pass(word|wd|phrase|code)?)[\"']?[[:space:]]*[=:][[:space:]]*'?)[^[:space:]\"'<][^[:space:]\"']*/\\1<hidden>/gI
s/\\x01set/: set/
s!([a-z][a-z0-9+.-]*://)[^/?#[:space:]\"']+@!\\1<hidden>@!gI
s!((https?|wss?)://[^[:space:]\"'?#]*)\\?[^[:space:]\"']*!\\1?<query>!gI
s!(discord\\.gg(/invite)?|discord(app)?\\.com/invite|discord://[^[:space:]\"']*invite)/[A-Za-z0-9_-]+!\\1/<invite>!gI
s/@([A-Za-z0-9_-]*\\.(service|socket|scope|slice|mount|timer))([^A-Za-z0-9.-]|\\.?\$)/\\x01\\1\\3/g
s/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\\.)+[A-Za-z]{2,}/<email>/g
s/\\x01/@/g"
  [ -z "$HOME" ] || script="$script
s/$home_re/~/g"
  # Names only as whole words (not inside paths or words like frame-cord), and never
  # common words such as "deck" or "frame", which would make the report unreadable.
  if [ "${#user}" -ge 2 ] && ! common_word "$user"; then
    script="$script
s#/home/$(sed_escape "$user")\\b#~#g
s/(^|[^[:alnum:]_-])$(sed_escape "$user")([^[:alnum:]_-]|\$)/\\1<user>\\2/gI
s/(^|[^[:alnum:]_-])$(sed_escape "$user")([^[:alnum:]_-]|\$)/\\1<user>\\2/gI"
  fi
  if [ "${#host}" -ge 2 ] && ! common_word "$host"; then
    script="$script
s/(^|[^[:alnum:]_-])$(sed_escape "$host")([^[:alnum:]_-]|\$)/\\1<host>\\2/gI
s/(^|[^[:alnum:]_-])$(sed_escape "$host")([^[:alnum:]_-]|\$)/\\1<host>\\2/gI"
  fi
  script="$script
s/\\b[0-9]{17,20}\\b/<id>/g
s/(^|[^[:alnum:]])([0-9A-Fa-f]{2}[:_-]){5}[0-9A-Fa-f]{2}([^[:alnum:]]|\$)/\\1<mac>\\3/g
s/(^|[^[:alnum:]])([0-9A-Fa-f]{2}[:_-]){5}[0-9A-Fa-f]{2}([^[:alnum:]]|\$)/\\1<mac>\\3/g
s/(^|[^0-9.])([0-9]{1,3}\\.){3}[0-9]{1,3}([^0-9.]|\$)/\\1<ip>\\3/g
s/(^|[^0-9.])([0-9]{1,3}\\.){3}[0-9]{1,3}([^0-9.]|\$)/\\1<ip>\\3/g
s/(^|[^[:alnum:]:])(([0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|([0-9A-Fa-f]{1,4}:){1,7}:([0-9A-Fa-f]{1,4}(:[0-9A-Fa-f]{1,4}){0,6})?|::[0-9A-Fa-f]{1,4}(:[0-9A-Fa-f]{1,4}){0,6})([^[:alnum:]:]|\$)/\\1<ip>\\8/g"
  sed -E "$script"
}

# app.log for --check: an allow list, because the Discord page's console lines carry names,
# channels and messages, and go on over lines without any prefix. Kept: our own [FrameCord]
# console lines (first line only), our main process' "[main <time> <level>]" lines and
# Chromium's own "[pid:date:LEVEL:" lines. Same rule as vlog_public in try-vesktop.sh.
app_log_public() { # app_log_public FILE
  tr -d '\000' <"$1" | LC_ALL=C awk '
    # The end of a console message names its source: a web address is the page, whatever the text says.
    function ends() { return $0 ~ /", source: .*\([0-9]+\)$/ }
    function emit() { if (ours != "" && $0 !~ /", source: https?:/) print ours; ours = "" }
    # inside a message that has not ended yet: nothing of it may pass
    inmsg { if (ends()) { inmsg = 0; emit() } next }
    /^\[[0-9]+:([0-9]+:)?[0-9]+\/[0-9.]+:[A-Z]+[0-9]*:CONSOLE[:(]/ {
      ours = $0 ~ /^[^]]*\] "\[FrameCord\]/ ? $0 : ""
      if (ends()) emit(); else inmsg = 1
      next
    }
    /^\[[0-9]+:([0-9]+:)?[0-9]+\/[0-9.]+:[A-Z]+[0-9]*:/ || /^\[main [0-9][0-9TZ:.-]* (log|info|warn|error)\] / { print }'
}

# do_check: read-only health report. Exit 1 = Frame Cord cannot run (not installed, launcher
# missing, not ARM64); everything else marked "!" is a hint for the reader, exit 0.
do_check() {
  local report="" problems=0 v prev mb pn vid enc line n f lines title
  addl() { report="$report$*"$'\n'; }
  good() { addl "✓ $*"; }
  bad() { addl "! $*"; }

  v="$(current_version || true)"
  prev="$(previous_version || true)"
  if [ -n "$v" ] && [ -x "$APPS/current/frame-cord" ]; then
    good "Frame Cord version: $v (previous: ${prev:-none})"
  else
    bad "Frame Cord is not installed. Run the installer again."
    problems=1
  fi
  if [ -x "$BIN" ]; then good "Launcher: present"; else bad "Launcher: missing ($BIN)"; problems=1; fi
  if [ -f "$MENU_FILE" ]; then good "Menu entry: present"; else bad "Menu entry: missing"; fi
  if [ -f "$AUTOSTART_FILE" ]; then good "Start at login: on"; else good "Start at login: off"; fi

  pn="$(os_field PRETTY_NAME)"
  vid="$(os_field VERSION_ID)"
  if [ -n "$pn" ]; then good "System: $pn (version $vid)"; else bad "System: unknown (no os-release)"; fi
  # FRAME_CORD_TEST_ARCH is for the tests only.
  if [ "${FRAME_CORD_TEST_ARCH:-$(uname -m)}" = aarch64 ]; then good "Architecture: aarch64"; else bad "Architecture: ${FRAME_CORD_TEST_ARCH:-$(uname -m)} (the release is ARM64)"; problems=1; fi
  good "Kernel: $(uname -r)"
  if mb="$(free_mb)"; then
    if [ "$mb" -ge "$MIN_FREE_MB" ]; then good "Free space: $mb MB"; else bad "Free space: $mb MB (low, $MIN_FREE_MB MB needed)"; fi
  else
    bad "Free space: unknown"
  fi

  if have ffmpeg; then
    if enc="$(ffmpeg -hide_banner -encoders 2>/dev/null)"; then good "ffmpeg: found"; else bad "ffmpeg: found, but it does not start"; fi
    if [[ "$enc" == *h264_v4l2m2m* ]]; then good "Hardware encoder (h264_v4l2m2m): found"; else bad "Hardware encoder (h264_v4l2m2m): not found, streaming may use more CPU"; fi
  else
    bad "ffmpeg: not found"
  fi
  if have pgrep && pgrep -x pipewire >/dev/null 2>&1; then good "PipeWire: running"; else bad "PipeWire: not running"; fi
  if have systemctl; then
    if [ "$(systemctl --user is-active steamvr-v4l2cam 2>/dev/null)" = active ]; then
      good "steamvr-v4l2cam: active"
    else
      bad "steamvr-v4l2cam: not active"
    fi
  fi

  n=0
  for v in $(compgen -v FRAME_CORD_ | sort); do
    n=$((n + 1))
    if [ "$v" = FRAME_CORD_TOKEN ]; then good "$v: set"; else good "$v=${!v}"; fi
  done
  [ "$n" -gt 0 ] || good "No FRAME_CORD_* settings are set"

  for f in launcher.log app.log; do
    addl ""
    if [ ! -f "$BASE/$f" ]; then
      addl "$f: none yet"
    elif [ "$f" = app.log ]; then
      title="Last 30 lines of $f (Discord page console left out):"
      lines="$(app_log_public "$BASE/$f" 2>/dev/null | tail -n 30)"
      if [ -n "$lines" ]; then
        addl "$title"
        report="$report$(printf '%s\n' "$lines" | sed 's/^/  /')"$'\n'
      else
        addl "$f: nothing of ours or Chromium's to show (Discord page console left out)"
      fi
    else
      addl "Last 30 lines of $f:"
      report="$report$(tail -n 30 "$BASE/$f" 2>/dev/null | tr -d '\000' | sed 's/^/  /')"$'\n'
    fi
  done

  report="$(printf '%s' "$report" | redact)"
  {
    printf '%sFrame Cord check%s\n' "$ACC" "$RST"
    printf '%sPaste this into a GitHub issue. Common personal data is removed, but names can remain: read it before posting.%s\n\n' "$DIM" "$RST"
    printf '%s\n' "$report" | while IFS= read -r line; do
      case "$line" in
        "✓ "*) printf '%s✓%s %s\n' "$GRN" "$RST" "${line#✓ }" ;;
        "! "*) printf '%s!%s %s\n' "$ACC" "$RST" "${line#! }" ;;
        *) printf '%s\n' "$line" ;;
      esac
    done
  }
  # The only thing --check writes: a plain copy of the report (only if Frame Cord has a data folder).
  if [ -d "$BASE" ]; then
    {
      printf 'Frame Cord check\n'
      printf 'Paste this into a GitHub issue. Common personal data is removed, but names can remain: read it before posting.\n\n'
      printf '%s\n' "$report"
    } >"$BASE/check.txt" 2>/dev/null || true
  fi
  return "$problems"
}

# ---- --window-check: the start test of the SteamVR window -------------------------------------
# One command for an SSH shell: start Frame Cord with the overlay for a limited time, then look
# whether SteamVR's compositor is still the same and whether anything crashed or complained. It
# works with any installed launcher (FRAME_CORD_STOP_AFTER) and puts back what it changes.
WC_SECONDS="${FRAME_CORD_WINDOW_CHECK_SECONDS:-45}" # the override is for the tests
WC_LAUNCHER="" WC_WAS_RUNNING=0 WC_STARTED=0 WC_KEEP=""
WC_GUARD="${XDG_CONFIG_HOME:-$HOME/.config}/frame-cord/overlay-run.json"

wc_pids() { pgrep -x "$1" 2>/dev/null | sort -n | tr '\n' ' '; }

# Main processes of the installed app (not Chromium's helpers, not our own tools).
wc_app_mains() {
  local pat l r p c
  rx() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }
  pat="$(rx "$APPS/current/")"
  for l in current previous; do
    r="$(readlink -f "$APPS/$l" 2>/dev/null)"
    [ -n "$r" ] && pat="$pat|$(rx "$r/")"
  done
  for p in $(pgrep -u "$(id -u)" -f "$pat" 2>/dev/null); do
    c="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" || continue
    case "$c" in ''|*--type=*|*/fc-overlay\ *|*crashpad_handler*) ;; *) echo "$p" ;; esac
  done
}

# Was the window's marker written by the app that runs now (after its start, a second of rounding allowed)?
wc_marker_is_new() {
  local p age mark
  mark="$(stat -c %Y "$WC_GUARD" 2>/dev/null)" || return 1
  for p in $(wc_app_mains); do
    age="$(ps -o etimes= -p "$p" 2>/dev/null | tr -d ' ')"
    [ -n "$age" ] && [ "$mark" -ge $(($(date +%s) - age - 1)) ] && return 0
  done
  return 1
}

wc_stop() {
  [ -n "$WC_LAUNCHER" ] || return 0
  if kill -0 "$WC_LAUNCHER" 2>/dev/null; then
    kill -TERM "$WC_LAUNCHER" 2>/dev/null
    for _ in $(seq 1 30); do
      kill -0 "$WC_LAUNCHER" 2>/dev/null || break
      sleep 0.5
    done
    kill -0 "$WC_LAUNCHER" 2>/dev/null && stop_everything
  fi
  wait "$WC_LAUNCHER" 2>/dev/null
  WC_LAUNCHER=""
}

# Runs on every way out, also Ctrl+C and a closed SSH session.
wc_restore() {
  trap '' HUP INT TERM PIPE # PIPE: the SSH session that read our output is gone
  wc_stop
  [ "$WC_STARTED" = 1 ] || return 0
  WC_STARTED=0
  # The window's protection marker: as it was before, or "off" when the test failed.
  if [ -n "$WC_KEEP" ]; then printf '%s\n' "$WC_KEEP" >"$WC_GUARD" 2>/dev/null; else rm -f "$WC_GUARD"; fi
  if [ "$WC_WAS_RUNNING" = 1 ]; then
    # in a subshell that takes signals again, or the launcher could not be stopped later
    ( trap - HUP INT TERM PIPE; FRAME_CORD_UPDATE=0 exec setsid "$BIN" ) </dev/null >/dev/null 2>&1 &
    say "Starting Frame Cord again, as it was running before."
  fi
}

# Lines of this run that show what went wrong.
WC_BAD='helper reports error|overlay: (start|setup) failed|overlay: cannot start|not restarting the helper|helper error:|helper exited \(code ([1-9]|null)|GPU upload failed|SetOverlayTexture failed|upload failed|VkResult|frame copy failed|compositor is gone|loop does not answer'

do_window_check() {
  local before after t0 i lines run starts ran mark=1 app_log="$BASE/app.log" problems=() shown="" full="" version
  [ -x "$APPS/current/frame-cord" ] && [ -x "$BIN" ] || die "Problem: Frame Cord is not installed. Run the installer first."
  have pgrep || die "Problem: pgrep is missing."
  # Never start SteamVR: without it there is nothing to test.
  [ -n "$(wc_pids vrserver)" ] || die "Problem: SteamVR is not running. Start it (turn the headset on), then run this again."
  before="$(wc_pids vrcompositor)"
  [ -n "$before" ] || die "Problem: SteamVR's compositor is not running. Restart SteamVR, then run this again."
  i="/run/user/$(id -u)"
  [ -n "${XDG_RUNTIME_DIR:-}" ] || [ ! -d "$i" ] || export XDG_RUNTIME_DIR="$i"
  # The app belongs into the gamescope session. A terminal in the KDE desktop has that desktop's display instead:
  # without these variables the launcher takes the session's own, as it does over SSH.
  i=""
  [ "${XDG_CURRENT_DESKTOP:-gamescope}" = gamescope ] || i="$(timeout 5 systemctl --user show-environment 2>/dev/null)"
  if grep -qx 'XDG_CURRENT_DESKTOP=gamescope' <<<"$i" && grep -qE '^(WAYLAND_)?DISPLAY=.' <<<"$i"; then
    unset DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE
  fi

  version="$(current_version || true)"
  [ -z "$(wc_app_mains)" ] || WC_WAS_RUNNING=1
  if have pactl && i="$(timeout 5 pactl list source-outputs 2>/dev/null)"; then
    if grep -q 'application.process.binary = "frame-cord"' <<<"$i"; then
      die "Problem: Frame Cord is using the microphone: you seem to be in a call. Leave it, then run this again."
    fi
  elif [ "$WC_WAS_RUNNING" = 1 ]; then
    say "Cannot tell whether a call is running. This test ends one: press Ctrl+C in the next 5 seconds if you are in one."
    sleep 5
  fi
  WC_KEEP=""
  # "running", written by the app that runs now, is no bad end: closing it for the test removes it. An older one is.
  if [ -f "$WC_GUARD" ] && { grep -q '"off"' "$WC_GUARD" || ! wc_marker_is_new; }; then
    WC_KEEP="$(cat "$WC_GUARD" 2>/dev/null)"
  fi
  trap 'wc_restore; cleanup' EXIT
  WC_STARTED=1

  say "Starting Frame Cord $version with its SteamVR window for $WC_SECONDS seconds. Leave the headset off."
  [ "$WC_WAS_RUNNING" = 0 ] || say "The running Frame Cord is closed for this and started again afterwards."
  log "window check: start"
  t0="$(date +%s)"
  FRAME_CORD_OVERLAY=1 FRAME_CORD_UPDATE=0 FRAME_CORD_RESTARTS=0 FRAME_CORD_STOP_AFTER="$WC_SECONDS" \
    "$BIN" </dev/null >/dev/null 2>&1 &
  WC_LAUNCHER=$!
  for ((i = 0; i < WC_SECONDS + 20; i++)); do
    kill -0 "$WC_LAUNCHER" 2>/dev/null || break
    after="$(wc_pids vrcompositor)"
    if [ "$after" != "$before" ] && [ -n "$(wc_pids vrserver)" ]; then
      problems+=("SteamVR's compositor stopped or started again while Frame Cord ran (was ${before% }, now ${after:-none}).")
      WC_KEEP='{"state":"off","reason":"compositor"}'
      break
    fi
    sleep 1
  done
  if [ "${#problems[@]}" = 0 ] && kill -0 "$WC_LAUNCHER" 2>/dev/null; then
    problems+=("Frame Cord did not close by itself after $WC_SECONDS seconds.")
  fi
  ran=$(($(date +%s) - t0))
  wc_stop
  sleep 1 # a compositor that dies late
  after="$(wc_pids vrcompositor)"
  if [ "${#problems[@]}" = 0 ] && [ "$after" != "$before" ]; then
    problems+=("SteamVR's compositor is not the same after the test (was ${before% }, now ${after:-none}).")
    WC_KEEP='{"state":"off","reason":"compositor"}'
  fi

  # What the run itself wrote
  run="$(awk '/window check: start$/ { out = "" } { out = out $0 "\n" } END { printf "%s", out }' "$LOG" 2>/dev/null)"
  starts="$(grep -c 'launcher: starting ' <<<"$run")"
  # "stopped": by a TERM to the launcher, its time box if the time is right, not because the app ended
  grep -q 'launcher: stopped$' <<<"$run" && full=1
  # Another launcher closes our run first, and starts its own once everything of ours is gone
  if awk '/launcher: starting / { s = 1 } s && /launcher: closing a running instance/ { f = 1 } END { exit !f }' <<<"$run" ||
    [ "$starts" -gt 1 ] || { [ -z "$full" ] && grep -qE 'launcher: .*another (launch|instance)' <<<"$run"; }; then
    # From Steam, for example. The log and the marker now belong to that run: leave both, and the app, alone.
    WC_STARTED=0
    log "window check: started a second time"
    tt_info "Problem: Frame Cord was started a second time during the test, so this says nothing."
    say "Close Frame Cord and run it again. Do not start it while the test runs."
    return 1
  fi
  if [ "$starts" = 0 ]; then
    problems+=("The launcher did not start Frame Cord.")
    app_log=/dev/null
  elif [ "${#problems[@]}" = 0 ] && [ -z "$full" ]; then
    problems+=("Frame Cord ended by itself after $ran seconds.")
  elif [ "${#problems[@]}" = 0 ] && [ "$ran" -lt $((WC_SECONDS - 1)) ]; then
    problems+=("The test was stopped after $ran of $WC_SECONDS seconds, so this says nothing. Run it again.")
    mark=0
  fi
  lines=""
  if [ -f "$app_log" ]; then
    lines="$(tr -d '\000' <"$app_log" | grep -F '[FrameCord] overlay')"
  fi
  if [ -z "$lines" ] && [ "${#problems[@]}" = 0 ]; then
    problems+=("Frame Cord ran without its SteamVR window, so nothing was tested. Does it run in the headset's own screen?")
    mark=0
  elif ! grep -q 'helper ready' <<<"$lines"; then
    problems+=("The overlay's helper never connected: there was no window.")
  fi
  # No picture is a fault only if none came later: the page may have loaded slowly
  if grep -qE "$WC_BAD" <<<"$lines" ||
    { grep -q 'delivers no frames' <<<"$lines" && ! grep -qE 'overlay shown|window: shown at' <<<"$lines"; }; then
    problems+=("Frame Cord's log has errors from the overlay.")
  fi
  if have coredumpctl; then
    i="$(coredumpctl list --since "@$t0" --no-pager 2>/dev/null | grep -E 'vrcompositor|vrserver|fc-overlay|frame-cord')"
    [ -z "$i" ] || problems+=("A program crashed during the test: $(grep -oE '/[^ ]*' <<<"$i" | sed 's!.*/!!' | sort -u | tr '\n' ' ')")
  fi

  if [ "${#problems[@]}" = 0 ]; then
    grep -q 'window: shown at' <<<"$lines" && shown=1
    ok "Passed. SteamVR's compositor kept running, the overlay started, no crash and no errors."
    if ! grep -q 'floating window: yes' <<<"$lines"; then
      say "This version had no floating window: what was tested is the tab in the SteamVR menu."
    elif [ -z "$shown" ]; then
      say "The window was not shown (that needs a worn headset), so only the start is tested."
    fi
    say "Next: try it in the headset, one thing at a time (docs/OVERLAY-WINDOW.md, section 7)."
    log "window check: passed"
    return 0
  fi
  for i in "${problems[@]}"; do
    tt_info "Problem: $i"
    log "window check: problem: $i"
  done
  # A test that failed leaves the window marked as off, with the app's own reason if it wrote one.
  [ "${#problems[@]}" = 1 ] || mark=1
  if [ "$mark" = 0 ]; then
    return 1
  elif grep -q '"off"' "$WC_GUARD" 2>/dev/null; then
    WC_KEEP="$(cat "$WC_GUARD")"
  elif [[ "$WC_KEEP" != *'"off"'* ]]; then
    WC_KEEP='{"state":"off","reason":"unclean"}'
  fi
  mkdir -p "$(dirname "$WC_GUARD")" 2>/dev/null
  i="$(grep -E "$WC_BAD|delivers no frames" <<<"$lines" | head -n 6)"
  [ -n "$i" ] || i="$(tail -n 6 <<<"$lines")"
  [ -n "$i" ] || i="$(tail -n 6 "$LOG" 2>/dev/null)"
  printf '%s\n' "$i" | redact | sed 's/^/  /'
  say "Do not use the window in the headset. It is marked as off: Frame Cord starts without it until you switch it on"
  say "again in its settings. Send these lines and ~/.local/share/frame-cord/app.log to whoever helps you."
  return 1
}

# do_version: machine-readable versions for the Trolli Tools menu and the app. Never fails, and asks
# GitHub with short time limits so a menu never waits long on a bad network: once, and a second time
# for the release list when "latest" is another kind of release.
do_version() {
  local cur tmp avail=unknown
  cur="$(current_version || true)"
  if have curl && have python3 && tmp="$(mktemp -d)"; then
    CLEAN_DL="$tmp"
    load_token
    if find_latest "$tmp" 4 2>/dev/null; then
      avail="$LATEST_VERSION"
    fi
  fi
  printf 'installed=%s\navailable=%s\n' "${cur:-none}" "$avail"
}

usage() {
  if [ -f "$0" ]; then awk 'NR > 1 { if (/^# Layout under/) exit; sub(/^# ?/, ""); print }' "$0"; else echo "See the header of tools/install.sh in the repo."; fi
}

main() {
  local mode=install from="" autostart="" yes=0 interactive=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --from) [ $# -ge 2 ] || die "--from needs a file."; from="$2"; mode=from; shift ;;
      --rollback) mode=rollback ;;
      --remove) mode=remove ;;
      --no-autostart) autostart=0 ;;
      --autostart) autostart=1 ;;
      --update) mode=update; UPDATE=1; QUIET=1; trap '' PIPE ;;
      --check) mode=check ;;
      --window-check) mode=window-check ;;
      --version) mode=version ;;
      --yes|-y) yes=1 ;;
      --background-update) mode=background; QUIET=1 ;;
      --refresh-launcher) mode=refresh; QUIET=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown option: $1 (try --help)" ;;
    esac
    shift
  done

  [ "$(id -u)" -ne 0 ] || die "Run this as your normal user, not with sudo."
  # --check is read-only and works offline: report and stop before anything else.
  if [ "$mode" = check ]; then do_check; exit $?; fi
  if [ "$mode" = version ]; then do_version; exit 0; fi
  if [ "$mode" = window-check ]; then do_window_check; exit $?; fi
  have tar && have sha256sum || die "tar and sha256sum are required."
  case "$mode" in install|from) [ "$yes" = 1 ] || interactive=1 ;; esac
  [ "$interactive" = 0 ] || banner
  [ "$mode" = remove ] || [ "$(uname -m)" = aarch64 ] || warn "This is not an ARM64 system; the release is the ARM64 build."
  case "$mode" in
    install) have curl || die "curl is missing. Install it and run this again."
             have python3 || die "python3 is missing. Install it and run this again."
             preflight "$interactive" ;;
    from) preflight "$interactive" ;;
  esac

  if [ "$mode" = remove ]; then do_remove; exit 0; fi
  # Rewrite only the launcher (used after the installer copy was refreshed, so
  # launcher fixes reach existing installs). Keeps the user's autostart choice.
  if [ "$mode" = refresh ]; then
    [ -x "$BIN" ] || exit 0
    write_launcher || exit $?
    # Menu entry and icon too (keeps the autostart choice); old entries had no own icon.
    if [ -f "$MENU_FILE" ]; then
      if [ -f "$AUTOSTART_FILE" ]; then write_entries 1 >/dev/null; else write_entries 0 >/dev/null; fi
    fi
    exit 0
  fi

  mkdir -p "$BASE" "$APPS"
  chmod 700 "$BASE" 2>/dev/null || true    # app.log can hold Discord page lines: for your user only
  if have flock; then
    exec 9>"$BASE/.lock"
    if [ "$mode" = background ]; then
      flock -n 9 || { log "update check: another installer is running"; exit 0; }
    elif [ "$mode" = update ]; then
      # A background update may be downloading this very version: wait for it (15 minutes at most
      # for its download), then see that it is done. FRAME_CORD_TEST_LOCK_WAIT is for the tests.
      flock -w "${FRAME_CORD_TEST_LOCK_WAIT:-1000}" 9 || die "Another install is still running."
    else
      flock -w 120 9 || die "Another install is running."
    fi
  fi

  case "$mode" in
    background)
      log "update check started"
      install_latest 5 background
      refresh_self_and_launcher
      exit 0
      ;;
    update)
      log "update from the app started"
      install_latest 30 update
      refresh_self_and_launcher
      # last: the app restarts on this, so the launcher is already the new one
      emit "state=$INSTALL_RESULT version=$INSTALL_VERSION"
      exit 0
      ;;
    rollback) do_rollback; exit 0 ;;
    from) do_from "$from" ;;
    install)
      if [ -n "${FRAME_CORD_TOKEN:-}" ]; then
        ( umask 077; printf '%s\n' "$FRAME_CORD_TOKEN" >"$TOKEN_FILE" )
        say "Saved the token for update checks (mode 600)."
      fi
      install_latest 30 interactive
      ;;
  esac

  # A first install starts at login; over an existing one the present choice stays (look before
  # the launcher is written).
  if [ -z "$autostart" ]; then
    autostart=1
    if [ -f "$BIN" ] && [ ! -f "$AUTOSTART_FILE" ]; then
      autostart=0
      say "Start at login stays off (--autostart turns it on)."
    fi
  fi

  # Keep a copy of this script so the launcher can update itself.
  if [ -r "$0" ] && [ -f "$0" ]; then
    if [ "$(readlink -f "$0")" != "$SELF_COPY" ]; then
      cp -f "$0" "$SELF_COPY.new" && chmod +x "$SELF_COPY.new" && mv -f "$SELF_COPY.new" "$SELF_COPY"
    fi
  else
    # Run from a pipe (curl ... | bash): fetch our own copy from the repo instead
    if fetch_self; then
      :
    elif [ ! -x "$SELF_COPY" ]; then
      warn "Could not keep a copy of this script, so automatic updates are off. Download install.sh to a file and run it again."
    fi
  fi
  write_launcher || die "The new launcher failed its syntax check; kept the old one."
  write_entries "$autostart"
  if [ "$interactive" = 1 ]; then
    ok "Frame Cord is installed."
    next_steps
  else
    say "Done. Start Frame Cord from the menu or run: $BIN"
  fi
}

main "$@"
