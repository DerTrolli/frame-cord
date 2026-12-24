#!/usr/bin/env bash
# End-to-end tests for tools/install.sh against a mocked GitHub API.
#
# Needs only bash, python3, curl, tar, sha256sum (plus coreutils/procps).
# Everything happens in a temp directory with a temp HOME; the real $HOME is
# never touched. install.sh refuses to run as root, so when started as root
# this script re-runs itself as user "nobody" (via setpriv or runuser).
#
# Usage: tests/install.test.sh [case-name-substring ...]

set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL="$HERE/../tools/install.sh"
SELF="$HERE/$(basename "${BASH_SOURCE[0]}")"

if [ "$(id -u)" -eq 0 ]; then
  echo "running as root: re-running as user nobody (install.sh refuses root)"
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=65534 --regid=65534 --clear-groups env -u HOME bash "$SELF" "$@"
  elif command -v runuser >/dev/null 2>&1; then
    exec runuser -u nobody -- bash "$SELF" "$@"
  fi
  echo "FAIL: running as root and neither setpriv nor runuser is available" >&2
  exit 1
fi

for t in python3 curl tar sha256sum pgrep pkill setsid; do
  command -v "$t" >/dev/null 2>&1 || { echo "FAIL: missing tool: $t" >&2; exit 1; }
done

ROOT="$(mktemp -d "${TMPDIR:-/tmp}/frame-cord-test.XXXXXX")" || exit 1
MOCK="$ROOT/mock"
REAL_PATH="$PATH"
SERVER_PID=""
TOKEN="test-token-123"
REPO="test/repo"
mkdir -p "$MOCK/files" "$ROOT/shims"

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  # Fake processes started by the tests all live under $ROOT.
  pkill -KILL -f "$ROOT/" 2>/dev/null
  rm -rf "$ROOT"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

# ---- mock GitHub API ---------------------------------------------------------

cat >"$ROOT/server.py" <<'PY'
import json, os, sys, time, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MOCK, TOKEN, REPO = sys.argv[1], sys.argv[2], sys.argv[3]

def read(name, default=""):
    try:
        return open(os.path.join(MOCK, name)).read().strip()
    except OSError:
        return default

