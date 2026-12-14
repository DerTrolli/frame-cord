# Architecture

Frame Cord is Vesktop with a small patch queue, plus an installer and launcher for the Steam Frame. This page explains how the parts fit together. For decisions and their reasons, see [DECISIONS.md](DECISIONS.md). For tests, see [TESTING.md](TESTING.md).

## Repo layout

| Path | What it is |
| --- | --- |
| `app/UPSTREAM` | Pinned Vesktop tag (`VESKTOP_TAG`) and commit (`VESKTOP_COMMIT`) |
| `app/patches/*.patch` | The patch queue, applied in file name order |
| `app/VERSION` | Our release version, for example `1.7.2-frame.9` |
| `app/build.sh` | Builds the ARM64 app, or only checks (`--check`) |
| `app/tests/` | Tests for our patches (see TESTING.md) |
| `app/vr-probe/` | C++ SteamVR overlay probe, shipped in the app tarball |
| `tools/install.sh` | Installer, launcher, update, rollback, remove |
| `tools/` (others) | Phase 0 probe, perf check, and the older Go Live bridge for plain Vesktop |
| `tests/install.test.sh` | Installer tests against a fake GitHub |
| `.github/workflows/` | `ci.yml`, `app.yml`, `vesktop-bump.yml` |

## Patch queue and build

Frame Cord is not a fork. `app/build.sh` does this:

1. Reads `app/UPSTREAM`, clones Vesktop at `VESKTOP_TAG` (depth 1) and refuses to go on if the tag does not point at `VESKTOP_COMMIT`.
2. Applies every `app/patches/*.patch` with `git apply --index`.
3. Sets `package.json` `version` to the content of `app/VERSION`. This wins over any version inside the patches.
4. Runs `pnpm install --frozen-lockfile` and the upstream checks (`pnpm test`: lint, format, types).
5. Runs our tests with `app/tests/run.sh`.
6. With `--check` it stops here. Otherwise it runs `pnpm build` and `electron-builder --linux tar.gz --arm64`.
7. Builds `vr-probe` and adds it to the tarball. On a host that cannot build it, this is skipped with a warning, unless `FC_REQUIRE_PROBE=1` is set.
8. With `FC_SMOKE=1` it launch-tests the built app twice, with and without lean mode (`app/tests/smoke.sh`).
9. Writes `app/out/frame-cord-<version>-arm64.tar.gz` and its `.sha256`.

A new Vesktop version is a one-line pin change. CI then shows at once whether the patches still apply.

## Release flow (CI)

`app.yml` runs on an ARM64 runner:

- Pull request, or push to a branch other than `main`, touching `app/**`: `app/build.sh --check`.
- Push to `main` touching `app/**`, or a manual run: the full build with `FC_REQUIRE_PROBE=1 FC_SMOKE=1`, then a GitHub release `app-v<app/VERSION>` with the tarball and checksum.
- If that release tag already exists, nothing is published. Bump `app/VERSION` to release.

`ci.yml` checks the shell scripts and runs the probe smoke test and the installer tests (details in TESTING.md). `vesktop-bump.yml` is covered in CONTRIBUTING.md.

## Installer and launcher (`tools/install.sh`)

Everything lives in the home folder. No sudo.

- Install: `install.sh` finds the latest release through the GitHub API, downloads the tarball and its `.sha256`, checks the checksum and unpacks it into `~/.local/share/frame-cord/app/<version>/`.
- Two symlinks, `app/current` and `app/previous`, are switched atomically. Only those two versions are kept.
- It writes the launcher `~/.local/bin/frame-cord`, a menu entry and an autostart entry. It moves Vesktop's own autostart entry aside (restored by `--remove`).
- Frame Cord keeps its data in `~/.config/frame-cord`, not in Vesktop's folder.
- It keeps a copy of itself in `~/.local/share/frame-cord/install.sh`, which the launcher uses.

Commands: no argument (install or update), `--from FILE` (local tarball, uses `FILE.sha256` if present), `--rollback`, `--no-autostart`, `--remove`. The launcher calls `--background-update`.

### Update

On every start the launcher runs `install.sh --background-update` detached, with a short network timeout. A newer release is installed for the next start. The same run also refreshes the launcher, so launcher fixes reach existing installs. Offline starts stay quick.

### Rollback

`install.sh --rollback` swaps `current` and `previous`. A version that was rolled back from is not installed again by the background update.

### Crash restart

The launcher runs the app (with `nice`, default 5, so the game wins CPU) and watches it:

- Normal exit, or a stop signal (TERM, INT, HUP): the launcher ends.
- Any other death (for example SIGTRAP when SteamVR restarts): it starts the app again after a delay that grows (3 s, 6 s, 9 s, ...), up to `FRAME_CORD_RESTARTS` times in a row (default 5). A run longer than 10 minutes resets the count.
- A new launch closes a running instance first, so there is only one.
- The log of a crashed run is kept as `app.crash.log`. Launcher messages go to `launcher.log`.

### Camera marker

If the app stopped the SteamVR camera feed (see below), it leaves the file `~/.local/share/frame-cord/camera-stopped`. When the launcher exits and no instance is running, it starts the feed again. This covers crashes and kills.

## Headset view Go Live

