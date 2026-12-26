# Testing

Run everything for the app with `app/build.sh --check`. It clones Vesktop, applies the patches, runs the upstream checks and our tests, and builds nothing.

## What you need

- git, node >= 22, pnpm (`corepack enable`)
- For `app/tests/run.sh`: Playwright with Chromium (`require("playwright")` must resolve, for example `npm install -g playwright@1`, `npx playwright install --with-deps chromium`, and `NODE_PATH=$(npm root -g)`), ffmpeg with libx264, xvfb (`xvfb-run`), openssl, and Electron in the tree (`app/build.sh` installs it)
- For the vr-probe and overlay parts: cmake, g++, python3, curl, libvulkan-dev and, to run Vulkan without a GPU, Mesa lavapipe (`mesa-vulkan-drivers`)
- For `tests/install.test.sh`: bash, python3, curl, tar, sha256sum

## Suites

### `app/tests/run.sh <patched-source-dir>`

Runs our tests against a patched Vesktop tree. `app/build.sh` calls it for you. Ten parts; run some with `PARTS="unit e2e" app/tests/run.sh <dir>`.

| Part | File | What it checks |
| --- | --- | --- |
| `headset` | `app/tests/run.mjs`, `cases.js` | Headset view in Playwright Chromium with a fake camera: picker entries, thumbnail, preview closed before the picker, stream size and frame rate, quality options, cancel and error paths, stream stats, the notice for a stream in software |
| `screens` | `app/tests/screens.mjs`, `screens/` | The real settings page, Go Live picker and stream patches with a small stand-in for Discord's React and Vencord's parts (so their look is only approximate): the one-time move to 720p 30, which settings the Frame shows, how Vencord's section is arranged there and what happens when Vencord changes (`vencord-settings.js` builds it as Vencord does), that Vencord updates without a notice, saving and restoring a backup, when 1080p is offered, the sending limit. The launch screen and About from the real files: every message fits, the hint after 30 s, reduced motion. `FC_SHOTS=<dir>` saves pictures |
| `launch` | `app/tests/launch.mjs`, `launch/` | The launch screen in the real main process (built here with esbuild, run by Electron under xvfb) against a local stand-in for discord.com: size, font, no white moment, plain message when unreachable or when the start failed, stays until Discord is there, Quit; the first-launch and About windows are never white. Needs openssl. `FC_SHOTS=<dir>` saves pictures |
| `detail` | `app/tests/detail-core.mjs`, `detail.mjs` | Detailed logging. Plain Node: what may be written down, reading a made-up `/proc` and `/sys`, folding recordings, when a closer look comes, what is deleted, the figures of a call. Then the real app in Electron under xvfb with the switch on, everything 13 times as fast: a page with made-up names, ids and addresses that has a call with itself; every kind of line, the closer looks, off and on again, quitting, and that nothing private is in any file. Needs openssl. `FC_KEEP=<dir>` keeps the recordings |
| `firstlaunch` | `app/tests/firstlaunch.mjs` | The Frame Cord welcome screen (patch 0032) in Playwright Chromium: no "Vesktop" in visible text except the credit, Vesktop's old options gone, one Rich Presence toggle off by default, fits 720x620, nothing important under 28 px, Quit sends `cancel`, Start sends `form:{}` or `richPresence` only when toggled, Trolli Tools colours and no red. `FC_SHOT=<png>` saves a screenshot |
| `unit` | `app/tests/unit.mjs` | Node tests for hardware Go Live: ffmpeg arguments, Annex B splitter, camera finder, the GPU's colour check and what follows from it, encoder retry, watchdog and restart after a stall (and waiting while the camera is silent), the fresh try for an encoder that lost the camera and the wait for the preview before it, when the launch screen makes way, the worker swap logic (in a `vm`), ffmpeg dying with the app, the camera on demand state machine, the `getUserMedia` wrapper. Also the backup files in the Downloads folder: names, order, and that nothing else can be read |
| `e2e` | `app/tests/e2e.mjs` | Hardware Go Live end to end in Electron's Chromium (decodes H.264) under xvfb. Real libx264 access units stand in for the Frame's encoder. Also the start at 1080p and what happens when it gives no picture, whether viewers get the camera's colours, and that the own tile stands still while they and other tiles play on |
| `probe` | `app/tests/vr-probe.sh` | `app/vr-probe` against a mock `libopenvr_api.so`: overlay creation, events, keyboard, clean exit, `--seconds`, init failure; `fc-input-probe` with mock hands (finger curls into a fist, legacy buttons, head-relative positions, poll rate, signals, bad options); `fc-game-probe` and `tools/game-probe.py` with scripted presses and a fake SteamVR web socket (`fake-vrserver.py`): the comparison table, laser on and off, no serial numbers in the log. No headset needed. Do not run it at the same time as `overlay`: both start a stand-in process called `vrserver` and would watch each other's |
| `overlay` | `app/tests/overlay.sh`, `app/tests/overlay/` | The SteamVR overlay. The app side of the floating window: `flat.cjs` (part of `e2e`: the normal flat window with the helper as the app starts it, without a tab, painting only when seen, no pictures for an own tile that stands still, the keyboard in the page, another window size, restarts, quitting out of a call, crashes and a vanished compositor) and `core.mjs` (on or off, the protection marker, the compositor watch, the keyboard choice). `floating.mjs`: the floating window and the wrist buttons, `fc-overlay` in a scripted world with a head, two hands, triggers and a laser that behaves like SteamVR's: every state in [OVERLAY-WINDOW](OVERLAY-WINDOW.md), a game that is played (nothing of ours may take the mouse), both button sources and none, lost tracking, standby, a hanging loop, a helper that is killed and started again, quitting with an app that hangs. `window-test.cpp`: its rules without SteamVR. The rest tests the menu tab. Phase 2: `renderer.mjs` (focus tracking and the Discord lookups of the call bar, in plain Node with fakes, including missing and throwing Vencord internals); in `helper.mjs` the keyboard (arguments of `ShowKeyboardForOverlay`, hex characters back, closed events, `HideKeyboard`), the call bar (second overlay, texture size, pose under the dashboard against an independent calculation, hidden when that fails, drawn states read from a PPM dump, hover/press colours, click hit tests, drags and gaps), restart (acknowledged: no launcher; unanswered for 5 s: detached fake launcher; missing launcher) and the extended exit order; in `e2e.mjs` clicks into an input, a textarea and a contenteditable box show the keyboard with the right mode, typed characters, Backspace and Enter reach the page, blur hides it, the bar buttons run stubbed Discord actions and the new state is drawn, Restart runs a fake launcher once, and with Electron's main process blocked for 3.2 s the helper runs it itself. Phase 1 part: `core.mjs`: pure logic of `frameOverlayCore.ts` (shared memory layout, protocol, backoff, input mapping, opt-in gating). `helper.mjs`: `fc-overlay` against the mock libopenvr and lavapipe with a script playing Electron (frames, dirty rectangles, hidden/shown, input with flipped y, exit order, failure exit codes). `e2e.mjs`: real Electron (offscreen window, xvfb) + real helper + mock: textures of 1280x800 reach the helper, a scripted click (also double click) and scroll reach the page, hidden stops painting and submits, helper death restarts it, stop leaves SteamVR in the safe order. Select with `PARTS="core renderer window helper floating e2e" app/tests/overlay.sh <dir>`; `FC_SANITIZE=1` builds the C++ parts with `-fsanitize=address,undefined`; `floating` runs three tests at a time (`FC_JOBS=1` on a busy machine, when a time limit fails); `E2E_SCREEN=1280x800x24` tries an X screen that clamps the page to 1279x799 |
| `update` | `app/tests/update/` | The update button. `core.mjs` (plain Node): version order, strict parsing of what the installer prints, which installer is run, states, timer, double clicks, rolled back versions, the question during a call, when the notice shows, the words. `e2e.mjs`: real Electron (xvfb) with the real `frameUpdate.ts`, preload, notice and settings card; a page served under Discord's address, stand-ins for Vencord (`vencord-stub.js`), a fake installer and launcher in a throwaway `HOME`: check after the start, IPC only from the main window, one click to restart, after the call, failures, not the installed app, `FRAME_CORD_UPDATE=0`, quitting during a download. It does not run Vencord or Discord themselves |