def release(ver, port):
    base = "http://127.0.0.1:%d/assets/" % port
    names = ["frame-cord-%s-arm64.tar.gz" % ver, "frame-cord-%s-arm64.tar.gz.sha256" % ver]
    return {"tag_name": "app-v" + ver, "draft": False, "prerelease": False,
            "assets": [{"name": n, "url": base + n, "size": os.path.getsize(os.path.join(MOCK, "files", n))}
                       for n in names if os.path.exists(os.path.join(MOCK, "files", n))]}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def send(self, code, body=b"", ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        delay = float(read("delay", "0") or 0)
        if delay:
            time.sleep(delay)
        accept = self.headers.get("Accept", "")
        auth = self.headers.get("Authorization", "")
        with open(os.path.join(MOCK, "requests.log"), "a") as f:
            f.write("%s | %s | %s\n" % (self.path, accept, "auth" if auth else "noauth"))
        if auth != "Bearer " + TOKEN and not (read("public") == "1" and not auth):
            return self.send(404, b'{"message":"Not Found"}')   # what GitHub says for private repos
        port = self.server.server_address[1]
        path = self.path
        if path.startswith("/assets/"):
            if accept != "application/octet-stream":
                return self.send(415, b'{"message":"wrong Accept"}')
            p = os.path.join(MOCK, "files", os.path.basename(path))
            if not os.path.exists(p):
                return self.send(404)
            body = open(p, "rb").read()
            if path.endswith(".tar.gz") and (read("cut") or read("slow")):
                # "cut": the connection breaks half way. "slow": the file arrives in five pieces.
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if read("cut"):
                    self.wfile.write(body[:len(body) // 2])
                    self.close_connection = True
                    return
                step = len(body) // 5 + 1
                for i in range(0, len(body), step):
                    self.wfile.write(body[i:i + step])
                    self.wfile.flush()
                    time.sleep(float(read("slow")))
                return
            return self.send(200, body, "application/octet-stream")
        if path == "/repos/%s/contents/tools/install.sh" % REPO:
            if accept != "application/vnd.github.raw":
                return self.send(415, b'{"message":"wrong Accept"}')
            return self.send(200, open(os.path.join(MOCK, "install.sh"), "rb").read(), "text/plain")
        if "application/vnd.github+json" not in accept:
            return self.send(415, b'{"message":"wrong Accept"}')
        if path == "/repos/%s/releases/latest" % REPO:
            ver = read("latest")
            if not ver:
                return self.send(404, b'{"message":"Not Found"}')
            return self.send(200, json.dumps(release(ver, port)).encode())
        if path.startswith("/repos/%s/releases" % REPO):
            vers = [v for v in read("list").split() if v]
            return self.send(200, json.dumps([release(v, port) for v in vers]).encode())
        self.send(404)

srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
srv.daemon_threads = True
open(os.path.join(MOCK, "port"), "w").write(str(srv.server_address[1]))
srv.serve_forever()
PY

python3 -I "$ROOT/server.py" "$MOCK" "$TOKEN" "$REPO" >"$ROOT/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do [ -s "$MOCK/port" ] && break; sleep 0.1; done
[ -s "$MOCK/port" ] || { echo "FAIL: mock server did not start"; cat "$ROOT/server.log"; exit 1; }
PORT="$(cat "$MOCK/port")"

# pgrep/pkill shims: the launcher also stops any process named "vesktop" of the
# current user. Never let a test kill the developer's real Vesktop.
for t in pgrep pkill; do
  real="$(command -v "$t")"
  cat >"$ROOT/shims/$t" <<SHIM
#!/usr/bin/env bash
args=()
for a in "\$@"; do [ "\$a" = vesktop ] && a=vesktop-not-under-test; args+=("\$a"); done
exec "$real" "\${args[@]}"
SHIM
  chmod +x "$ROOT/shims/$t"
done

# ---- fixtures ----------------------------------------------------------------

# mktar VERSION OUTDIR [MARKER] : OUTDIR/frame-cord-VERSION-arm64.tar.gz whose
# top directory is vesktop-VERSION-arm64/ with an executable frame-cord that
# records its name, args and FC_TEST_VAR to $HOME/record/.
mktar() {
  local ver="$1" out="$2" marker="${3:-}" st
  st="$(mktemp -d "$ROOT/stage.XXXXXX")"
  mkdir -p "$st/vesktop-$ver-arm64" "$out"
  cat >"$st/vesktop-$ver-arm64/frame-cord" <<APP
#!/usr/bin/env bash
mkdir -p "\$HOME/record"
{ echo "version=$ver"; for a in "\$@"; do echo "arg=\$a"; done; echo "env=\${FC_TEST_VAR:-}"; echo "display=\${DISPLAY:-}"; echo "desktop=\${XDG_CURRENT_DESKTOP:-}"; echo "libs=\${LD_LIBRARY_PATH:-}\${LD_PRELOAD:-}"; echo "steam=\${FRAME_CORD_STEAM:-}"; echo "nice=\$(ps -o ni= -p \$\$ | tr -d ' ')"; } >"\$HOME/record/last"
echo x >>"\$HOME/record/count"
[ -x "\$HOME/record/on-start" ] && "\$HOME/record/on-start"
# Crash on demand: each line of record/crash is used up by one run.
# A signal name (TRAP, SEGV, TERM) kills the app with it; a number is its exit status.
if [ -s "\$HOME/record/crash" ]; then
  how="\$(head -n1 "\$HOME/record/crash")"; sed -i 1d "\$HOME/record/crash"
  case "\$how" in
    [0-9]*) exit "\$how" ;;
    *) trap - "\$how"; kill -s "\$how" \$\$; sleep 5 ;;
  esac
fi
[ -f "\$HOME/record/hang" ] && { echo \$\$ >"\$HOME/record/pid"; exec sleep 30; }
exit 0
APP
  chmod +x "$st/vesktop-$ver-arm64/frame-cord"
  printf 'PNGFAKE' >"$st/vesktop-$ver-arm64/frame-cord.png"
  [ -z "$marker" ] || echo "$marker" >"$st/vesktop-$ver-arm64/marker"
  # FC_PAD=KB: random ballast, for cases that need a download that takes more than one piece
  [ -z "${FC_PAD:-}" ] || head -c "$((FC_PAD * 1024))" /dev/urandom >"$st/vesktop-$ver-arm64/pad"
  tar -czf "$out/frame-cord-$ver-arm64.tar.gz" -C "$st" "vesktop-$ver-arm64"
  rm -rf "$st"
}

# publish VERSION [bad]: add a release to the mock (bad = wrong checksum).
publish() {
  local ver="$1" f="$MOCK/files"
  mktar "$ver" "$f"
  if [ "${2:-}" = bad ]; then
    printf '%064d  frame-cord-%s-arm64.tar.gz\n' 0 "$ver" >"$f/frame-cord-$ver-arm64.tar.gz.sha256"
  else
    (cd "$f" && sha256sum "frame-cord-$ver-arm64.tar.gz" >"frame-cord-$ver-arm64.tar.gz.sha256")
  fi
  echo "$ver" >>"$MOCK/list"
  echo "$ver" >"$MOCK/latest"
}

set_latest() { echo "$1" >"$MOCK/latest"; }

# ---- per-case environment ------------------------------------------------------

newenv() {
  T="$(mktemp -d "$ROOT/case.XXXXXX")"
  export HOME="$T/home" TMPDIR="$T/tmp"
  mkdir -p "$HOME" "$TMPDIR"
  rm -rf "$MOCK/files" "$MOCK/list" "$MOCK/latest" "$MOCK/delay" "$MOCK/requests.log" "$MOCK/cut" "$MOCK/slow" "$MOCK/install.sh"
  mkdir -p "$MOCK/files"
  unset FRAME_CORD_TOKEN FRAME_CORD_UPDATE FC_TEST_VAR NO_COLOR FRAME_CORD_NO_COLOR FRAME_CORD_OS_RELEASE
  export FRAME_CORD_TEST_FREE_MB=5000 FRAME_CORD_TEST_ARCH=aarch64   # disk-space check must not depend on the test machine
  export FRAME_CORD_API="http://127.0.0.1:$PORT" FRAME_CORD_REPO="$REPO"
  export PATH="$ROOT/shims:$REAL_PATH"
  export DISPLAY=:99 XDG_CURRENT_DESKTOP=test-desktop; unset WAYLAND_DISPLAY FRAME_CORD_STOP_AFTER
  BASE="$HOME/.local/share/frame-cord"
  APPS="$BASE/app"
  LAUNCHER="$HOME/.local/bin/frame-cord"
  OUT="$T/out"
}

run_install() { bash "$INSTALL" "$@" >"$OUT" 2>&1; RC=$?; }
installed() { FRAME_CORD_TOKEN="$TOKEN" run_install "$@"; }
cur() { basename "$(readlink "$APPS/current" 2>/dev/null)"; }
cur_is() { [ "$(cur)" = "$1" ]; }
prev() { basename "$(readlink "$APPS/previous" 2>/dev/null)"; }
recorded() { sed -n "s/^$1=//p" "$HOME/record/last" 2>/dev/null; }
runs() { wc -l <"$HOME/record/count" 2>/dev/null || echo 0; }

# wait_for SECONDS cmd... : poll until cmd succeeds.
wait_for() {
  local n=$(( $1 * 10 )); shift
  while [ "$n" -gt 0 ]; do "$@" && return 0; sleep 0.1; n=$((n - 1)); done
  return 1
}
bg_running() { pgrep -u "$(id -u)" -f "$BASE/install.sh --background-update" >/dev/null; }
bg_done() { ! bg_running; }
# The background updater must be finished before the case's dir can go away.
settle() { wait_for 20 bg_done; }

F=0
expect() { # expect DESCRIPTION cmd...
  local d="$1"; shift
  "$@" || { echo "    expected: $d"; F=1; }
}
eq() { [ "$1" = "$2" ] || { echo "    expected [$2], got [$1]"; return 1; }; }
has() { grep -qF -- "$2" "$1"; }
not_has() { ! grep -qF -- "$2" "$1"; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
absent() { ! exists "$1"; }
empty_dir() { [ -z "$(ls -A "$1")" ]; }
no_unpack() { local d; for d in "$APPS"/.unpack.*; do [ -e "$d" ] && return 1; done; return 0; }

# ---- cases -----------------------------------------------------------------------

case_fresh_install() {
  publish 1.0.0-frame.1
  installed
  expect "install exits 0" eq "$RC" 0
  expect "current is 1.0.0-frame.1" eq "$(cur)" 1.0.0-frame.1
  expect "app is executable" test -x "$APPS/current/frame-cord"
  expect "launcher installed" test -x "$LAUNCHER"
  expect "menu entry" exists "$HOME/.local/share/applications/frame-cord.desktop"
  expect "autostart entry" exists "$HOME/.config/autostart/frame-cord.desktop"
  expect "script copy for updates" test -x "$BASE/install.sh"
  expect "token saved mode 600" eq "$(stat -c %a "$BASE/token" 2>/dev/null)" 600
  expect "token content" eq "$(cat "$BASE/token" 2>/dev/null)" "$TOKEN"
  expect "no unpack leftovers" no_unpack
  expect "no temp leftovers" empty_dir "$TMPDIR"
  expect "token not printed" not_has "$OUT" "$TOKEN"
  expect "API requests carried Bearer auth" not_has "$MOCK/requests.log" "noauth"
  expect "asset requested as octet-stream" has "$MOCK/requests.log" "/assets/frame-cord-1.0.0-frame.1-arm64.tar.gz | application/octet-stream"
}

case_launcher_args() {
  publish 1.0.0
  installed
  FRAME_CORD_UPDATE=0 FC_TEST_VAR=hello "$LAUNCHER" --foo "two words" -- bar
  expect "launcher exits 0" eq "$?" 0
  expect "app ran from current" eq "$(recorded version)" 1.0.0
  expect "first arg is ozone x11" eq "$(sed -n 2p "$HOME/record/last")" "arg=--ozone-platform=x11"
  expect "logging to file enabled" eq "$(sed -n 3p "$HOME/record/last")" "arg=--enable-logging=file"
  expect "log file in data dir" eq "$(sed -n 4p "$HOME/record/last")" "arg=--log-file=$HOME/.local/share/frame-cord/app.log"
  expect "user args follow, intact" eq "$(sed -n '5,8p' "$HOME/record/last" | tr '\n' '|')" "arg=--foo|arg=two words|arg=--|arg=bar|"
  expect "env passed through" eq "$(recorded env)" hello
  # Rotation: the previous log moves to app.log.1 at each start.
  echo old-run >"$HOME/.local/share/frame-cord/app.log"
  FRAME_CORD_UPDATE=0 "$LAUNCHER"
  expect "old log rotated" eq "$(cat "$HOME/.local/share/frame-cord/app.log.1")" old-run
  expect "no stale app.log" absent "$HOME/.local/share/frame-cord/app.log"
  # Five runs are kept: .1 newest ... .5 oldest, older ones dropped.
  L="$HOME/.local/share/frame-cord"
  for r in 2 3 4 5 6 7; do echo "run$r" >"$L/app.log"; FRAME_CORD_UPDATE=0 "$LAUNCHER"; done
  expect "newest previous run in app.log.1" eq "$(cat "$L/app.log.1")" run7
  expect "fifth-newest run in app.log.5" eq "$(cat "$L/app.log.5")" run3
  expect "no app.log.6" absent "$L/app.log.6"
  # Niceness: FRAME_CORD_NICE is the level to reach (default 5), 0 means leave it alone.
  # The expected values hold when the test machine itself runs niced.
  base_ni="$(nice)"
  level() { local l="$1"; [ "$base_ni" -le "$l" ] || l="$base_ni"; [ "$l" -le 19 ] || l=19; echo "$l"; }
  expect "default: nice level 5" eq "$(recorded nice)" "$(level 5)"
  FRAME_CORD_UPDATE=0 FRAME_CORD_NICE=0 "$LAUNCHER"
  expect "nice 0 leaves niceness alone" eq "$(recorded nice)" "$base_ni"
  FRAME_CORD_UPDATE=0 FRAME_CORD_NICE=9 "$LAUNCHER"
  expect "custom nice level 9" eq "$(recorded nice)" "$(level 9)"
  # The Restart button starts the launcher from the already niced app: nothing adds up.
  FRAME_CORD_UPDATE=0 nice -n 5 "$LAUNCHER"
  expect "restart from a niced app stays at 5" eq "$(recorded nice)" "$(level "$((base_ni + 5))")"
  FRAME_CORD_UPDATE=0 nice -n 3 "$LAUNCHER"
  expect "only the difference is added" eq "$(recorded nice)" "$(level "$((base_ni > 2 ? base_ni + 3 : 5))")"
  FRAME_CORD_UPDATE=0 nice -n 12 "$LAUNCHER"
  expect "already higher: left alone" eq "$(recorded nice)" "$(level "$((base_ni + 12))")"
}

case_no_token() {
  publish 1.0.0
  run_install
  expect "exits non-zero" test "$RC" -ne 0
  expect "message names FRAME_CORD_TOKEN" has "$OUT" FRAME_CORD_TOKEN
  expect "nothing installed" absent "$APPS/current"
  expect "no launcher" absent "$LAUNCHER"
  expect "no unpack leftovers" no_unpack
  expect "no temp leftovers" empty_dir "$TMPDIR"
  FRAME_CORD_TOKEN=wrong run_install
  expect "wrong token also fails" test "$RC" -ne 0
}

case_bad_checksum() {
  publish 1.0.0
  installed
  publish 1.1.0 bad
  before="$(ls -A "$APPS" | tr '\n' ' ')"
  installed
  expect "exits non-zero" test "$RC" -ne 0
  expect "reports checksum mismatch" has "$OUT" "Checksum mismatch"
  expect "current unchanged" eq "$(cur)" 1.0.0
  expect "previous unchanged (none)" absent "$APPS/previous"
  expect "app dir listing unchanged" eq "$(ls -A "$APPS" | tr '\n' ' ')" "$before"
  expect "bad version not unpacked" absent "$APPS/1.1.0"
  expect "no unpack leftovers" no_unpack
  expect "no temp leftovers" empty_dir "$TMPDIR"
  # Fresh machine + bad checksum: still nothing left behind.
  rm -rf "$HOME/.local" "$HOME/.config"
  installed
  expect "fresh: exits non-zero" test "$RC" -ne 0
  expect "fresh: no current" absent "$APPS/current"
  expect "fresh: no launcher" absent "$LAUNCHER"
  expect "fresh: no unpack leftovers" no_unpack
  expect "fresh: no temp leftovers" empty_dir "$TMPDIR"
  # Tarball given with --from and a wrong sidecar checksum.
  mktar 2.0.0 "$T/dl"
  printf '%064d\n' 0 >"$T/dl/frame-cord-2.0.0-arm64.tar.gz.sha256"
  run_install --from "$T/dl/frame-cord-2.0.0-arm64.tar.gz"
  expect "--from bad sum fails" test "$RC" -ne 0
  expect "--from bad sum installs nothing" absent "$APPS/2.0.0"
  expect "--from: no unpack leftovers" no_unpack
}

case_background_update_ordering() {
  publish 1.7.2-frame.1
  installed
  publish 1.7.2-frame.10
  publish 1.7.2-frame.2
  set_latest 1.7.2-frame.10
  "$LAUNCHER"
  expect "launcher started the old version immediately" eq "$(recorded version)" 1.7.2-frame.1
  expect "background update reaches frame.10" wait_for 15 cur_is 1.7.2-frame.10
  settle
  expect "previous is frame.1" eq "$(prev)" 1.7.2-frame.1
  expect "no unpack leftovers" no_unpack
  "$LAUNCHER"
  expect "next start runs frame.10" eq "$(recorded version)" 1.7.2-frame.10
  settle
  # Latest release now older than what we run: never downgrade.
  set_latest 1.7.2-frame.2
  "$LAUNCHER"
  settle
  expect "no downgrade" eq "$(cur)" 1.7.2-frame.10
  run_install
  expect "manual install says up to date" has "$OUT" "Already up to date"
  expect "manual install did not downgrade" eq "$(cur)" 1.7.2-frame.10
  expect "launcher log written" has "$BASE/launcher.log" "now on version 1.7.2-frame.10"
}

case_new_version_names() {
  # From 1.7.3-frame.25 to 0.26.0: a plain version sort would call 0.26.0 older and never install it.
  publish 1.7.3-frame.25
  installed
  publish 0.26.0
  set_latest 0.26.0
  "$LAUNCHER"
  expect "background update goes from frame.25 to 0.26.0" wait_for 15 cur_is 0.26.0
  settle
  # What an older launcher still sees as latest must not bring the old name back.
  set_latest 1.7.3-frame.25
  run_install
  expect "0.26.0 stays when frame.25 is the latest" eq "$(cur)" 0.26.0
  publish 0.26.1
  set_latest 0.26.1
  run_install
  expect "third number counts" eq "$(cur)" 0.26.1
  publish 0.100.0
  set_latest 0.100.0
  run_install
  expect "0.100.0 is newer than 0.26.1" eq "$(cur)" 0.100.0
  publish 1.0.0
  set_latest 1.0.0
  run_install
  expect "1.0.0 is newer than 0.100.0" eq "$(cur)" 1.0.0
  # Back to an old name and forward again.
  rm -rf "$HOME/.local" "$HOME/.config"
  set_latest 1.7.3-frame.25
  installed
  set_latest 0.26.0
  run_install
  expect "by hand from frame.25 to 0.26.0" eq "$(cur)" 0.26.0
  run_install --rollback
  expect "rollback to the old name" eq "$(cur)" 1.7.3-frame.25
  "$LAUNCHER"
  settle
  expect "0.26.0 is not installed again by itself" eq "$(cur)" 1.7.3-frame.25
}

case_started_by_steam() {
  # Steam starts programs with its own library paths. An empty file stands for a library that does not fit:
  # curl (the update) and ffmpeg (Go Live, --check) must not see it, nor the app and what the app starts.
  local steam="$T/steamrt"
  publish 1.7.3-frame.25
  installed
  mkdir -p "$steam"
  : >"$steam/libcurl.so.4"
  expect "the stand-in breaks curl" test "$(LD_LIBRARY_PATH="$steam" curl --version >/dev/null 2>&1; echo $?)" -ne 0
  publish 0.26.0
  LD_LIBRARY_PATH="$steam" LD_PRELOAD="$steam/overlay.so" "$LAUNCHER" 2>/dev/null
  expect "app started" eq "$(recorded version)" 1.7.3-frame.25
  expect "app does not get Steam's library paths" eq "$(recorded libs)" ""
  expect "app is told that Steam started it" eq "$(recorded steam)" 1
  expect "background update works" wait_for 15 cur_is 0.26.0
  settle
  expect "launcher.log says so" has "$BASE/launcher.log" "started by Steam: left its library paths out"
  # The launcher before this one passes the paths on to the installer.
  publish 0.26.1
  LD_LIBRARY_PATH="$steam" bash "$BASE/install.sh" --background-update >/dev/null 2>&1
  expect "installer works with Steam's library paths" eq "$(cur)" 0.26.1
  rm -f "$BASE/launcher.log"
  "$LAUNCHER"
  settle
  expect "a normal start logs nothing about it" not_has "$BASE/launcher.log" "started by Steam"
  expect "and the app is not told so" eq "$(recorded steam)" ""
}

case_offline_fast() {
  publish 1.0.0
  installed
  # (a) connection refused
  FRAME_CORD_API="http://127.0.0.1:1" bash -c '
    s=$(date +%s%N); "$0"; e=$(date +%s%N); echo $(( (e - s) / 1000000 )) >"$1"' "$LAUNCHER" "$T/ms1"
  expect "refused: app started" eq "$(recorded version)" 1.0.0
  expect "refused: launcher took < 2s" test "$(cat "$T/ms1")" -lt 2000
  settle
  expect "refused: still on 1.0.0" eq "$(cur)" 1.0.0
  expect "refused: logged, no crash" has "$BASE/launcher.log" "no release information"
  # (b) server accepts but never answers in time
  echo 30 >"$MOCK/delay"
  bash -c 's=$(date +%s%N); "$0"; e=$(date +%s%N); echo $(( (e - s) / 1000000 )) >"$1"' "$LAUNCHER" "$T/ms2"
  expect "hung: launcher took < 2s" test "$(cat "$T/ms2")" -lt 2000
  expect "hung: app started again" eq "$(runs)" 2
  expect "hung: background check gives up (~5s)" wait_for 15 bg_done
  expect "hung: still on 1.0.0" eq "$(cur)" 1.0.0
  expect "no unpack leftovers" no_unpack
  echo 0 >"$MOCK/delay"
}

case_rollback() {
  publish 1.0.0
  installed
  publish 1.1.0
  installed
  expect "on 1.1.0" eq "$(cur)" 1.1.0
  expect "previous 1.0.0" eq "$(prev)" 1.0.0
  run_install --rollback
  expect "rollback exits 0" eq "$RC" 0
  expect "current 1.0.0" eq "$(cur)" 1.0.0
  expect "previous 1.1.0" eq "$(prev)" 1.1.0
  # The next start must not immediately update back to the version just left.
  "$LAUNCHER"
  settle
  expect "launcher ran 1.0.0" eq "$(recorded version)" 1.0.0
  expect "no reinstall after rollback" eq "$(cur)" 1.0.0
  expect "skip is logged" has "$BASE/launcher.log" "rolled back from"
  "$LAUNCHER"; settle
  expect "still 1.0.0 on a second start" eq "$(cur)" 1.0.0
  # An explicit install.sh still updates (and clears the skip marker).
  installed
  expect "explicit install goes to 1.1.0" eq "$(cur)" 1.1.0
  expect "skip marker cleared" absent "$BASE/skip-version"
  expect "previous is 1.0.0" eq "$(prev)" 1.0.0
  # A newer release than the one we left is picked up again.
  publish 1.2.0
  "$LAUNCHER"
  expect "newer release installs" wait_for 15 cur_is 1.2.0
  settle
  # Rollback without a previous version.
  newenv
  publish 1.0.0
  installed
  run_install --rollback
  expect "rollback without previous fails" test "$RC" -ne 0
  expect "says why" has "$OUT" "no previous version"
  expect "still on 1.0.0" eq "$(cur)" 1.0.0
}

case_reinstall_from() {
  mktar 3.0.0 "$T/dl" first
  (cd "$T/dl" && sha256sum frame-cord-3.0.0-arm64.tar.gz >frame-cord-3.0.0-arm64.tar.gz.sha256)
  run_install --from "$T/dl/frame-cord-3.0.0-arm64.tar.gz"
  expect "first --from exits 0" eq "$RC" 0
  expect "current 3.0.0" eq "$(cur)" 3.0.0
  expect "marker first" eq "$(cat "$APPS/3.0.0/marker")" first
  expect "launcher written without a token" test -x "$LAUNCHER"
  mktar 3.0.0 "$T/dl" second
  (cd "$T/dl" && sha256sum frame-cord-3.0.0-arm64.tar.gz >frame-cord-3.0.0-arm64.tar.gz.sha256)
  run_install --from "$T/dl/frame-cord-3.0.0-arm64.tar.gz"
  expect "reinstall exits 0" eq "$RC" 0
  expect "reinstalled content" eq "$(cat "$APPS/3.0.0/marker")" second
  expect "current still 3.0.0" eq "$(cur)" 3.0.0
  expect "previous not pointing at itself" absent "$APPS/previous"
  expect "no .old leftovers" absent "$APPS/3.0.0.old"
  expect "no unpack leftovers" no_unpack
  expect "no temp leftovers" empty_dir "$TMPDIR"
  expect "dir holds only the version and current" eq "$(ls -A "$APPS" | tr '\n' ' ')" "3.0.0 current "
  # Reinstall without a sidecar checksum (warns, still works).
  rm -f "$T/dl/frame-cord-3.0.0-arm64.tar.gz.sha256"
  run_install --from "$T/dl/frame-cord-3.0.0-arm64.tar.gz"
  expect "no sidecar: ok" eq "$RC" 0
  expect "no sidecar: warns" has "$OUT" "No checksum"
  # Different version keeps the old one as previous.
  mktar 3.1.0 "$T/dl"
  run_install --from "$T/dl/frame-cord-3.1.0-arm64.tar.gz"
  expect "now 3.1.0" eq "$(cur)" 3.1.0
  expect "previous 3.0.0" eq "$(prev)" 3.0.0
  # Unsafe version names are refused.
  cp "$T/dl/frame-cord-3.1.0-arm64.tar.gz" "$T/dl/frame-cord-..-arm64.tar.gz"
  run_install --from "$T/dl/frame-cord-..-arm64.tar.gz"
  expect "unsafe version refused" test "$RC" -ne 0
}

case_no_autostart() {
  publish 1.0.0
  installed --no-autostart
  expect "exits 0" eq "$RC" 0
  expect "no autostart entry" absent "$HOME/.config/autostart/frame-cord.desktop"
  expect "menu entry still there" exists "$HOME/.local/share/applications/frame-cord.desktop"
  expect "launcher still there" test -x "$LAUNCHER"
  # Turning autostart on again, then off again.
  installed --autostart
  expect "--autostart turns it on" exists "$HOME/.config/autostart/frame-cord.desktop"
  installed --no-autostart
  expect "--no-autostart removes it again" absent "$HOME/.config/autostart/frame-cord.desktop"
  # --no-autostart must not touch Vesktop's own autostart.
  mkdir -p "$HOME/.config/autostart"
  echo "[Desktop Entry]" >"$HOME/.config/autostart/vesktop.desktop"
  installed --no-autostart
  expect "vesktop autostart untouched" exists "$HOME/.config/autostart/vesktop.desktop"
}

case_vesktop_autostart() {
  publish 1.0.0
  mkdir -p "$HOME/.config/autostart"
  mkdir -p "$HOME/fakebin" && printf '#!/bin/sh\n' >"$HOME/fakebin/vesktop" && chmod +x "$HOME/fakebin/vesktop"
  printf '[Desktop Entry]\nName=Vesktop\nExec=env FOO=1 %s --start-minimized\n' "$HOME/fakebin/vesktop" >"$HOME/.config/autostart/vesktop.desktop"
  cp "$HOME/.config/autostart/vesktop.desktop" "$T/vesktop.orig"
  installed
  expect "vesktop autostart disabled" absent "$HOME/.config/autostart/vesktop.desktop"
  expect "backup exists" exists "$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  expect "frame-cord autostart present" exists "$HOME/.config/autostart/frame-cord.desktop"
  installed
  expect "second install keeps the backup" exists "$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  run_install --remove
  expect "remove exits 0" eq "$RC" 0
  expect "vesktop autostart restored" exists "$HOME/.config/autostart/vesktop.desktop"
  expect "restored unchanged" cmp -s "$HOME/.config/autostart/vesktop.desktop" "$T/vesktop.orig"
  expect "backup gone" absent "$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  expect "frame-cord autostart gone" absent "$HOME/.config/autostart/frame-cord.desktop"
}

case_stale_vesktop_autostart() {
  # Autostart entry left behind by a Vesktop that is no longer installed
  publish 1.0.0
  mkdir -p "$HOME/.config/autostart"
  printf '[Desktop Entry]\nName=Vesktop\nExec=%s/gone/vesktop\n' "$HOME" >"$HOME/.config/autostart/vesktop.desktop"
  installed
  expect "stale entry removed" absent "$HOME/.config/autostart/vesktop.desktop"
  expect "no backup of a stale entry" absent "$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  expect "says it removed a leftover" has "$OUT" "leftover Vesktop autostart"
  expect "no PATH note" not_has "$OUT" "not in your PATH"
  # a backup made earlier whose Vesktop has since gone is dropped, not restored
  printf '[Desktop Entry]\nExec=%s/gone/vesktop\n' "$HOME" >"$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  run_install --remove
  expect "stale backup not restored" absent "$HOME/.config/autostart/vesktop.desktop"
  expect "stale backup deleted" absent "$HOME/.config/autostart/vesktop.desktop.frame-cord-disabled"
  expect "remove names the right data folder" has "$OUT" ".config/frame-cord"
}

case_remove_keeps_vesktop_config() {
  publish 1.0.0
  mkdir -p "$HOME/.config/vesktop/sessionData"
  echo secret >"$HOME/.config/vesktop/sessionData/login"
  echo '{}' >"$HOME/.config/vesktop/settings.json"
  installed
  run_install --remove
  expect "remove exits 0" eq "$RC" 0
  expect "login data kept" eq "$(cat "$HOME/.config/vesktop/sessionData/login" 2>/dev/null)" secret
  expect "settings kept" exists "$HOME/.config/vesktop/settings.json"
  expect "install dir gone" absent "$BASE"
  expect "launcher gone" absent "$LAUNCHER"
  expect "menu entry gone" absent "$HOME/.local/share/applications/frame-cord.desktop"
  expect "autostart gone" absent "$HOME/.config/autostart/frame-cord.desktop"
  run_install --remove
  expect "remove is idempotent" eq "$RC" 0
}

# Spawn a sleeping fake process whose command line contains script path $1.
spawn_sleeper() {
  mkdir -p "$(dirname "$1")"
  # No exec: bash must stay the process so its command line holds the path.
  printf '#!/usr/bin/env bash\nsleep 300\n' >"$1"
  chmod +x "$1"
  setsid bash "$1" </dev/null >/dev/null 2>&1 &
  SPAWNED=$!
}
# A zombie (killed, not yet reaped by a lazy init) counts as dead.
alive() { kill -0 "$1" 2>/dev/null && [ "$(ps -o stat= -p "$1" 2>/dev/null | cut -c1)" != Z ]; }
dead() { ! alive "$1"; }

case_launcher_kill_scope() {
  publish 1.0.0
  installed
  spawn_sleeper "$APPS/current/sleeper.sh"; running="$SPAWNED"
  spawn_sleeper "$APPS/.unpack.ABC123/vesktop-9.9.9-arm64/sleeper.sh"; unpacking="$SPAWNED"
  spawn_sleeper "$T/elsewhere/app/current/sleeper.sh"; other="$SPAWNED"
  sleep 0.5
  expect "fixtures running" alive "$running"
  FRAME_CORD_UPDATE=0 "$LAUNCHER"
  expect "launcher exits 0" eq "$?" 0
  expect "running app was stopped" dead "$running"
  expect "process in .unpack dir untouched" alive "$unpacking"
  expect "unrelated process untouched" alive "$other"
  expect "app started afterwards" eq "$(recorded version)" 1.0.0
  # Previous version's processes are also "the app".
  publish 1.1.0
  installed
  spawn_sleeper "$APPS/1.0.0/sleeper.sh"; old="$SPAWNED"
  sleep 0.5
  FRAME_CORD_UPDATE=0 "$LAUNCHER"
  expect "process of the previous version stopped" dead "$old"
  expect ".unpack process still untouched" alive "$unpacking"
  kill "$unpacking" "$other" 2>/dev/null
}

case_piped_install() {
  # curl ... | FRAME_CORD_TOKEN=... bash: no file on disk, so the script fetches its own copy
  publish 1.0.0
  cp "$INSTALL" "$MOCK/install.sh"
  ( cd "$HOME" && FRAME_CORD_TOKEN="$TOKEN" bash <"$INSTALL" >"$OUT" 2>&1 ); RC=$?
  expect "piped install exits 0" eq "$RC" 0
  expect "current is 1.0.0" eq "$(cur)" 1.0.0
  expect "script copy fetched from the repo" cmp -s "$BASE/install.sh" "$INSTALL"
  expect "script copy is executable" test -x "$BASE/install.sh"
  expect "fetched as raw with auth" has "$MOCK/requests.log" "/contents/tools/install.sh | application/vnd.github.raw | auth"
  expect "no 'updates are off' note" not_has "$OUT" "automatic updates are off"
  publish 1.1.0
  { cat "$INSTALL"; echo "# newer installer"; } >"$MOCK/install.sh"
  echo "# stale launcher marker" >>"$LAUNCHER"
  "$LAUNCHER" >/dev/null 2>&1
  settle
  expect "launcher update works after piped install" eq "$(cur)" 1.1.0
  expect "background update rewrote the launcher" not_has "$LAUNCHER" "stale launcher marker"
  expect "refreshed launcher has crash recovery" has "$LAUNCHER" "FRAME_CORD_RESTARTS"
  expect "background update refreshed the installer copy" cmp -s "$BASE/install.sh" "$MOCK/install.sh"
}

case_public_no_token() {
  # Once the repo is public: no token at all, plain curl | bash
  echo 1 >"$MOCK/public"
  publish 1.0.0
  cp "$INSTALL" "$MOCK/install.sh"
  ( cd "$HOME" && env -u FRAME_CORD_TOKEN bash <"$INSTALL" >"$OUT" 2>&1 ); RC=$?
  rm -f "$MOCK/public"
  expect "install without token exits 0" eq "$RC" 0
  expect "current is 1.0.0" eq "$(cur)" 1.0.0
  expect "no token file" absent "$BASE/token"
  expect "script copy fetched" cmp -s "$BASE/install.sh" "$INSTALL"
  expect "requests sent without auth" not_has "$MOCK/requests.log" "| auth"
}

case_crash_restart() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.1
  # Two crashes (SIGTRAP as seen when SteamVR restarts, then exit 1), then a normal exit.
  mkdir -p "$HOME/record"; printf 'TRAP\n1\n' >"$HOME/record/crash"
  : >"$HOME/record/count"
  "$LAUNCHER"; rc=$?
  expect "launcher exits 0 after recovering" eq "$rc" 0
  expect "app started three times" eq "$(runs)" 3
  expect "args kept on restart" eq "$(recorded arg | head -n1)" "--ozone-platform=x11"
  expect "signal crash logged" has "$BASE/launcher.log" "app died (signal 5); restart 1 of 5"
  expect "exit-status crash logged" has "$BASE/launcher.log" "app died (exit status 1); restart 2 of 5"
  expect "normal exit logged" has "$BASE/launcher.log" "app exited normally"
  # Normal close: no restart.
  : >"$HOME/record/count"
  "$LAUNCHER"
  expect "window close: started once" eq "$(runs)" 1
  # Killed with TERM (new launch, logout): no restart.
  : >"$HOME/record/count"; echo TERM >"$HOME/record/crash"
  "$LAUNCHER"; rc=$?
  expect "TERM: launcher exits 0" eq "$rc" 0
  expect "TERM: started once" eq "$(runs)" 1
  # Crash loop: gives up after FRAME_CORD_RESTARTS restarts with the crash status.
  : >"$HOME/record/count"; printf 'SEGV\nSEGV\nSEGV\nSEGV\n' >"$HOME/record/crash"
  FRAME_CORD_RESTARTS=2 "$LAUNCHER"; rc=$?
  expect "crash loop: 1 start + 2 restarts" eq "$(runs)" 3
  expect "crash loop: exit status is the crash" eq "$rc" 139
  expect "crash loop: gave up logged" has "$BASE/launcher.log" "gave up after 2 restarts"
  # Stopping the launcher stops the app and does not restart it.
  rm -f "$HOME/record/crash"; : >"$HOME/record/count"; touch "$HOME/record/hang"
  "$LAUNCHER" & lp=$!
  started() { [ "$(runs)" -ge 1 ]; }
  wait_for 5 started; sleep 0.3
  kill -TERM "$lp"; wait "$lp"; rc=$?
  expect "stopped launcher exits 0" eq "$rc" 0
  app_pid="$(cat "$HOME/record/pid")"
  app_gone() { ! kill -0 "$app_pid" 2>/dev/null; }
  expect "app was stopped with it" wait_for 5 app_gone
  expect "stop: started once" eq "$(runs)" 1
  rm -f "$HOME/record/hang"
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

case_camera_restore() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.1
  # systemctl shim: records its calls
  mkdir -p "$HOME/shim"
  cat >"$HOME/shim/systemctl" <<'SHIM'
#!/usr/bin/env bash
echo "$*" >>"$HOME/record/systemctl"
exit 0
SHIM
  chmod +x "$HOME/shim/systemctl"
  export PATH="$HOME/shim:$PATH"
  mkdir -p "$HOME/record"; : >"$HOME/record/systemctl"
  # No marker: the launcher leaves the camera alone.
  "$LAUNCHER"
  expect "no marker: systemctl not called" eq "$(wc -l <"$HOME/record/systemctl" | tr -d ' ')" 0
  # Marker left by the app: the launcher starts the camera when it exits, and removes the marker.
  touch "$BASE/camera-stopped"
  "$LAUNCHER"; rc=$?
  expect "launcher exits 0" eq "$rc" 0
  expect "camera unit started" eq "$(cat "$HOME/record/systemctl")" "--user start steamvr-v4l2cam"
  expect "marker removed" absent "$BASE/camera-stopped"
  expect "restore logged" has "$BASE/launcher.log" "camera: started steamvr-v4l2cam again"
  # Also after a crash loop gives up.
  : >"$HOME/record/systemctl"; touch "$BASE/camera-stopped"
  printf 'SEGV\nSEGV\n' >"$HOME/record/crash"
  FRAME_CORD_RESTARTS=1 "$LAUNCHER"; rc=$?
  expect "gave up with the crash status" eq "$rc" 139
  expect "crash loop: camera started" eq "$(cat "$HOME/record/systemctl")" "--user start steamvr-v4l2cam"
  expect "crash loop: marker removed" absent "$BASE/camera-stopped"
  # And when the launcher is stopped with TERM while the app runs.
  : >"$HOME/record/systemctl"; : >"$HOME/record/count"; touch "$HOME/record/hang" "$BASE/camera-stopped"
  "$LAUNCHER" & lp=$!
  started() { [ "$(runs)" -ge 1 ]; }
  wait_for 5 started; sleep 0.3
  kill -TERM "$lp"; wait "$lp"
  expect "TERM: camera started" eq "$(cat "$HOME/record/systemctl")" "--user start steamvr-v4l2cam"
  expect "TERM: marker removed" absent "$BASE/camera-stopped"
  rm -f "$HOME/record/hang"
  # Without systemctl nothing breaks, the marker is dropped.
  rm -rf "$HOME/shim"; export PATH="$ROOT/shims:$REAL_PATH"
  touch "$BASE/camera-stopped"
  "$LAUNCHER"; rc=$?
  expect "no systemctl: launcher exits 0" eq "$rc" 0
  if command -v systemctl >/dev/null 2>&1; then
    # a real systemctl exists here and fails (no user session): the marker is kept for a retry
    expect "failing systemctl: marker kept" exists "$BASE/camera-stopped"
  else
    expect "no systemctl: marker removed" absent "$BASE/camera-stopped"
  fi
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

case_interrupted_update() {
  # The Frame was switched off while the launcher's background update was downloading.
  publish 1.0.0
  installed
  publish 1.1.0
  echo 3 >"$MOCK/delay"
  ( setsid bash "$BASE/install.sh" --background-update >/dev/null 2>&1 & echo $! >"$T/bgpid" )
  sleep 1
  pkill -KILL -f "$BASE/install.sh --background-update" 2>/dev/null   # the script only, like OOM
  mkdir -p "$APPS/.unpack.DEAD01/vesktop-1.1.0-arm64"; echo half >"$APPS/.unpack.DEAD01/vesktop-1.1.0-arm64/frame-cord"
  wait_for 5 bg_done
  rm -f "$MOCK/delay"
  expect "still on the old version after the interruption" eq "$(cur)" 1.0.0
  expect "old version still runs" test -x "$APPS/current/frame-cord"
  FRAME_CORD_RESTARTS=0 "$LAUNCHER" >/dev/null 2>&1
  settle
  expect "next start installs the update" eq "$(cur)" 1.1.0
  expect "interrupted unpack dir cleaned up" no_unpack
}

# ---- hardening cases ---------------------------------------------------------------

# Install a systemctl shim into $HOME/shim: logs "<args> runs=<app starts so far>", exits $1.
shim_systemctl() {
  mkdir -p "$HOME/shim" "$HOME/record"
  cat >"$HOME/shim/systemctl" <<SHIM
#!/usr/bin/env bash
echo "\$* runs=\$(wc -l <"\$HOME/record/count" 2>/dev/null || echo 0)" >>"\$HOME/record/systemctl"
exit $1
SHIM
  chmod +x "$HOME/shim/systemctl"
  export PATH="$HOME/shim:$PATH"
  : >"$HOME/record/systemctl"
}

case_camera_marker_kept_on_failure() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  shim_systemctl 1
  touch "$BASE/camera-stopped"
  "$LAUNCHER"
  expect "systemctl was tried" has "$HOME/record/systemctl" "--user start steamvr-v4l2cam"
  expect "marker kept when the start failed" exists "$BASE/camera-stopped"
  shim_systemctl 0
  "$LAUNCHER"
  expect "marker removed once the start worked" absent "$BASE/camera-stopped"
}

case_camera_restore_at_start() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  shim_systemctl 0
  : >"$HOME/record/count"
  touch "$BASE/camera-stopped"   # stale marker, e.g. from a SIGKILLed launcher
  "$LAUNCHER"
  expect "camera restored once" eq "$(wc -l <"$HOME/record/systemctl" | tr -d ' ')" 1
  expect "restored before the app started" has "$HOME/record/systemctl" "runs=0"
  expect "marker removed" absent "$BASE/camera-stopped"
}