On the Steam Frame, Chromium can only capture the flat gamescope desktop, never the VR game. SteamVR publishes the headset view as a V4L2 camera named "SteamVR" (`steamvr-v4l2cam`, usually `/dev/video99`). Frame Cord offers that camera as a screen share source.

- `src/renderer/frame/headsetView.ts` opens the Go Live picker with two entries: "Headset view" and "Flat desktop windows...". The picker thumbnail is a snapshot from a small preview (360 p, up to 15 fps). The preview is stopped before the picker opens, and the camera is reopened at the chosen size and frame rate.
- Go Live options are trimmed for the Frame: 480p or 720p, 30 or 60 fps, default 480p 30.
- Game audio comes from Vesktop's own venmic app-audio picker in the same dialog.
- In gamescope, the source list for the flat desktop only has windows, because capturing the whole gamescope screen crashes Chromium.
- Outside the app, `tools/golive.py` is a bridge for plain Vesktop over the DevTools protocol. It is kept as a fallback and can crop to one eye (`FC_EYE=left|right|full` in `tools/try-vesktop.sh`).

## Hardware encoder path

Chromium only has software encoders here, and OpenH264 costs a full CPU core. So the Frame's own encoder does the work. The pieces:

1. Main process (`src/main/frameEncoder.ts`, helpers in `frameEncoderCore.ts`): runs ffmpeg with `h264_v4l2m2m`. Input is the SteamVR camera. The filter chain is `fps` then, by default, `hwupload,scale_vulkan,hwdownload` (GPU scaling) to NV12. Output is H.264 Annex B with an access unit delimiter before each frame and SPS/PPS before each keyframe, on stdout. A keyframe is sent every second and there are no B-frames. The camera sends 1080p at the headset rate and the encoder hangs on 1080p, so frames are dropped first, then shrunk.
2. `AnnexBSplitter` cuts the byte stream into access units at the delimiters. Each unit is sent to the renderer over IPC.
3. Renderer (`src/renderer/frame/hwStream.ts`): Discord gets a placeholder video track, a blank 128x72 frame per access unit. Chromium encodes this tiny picture cheaply.
4. The renderer finds the SSRC that Chromium uses for the placeholder through `getStats` (`outbound-rtp` whose `mediaSourceId` matches), and tells the worker.
5. Worker (`src/renderer/workers/vaapiH264.js`, Discord's encryption worker, which runs on the encoded frames): for frames with that SSRC it replaces each encoded placeholder frame with the next queued hardware access unit. It waits for a keyframe first, and drops the queue if it grows past 8 units.

### Fallbacks

Any of these switches Go Live to the normal software path (the placeholder is then fed from the headset camera):

- ffmpeg or the codec is missing, there is no SteamVR camera, or `FRAME_CORD_HWENC=0` (checked by the probe).
- Discord is not sending H.264 (the worker reports the codec).
- The SSRC is not found, or the worker never swaps a frame, within 8 s.
- ffmpeg stops while streaming.

Inside the encoder start there are two more safeguards:

- If the GPU scaling path gives no output within 6 s (`FRAME_CORD_HWENC_WATCHDOG_MS`), ffmpeg is killed. If it ends with zero frames, it is started again with CPU scaling.
- ffmpeg runs in its own process group, under `setpriv --pdeathsig KILL` when that works, and is killed when the app quits. Nothing outlives the app.

## Camera on demand

SteamVR's camera feed (`steamvr-v4l2cam.service`) runs all the time and costs about 14 % of a core. Frame Cord (gamescope only, needs the systemd user unit) stops it while nothing uses it:

- At start, if the unit is active and no other process has the device open, the app stops it and writes the marker file.
- Go Live and the camera (any `getUserMedia` with video, wrapped by `src/renderer/frame/cameraOnDemand.ts`) ask the main process (`frameCamera.ts`, logic in `frameCameraCore.ts`) to start the feed and wait until frames flow.
- When the last user lets go, the feed stays on for a grace period (20 s), then is stopped again.
- It never touches the feed when another app is using it. On quit the app starts it again.
- `FRAME_CORD_CAMERA_ONDEMAND=0` turns this off.

## Lean mode

In gamescope, lean mode trims Chromium to save RAM and CPU next to a VR game. It turns off these features: `SpareRendererForSitePerProcess`, `MediaRouter`, `DialMediaRouteProvider`, `OptimizationHints`, `Translate`, `BackForwardCache`, and turns off spellcheck. `FRAME_CORD_LEAN=0` disables it and `=1` forces it on. The launch test measures memory with and without it.

Also in gamescope, closing the window quits the app (there is no tray).

## vr-probe and the planned SteamVR overlay

`app/vr-probe` is phase 0 of an own SteamVR overlay. It is a standalone C++ program, built with the pinned OpenVR SDK (`app/vr-probe/OPENVR`), and shipped in the app tarball next to `frame-cord` with `libopenvr_api.so`. It:

- registers as an overlay app and creates a dashboard overlay and a world overlay,
- logs every input event (mouse, scroll, keyboard, shown/hidden, quit),
- measures what re-uploading an image at 30 fps as a Vulkan texture (`SetOverlayTexture`) costs. `SetOverlayRaw` is never used: it crashed SteamVR's compositor on the Frame.

It only measures. The overlay helper itself is planned, not built yet: a VR window of our own, instead of relying on Steam's detach of the window (see DECISIONS.md). The probe results decide how to build it.