`unit` and `e2e` run the real GPU filters only when `FRAME_CORD_TEST_FFMPEG` names an ffmpeg that can use Vulkan here (8.0.1 and 8.1.4 can with Mesa's software driver, Ubuntu's 6.1 cannot, so CI skips them). Set it when you change the filters.

`e2e`, `launch`, `detail.mjs` and the `e2e.mjs` of `update` skip with a message when Electron or xvfb is missing. With `CI` set, a skip counts as a failure.

### `app/tests/smoke.sh <unpacked app dir>`

Launch test of a built app, on an ARM64 host with `xvfb-run`. It starts the app with a throwaway `HOME` and `XDG_CURRENT_DESKTOP=gamescope`, then checks that it logs as Frame Cord, uses `~/.config/frame-cord`, loads Vencord and our renderer code in the Discord window, and is still running after 30 s. It prints memory use; `FC_MEM_BUDGET_MB` sets a limit and `FC_MEM_OUT` a file for the numbers. `FC_SMOKE=1 app/build.sh` runs it, once with `FRAME_CORD_LEAN=0` and once with lean mode.

### `tests/install.test.sh [name-substring ...]`

Tests `tools/install.sh` against a mocked GitHub API, in a temp directory with a temp `HOME`. Your real home is never touched. As root it re-runs itself as `nobody`, because the installer refuses to run as root. Besides install, update, rollback and remove it covers the friend-facing parts: colours only on a terminal and never red (`NO_COLOR`, `FRAME_CORD_NO_COLOR`), the banner and next steps, the free-space check right before a download, so a repair re-run works on a full disk (`FRAME_CORD_TEST_FREE_MB` fakes the free space, `FRAME_CORD_TEST_ARCH` the architecture, `FRAME_CORD_OS_RELEASE` the OS), `--yes` never reading stdin, `--window-check` (stand-ins for SteamVR's processes, the microphone list and crash dumps: refuses without SteamVR or during a call, passes, reports helper errors, a dump and a restarted compositor, restores the marker and a running app, also when stopped), `--check` (exit 1 only when Frame Cord cannot run: not installed, launcher missing, not ARM64; redaction of home path, user and host names (not common words like "deck" or "frame"), version numbers kept, IP and MAC addresses, tokens and Discord ids, read-only apart from `check.txt`, offline) and `--version`. For `--update` (what the app's button runs): a newer version with progress, nothing new, a rolled back version, waiting for a background update that holds the lock, bad checksum, offline, cut-off download, the app quitting mid-way, the exact output lines, a second install while the app runs (the running version stays on disk and is the rollback target), and that a run by hand keeps start-at-login switched off unless `--autostart` is given.