case_from_validation() {
  mktar 1.0.0 "$T/dl"
  good="$T/dl/frame-cord-1.0.0-arm64.tar.gz"
  for bad in foo.tar.gz frame-cord-abc-arm64.tar.gz frame-cord-v1.0-arm64.tar.gz frame-cord-1.0.0-arm64.tar.gz.bak frame-cord--arm64.tar.gz; do
    cp "$good" "$T/dl/$bad"
    run_install --from "$T/dl/$bad"
    expect "$bad refused" test "$RC" -ne 0
    expect "$bad installed nothing" absent "$APPS/current"
  done
  # existing but empty / garbled / short checksum files must not skip verification
  for content in "" "garbage here" "abc123"; do
    printf '%s' "$content" >"$good.sha256"
    run_install --from "$good"
    expect "checksum file [$content] refused" test "$RC" -ne 0
    expect "checksum file [$content] installed nothing" absent "$APPS/current"
  done
  (cd "$T/dl" && sha256sum "frame-cord-1.0.0-arm64.tar.gz" >"$good.sha256")
  run_install --from "$good"
  expect "valid name + checksum installs" eq "$RC" 0
  expect "current 1.0.0" eq "$(cur)" 1.0.0
}

case_launcher_self_refresh() {
  mktar 1.0.0 "$T/dl"
  run_install --from "$T/dl/frame-cord-1.0.0-arm64.tar.gz"
  cp "$LAUNCHER" "$T/launcher.orig"
  # A new installer whose launcher template is broken: the old launcher stays.
  sed '/^# Frame Cord launcher/a fi' "$INSTALL" >"$T/broken.sh"
  bash -n "$T/broken.sh" || echo "    test setup: broken.sh itself should parse"
  bash "$T/broken.sh" --refresh-launcher >"$OUT" 2>&1; RC=$?
  expect "broken launcher: refresh fails" test "$RC" -ne 0
  expect "broken launcher: old launcher kept" cmp -s "$LAUNCHER" "$T/launcher.orig"
  expect "broken launcher: no .new leftover" absent "$LAUNCHER.new"
  # A good new launcher replaces it and the old one is kept as .prev.
  sed '/^# Frame Cord launcher/a # second revision' "$INSTALL" >"$T/good.sh"
  bash "$T/good.sh" --refresh-launcher >"$OUT" 2>&1; RC=$?
  expect "good refresh exits 0" eq "$RC" 0
  expect "new launcher in place" has "$LAUNCHER" "# second revision"
  expect "old launcher kept as .prev" cmp -s "$LAUNCHER.prev" "$T/launcher.orig"
  # A fetched installer that parses but fails --help is not put in place.
  cmp -s "$BASE/install.sh" "$INSTALL" || echo "    test setup: script copy differs"
  printf '#!/usr/bin/env bash\nexit 3\n' >"$MOCK/install.sh"
  publish 1.1.0
  FRAME_CORD_TOKEN="$TOKEN" bash "$BASE/install.sh" --background-update >/dev/null 2>&1
  expect "bad fetched installer rejected" cmp -s "$BASE/install.sh" "$INSTALL"
  expect "no temp leftovers" empty_dir "$TMPDIR"
}

case_atomic_writes() {
  publish 1.0.0
  installed
  ino() { stat -c %i "$1"; }
  s1="$(ino "$BASE/install.sh")"; m1="$(ino "$HOME/.local/share/applications/frame-cord.desktop")"
  a1="$(ino "$HOME/.config/autostart/frame-cord.desktop")"
  installed
  expect "script copy replaced via rename" test "$(ino "$BASE/install.sh")" != "$s1"
  expect "menu entry replaced via rename" test "$(ino "$HOME/.local/share/applications/frame-cord.desktop")" != "$m1"
  expect "autostart entry replaced via rename" test "$(ino "$HOME/.config/autostart/frame-cord.desktop")" != "$a1"
  expect "no .new leftovers" eq "$(find "$HOME/.local" "$HOME/.config" -name '*.new' | wc -l | tr -d ' ')" 0
}

case_desktop_quoting() {
  export HOME="$T/my home"; mkdir -p "$HOME"
  BASE="$HOME/.local/share/frame-cord"; APPS="$BASE/app"; LAUNCHER="$HOME/.local/bin/frame-cord"
  mktar 1.0.0 "$T/dl"
  run_install --from "$T/dl/frame-cord-1.0.0-arm64.tar.gz"
  expect "install exits 0" eq "$RC" 0
  for f in "$HOME/.local/share/applications/frame-cord.desktop" "$HOME/.config/autostart/frame-cord.desktop"; do
    ex="$(sed -n 's/^Exec=//p' "$f")"
    expect "Exec quoted: $ex" eq "$(python3 -I -c 'import shlex,sys; print(shlex.split(sys.argv[1].replace("\\\\","\\"))[0])' "$ex")" "$LAUNCHER"
  done
}

case_stop_in_restart_gap() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  realdate="$(command -v date)"
  mkdir -p "$HOME/shim" "$HOME/record"
  printf '#!/usr/bin/env bash\n[ -e "$HOME/record/slowdate" ] && sleep 1.5\nexec %s "$@"\n' "$realdate" >"$HOME/shim/date"
  chmod +x "$HOME/shim/date"
  export PATH="$HOME/shim:$PATH"
  touch "$HOME/record/hang" "$HOME/record/slowdate"
  "$LAUNCHER" & lp=$!
  sleep 0.5
  kill -TERM "$lp"     # lands while the launcher is between the loop top and starting the app
  launcher_gone() { ! kill -0 "$lp" 2>/dev/null; }
  expect "launcher honours a stop that arrived before the app started" wait_for 8 launcher_gone
  if ! launcher_gone; then kill -KILL "$lp" 2>/dev/null; fi
  [ -s "$HOME/record/pid" ] && kill -KILL "$(cat "$HOME/record/pid")" 2>/dev/null
  rm -f "$HOME/record/hang" "$HOME/record/slowdate"
}

case_launch_lock() {
  command -v flock >/dev/null 2>&1 || { echo "    (flock missing, skipped)"; return 0; }
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  mkdir -p "$HOME/record"; : >"$HOME/record/count"
  # Another launch is in its kill-and-start section: this one backs off quietly.
  flock "$BASE/launch.lock" sleep 2 & holder=$!
  sleep 0.3
  "$LAUNCHER" >"$OUT" 2>&1; rc=$?
  expect "busy: exits 0" eq "$rc" 0
  expect "busy: no app started" eq "$(runs)" 0
  expect "busy: quiet" test ! -s "$OUT"
  wait "$holder" 2>/dev/null
  # The running app must not inherit the lock.
  touch "$HOME/record/hang"
  "$LAUNCHER" & lp=$!
  started() { [ "$(runs)" -ge 1 ]; }
  wait_for 5 started; sleep 0.3
  expect "lock is free while the app runs" flock -n "$BASE/launch.lock" true
  kill -TERM "$lp"; wait "$lp" 2>/dev/null
  rm -f "$HOME/record/hang"
}

case_old_instance_ignores_term() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  mkdir -p "$HOME/record"; : >"$HOME/record/count"
  printf '#!/usr/bin/env bash\ntrap "" TERM\nwhile :; do sleep 1; done\n' >"$APPS/current/stubborn.sh"
  chmod +x "$APPS/current/stubborn.sh"
  setsid bash "$APPS/current/stubborn.sh" </dev/null >/dev/null 2>&1 &
  stubborn=$!
  sleep 0.5
  expect "fixture running" alive "$stubborn"
  "$LAUNCHER" >/dev/null 2>&1 & lp=$!
  expect "stubborn instance is killed (escalation)" wait_for 20 dead "$stubborn"
  started() { [ "$(runs)" -ge 1 ]; }
  expect "app started afterwards" wait_for 10 started
  kill -KILL "$stubborn" 2>/dev/null
  wait "$lp" 2>/dev/null
}

case_remove_full() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  shim_systemctl 0
  : >"$HOME/record/count"
  touch "$HOME/record/hang"
  "$LAUNCHER" & lp=$!
  started() { [ "$(runs)" -ge 1 ]; }
  wait_for 5 started; sleep 0.3
  echo log >"$BASE/app.log"; echo log >"$BASE/app.log.1"; echo log >"$BASE/app.crash.log"
  echo 1.0.0 >"$BASE/skip-version"; touch "$BASE/camera-stopped" "$BASE/launch.lock"
  run_install --remove
  expect "remove exits 0" eq "$RC" 0
  wait "$lp" 2>/dev/null
  expect "launcher stopped" dead "$lp"
  app_pid="$(cat "$HOME/record/pid")"
  expect "app stopped" dead "$app_pid"
  expect "whole data dir gone" absent "$BASE"
  expect "camera restored" has "$HOME/record/systemctl" "--user start steamvr-v4l2cam"
  expect "launcher gone" absent "$LAUNCHER"
}

case_replaced_keeps_crash_log() {
  # A newer launch KILLs an app that ignored TERM: the old launcher must not call that a
  # crash (no restart, no copying the new instance's log over app.crash.log).
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.1
  mkdir -p "$HOME/record"; touch "$HOME/record/hang"
  echo "real crash log" >"$BASE/app.crash.log"
  "$LAUNCHER" >/dev/null 2>&1 & old=$!
  wait_for 5 test -s "$HOME/record/pid"; first="$(cat "$HOME/record/pid")"
  rm -f "$HOME/record/pid"
  # Simulate the newer instance: a process under app/current that is not a --type= helper,
  # then KILL the first app like the escalation does.
  spawn_sleeper "$APPS/current/other-main.sh"; other="$SPAWNED"
  sleep 0.3
  kill -KILL "$first"
  wait "$old"; rc=$?
  expect "old launcher exits 0" eq "$rc" 0
  expect "logged as taken over" has "$BASE/launcher.log" "another instance took over"
  expect "crash log untouched" eq "$(cat "$BASE/app.crash.log")" "real crash log"
  kill "$other" 2>/dev/null
  # Crash with only a dying instance's helper left (--type=renderer): still restarts.
  rm -f "$HOME/record/hang"; : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"
  ( exec -a "$APPS/current/frame-cord --type=renderer" sleep 3 ) & helper=$!
  "$LAUNCHER" >/dev/null 2>&1
  expect "helper process does not block the crash restart" eq "$(runs)" 2
  kill "$helper" 2>/dev/null
  rm -f "$HOME/record/hang"
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

# ---- launcher versioning and instance replacement ---------------------------------------

# The launcher template and its version. Changing the template without bumping the version
# means old installs never pick the change up (the app refreshes a launcher only when the
# bundled installer's version is higher). Edit the template: bump the version line in it,
# then update both values here (the failure message prints the new hash).
LAUNCHER_VERSION_EXPECTED=8
LAUNCHER_SHA_EXPECTED=3eef3994f578985206e0a1728962e21ac86e85ee4ce3624f97c8c624d7a5cf7d

heredoc_sha() { awk "/<<.LAUNCHER.\$/{f=1;next} /^LAUNCHER\$/{f=0} f" "$INSTALL" | sha256sum | cut -d' ' -f1; }
heredoc_version() { awk "/<<.LAUNCHER.\$/{f=1;next} /^LAUNCHER\$/{f=0} f" "$INSTALL" | sed -n 's/^# frame-cord-launcher-version: \([0-9][0-9]*\)$/\1/p' | head -n1; }

case_launcher_version_bumped() {
  got_v="$(heredoc_version)"; got_h="$(heredoc_sha)"
  expect "template has a '# frame-cord-launcher-version: N' line" test -n "$got_v"
  if [ "$got_h" != "$LAUNCHER_SHA_EXPECTED" ]; then
    echo "    the launcher heredoc changed (sha256 $got_h): bump '# frame-cord-launcher-version' in it"
    echo "    (now $got_v) and set LAUNCHER_VERSION_EXPECTED / LAUNCHER_SHA_EXPECTED in this test"
    F=1
  fi
  expect "recorded version matches the template (bump it together with the hash)" eq "$got_v" "$LAUNCHER_VERSION_EXPECTED"
}

case_refresh_old_exec_launcher() {
  mktar 1.0.0 "$T/dl"
  run_install --from "$T/dl/frame-cord-1.0.0-arm64.tar.gz"
  # The 13 Dec launcher: a plain exec, no version line.
  printf '#!/usr/bin/env bash\n# Frame Cord launcher (written by install.sh).\nexec "$HOME/.local/share/frame-cord/app/current/frame-cord" "$@"\n' >"$LAUNCHER"
  chmod +x "$LAUNCHER"
  bash "$INSTALL" --refresh-launcher >"$OUT" 2>&1; RC=$?
  expect "refresh exits 0" eq "$RC" 0
  expect "launcher now has the version line" eq "$(sed -n 's/^# frame-cord-launcher-version: \([0-9][0-9]*\)$/\1/p' "$LAUNCHER")" "$LAUNCHER_VERSION_EXPECTED"
  expect "new launcher has the single-instance logic" has "$LAUNCHER" "closing a running instance"
  expect "old launcher kept as .prev" has "$LAUNCHER.prev" 'exec "$HOME/.local/share/frame-cord/app/current/frame-cord"'
  FRAME_CORD_UPDATE=0 "$LAUNCHER" >/dev/null 2>&1
  expect "refreshed launcher starts the app" eq "$(recorded version)" 1.0.0
}

# Fake instance: a main process (no --type=) that starts a helper (--type=renderer). On TERM the
# main takes a second to shut down and then KILLs its helper, like Chromium. Everything is logged
# to $T/order in the order it happens.
spawn_instance() {
  mkdir -p "$APPS/current"
  cat >"$APPS/current/helper.sh" <<EOF
#!/usr/bin/env bash
trap 'echo helper-term >>"$T/order"; exit 0' TERM
while :; do sleep 0.2; done
EOF
  cat >"$APPS/current/main.sh" <<EOF
#!/usr/bin/env bash
bash "$APPS/current/helper.sh" --type=renderer </dev/null >/dev/null 2>&1 & H=\$!
echo \$H >"$T/helper.pid"
trap 'echo main-term >>"$T/order"; sleep 1; kill -KILL \$H 2>/dev/null; echo main-exit >>"$T/order"; exit 0' TERM
while :; do sleep 0.2; done
EOF
  chmod +x "$APPS/current/helper.sh" "$APPS/current/main.sh"
  : >"$T/order"
  setsid bash "$APPS/current/main.sh" </dev/null >/dev/null 2>&1 &
  MAIN_PID=$!
  wait_for 5 test -s "$T/helper.pid"; HELPER_PID="$(cat "$T/helper.pid")"
  sleep 0.5
}

case_term_main_before_helpers() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0
  spawn_instance
  expect "fixtures running" alive "$HELPER_PID"
  "$LAUNCHER" >/dev/null 2>&1
  expect "launcher exits 0" eq "$?" 0
  expect "main got TERM and exited; nothing else was logged" eq "$(tr '\n' ' ' <"$T/order")" "main-term main-exit "
  expect "helper never got TERM" not_has "$T/order" helper-term
  expect "main stopped" dead "$MAIN_PID"
  expect "helper stopped" dead "$HELPER_PID"
  expect "app started afterwards" eq "$(recorded version)" 1.0.0
}

case_remove_term_main_before_helpers() {
  publish 1.0.0
  installed
  spawn_instance
  run_install --remove
  expect "remove exits 0" eq "$RC" 0
  expect "main got TERM and exited; nothing else was logged" eq "$(tr '\n' ' ' <"$T/order")" "main-term main-exit "
  expect "helper never got TERM" not_has "$T/order" helper-term
  expect "main stopped" dead "$MAIN_PID"
  expect "helper stopped" dead "$HELPER_PID"
}

case_session_env_and_time_box() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0; unset XDG_CURRENT_DESKTOP
  mkdir -p "$HOME/shim" "$HOME/record"
  cat >"$HOME/shim/systemctl" <<'SHIM'
#!/usr/bin/env bash
echo "$*" >>"$HOME/record/systemctl"
if [ "$*" = "--user show-environment" ]; then
  [ -f "$HOME/record/no-session" ] && exit 0
  printf 'HOME=/elsewhere\nDISPLAY=:0\nXDG_CURRENT_DESKTOP=gamescope\nXAUTHORITY=/tmp/xauth\n'
fi
exit 0
SHIM
  chmod +x "$HOME/shim/systemctl"
  export PATH="$HOME/shim:$PATH"
  # From an SSH shell: no DISPLAY -> the session's variables are used (only the listed ones).
  ( unset DISPLAY; "$LAUNCHER" ); rc=$?
  expect "starts with the borrowed session env" eq "$rc" 0
  expect "app got the session DISPLAY" eq "$(recorded display)" ":0"
  expect "app knows it runs in gamescope" eq "$(recorded desktop)" gamescope
  expect "HOME is not taken from the session" eq "$(recorded version)" 1.0.0
  expect "borrowing is logged" has "$BASE/launcher.log" "filled in its variables (DISPLAY=:0 XDG_CURRENT_DESKTOP=gamescope)"
  # Our own DISPLAY wins; a missing XDG_CURRENT_DESKTOP alone is still filled in (SSH with DISPLAY=:0).
  "$LAUNCHER"; expect "own DISPLAY kept" eq "$(recorded display)" ":99"
  expect "desktop filled in although DISPLAY was set" eq "$(recorded desktop)" gamescope
  XDG_CURRENT_DESKTOP=KDE "$LAUNCHER"; expect "own desktop kept" eq "$(recorded desktop)" KDE
  # No display anywhere: a clear error instead of a crash loop.
  touch "$HOME/record/no-session"; : >"$HOME/record/count"
  ( unset DISPLAY; "$LAUNCHER" ) 2>"$T/err"; rc=$?
  expect "no display: exit 1" eq "$rc" 1
  expect "no display: app not started" eq "$(runs | tr -d ' ')" 0
  expect "no display: says why" has "$T/err" "needs a display"
  rm -f "$HOME/record/no-session"
  # Time box: the app is stopped the normal way after N seconds, launcher exits 0.
  touch "$HOME/record/hang"; rm -f "$HOME/record/pid"
  s0=$(date +%s)
  FRAME_CORD_STOP_AFTER=2 "$LAUNCHER"; rc=$?
  took=$(( $(date +%s) - s0 ))
  expect "time box: launcher exits 0" eq "$rc" 0
  expect "time box: ended after ~2 s (took ${took}s)" test "$took" -ge 2 -a "$took" -le 6
  app_pid="$(cat "$HOME/record/pid" 2>/dev/null)"
  gone() { ! kill -0 "$app_pid" 2>/dev/null; }
  expect "time box: app stopped" wait_for 3 gone
  expect "time box: logged" has "$BASE/launcher.log" "time box: stopping after 2 s"
  expect "time box: not treated as a crash" not_has "$BASE/launcher.log" "restart 1 of"
  rm -f "$HOME/record/hang"
  unset FRAME_CORD_UPDATE
}

case_icon_and_entries() {
  publish 1.0.0
  installed
  local icon="$HOME/.local/share/icons/hicolor/256x256/apps/frame-cord.png"
  expect "icon installed" eq "$(cat "$icon" 2>/dev/null)" PNGFAKE
  expect "menu entry uses the own icon" has "$HOME/.local/share/applications/frame-cord.desktop" "Icon=frame-cord"
  expect "menu entry has StartupWMClass" has "$HOME/.local/share/applications/frame-cord.desktop" "StartupWMClass=frame-cord"
  expect "autostart entry uses the own icon" has "$HOME/.config/autostart/frame-cord.desktop" "Icon=frame-cord"
  # An old install (Icon=discord, no icon file) is fixed by --refresh-launcher, autostart choice kept.
  rm -f "$icon" "$HOME/.config/autostart/frame-cord.desktop"
  sed -i 's/^Icon=.*/Icon=discord/; /^StartupWMClass=/d' "$HOME/.local/share/applications/frame-cord.desktop"
  bash "$BASE/install.sh" --refresh-launcher >/dev/null 2>&1; rc=$?
  expect "refresh exits 0" eq "$rc" 0
  expect "refresh: icon installed" test -f "$icon"
  expect "refresh: entry fixed" has "$HOME/.local/share/applications/frame-cord.desktop" "Icon=frame-cord"
  expect "refresh: autostart stays off" absent "$HOME/.config/autostart/frame-cord.desktop"
  bash "$INSTALL" --remove >/dev/null 2>&1
  expect "remove deletes the icon" absent "$icon"
}