### Shell checks

- `bash -n` on `tools/*.sh tests/*.sh app/*.sh app/tests/*.sh`
- `shellcheck -S warning` on the same files
- `bash tools/check-sync.sh`: the helper functions copied into `tools/try-vesktop.sh` must match `tools/probe.sh`, and the embedded `golive.py` must match `tools/golive.py`
- Probe smoke test: `FRAME_CORD_REPORT_DIR=/tmp bash tools/probe.sh`, then check that the report contains "end of single probe"

Run them locally:

```bash
shellcheck -S warning tools/*.sh tests/*.sh app/*.sh app/tests/*.sh app/vr-probe/*.sh app/fc-overlay/*.sh
bash tools/check-sync.sh
tests/install.test.sh
```

## What CI runs

`ci.yml` (every push and pull request): syntax check, ShellCheck, sync check, probe smoke test, installer tests.

`app.yml` (when `app/**` changes), on an ARM64 runner:

- Branches and pull requests: `app/build.sh --check` (patches apply, upstream lint, format and types, all parts of `run.sh`). Then the helper and the probes are built against the real ARM64 OpenVR library, `fc-game-probe` must end with exit code 3 because no SteamVR runs there, and everything the headset tests need is kept as the artifact `frame-cord-test-tools`.
- Pull requests and `main`: the full build with `FC_REQUIRE_PROBE=1 FC_SMOKE=1`, including the launch test of the real ARM64 build. It is kept as the artifact `frame-cord-app`. Only on `main` a release is published, and only if all of it passes.