# True if file $1 contains an ANSI escape.
has_ansi() { grep -q "$(printf '\033')" "$1"; }

case_style_and_banner() {
  publish 1.0.0
  installed
  expect "install exits 0" eq "$RC" 0
  expect "no ANSI codes when not a TTY" not_has_ansi "$OUT"
  expect "banner line 1" has "$OUT" "Frame Cord · Trolli Tools"
  expect "banner line 2" has "$OUT" "Discord for your Steam Frame"
  expect "success line says Done" has "$OUT" "Done: Installed version 1.0.0."
  expect "next steps block" has "$OUT" "Next steps"
  expect "next steps: open from menu" has "$OUT" "Open Frame Cord from the app menu (or run: frame-cord)"
  expect "next steps: QR login" has "$OUT" "Log in with the QR code. Use the Discord app on your phone."
  expect "next steps: headset view" has "$OUT" 'pick "Headset view".'
  expect "next steps: check hint" has "$OUT" "Problems? Run: ~/.local/share/frame-cord/install.sh --check"
  NO_COLOR=1 installed
  expect "NO_COLOR: no ANSI codes" not_has_ansi "$OUT"
  # Colour on a real terminal (pty): accent prefix, green check; off with NO_COLOR / FRAME_CORD_NO_COLOR=1.
  pty() { # pty OUTFILE ENV... : run --help-free "--from"-less check under a pty
    local o="$1"; shift
    env "$@" python3 -I -c '
import os, pty, sys
out = open(sys.argv[1], "wb")
def rd(fd):
    d = os.read(fd, 4096)
    out.write(d)
    return d
os.environ.update(TERM="xterm-256color", COLORTERM="truecolor")
pty.spawn(["bash", sys.argv[2], "--check"], rd)
' "$o" "$INSTALL" </dev/null >/dev/null 2>&1
  }
  pty "$T/pty1"
  expect "TTY: accent colour used" has "$T/pty1" "$(printf '\033[38;2;255;153;51m')"
  expect "TTY: green used" has "$T/pty1" "$(printf '\033[38;2;62;168;104m')"
  expect "TTY: never red" not_has "$T/pty1" "$(printf '\033[1;31m')"
  pty "$T/pty2" NO_COLOR=1
  expect "TTY + NO_COLOR: plain" not_has_ansi "$T/pty2"
  pty "$T/pty3" FRAME_CORD_NO_COLOR=1
  expect "TTY + FRAME_CORD_NO_COLOR=1: plain" not_has_ansi "$T/pty3"
}
not_has_ansi() { ! has_ansi "$1"; }

case_preflight() {
  publish 1.0.0
  FRAME_CORD_TEST_FREE_MB=100 installed
  expect "low disk: exits non-zero" test "$RC" -ne 0
  expect "low disk: friendly message" has "$OUT" "Not enough free space: 100 MB free, 600 MB needed"
  expect "low disk: nothing installed" absent "$APPS/current"
  expect "low disk: no launcher" absent "$LAUNCHER"
  # SteamOS gets no note; anything else gets one.
  printf 'NAME="SteamOS"\nID=steamos\nPRETTY_NAME="SteamOS Holo"\n' >"$T/os-steamos"
  printf 'NAME="Other"\nID=other\nPRETTY_NAME="Some Linux"\n' >"$T/os-other"
  FRAME_CORD_OS_RELEASE="$T/os-steamos" installed
  expect "SteamOS: installs" eq "$RC" 0
  expect "SteamOS: no note" not_has "$OUT" "not SteamOS"
  FRAME_CORD_OS_RELEASE="$T/os-other" installed
  expect "other OS: still installs" eq "$RC" 0
  expect "other OS: note names it" has "$OUT" "This is not SteamOS (Some Linux)"
  # Up to date on a nearly full disk: a repair re-run still works (space is needed only to download).
  FRAME_CORD_TEST_FREE_MB=100 installed
  expect "low disk, up to date: exit 0" eq "$RC" 0
  expect "low disk, up to date: says it is low" has "$OUT" "Only 100 MB free"
  expect "low disk, up to date: launcher kept" test -x "$LAUNCHER"
  # A newer version on a nearly full disk: stops before downloading, current version kept.
  publish 1.1.0
  FRAME_CORD_TEST_FREE_MB=100 installed
  expect "low disk, update: exits non-zero" test "$RC" -ne 0
  expect "low disk, update: still on 1.0.0" eq "$(cur)" 1.0.0
  # Missing tools are named.
  mkdir -p "$T/nobin"
  for t in bash env dirname uname id mktemp tar sha256sum sed head basename; do ln -sf "$(command -v "$t")" "$T/nobin/$t"; done
  PATH="$T/nobin" FRAME_CORD_TOKEN="$TOKEN" "$T/nobin/bash" "$INSTALL" >"$OUT" 2>&1; RC=$?
  expect "no curl: exits non-zero" test "$RC" -ne 0
  expect "no curl: says so" has "$OUT" "curl is missing"
}

case_yes_flag() {
  publish 1.0.0
  # --yes must never read stdin: give it a pipe nobody writes to; it must still finish.
  mkfifo "$T/fifo"
  ( sleep 20 >"$T/fifo" ) &
  sleeper=$!
  FRAME_CORD_TOKEN="$TOKEN" timeout 20 bash "$INSTALL" --yes <"$T/fifo" >"$OUT" 2>&1; RC=$?
  kill "$sleeper" 2>/dev/null
  expect "--yes exits 0 without reading stdin" eq "$RC" 0
  expect "--yes installed" eq "$(cur)" 1.0.0
  expect "--yes: no banner" not_has "$OUT" "Trolli Tools"
  expect "--yes: no next steps" not_has "$OUT" "Next steps"
  expect "--yes: still says where to start" has "$OUT" "Done. Start Frame Cord"
  run_install --help
  expect "help documents --check" has "$OUT" "--check"
  expect "help documents --yes" has "$OUT" "--yes"
}

# Create a stand-in installed Frame Cord without the mock server.
fake_install() {
  mkdir -p "$APPS/1.0.0" "$APPS/0.9.0" "$HOME/.local/bin" "$HOME/.local/share/applications"
  printf '#!/bin/sh\n' >"$APPS/1.0.0/frame-cord"; chmod +x "$APPS/1.0.0/frame-cord"
  ln -s 1.0.0 "$APPS/current"; ln -s 0.9.0 "$APPS/previous"
  printf '#!/bin/sh\n' >"$LAUNCHER"; chmod +x "$LAUNCHER"
  : >"$HOME/.local/share/applications/frame-cord.desktop"
}

# --window-check: SteamVR, the call and crashes are stand-ins; the launcher is the real one.
# vr_stubs puts them on PATH: $T/vr/vrserver and $T/vr/vrcompositor hold the "process ids".
vr_stubs() {
  export FC_VR="$T/vr" FC_SHIMS="$ROOT/shims" FRAME_CORD_WINDOW_CHECK_SECONDS=2
  unset XDG_CONFIG_HOME
  MARK="$HOME/.config/frame-cord/overlay-run.json"
  mkdir -p "$FC_VR" "$T/vrbin" "$HOME/record" "$(dirname "$MARK")"
  echo 100 >"$FC_VR/vrserver"; echo 200 >"$FC_VR/vrcompositor"
  cat >"$T/vrbin/pgrep" <<'SH'
#!/bin/sh
for a; do case "$a" in vrserver|vrcompositor) cat "$FC_VR/$a" 2>/dev/null; [ -s "$FC_VR/$a" ]; exit ;; esac; done
exec "$FC_SHIMS/pgrep" "$@"
SH
  printf '#!/bin/sh\ncat "$FC_VR/outputs" 2>/dev/null\nexit 0\n' >"$T/vrbin/pactl"
  printf '#!/bin/sh\ncat "$FC_VR/core" 2>/dev/null\nexit 0\n' >"$T/vrbin/coredumpctl"
  chmod +x "$T/vrbin/"*
  export PATH="$T/vrbin:$PATH"
  # What the app does at each start: write the lines of record/log to app.log, then stay until it is stopped
  cat >"$HOME/record/on-start" <<'SH'
#!/usr/bin/env bash
echo "${FRAME_CORD_OVERLAY:-unset}" >>"$HOME/record/overlay"
while IFS= read -r l; do echo "[main 2026-01-01T00:00:00Z log] $l"; done <"$HOME/record/log" >>"$HOME/.local/share/frame-cord/app.log"
[ -x "$HOME/record/during" ] && "$HOME/record/during"
[ -s "$HOME/record/crash" ] && { sleep 1; exit 0; }  # and ends the way record/crash says
while kill -0 "$PPID" 2>/dev/null; do sleep 0.2; done
SH
  chmod +x "$HOME/record/on-start"
  applog
}
# applog LINE... : the overlay's lines of the next runs; none: a good start of this version
applog() {
  if [ $# = 0 ]; then
    set -- "helper ready (pid 5, 1280x800)" "floating window: yes, wrist buttons: yes"
  fi
  printf '[FrameCord] overlay: %s\n' "$@" >"$HOME/record/log"
}
# arming_app: the stand-in also writes the window's marker, and notes at each start whether one was left over
arming_app() {
  cat >"$HOME/record/during" <<SH
#!/bin/bash
sleep 0.4  # the one before removes its marker a moment after its end, the real app does it before
[ -s "$MARK" ] && echo left-over >>"$HOME/record/marks" || echo clean >>"$HOME/record/marks"
app="\$(ps -o ppid= -p \$PPID | tr -d ' ')"
echo "\$app" >"$HOME/record/owner"
echo '{"state":"running"}' >"$MARK"
( while kill -0 "\$app" 2>/dev/null; do sleep 0.1; done; [ "\$(cat "$HOME/record/owner")" = "\$app" ] && rm -f "$MARK" ) &
SH
  chmod +x "$HOME/record/during"
}
app_running() { pgrep -u "$(id -u)" -f "$APPS/" >/dev/null; }
app_gone() { ! app_running; }
check() { run_install --window-check; }

case_window_check_refuses() {
  publish 1.0.0
  check_fails() { check; expect "$1: exit 1" eq "$RC" 1; expect "$1: says why" has "$OUT" "$2"; expect "$1: a Problem" has "$OUT" "Problem: "; expect "$1: app not started" eq "$(runs | tr -d ' ')" 0; }
  vr_stubs
  check_fails "not installed" "not installed"
  installed; : >"$HOME/record/overlay"
  : >"$FC_VR/vrserver"
  check_fails "no SteamVR" "SteamVR is not running"
  echo 100 >"$FC_VR/vrserver"; : >"$FC_VR/vrcompositor"
  check_fails "no compositor" "compositor is not running"
  echo 200 >"$FC_VR/vrcompositor"
  printf 'Source Output #7\n\tProperties:\n\t\tapplication.process.binary = "frame-cord"\n' >"$FC_VR/outputs"
  check_fails "in a call" "you seem to be in a call"
  expect "no marker written" absent "$MARK"
  # Somebody else's recording is not a call of ours
  printf '\t\tapplication.process.binary = "obs"\n' >"$FC_VR/outputs"
  check
  expect "another program records: the test runs" eq "$RC" 0
}

case_window_check_passes() {
  publish 1.0.0
  installed
  vr_stubs
  s0=$(date +%s)
  check
  expect "exit 0" eq "$RC" 0
  expect "says passed" has "$OUT" "Passed."
  expect "says the window was not seen" has "$OUT" "The window was not shown"
  expect "ran about 2 s (took $(( $(date +%s) - s0 ))s)" test $(( $(date +%s) - s0 )) -le 12
  expect "started with the overlay on" eq "$(cat "$HOME/record/overlay")" 1
  expect "time box of the launcher" has "$BASE/launcher.log" "time box: stopping after 2 s"
  expect "one start" eq "$(runs | tr -d ' ')" 1
  expect "app stopped" wait_for 3 app_gone
  expect "no marker left" absent "$MARK"
  # a version without the floating window (frame.25): the same command, and it says what was tested
  applog "helper ready (pid 5, 1280x800)"
  check
  expect "old version: exit 0" eq "$RC" 0
  expect "old version: says so" has "$OUT" "the tab in the SteamVR menu"
  # with the window seen, no note
  applog "helper ready (pid 5, 1280x800)" "floating window: yes, wrist buttons: yes" "helper: window: shown at 0.00,1.50,-1.20, 1.00 m wide"
  check
  expect "shown: no note" not_has "$OUT" "was not shown"
  # a marker from before stays as it was, though the run removes it as a normal quit does
  printf '{"state":"off","reason":"helper"}\n' >"$MARK"
  printf '#!/bin/sh\nrm -f "%s"\n' "$MARK" >"$HOME/record/during"; chmod +x "$HOME/record/during"
  check
  expect "marker: exit 0" eq "$RC" 0
  expect "marker as before" eq "$(cat "$MARK" 2>/dev/null)" '{"state":"off","reason":"helper"}'
}

case_window_check_problems() {
  publish 1.0.0
  installed
  vr_stubs
  fails() { # fails NAME TEXT
    check
    expect "$1: exit 1" eq "$RC" 1
    expect "$1: Problem" has "$OUT" "Problem: "
    expect "$1: $2" has "$OUT" "$2"
    expect "$1: not passed" not_has "$OUT" "Passed"
    expect "$1: app stopped" wait_for 3 app_gone
  }
  applog "helper ready (pid 5, 1280x800)" "helper reports error 6: uploads stopped"
  fails "helper error" "errors from the overlay"
  expect "shows the line" has "$OUT" "helper reports error 6"
  expect "window left off" has "$MARK" '"state":"off"'
  rm -f "$MARK"
  applog "helper ready (pid 5, 1280x800)" "helper exited (code null, signal SIGSEGV)"
  fails "helper crash" "errors from the overlay"
  applog "helper ready (pid 5, 1280x800)" "helper exited (code 0, signal null)"
  check
  expect "a helper that left normally is fine" eq "$RC" 0
  applog "helper ready (pid 5, 1280x800)" "floating window: yes, wrist buttons: yes" "the window delivers no frames" "helper: window: shown at 0.00,1.50,-1.20, 1.00 m wide"
  check
  expect "a page that was only slow is fine" eq "$RC" 0
  applog "helper ready (pid 5, 1280x800)" "the window delivers no frames"
  fails "never a picture" "errors from the overlay"
  expect "never a picture: shows the line" has "$OUT" "delivers no frames"
  rm -f "$MARK"
  applog "helper: VR_Init failed: 108"
  fails "never connected" "never connected"
  applog
  printf 'Thu 2026-01-01 12:00:00 UTC 42 1000 1000 SIGSEGV present /usr/lib/steamvr/bin/vrcompositor 9M\n' >"$FC_VR/core"
  fails "core dump" "A program crashed during the test: vrcompositor"
  rm -f "$FC_VR/core" "$MARK"
  # no line of the overlay at all: nothing was tested, and nothing is known against the window
  printf 'nothing\n' >"$HOME/record/log"
  fails "window not started" "nothing was tested"
  expect "window not started: not marked as off" absent "$MARK"
  # the app dies, by a signal or by itself, long before the time is up
  applog
  FRAME_CORD_WINDOW_CHECK_SECONDS=20
  for how in KILL SEGV 1 0; do
    echo "$how" >"$HOME/record/crash"
    s0=$(date +%s)
    fails "app ends early ($how)" "Frame Cord ended by itself after"
    expect "app ends early ($how): soon over" test $(( $(date +%s) - s0 )) -le 12
    expect "app ends early ($how): marked as off" has "$MARK" '"state":"off"'
    rm -f "$MARK"
  done
  # the compositor gets another process id while the app runs: stopped at once
  printf '#!/bin/sh\nsleep 1; echo 201 >"%s/vrcompositor"\n' "$FC_VR" >"$HOME/record/during"; chmod +x "$HOME/record/during"
  FRAME_CORD_WINDOW_CHECK_SECONDS=20
  s0=$(date +%s)
  fails "compositor restarted" "compositor stopped or started again"
  expect "stopped early (took $(( $(date +%s) - s0 ))s)" test $(( $(date +%s) - s0 )) -le 10
  expect "compositor: reason kept" has "$MARK" '"reason":"compositor"'
}

# Frame Cord started by somebody else while the test runs: the log and the marker are that run's from then on.
case_window_check_second_start() {
  publish 1.0.0
  installed
  vr_stubs
  # an app that marks its run as the real one does: "running" while it runs, gone after a normal quit
  arming_app
  FRAME_CORD_WINDOW_CHECK_SECONDS=20 bash "$INSTALL" --window-check >"$OUT" 2>&1 &
  local wc=$!
  expect "test is running" wait_for 8 test -s "$HOME/record/overlay"
  sleep 0.5
  "$LAUNCHER" </dev/null >/dev/null 2>&1 &
  wait "$wc"; rc=$?
  expect "exit 1" eq "$rc" 1
  expect "says why" has "$OUT" "started a second time during the test"
  expect "not passed" not_has "$OUT" "Passed"
  expect "the other run goes on" app_running
  expect "with its marker" wait_for 3 test -s "$MARK"
  sleep 0.3
  expect "that says running" has "$MARK" '"running"'
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  expect "all closed" wait_for 5 app_gone
}

# The launcher of the test gets a TERM from somebody else: too short to say anything.
case_window_check_cut_short() {
  publish 1.0.0
  installed
  vr_stubs
  FRAME_CORD_WINDOW_CHECK_SECONDS=20 bash "$INSTALL" --window-check >"$OUT" 2>&1 &
  local wc=$!
  expect "test is running" wait_for 8 test -s "$HOME/record/overlay"
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  wait "$wc"; rc=$?
  expect "exit 1" eq "$rc" 1
  expect "says why" has "$OUT" "The test was stopped after"
  expect "not marked as off" absent "$MARK"
  # a second launcher that has closed our run, but waits for the rest of it before it starts its own
  : >"$HOME/record/overlay"
  printf '#!/bin/sh\nsleep 1; echo "2026-01-01 00:00:00 launcher: closing a running instance" >>"%s"\n' "$BASE/launcher.log" >"$HOME/record/during"
  chmod +x "$HOME/record/during"
  echo 0 >"$HOME/record/crash"
  FRAME_CORD_WINDOW_CHECK_SECONDS=20 check
  expect "closed by another start: exit 1" eq "$RC" 1
  expect "closed by another start: says so" has "$OUT" "started a second time during the test"
  expect "closed by another start: not marked as off" absent "$MARK"
}

# With the window on and Frame Cord running, its marker says "running": that is no bad end to keep.
case_window_check_running_window() {
  publish 1.0.0
  installed
  vr_stubs
  arming_app
  "$LAUNCHER" </dev/null >/dev/null 2>&1 &
  expect "running before" wait_for 5 test -s "$MARK"
  check
  expect "exit 0" eq "$RC" 0
  three() { [ "$(wc -l <"$HOME/record/marks" 2>/dev/null)" -eq 3 ]; }
  expect "started again" wait_for 5 three
  expect "no start found a marker of a bad end" eq "$(sort -u "$HOME/record/marks")" clean
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  wait_for 5 app_gone
  sleep 0.5  # the stand-in's marker goes a moment after its end
  # without Frame Cord running, a "running" from before is one, and stays
  printf '{"state":"running"}\n' >"$MARK"
  check
  expect "left over: kept" has "$MARK" '"running"'
  # also when Frame Cord runs, with its window off because of that
  cat >"$HOME/record/during" <<'SH'
#!/bin/sh
[ -z "$FRAME_CORD_OVERLAY" ] || rm -f "$HOME/.config/frame-cord/overlay-run.json"
SH
  touch -d '-1 minute' "$MARK"
  : >"$HOME/record/overlay"
  "$LAUNCHER" </dev/null >/dev/null 2>&1 &
  wait_for 5 test -s "$HOME/record/overlay"
  check
  expect "left over, Frame Cord open: exit 0" eq "$RC" 0
  expect "left over, Frame Cord open: kept" has "$MARK" '"running"'
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  wait_for 5 app_gone
}

# How it is called matters: no terminal any more, a terminal of the KDE desktop, a pactl that does not answer.
case_window_check_shells() {
  publish 1.0.0
  installed
  vr_stubs
  FRAME_CORD_WINDOW_CHECK_SECONDS=2
  mkdir -p "$T/sd"
  printf '#!/bin/sh\ncase "$*" in *show-environment*) echo DISPLAY=:7; echo XDG_CURRENT_DESKTOP=gamescope ;; esac\nexit 0\n' >"$T/sd/systemctl"
  chmod +x "$T/sd/systemctl"
  PATH="$T/sd:$PATH" DISPLAY=:44 XDG_CURRENT_DESKTOP=KDE check
  expect "KDE terminal: exit 0" eq "$RC" 0
  expect "KDE terminal: the session's display" has "$HOME/record/last" "display=:7"
  expect "KDE terminal: gamescope" has "$HOME/record/last" "desktop=gamescope"
  DISPLAY=:44 XDG_CURRENT_DESKTOP=gamescope check
  expect "gamescope terminal: left as it is" has "$HOME/record/last" "display=:44"
  # Frame Cord was running, and whoever read the output is gone: it is started again all the same
  : >"$HOME/record/overlay"
  "$LAUNCHER" </dev/null >/dev/null 2>&1 &
  wait_for 5 test -s "$HOME/record/overlay"
  bash "$INSTALL" --window-check 2>/dev/null | true
  three() { [ "$(wc -l <"$HOME/record/overlay")" -eq 3 ] || { [ "$(tail -n 1 "$HOME/record/overlay")" = unset ] && [ "$(wc -l <"$HOME/record/overlay")" -ge 2 ]; }; }
  expect "output gone: running again" wait_for 10 three
  expect "output gone: running" wait_for 5 app_running
  printf '#!/bin/sh\necho "Connection failure" >&2\nexit 1\n' >"$T/vrbin/pactl"
  check
  expect "pactl fails: says so" has "$OUT" "Cannot tell whether a call is running"
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  wait_for 5 app_gone
}

case_window_check_restores() {
  publish 1.0.0
  installed
  vr_stubs
  # Frame Cord was running: closed for the test, started again after it
  "$LAUNCHER" </dev/null >/dev/null 2>&1 &
  expect "running before" wait_for 5 app_running
  wait_for 5 test -s "$HOME/record/overlay"
  check
  expect "exit 0" eq "$RC" 0
  expect "says it restarts" has "$OUT" "Starting Frame Cord again"
  two_after() { [ "$(wc -l <"$HOME/record/overlay")" -eq 3 ]; }
  expect "started again (3 starts in all)" wait_for 5 two_after
  expect "running after" wait_for 3 app_running
  expect "the restart is a normal start" eq "$(tail -n 1 "$HOME/record/overlay")" unset
  pkill -TERM -u "$(id -u)" -f "(^|/)bash $LAUNCHER" 2>/dev/null
  expect "the restarted launcher can be stopped again" wait_for 5 app_gone
  # Stopped in the middle (TERM as from a closed session): app stopped, marker back, exit 130
  printf '{"state":"off","reason":"helper"}\n' >"$MARK"
  printf '#!/bin/sh\nrm -f "%s"\n' "$MARK" >"$HOME/record/during"; chmod +x "$HOME/record/during"
  FRAME_CORD_WINDOW_CHECK_SECONDS=30 bash "$INSTALL" --window-check >"$OUT" 2>&1 &
  local wc=$!
  expect "test is running" wait_for 8 app_running
  sleep 0.5
  s0=$(date +%s)
  kill -HUP "$wc"; wait "$wc"; rc=$?
  expect "stopped: exit 130" eq "$rc" 130
  expect "stopped quickly" test $(( $(date +%s) - s0 )) -le 8
  expect "stopped: app gone" wait_for 3 app_gone
  expect "stopped: marker as before" eq "$(cat "$MARK" 2>/dev/null)" '{"state":"off","reason":"helper"}'
}

case_check_report() {
  # Not installed: exit 1, still a report.
  run_install --check
  expect "not installed: exit 1" eq "$RC" 1
  expect "not installed: says so" has "$OUT" "! Frame Cord is not installed"
  expect "header" has "$OUT" "Paste this into a GitHub issue. Common personal data is removed, but names can remain: read it before posting."
  expect "not installed: no ANSI" not_has_ansi "$OUT"
  expect "not installed: nothing created" absent "$BASE"
  # Installed: exit 0. A fake ffmpeg that lists the Frame's encoder keeps this
  # independent of the machine (CI runners have no ffmpeg in this job).
  fake_install
  mkdir -p "$T/ffbin"
  printf '#!/bin/sh\necho " V....D h264_v4l2m2m  V4L2 mem2mem H.264 encoder wrapper"\n' >"$T/ffbin/ffmpeg"
  chmod +x "$T/ffbin/ffmpeg"
  PATH="$T/ffbin:$PATH" run_install --check
  expect "fake ffmpeg: encoder found" has "$OUT" "✓ Hardware encoder (h264_v4l2m2m): found"
  run_install --check
  expect "installed: exit 0" eq "$RC" 0
  expect "shows current and previous" has "$OUT" "✓ Frame Cord version: 1.0.0 (previous: 0.9.0)"
  expect "launcher present" has "$OUT" "✓ Launcher: present"
  expect "kernel line" has "$OUT" "Kernel: $(uname -r)"
  expect "free space line" has "$OUT" "Free space: 5000 MB"
  expect "report saved" test -s "$BASE/check.txt"
  expect "saved copy has the header" has "$BASE/check.txt" "Common personal data is removed, but names can remain: read it before posting."
  # ffmpeg that does not start (library mismatch).
  printf '#!/bin/sh\necho "ffmpeg: symbol lookup error" >&2\nexit 127\n' >"$T/ffbin/ffmpeg"
  PATH="$T/ffbin:$PATH" run_install --check
  expect "broken ffmpeg: said so" has "$OUT" "! ffmpeg: found, but it does not start"
  expect "broken ffmpeg: no encoder" has "$OUT" "! Hardware encoder (h264_v4l2m2m): not found"
  # No ffmpeg: warning only.
  mkdir -p "$T/noff"
  for t in bash env dirname uname id mktemp sed head tail awk grep tr sort cat df hostname readlink basename stat pgrep; do
    p="$(command -v "$t")" && ln -sf "$p" "$T/noff/$t"
  done
  PATH="$T/noff" "$T/noff/bash" "$INSTALL" --check >"$OUT" 2>&1; RC=$?
  expect "no ffmpeg: still exit 0" eq "$RC" 0
  expect "no ffmpeg: warning" has "$OUT" "! ffmpeg: not found"
  # Wrong architecture: a problem.
  FRAME_CORD_TEST_ARCH=x86_64 run_install --check
  expect "x86_64: exit 1" eq "$RC" 1
  expect "x86_64: reported" has "$OUT" "! Architecture: x86_64"
  # Launcher missing: a problem.
  rm -f "$LAUNCHER"
  run_install --check
  expect "launcher missing: exit 1" eq "$RC" 1
  expect "launcher missing: reported" has "$OUT" "! Launcher: missing"
}

case_version_flag() {
  run_install --version
  expect "not installed: exit 0" eq "$RC" 0
  expect "not installed: installed=none" has "$OUT" "installed=none"
  publish 1.0.0
  installed
  publish 1.1.0
  installed --version
  expect "exit 0" eq "$RC" 0
  expect "installed line" has "$OUT" "installed=1.0.0"
  expect "available line" has "$OUT" "available=1.1.0"
  expect "only two lines" eq "$(wc -l <"$OUT")" 2
  # "latest" is another kind of release: look through the list, as an install does.
  set_latest 9.9.9
  echo "1.1.0 1.0.0" >"$MOCK/list"
  installed --version
  expect "latest of another kind: still found" has "$OUT" "available=1.1.0"
  expect "latest of another kind: two lines" eq "$(wc -l <"$OUT")" 2
  FRAME_CORD_API="http://127.0.0.1:1" run_install --version
  expect "offline: exit 0" eq "$RC" 0
  expect "offline: unknown" has "$OUT" "available=unknown"
}

case_check_redaction() {
  fake_install
  local user host
  user="$(id -un)"; host="$(hostname)"
  host="${host%%.*}"
  # Built at run time so the repo never holds a token-shaped string (GitHub push protection).
  local fake_discord
  fake_discord="MTIzNDU2Nzg5MDEy""MzQ1Njc4OTA.GabcDE.""abcdefghijklmnopqrstuvwxyz0123456789"
  cat >"$BASE/launcher.log" <<LOG
2026-12-18 10:11:12 launcher: starting $HOME/.local/share/frame-cord/app/current
2026-12-18 10:11:13 launcher: running as $user on $host
2026-12-18 10:11:14 connected to 192.168.178.42 and fe80::1a2b:3c4d:5e6f%wlan0 and 2001:db8::7
2026-12-18 10:11:15 mac aa:bb:cc:dd:ee:ff and AA-BB-CC-DD-EE-FF
2026-12-18 10:11:16 token ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD and github_pat_11ABCDEFG0abcdefghijklmn_opqrstuvwxyz
2026-12-18 10:11:17 gho_abcdefghijklmnopqrstuvwxyz0123456789 and 0123456789abcdef0123456789abcdef01234567
2026-12-18 10:11:18 discord $fake_discord
2026-12-18 10:11:14 renderer: channel 1234567890123456789 user 987654321098765432
2026-12-18 10:11:19 chromium 120.0.6099.109 and frame-cord and Frame Cord
LOG
  printf '[main 2026-12-18T10:11:12.000Z log] app log for %s at %s, ip 10.1.2.3\n' "$HOME" "$host" >"$BASE/app.log"
  FRAME_CORD_TOKEN="$TOKEN" FRAME_CORD_API="http://192.168.1.50:8080" run_install --check
  expect "check exits 0" eq "$RC" 0
  expect "launcher log is included" has "$OUT" "launcher: starting ~/.local/share/frame-cord/app/current"
  expect "app log is included" has "$OUT" "app log for ~ at"
  for f in "$OUT" "$BASE/check.txt"; do
    expect "HOME path gone ($(basename "$f"))" not_has "$f" "$HOME"
    expect "user name gone ($(basename "$f"))" not_has "$f" "$user"
    expect "host name gone ($(basename "$f"))" not_has "$f" "$host"
    expect "IPv4 gone ($(basename "$f"))" not_has "$f" "192.168"
    expect "IPv4 gone, app log ($(basename "$f"))" not_has "$f" "10.1.2.3"
    expect "IPv6 gone ($(basename "$f"))" not_has "$f" "1a2b"
    expect "IPv6 short form gone ($(basename "$f"))" not_has "$f" "2001:db8"
    expect "MAC gone ($(basename "$f"))" not_has "$f" "aa:bb:cc"
    expect "MAC with dashes gone ($(basename "$f"))" not_has "$f" "AA-BB-CC"
    expect "version numbers kept ($(basename "$f"))" has "$f" "120.0.6099.109"
    expect "our own name kept ($(basename "$f"))" has "$f" "frame-cord and Frame Cord"
    expect "Discord ids gone ($(basename "$f"))" not_has "$f" "1234567890123456789"
    expect "ghp token gone ($(basename "$f"))" not_has "$f" "ghp_"
    expect "github_pat token gone ($(basename "$f"))" not_has "$f" "github_pat_"
    expect "gho token gone ($(basename "$f"))" not_has "$f" "gho_"
    expect "hex run gone ($(basename "$f"))" not_has "$f" "0123456789abcdef0123456789abcdef"
    expect "discord token gone ($(basename "$f"))" not_has "$f" "GabcDE"
    expect "FRAME_CORD_TOKEN value gone ($(basename "$f"))" not_has "$f" "$TOKEN"
  done
  expect "token shown only as set" has "$OUT" "FRAME_CORD_TOKEN: set"
  expect "timestamps survive" has "$OUT" "2026-12-18 10:11:12 launcher"
}

case_check_read_only() {
  publish 1.0.0
  installed
  echo "line" >>"$BASE/launcher.log"
  snap() { ( cd "$HOME" && find . -mindepth 1 \( -type f -o -type l -o -type d \) -printf '%p %y %l\n' | sort; find . -type f ! -name check.txt -exec sha256sum {} + | sort ) ; }
  snap >"$T/before"
  t_before="$(ls -A "$TMPDIR" | wc -l)"
  reqs="$(wc -l <"$MOCK/requests.log")"
  FRAME_CORD_UPDATE=1 run_install --check
  expect "check exits 0" eq "$RC" 0
  snap >"$T/after"
  # check.txt may be new; everything else must be identical.
  expect "nothing but check.txt changed" eq "$(diff "$T/before" "$T/after" | grep '^[<>]' | grep -v 'check.txt' | wc -l | tr -d ' ')" 0
  expect "check.txt written" test -s "$BASE/check.txt"
  expect "no network used" eq "$(wc -l <"$MOCK/requests.log")" "$reqs"
  expect "no temp files left" eq "$(ls -A "$TMPDIR" | wc -l)" "$t_before"
  # Offline: unreachable API changes nothing.
  FRAME_CORD_API="http://127.0.0.1:1" run_install --check
  expect "offline: exit 0" eq "$RC" 0
}

# A log like Electron writes it: page console lines (Discord text), our lines, Chromium's lines.
page_log() {
  cat <<'LOG'
[1234:1223/120000.100000:INFO:CONSOLE:1] "PAGE1 Example Person: see you", source: https://example.com/a.js (1)
[1234:1223/120000.200000:INFO:CONSOLE:1] "PAGE2 first line of a message
PAGE3 second line of it
[999:1223/120000.000000:ERROR:fake.cc(1)] PAGE4 looks like Chromium, is part of the message
[main 2026-12-23T00:00:00.000Z log] PAGE5 looks like ours, is part of the message
PAGE6 last line", source: https://example.com/a.js (2)
[1234:1235:1223/120000.300000:WARNING:CONSOLE(7)] "PAGE7 older console format", source: https://example.com/a.js (7)
[1234:1223/120000.400000:INFO:CONSOLE:5] "[FrameCord] stream-stats {"fps":30}", source: VesktopRenderer (5)
[1234:1223/120000.500000:ERROR:CONSOLE(5)] "[FrameCord] overlay call bar: setup failed Error: boom
    at PAGE8 (https://example.com/x.js:1:1)", source: VesktopRenderer (5)
[1234:1223/120000.550000:INFO:CONSOLE:1] "[FrameCord] PAGE12 a page message that starts like ours", source: https://example.com/a.js (1)
[1234:1223/120000.560000:INFO:CONSOLE:1] "[FrameCord] PAGE13 the same over
two lines", source: https://example.com/a.js (1)
[1234:1223/120000.600000:INFO:CONSOLE:1] "PAGE9 someone quoting [FrameCord] stream-stats", source: https://example.com/a.js (1)
[1234:1235:1223/120000.700000:ERROR:gpu_init.cc(523)] CHROMIUM-OWN-LINE
[1234:1223/120000.800000:WARNING:viz_main_impl.cc(85)] CHROMIUM-SECOND-LINE
[main 2026-12-23T12:00:00.000Z log] [FrameCord] camera stopped (idle)
[main 2026-12-23T12:00:01.000Z error] MAIN-ERROR Failed to start: Error: boom
    at PAGE10 (continuation without a prefix)
PAGE11 unprefixed line
LOG
}

# The kept and dropped lines of page_log, in file $1.
page_log_checks() {
  expect "no page console text or continuation lines" not_has "$1" PAGE
  expect "own console line kept" has "$1" '[FrameCord] stream-stats {"fps":30}'
  expect "own multi-line console line: first line kept" has "$1" "[FrameCord] overlay call bar: setup failed Error: boom"
  expect "Chromium line with thread id kept" has "$1" CHROMIUM-OWN-LINE
  expect "Chromium line without thread id kept" has "$1" CHROMIUM-SECOND-LINE
  expect "main process line kept" has "$1" "[FrameCord] camera stopped (idle)"
  expect "main process error kept" has "$1" MAIN-ERROR
}

case_check_app_log() {
  fake_install
  page_log >"$BASE/app.log"
  # More page lines after ours than the report holds: the tail is taken after filtering.
  for i in $(seq 1 60); do
    printf '[1:1223/120001.%s:INFO:CONSOLE:1] "PAGE chatter %s", source: https://example.com/a.js (1)\n' "$i" "$i"
  done >>"$BASE/app.log"
  run_install --check
  expect "check exits 0" eq "$RC" 0
  page_log_checks "$OUT"
  page_log_checks "$BASE/check.txt"
  # 40 lines of ours: the last 30 are shown.
  for i in $(seq 101 140); do printf '[main 2026-12-23T12:00:00.000Z log] own-%s\n' "$i"; done >"$BASE/app.log"
  run_install --check
  expect "tail: 30th from the end kept" has "$OUT" own-111
  expect "tail: older dropped" not_has "$OUT" own-110
  # Only page lines: say so.
  printf '[1:1223/120001.1:INFO:CONSOLE:1] "PAGE only", source: https://example.com/a.js (1)\nPAGE more\n' >"$BASE/app.log"
  run_install --check
  expect "nothing left: no page text" not_has "$OUT" PAGE
  expect "nothing left: says so" has "$OUT" "app.log: nothing of ours or Chromium's to show"
}

case_vesktop_log_filter() {
  page_log >"$T/vesktop.log"
  eval "$(sed -n '/^vlog_public() {/,/^}/p' "$HERE/../tools/try-vesktop.sh")"
  LOG="$T/vesktop.log" vlog_public >"$T/public"
  page_log_checks "$T/public"
}

# Made-up personal data and secrets that common report rules must catch.
private_lines() {
  cat <<'LOG'
mail someone.else+tag@example.co.uk and admin@mail.example.org wrote
mail zzjane@acme.service-now.com and zzjoe@mail.service.example.com
sink bluez_output.AA_BB_CC_DD_EE_FF.1 and /org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF
header Bearer zz9
authorization: zz8secret
{"Authorization":"Bot zz7secret"}
password=zz6secret and client_secret: zz5secret and api-key="zz4 secret words" end
password='zzA quoted words' end
access_token=zz3secret
fetch https://zzuser:zzpass@example.com/path/file?sig=zzsig&x=1 done
page http://example.com/search?q=zzquery#frag
join discord.gg/zzCodeA or https://discord.com/invite/zzCodeB or https://discordapp.com/invite/zzCodeC
link https://discord.gg/invite/zzCodeD and discord://-/invite/zzCodeE
LOG
}

case_check_redaction_more() {
  fake_install
  { private_lines
    cat <<'LOG'
FRAME_CORD_TOKEN: set
keyframe interval 30, keyframe: 2, overlay keyboard: done, passthrough: on
unit user@1000.service started, stopped user@1001.service.
2026-12-18-10-11-12 backup
LOG
  } >"$BASE/launcher.log"
  FRAME_CORD_TOKEN="$TOKEN" run_install --check
  expect "check exits 0" eq "$RC" 0
  local f s
  for f in "$OUT" "$BASE/check.txt"; do
    for s in someone.else admin@mail zzjane zzjoe zzA 'quoted words' AA_BB_CC 'Bearer zz9' zz8secret zz7secret zz6secret zz5secret 'zz4 secret' 'secret words' zz3secret \
      zzuser zzpass zzsig zzquery zzCodeA zzCodeB zzCodeC zzCodeD zzCodeE; do
      expect "$s removed ($(basename "$f"))" not_has "$f" "$s"
    done
    expect "email marked" has "$f" "<email>"
    expect "MAC marked" has "$f" "bluez_output.<mac>.1"
    expect "MAC after an underscore marked" has "$f" "dev_<mac>"
    expect "URL kept without query" has "$f" "@example.com/path/file?<query> done"
    expect "invite host kept" has "$f" "discord.gg/<invite>"
    expect "token setting stays readable" has "$f" "FRAME_CORD_TOKEN: set"
    expect "harmless key and pass words kept" has "$f" "keyframe interval 30, keyframe: 2, overlay keyboard: done, passthrough: on"
    expect "systemd unit is not an email" has "$f" "unit user@1000.service started, stopped user@1001.service."
    expect "dated name is not a MAC" has "$f" "2026-12-18-10-11-12 backup"
  done
}

# try-vesktop.sh and probe.sh share redact(): email, invite and Bearer rules.
case_report_redaction_scripts() {
  local script s
  for script in try-vesktop.sh probe.sh; do
    { private_lines; echo "unit user@1000.service started"; } >"$T/report"
    ( eval "$(sed -n '/^redact() {/,/^}/p' "$HERE/../tools/$script")"; export REPORT="$T/report"; redact )
    for s in someone.else admin@mail zzjane zzjoe 'Bearer zz9' zzCodeA zzCodeB zzCodeC zzCodeD AA_BB_CC; do
      expect "$s removed ($script)" not_has "$T/report" "$s"
    done
    expect "systemd unit kept ($script)" has "$T/report" "user@1000.service"
  done
}

# get.sh refuses an archive with links, also when the listing is long (grep must read it all).
case_get_refuses_links() {
  mkdir -p "$T/st/top/tools" "$T/shim" "$T/st/top/many"
  ( cd "$T/st/top/many" && seq -f 'a-file-with-a-rather-long-name-to-fill-the-pipe-buffer-%g' 1 3000 | xargs touch )
  printf '#!/bin/sh\necho probe >>"$HOME/probe-ran"\n' >"$T/st/top/tools/probe.sh"; chmod +x "$T/st/top/tools/probe.sh"
  ln -s /etc/hostname "$T/st/top/link"
  tar -czf "$T/links.tar.gz" -C "$T/st" top/link top/tools top/many
  rm -f "$T/st/top/link"
  tar -czf "$T/plain.tar.gz" -C "$T/st" top
  head -c 200 "$T/plain.tar.gz" >"$T/cut.tar.gz"
  # curl hands out $FAKE_ARCHIVE; nothing talks to systemd.
  cat >"$T/shim/curl" <<'SHIM'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do [ "$1" = -o ] && { cp "$FAKE_ARCHIVE" "$2"; exit; }; shift; done
exit 1
SHIM
  printf '#!/bin/sh\nexit 0\n' >"$T/shim/systemctl"; cp "$T/shim/systemctl" "$T/shim/systemd-run"
  chmod +x "$T/shim/"*
  export PATH="$T/shim:$PATH"
  unset FRAME_CORD_TOKEN FRAME_CORD_REF
  FAKE_ARCHIVE="$T/links.tar.gz" bash "$HERE/../tools/get.sh" >"$OUT" 2>&1; RC=$?
  expect "links: refused" test "$RC" -ne 0
  expect "links: says why" has "$OUT" "Download holds links"
  expect "links: nothing installed" absent "$HOME/.local/share/frame-cord-probe"
  FAKE_ARCHIVE="$T/cut.tar.gz" bash "$HERE/../tools/get.sh" >"$OUT" 2>&1; RC=$?
  expect "unreadable archive: refused" test "$RC" -ne 0
  expect "unreadable archive: says why" has "$OUT" "Could not read the downloaded archive"
  FAKE_ARCHIVE="$T/plain.tar.gz" bash "$HERE/../tools/get.sh" >"$OUT" 2>&1; RC=$?
  expect "plain archive: accepted" eq "$RC" 0
  expect "plain archive: probe ran" exists "$HOME/probe-ran"
}

# ---- the overlay helper and the crash restart -------------------------------------------

# A stand-in fc-overlay in the installed version that every app start leaves running for
# $1 tenths of a second (like a helper that is still closing). $2 = ignore: it ignores TERM.
# An app start while an earlier helper is still alive is noted in record/overlap.
lingering_helper() {
  local onterm="echo term >>\"$HOME/record/helper.log\"; exit 0"
  [ "${2:-}" != ignore ] || onterm="echo term >>\"$HOME/record/helper.log\""
  mkdir -p "$HOME/record"
  cat >"$APPS/current/fc-overlay" <<EOF
#!/usr/bin/env bash
trap '$onterm' TERM
for ((i = 0; i < $1; i++)); do sleep 0.1; done
EOF
  cat >"$HOME/record/on-start" <<EOF
#!/usr/bin/env bash
for p in \$(cat "$HOME/record/helper.pids" 2>/dev/null); do
  case "\$(ps -o stat= -p "\$p")" in ''|Z*) ;; *) echo "\$p" >>"$HOME/record/overlap" ;; esac
done
setsid bash "$APPS/current/fc-overlay" --socket /nowhere </dev/null >/dev/null 2>&1 &
echo \$! >>"$HOME/record/helper.pids"
sleep 0.3
EOF
  chmod +x "$APPS/current/fc-overlay" "$HOME/record/on-start"
}
kill_helpers() { local p; for p in $(cat "$HOME/record/helper.pids" 2>/dev/null); do kill -KILL "$p" 2>/dev/null; done; }