## What only the device can check

CI has no Steam Frame. These need a person with a headset:

- The real SteamVR camera: layout, colours, frame rate.
- The real `h264_v4l2m2m` encoder and Vulkan scaling, and how Discord viewers see the stream.
- Game audio through venmic.
- The picker and the app inside VR, and a game surviving Go Live.
- 1080p on the real encoder, and whether Discord accepts it from a Nitro account.
- The launch screen, the settings page and the toasts inside the real Discord and gamescope.
- The "Frame Cord Settings" section in the real Discord, and that Save a backup writes into the Downloads folder.
- `systemctl --user` in the session and `/dev/video99` while the camera feed is stopped (camera on demand).
- Launcher restart after a real SteamVR restart.
- Updates and rollback from a real GitHub release.
- The update button: that the notice appears in the real Discord and is big enough for the laser, that the settings card shows, that the question appears during a real call, and that Update and Restart now bring Frame Cord back in gamescope (and with the SteamVR overlay on).
- The welcome screen on first start and `install.sh --check` on the real system. In this order, with the rules in [DEVICE.md](DEVICE.md):
  1. SSH: `install.sh --version` prints the installed and the available version. `install.sh --check` ends with 0, and the report holds no user or host name, no address and no home folder path.
  2. SSH, only while Frame Cord is closed (the launcher closes a running one), with a throwaway profile so that the real login stays untouched: `FRAME_CORD_UPDATE=0 FRAME_CORD_STOP_AFTER=60 XDG_CONFIG_HOME=$(mktemp -d) ~/.local/bin/frame-cord`. `app.log` shows the welcome screen.
  3. In the headset, also with a fresh profile: the welcome screen is readable at arm's length, the switch and both buttons work with the laser, Start opens Discord with the QR code.
  4. In Konsole on the Frame: the installer's colours look right (orange prefix, green ticks, no red).
- The overlay measurements from `vr-probe` on the real runtime.
- The Frame Cord overlay itself (the setting "SteamVR window" or `FRAME_CORD_OVERLAY=1`): first `install.sh --window-check`, then dashboard tab and floating window, picture, pointer position, click, scroll, keyboard, frame rate and CPU, SteamVR restart. Steps are in OVERLAY-WINDOW.md (see above).

Before merging a Vesktop bump or a change to these areas, test them on the Frame, following the safety rules in [DEVICE.md](DEVICE.md), and write the result in [STATUS.md](STATUS.md). For the overlay, use the test steps in [OVERLAY-WINDOW.md](OVERLAY-WINDOW.md), section 7.

## `tools/perf-check.sh`

Answers "why does streaming make the game lag?". Run it on the Frame in a desktop terminal:

```bash
bash tools/perf-check.sh --minutes 6
```

It only reads system information (ps/top, `/proc`, `/sys`, `pw-dump`, the Frame Cord log) and changes no settings. It writes `~/frame-cord-perf.txt` (the old one becomes `frame-cord-perf-previous.txt`). Phases: play without streaming (1 min), Go Live at 720p, switch to 480p, stop. Default 4 minutes, minimum 2. The environment variables `FRAME_CORD_PERF_SECONDS`, `FRAME_CORD_PERF_TICK`, `FRAME_CORD_PERF_OUT` and `FRAME_CORD_PERF_APPLOG` are for the script's own tests.

`tools/probe.sh` is the Phase 0 read-only device probe; it writes `~/frame-cord-report.txt`.