case_crash_restart_with_helper() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.1
  shim_systemctl 0
  # The helper leaves by itself shortly after the crash: restart, without a TERM.
  lingering_helper 15
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"
  touch "$BASE/camera-stopped"
  # (the marker is dropped at the launcher's own start; the app leaves it again)
  echo "touch \"$BASE/camera-stopped\"" >>"$HOME/record/on-start"
  "$LAUNCHER" >/dev/null 2>&1; rc=$?
  expect "helper still closing: launcher exits 0" eq "$rc" 0
  expect "helper still closing: app restarted" eq "$(runs)" 2
  expect "not mistaken for another instance" not_has "$BASE/launcher.log" "another instance"
  expect "new app started after the old helper was gone" absent "$HOME/record/overlap"
  expect "no TERM needed" absent "$HOME/record/helper.log"
  expect "camera restored although the helper is still there" absent "$BASE/camera-stopped"
  kill_helpers; rm -f "$HOME/record/helper.pids"
  # A helper that stays gets TERM, then the app is restarted.
  lingering_helper 600
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"; : >"$BASE/launcher.log"
  s0=$(date +%s)
  "$LAUNCHER" >/dev/null 2>&1
  took=$(( $(date +%s) - s0 ))
  expect "stuck helper: app restarted" eq "$(runs)" 2
  expect "stuck helper: it got TERM" has "$HOME/record/helper.log" term
  expect "stuck helper: gone before the new start" absent "$HOME/record/overlap"
  expect "stuck helper: bounded wait (took ${took}s)" test "$took" -le 8
  kill_helpers; rm -f "$HOME/record/helper.pids" "$HOME/record/helper.log"
  # One that ignores TERM does not hold up the restart for more than about 5 s.
  lingering_helper 600 ignore
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"
  s0=$(date +%s)
  "$LAUNCHER" >/dev/null 2>&1
  took=$(( $(date +%s) - s0 ))
  expect "deaf helper: app restarted anyway" eq "$(runs)" 2
  expect "deaf helper: bounded wait (took ${took}s)" test "$took" -ge 4 -a "$took" -le 10
  kill_helpers; rm -f "$HOME/record/helper.pids" "$HOME/record/helper.log" "$HOME/record/overlap"
  # An update comes in while the app runs, and the new version crashes as well: its helper counts too.
  cp -a "$APPS/1.0.0" "$APPS/1.1.0"
  lingering_helper 15
  cp "$APPS/1.0.0/fc-overlay" "$APPS/1.1.0/fc-overlay"
  # each helper runs from the resolved folder, as the app starts it
  sed -i "s#bash \"$APPS/current/fc-overlay\"#bash \"\$(readlink -f \"$APPS/current\")/fc-overlay\"#" "$HOME/record/on-start"
  echo "[ \"\$(wc -l <\"$HOME/record/helper.pids\")\" != 1 ] || ln -sfn 1.1.0 \"$APPS/current\"" >>"$HOME/record/on-start"
  : >"$HOME/record/count"; printf 'TRAP\nTRAP\n' >"$HOME/record/crash"; : >"$BASE/launcher.log"
  "$LAUNCHER" >/dev/null 2>&1
  expect "updated meanwhile: restarted twice" eq "$(runs)" 3
  expect "updated meanwhile: on the new version" has "$BASE/launcher.log" "starting 1.1.0"
  expect "updated meanwhile: waited for the new version's helper" absent "$HOME/record/overlap"
  kill_helpers
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

# Crash handler, probes and the app's own launcher refresh are not "another Frame Cord".
case_crash_restart_other_processes() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.1
  shim_systemctl 0
  mkdir -p "$HOME/record"
  printf '#!/usr/bin/env bash\nsleep 20\n' >"$APPS/current/frame-cord-install.sh"
  cat >"$HOME/record/on-start" <<EOF
#!/usr/bin/env bash
[ -e "$HOME/record/others" ] && exit 0
for n in chrome_crashpad_handler vr-probe fc-input-probe fc-game-probe; do
  setsid bash -c 'exec -a "\$0" sleep 20' "$APPS/current/\$n" </dev/null >/dev/null 2>&1 &
  echo \$! >>"$HOME/record/others"
done
setsid bash "$APPS/current/frame-cord-install.sh" --refresh-launcher </dev/null >/dev/null 2>&1 &
echo \$! >>"$HOME/record/others"
touch "$BASE/camera-stopped"
sleep 0.3
EOF
  chmod +x "$HOME/record/on-start"
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"
  "$LAUNCHER" >/dev/null 2>&1
  expect "app restarted" eq "$(runs)" 2
  expect "camera restored" absent "$BASE/camera-stopped"
  for p in $(cat "$HOME/record/others"); do kill -KILL "$p" 2>/dev/null; done
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

# A newer launch that shows up while the crashed app's launcher is waiting is still seen, and
# neither its helper nor the old one is touched (the newer launch closes the old one itself).
case_crash_restart_newer_launch() {
  publish 1.0.0
  installed
  export FRAME_CORD_UPDATE=0 FRAME_CORD_RESTART_DELAY=0.5
  lingering_helper 600
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"
  "$LAUNCHER" >/dev/null 2>&1 & lp=$!
  crashed() { grep -q "restart 1 of" "$BASE/launcher.log" 2>/dev/null; }
  wait_for 5 crashed
  sleep 1.2   # in the wait for the old helper now
  spawn_sleeper "$APPS/current/newer-main.sh"; other="$SPAWNED"
  wait "$lp"; rc=$?
  expect "old launcher exits 0" eq "$rc" 0
  expect "leaves the newer instance be" has "$BASE/launcher.log" "another instance is running"
  expect "no second start" eq "$(runs)" 1
  expect "helper left to the newer launch" absent "$HOME/record/helper.log"
  kill "$other" 2>/dev/null; kill_helpers; rm -f "$HOME/record/on-start"
  # A newer launch that is still closing things (it holds the launch lock) counts too.
  command -v flock >/dev/null 2>&1 || return 0
  : >"$HOME/record/count"; echo TRAP >"$HOME/record/crash"; : >"$BASE/launcher.log"
  "$LAUNCHER" >/dev/null 2>&1 & lp=$!
  wait_for 5 crashed
  flock "$BASE/launch.lock" sleep 4 & holder=$!
  wait "$lp"; rc=$?
  expect "lock held: exits 0" eq "$rc" 0
  expect "lock held: no second start" eq "$(runs)" 1
  expect "lock held: says so" has "$BASE/launcher.log" "another launch is in progress"
  wait "$holder" 2>/dev/null
  unset FRAME_CORD_UPDATE FRAME_CORD_RESTART_DELAY
}

case_autostart_kept() {
  local a="$HOME/.config/autostart/frame-cord.desktop"
  publish 1.0.0
  installed
  expect "a first install starts at login" exists "$a"
  installed
  expect "run again: still on" exists "$a"
  rm -f "$a"   # switched off by hand
  publish 1.1.0
  installed
  expect "plain update run: stays off" absent "$a"
  expect "it updated" eq "$(cur)" 1.1.0
  expect "says how to turn it on" has "$OUT" "--autostart"
  installed --yes
  expect "--yes: stays off" absent "$a"
  mktar 1.2.0 "$T/dl"
  run_install --from "$T/dl/frame-cord-1.2.0-arm64.tar.gz"
  expect "--from: stays off" absent "$a"
  installed --autostart
  expect "--autostart turns it on" exists "$a"
  installed --yes
  expect "and it stays on" exists "$a"
}

# --update: the app reads stdout, so keep it apart from stderr.
run_update() { bash "$INSTALL" --update >"$OUT" 2>"$T/err"; RC=$?; }
# Only the documented lines, no colours, nothing on stderr unless it failed.
machine_lines() {
  local bad
  bad="$(grep -vE '^(state=(downloading|installed|current) version=[0-9][0-9A-Za-z._+-]*|progress=([0-9]|[1-9][0-9]|100)|error=[A-Z].*\.)$' "$OUT")"
  [ -z "$bad" ] || { echo "    unexpected line(s): $bad"; return 1; }
  ! grep -q $'\033' "$OUT"
}
no_download_left() { empty_dir "$TMPDIR" && no_unpack; }

case_update_new_version() {
  publish 1.0.0
  installed
  cp "$INSTALL" "$MOCK/install.sh"
  FC_PAD=1024 publish 1.1.0
  echo 0.4 >"$MOCK/slow"
  : >"$BASE/launcher.log"
  echo "# old copy" >>"$BASE/install.sh"
  run_update
  expect "exit 0" eq "$RC" 0
  expect "machine lines only" machine_lines
  expect "first line says what it downloads" eq "$(head -n 1 "$OUT")" "state=downloading version=1.1.0"
  expect "last line says installed" eq "$(tail -n 1 "$OUT")" "state=installed version=1.1.0"
  expect "progress reaches 100" has "$OUT" "progress=100"
  expect "progress in between" test "$(grep -cE '^progress=([1-9]|[1-9][0-9])$' "$OUT")" -ge 2
  expect "progress only rises" eq "$(sed -n 's/^progress=//p' "$OUT" | tr '\n' ' ')" "$(sed -n 's/^progress=//p' "$OUT" | sort -n -u | tr '\n' ' ')"
  expect "nothing on stderr" test ! -s "$T/err"
  expect "installed" eq "$(cur)" 1.1.0
  expect "previous kept" eq "$(prev)" 1.0.0
  expect "installer copy refreshed" not_has "$BASE/install.sh" "# old copy"
  expect "launcher refreshed" has "$BASE/launcher.log" "launcher refreshed"
  expect "nothing left behind" no_download_left
  run_install --help
  expect "help documents --update" has "$OUT" "--update"
  expect "help documents --autostart" has "$OUT" "--autostart"
}

case_update_nothing_new() {
  publish 1.0.0
  installed
  : >"$MOCK/requests.log"
  run_update
  expect "exit 0" eq "$RC" 0
  expect "one line: current" eq "$(cat "$OUT")" "state=current version=1.0.0"
  expect "asked for no download" not_has "$MOCK/requests.log" ".tar.gz"
  expect "still 1.0.0" eq "$(cur)" 1.0.0
  # A release older than what is installed is not a downgrade either.
  publish 0.9.0
  run_update
  expect "no downgrade" eq "$(cat "$OUT")" "state=current version=1.0.0"
}

case_update_rolled_back() {
  publish 1.0.0
  installed
  publish 1.1.0
  installed
  run_install --rollback
  expect "rolled back" eq "$(cur)" 1.0.0
  run_update
  expect "exit 0" eq "$RC" 0
  expect "installs the version asked for" eq "$(tail -n 1 "$OUT")" "state=installed version=1.1.0"
  expect "on 1.1.0" eq "$(cur)" 1.1.0
  expect "previous is 1.0.0" eq "$(prev)" 1.0.0
  expect "skip marker cleared" absent "$BASE/skip-version"
}

case_update_waits_for_background() {
  publish 1.0.0
  installed
  publish 1.1.0
  echo 1 >"$MOCK/delay"   # every request takes a second: the background update holds the lock
  setsid bash "$BASE/install.sh" --background-update >/dev/null 2>&1 </dev/null &
  expect "background update started" wait_for 5 grep -q "update check started" "$BASE/launcher.log"
  run_update
  expect "exit 0" eq "$RC" 0
  expect "sees that it is done" eq "$(cat "$OUT")" "state=current version=1.1.0"
  expect "on 1.1.0" eq "$(cur)" 1.1.0
  expect "downloaded once" eq "$(grep -c '\.tar\.gz |' "$MOCK/requests.log")" 2
  settle
  # A lock that stays taken: give up with one sentence.
  rm -f "$MOCK/delay"
  flock "$BASE/.lock" sleep 6 &
  local holder=$!
  sleep 0.3
  FRAME_CORD_TEST_LOCK_WAIT=1 run_update
  expect "gives up: exit 1" eq "$RC" 1
  expect "gives up: one sentence" eq "$(cat "$OUT")" "error=Another install is still running."
  kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
}

case_update_bad_checksum() {
  publish 1.0.0
  installed
  publish 1.1.0 bad
  run_update
  expect "exit 1" eq "$RC" 1
  expect "machine lines only" machine_lines
  expect "says why" eq "$(tail -n 1 "$OUT")" "error=The download was damaged, so it was not installed."
  expect "not installed" eq "$(cur)" 1.0.0
  expect "never reports installed" not_has "$OUT" "state=installed"
  expect "nothing left behind" no_download_left
  # Downloads that match their checksum but cannot be used: one plain sentence, no file names.
  local f="$MOCK/files/frame-cord-1.1.0-arm64.tar.gz"
  echo "not a tarball" >"$f"
  (cd "$MOCK/files" && sha256sum "frame-cord-1.1.0-arm64.tar.gz" >"frame-cord-1.1.0-arm64.tar.gz.sha256")
  run_update
  expect "broken archive: one sentence" eq "$(tail -n 1 "$OUT")" "error=The downloaded update could not be unpacked."
  tar -czf "$f" -C "$T" out
  (cd "$MOCK/files" && sha256sum "frame-cord-1.1.0-arm64.tar.gz" >"frame-cord-1.1.0-arm64.tar.gz.sha256")
  run_update
  expect "no app inside: one sentence" eq "$(tail -n 1 "$OUT")" "error=The downloaded update is not complete."
  expect "broken downloads: unchanged" eq "$(cur)" 1.0.0
  expect "broken downloads: nothing left behind" no_download_left
  # Not enough space: said before anything is downloaded.
  publish 1.2.0
  FRAME_CORD_TEST_FREE_MB=10 run_update
  expect "no space: exit 1" eq "$RC" 1
  expect "no space: one sentence" eq "$(cat "$OUT")" "error=Not enough free space for the update."
  expect "no space: unchanged" eq "$(cur)" 1.0.0
}

case_update_offline() {
  publish 1.0.0
  installed
  publish 1.1.0
  FRAME_CORD_API="http://127.0.0.1:1" run_update
  expect "exit 1" eq "$RC" 1
  expect "one sentence, no progress" eq "$(cat "$OUT")" "error=Could not reach the download server. Check your connection."
  expect "unchanged" eq "$(cur)" 1.0.0
  expect "nothing left behind" no_download_left
}

case_update_cut_off() {
  publish 1.0.0
  installed
  publish 1.1.0
  echo 1 >"$MOCK/cut"
  run_update
  expect "exit 1" eq "$RC" 1
  expect "machine lines only" machine_lines
  expect "says why" eq "$(tail -n 1 "$OUT")" "error=The download did not finish."
  expect "never 100 %" not_has "$OUT" "progress=100"
  expect "unchanged" eq "$(cur)" 1.0.0
  expect "nothing left behind" no_download_left
  rm -f "$MOCK/cut"
  run_update
  expect "trying again works" eq "$(cur)" 1.1.0
}

case_update_keeps_autostart() {
  local a="$HOME/.config/autostart/frame-cord.desktop"
  publish 1.0.0
  installed
  cp "$INSTALL" "$MOCK/install.sh"
  publish 1.1.0
  run_update
  expect "updated" eq "$(cur)" 1.1.0
  expect "on stays on" exists "$a"
  rm -f "$a"
  publish 1.2.0
  run_update
  expect "updated again" eq "$(cur)" 1.2.0
  expect "off stays off" absent "$a"
}

# A program that runs from version folder $1, as the app's own binary does (/proc/PID/exe points there).
run_from() {
  cp "$(command -v sleep)" "$APPS/$1/sleep"
  setsid "$APPS/$1/sleep" 300 </dev/null >/dev/null 2>&1 &
  SPAWNED=$!
  wait_for 5 eval '[ "$(readlink "/proc/$SPAWNED/exe")" = "$(readlink -f "$APPS")/'"$1"'/sleep" ]'
}

# Two installs while the app runs (the background one, then the button): the running version stays on
# disk and is what --rollback leads to, not the one in between that never ran.
case_update_keeps_running_version() {
  publish 1.0.0
  installed
  run_from 1.0.0; local app="$SPAWNED"
  publish 1.1.0
  installed
  publish 1.2.0
  run_update
  expect "updated" eq "$(cur)" 1.2.0
  expect "the running version is still there" exists "$APPS/1.0.0/frame-cord"
  expect "it is the previous one" eq "$(prev)" 1.0.0
  expect "the one that never ran is gone" absent "$APPS/1.1.0"
  run_install --rollback
  expect "rollback goes to the version that ran" eq "$(cur)" 1.0.0
  kill "$app" 2>/dev/null
  # Nothing runs any more: the next install keeps two versions again.
  wait_for 5 dead "$app"
  publish 1.3.0
  installed
  expect "previous is the outgoing one" eq "$(prev)" 1.0.0
  expect "only two left" eq "$(cd "$APPS" && ls -d [0-9]* | tr '\n' ' ')" "1.0.0 1.3.0 "
}

# Rolled back, not restarted: the running version is the one the user left. It stays on disk while it
# runs, but rollback must not lead back to it.
case_update_running_was_rolled_back() {
  publish 1.0.0
  installed
  publish 1.1.0
  installed
  run_from 1.1.0; local app="$SPAWNED"
  run_install --rollback
  publish 1.2.0
  run_update
  expect "updated" eq "$(cur)" 1.2.0
  expect "previous is the one rolled back to" eq "$(prev)" 1.0.0
  expect "the running one is still there" exists "$APPS/1.1.0/frame-cord"
  kill "$app" 2>/dev/null
}

# The app quits half way: its end of the pipe closes, the install still finishes.
case_update_app_quits() {
  publish 1.0.0
  installed
  cp "$INSTALL" "$MOCK/install.sh"
  publish 1.1.0
  echo 0.4 >"$MOCK/slow"
  bash "$INSTALL" --update 2>/dev/null | head -n 1 >"$OUT"
  expect "the reader left after one line" eq "$(cat "$OUT")" "state=downloading version=1.1.0"
  expect "installed all the same" wait_for 15 cur_is 1.1.0
  expect "got to the end" wait_for 10 grep -q "launcher refreshed" "$BASE/launcher.log"
  expect "nothing left behind" no_download_left
}

# ---- runner ------------------------------------------------------------------------

CASES=(
  fresh_install launcher_args no_token bad_checksum background_update_ordering new_version_names started_by_steam
  offline_fast rollback reinstall_from no_autostart vesktop_autostart
  remove_keeps_vesktop_config launcher_kill_scope piped_install
  public_no_token stale_vesktop_autostart crash_restart camera_restore interrupted_update replaced_keeps_crash_log
  camera_marker_kept_on_failure camera_restore_at_start from_validation launcher_self_refresh
  atomic_writes desktop_quoting stop_in_restart_gap launch_lock old_instance_ignores_term remove_full
  style_and_banner preflight yes_flag check_report check_redaction check_read_only version_flag
  check_app_log vesktop_log_filter check_redaction_more report_redaction_scripts get_refuses_links
  crash_restart_with_helper crash_restart_other_processes crash_restart_newer_launch
  launcher_version_bumped refresh_old_exec_launcher term_main_before_helpers remove_term_main_before_helpers session_env_and_time_box icon_and_entries
  autostart_kept update_new_version update_nothing_new update_rolled_back update_waits_for_background
  update_bad_checksum update_offline update_cut_off update_keeps_autostart update_app_quits
  update_keeps_running_version update_running_was_rolled_back
  window_check_refuses window_check_passes window_check_problems window_check_restores
  window_check_second_start window_check_cut_short window_check_running_window window_check_shells
)

FAILED=0 RAN=0
for c in "${CASES[@]}"; do
  if [ $# -gt 0 ]; then
    m=0; for p in "$@"; do case "$c" in *"$p"*) m=1 ;; esac; done
    [ "$m" = 1 ] || continue
  fi
  RAN=$((RAN + 1))
  CASE_OUT="$ROOT/case-$c.log"
  (
    newenv
    F=0
    "case_$c"
    exit "$F"
  ) >"$CASE_OUT" 2>&1
  if [ $? -eq 0 ]; then
    echo "PASS $c"
  else
    echo "FAIL $c"
    sed 's/^/  /' "$CASE_OUT"
    FAILED=$((FAILED + 1))
  fi
done

echo "----"
echo "$((RAN - FAILED))/$RAN passed"
[ "$RAN" -gt 0 ] && [ "$FAILED" -eq 0 ]
