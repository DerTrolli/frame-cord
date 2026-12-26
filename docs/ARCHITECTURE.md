# Architecture

Frame Cord is Vesktop with a small patch queue, plus an installer and launcher for the Steam Frame. This page explains how the parts fit together. For decisions and their reasons, see [DECISIONS.md](DECISIONS.md). For tests, see [TESTING.md](TESTING.md).

## Repo layout

| Path | What it is |
| --- | --- |
| `app/UPSTREAM` | Pinned Vesktop tag (`VESKTOP_TAG`) and commit (`VESKTOP_COMMIT`) |
| `app/patches/*.patch` | The patch queue, applied in file name order |
| `app/VERSION` | Our release version, for example `0.26.0` ([what the numbers mean](../CONTRIBUTING.md#releasing)) |
| `app/build.sh` | Builds the ARM64 app, or only checks (`--check`) |
| `app/tests/` | Tests for our patches (see TESTING.md) |
| `app/vr-probe/` | C++ SteamVR overlay probe, shipped in the app tarball |
| `app/fc-overlay/` | C++ SteamVR overlay helper (tab in the SteamVR menu, floating window, wrist buttons), shipped in the app tarball |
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

- Pull request, or push to a branch other than `main`, touching `app/**` or `tools/install.sh`: `app/build.sh --check`. Pull requests also get the full build with its launch test, kept as an artifact. Nothing is published.
- Push to `main` touching these, or a manual run: the full build with `FC_REQUIRE_PROBE=1 FC_SMOKE=1`, then a separate job with write access publishes the GitHub release `app-v<app/VERSION>` with the tarball and checksum.
- If that release tag already exists, nothing is published. Bump `app/VERSION` to release.

`ci.yml` checks the shell scripts and runs the probe smoke test and the installer tests (details in TESTING.md). `vesktop-bump.yml` is covered in CONTRIBUTING.md.

## Installer and launcher (`tools/install.sh`)

Everything lives in the home folder. No sudo.

- Install: `install.sh` finds the latest release through the GitHub API, downloads the tarball and its `.sha256`, checks the checksum and unpacks it into `~/.local/share/frame-cord/app/<version>/`.
- Two symlinks, `app/current` and `app/previous`, are switched atomically. Those two versions are kept, plus any version a process is still running from (read from `/proc/*/exe`), which the next install removes once it has ended. When a second install follows while the app runs, `previous` stays on the running version, not on the one in between that never started (unless the running one was rolled back from).
- It writes the launcher `~/.local/bin/frame-cord`, a menu entry and an autostart entry. It moves Vesktop's own autostart entry aside (restored by `--remove`).
- Frame Cord keeps its data in `~/.config/frame-cord`, not in Vesktop's folder.
- It keeps a copy of itself in `~/.local/share/frame-cord/install.sh`, which the launcher uses.

Commands: no argument (install or update), `--from FILE` (local tarball, uses `FILE.sha256` if present), `--rollback`, `--no-autostart`, `--autostart`, `--remove`, `--check`, `--version`. The launcher calls `--background-update`, the app calls `--version` and `--update`. A run over an existing install keeps start-at-login as it is: off stays off unless `--autostart` is given.

### Update

On every start the launcher runs `install.sh --background-update` detached, with a short network timeout. A newer release is installed for the next start. The same run also refreshes the launcher, so launcher fixes reach existing installs. Offline starts stay quick.

### Update button

The app shows what the background update otherwise does unseen, and can do it on demand.

- `frameUpdateCore.ts` (no Electron) holds the state: the running version (`app.getVersion()`), the installed one (`app/current`) and the newest one (the `available=` line of `install.sh --version`). It checks 15 s after the start, then every 4 hours, and reads the installed version again every minute. `frameUpdate.ts` wires it to files, processes and IPC.
- It is off unless the app runs from `~/.local/share/frame-cord/app/<version>/` on Linux.
- **Update** runs `install.sh --update`: the copy in `~/.local/share/frame-cord/` if it knows `--update`, else the one next to the binary. It runs in its own session, so quitting does not stop an install. It prints only `state=downloading|installed|current version=…`, `progress=0..100` and `error=<sentence>`; it waits for a running background update, keeps the autostart choice, also installs a version that was rolled back from, and refreshes the installer copy and launcher. The app believes "installed" only if `app/current` says the same.
- **Restart now** runs the launcher, the same way as the overlay's Restart button (`frameRestart.ts`).
- The page (`src/renderer/frame/updateStore.ts`, `update.tsx`, `components/settings/FrameUpdate.tsx`) gets the state and may ask for a check, an update or a restart, nothing else; only the main window's top frame is answered. The page decides about the restart, because it knows about calls: after an update it restarts only if the click allowed it.
- The notice uses Vencord's Notices API (`Vencord.Api.Notices`). If that changes, there is no notice and the settings card still works. If the question during a call cannot be shown, nothing restarts.
- The settings card takes the place of Vesktop's "outdated" card. Vencord's updater page is hidden on the Frame, and Vencord updates itself without a notice (see [below](#frame-cords-own-screens)). It is still told that Vesktop is never outdated.

### Rollback

`install.sh --rollback` swaps `current` and `previous`. A version that was rolled back from is not installed again by the background update.

### Steam's library paths

Steam passes its own `LD_LIBRARY_PATH` and `LD_PRELOAD` to what it starts. The launcher (since v7) and the installer drop both first, so the app and every program it starts use the system's libraries. Launcher v8 sets `FRAME_CORD_STEAM=1` instead, so that the app's log can say that Steam started it. The app's own libraries sit next to its programs and are found through `$ORIGIN`. The encoder drops them once more by itself (`systemEnv`, patch 0039).

### Crash restart

The launcher runs the app (with `nice`, default 5, so the game wins CPU) and watches it:

- Normal exit, or a stop signal (TERM, INT, HUP): the launcher ends.
- Any other death (for example SIGTRAP when SteamVR restarts): it starts the app again after a delay that grows (3 s, 6 s, 9 s, ...), up to `FRAME_CORD_RESTARTS` times in a row (default 5). A run longer than 10 minutes resets the count.
- A new launch closes a running instance first, so there is only one.
- The log of a crashed run is kept as `app.crash.log`. Launcher messages go to `launcher.log`.

### Camera marker

If the app stopped the SteamVR camera feed (see below), it leaves the file `~/.local/share/frame-cord/camera-stopped`. When the launcher exits and no instance is running, it starts the feed again. This covers crashes and kills.

## Quitting

On TERM, INT or HUP the app quits the normal way (patch 0030), so the camera restore and ffmpeg cleanup run, with a forced exit after 8 s. At start it logs a `start env:` line with the display variables, to diagnose start failures.

## Headset view Go Live

On the Steam Frame, Chromium can only capture the flat gamescope desktop, never the VR game. SteamVR publishes the headset view as a V4L2 camera named "SteamVR" (`steamvr-v4l2cam`, usually `/dev/video99`). Frame Cord offers that camera as a screen share source.

- `src/renderer/frame/headsetView.ts` opens the Go Live picker with two entries: "Headset view" and "Flat desktop windows...". On the Frame the picker opens at once. Behind it the camera feed starts and is kept while the picker is open, a snapshot from a small preview (360 p, up to 15 fps) becomes the thumbnail, and the encoder is probed; picking and starting work before that. The preview is stopped before the camera is reopened at the chosen size and frame rate. One request runs at a time, another press meanwhile is refused (`oneAtATime.ts`). `go-live ...` lines in the log carry the times, the first one how long before it the last click or key press was (only the time, never what was pressed).
- `src/renderer/frame/goLiveCover.ts` covers the window from the request until the dialog is there, and from its Go Live button until the picture goes out (the worker's first confirmed swap, or for the camera path Discord's own `STREAM_UPDATE`). It sits in the browser's top layer, names the step, and takes clicks, Enter and Space; other keys pass. It goes by itself after 20 s without a new step, 8 s for the last one. The mute buttons on the wrist and in the menu tab call Discord directly and do not notice it.
- Go Live options are trimmed for the Frame: 480p or 720p, 30 or 60 fps, default 720p 30. Why: [PERFORMANCE.md](PERFORMANCE.md). Once, with 0.26.0, everybody is put on 720p 30, whatever was stored (`resetQualityOnce` in `src/renderer/frame/sources.ts`); what is picked afterwards stays.
- **1080p (test)**, at 30 fps only, is offered for the headset view when there is a hardware encoder and Discord's `premiumType` of the account is Nitro (2) or Nitro Classic (1). Anything else, Nitro Basic and an unknown value included, means not offered. If the encoder gives no picture within 10 s, the stream starts on the hardware encoder at 720p, a toast says so, and 1080p is not offered again until Frame Cord restarts. The camera fallback is never larger than 720p.
- Game audio comes from Vesktop's own venmic app-audio picker in the same dialog.
- In gamescope, the source list for the flat desktop only has windows, because capturing the whole gamescope screen crashes Chromium.
- Outside the app, `tools/golive.py` is a bridge for plain Vesktop over the DevTools protocol. It is kept as a fallback and can crop to one eye (`FC_EYE=left|right|full` in `tools/try-vesktop.sh`).

## Hardware encoder path

Chromium only has software encoders here, and OpenH264 costs a full CPU core. So the Frame's own encoder does the work. The pieces:

1. Main process (`src/main/frameEncoder.ts`, helpers in `frameEncoderCore.ts`): runs ffmpeg with `h264_v4l2m2m`. Input is the SteamVR camera. The filter chain is `fps`, `scale,format=rgb0`, then, by default, `hwupload,scale_vulkan,hwdownload` (GPU scaling) to NV12. Output is H.264 Annex B with an access unit delimiter before each frame and SPS/PPS before each keyframe, on stdout. A keyframe is sent every second and there are no B-frames. The camera sends 1080p at the headset rate, so frames are dropped first, then shrunk, and padded to the encoder's 128x32 steps (the H.264 header crops the padding away; above 720p it also names level 4.0). The encoder hung on 1080p without the padding in our one try; with it, 1080p is not verified. The camera sends RGB, so both scalers are told to convert with BT.709, and the header names it. Do not drop `scale,format=rgb0` before `hwupload`, nor `-noauto_conversion_filters`: when the GPU does not know the camera's format, ffmpeg would pick three planes by itself, and `scale_vulkan` reads only the first of them, so the picture is black and red ([details](PERFORMANCE.md#red-pictures-up-to-0270)). With both, the GPU gets a format it must know, or ffmpeg stops and the CPU scaler takes over. Do not drop `setparams=colorspace=bt709` between `hwupload` and `scale_vulkan` either: without it everything but grey gets a wrong colour. The log names the camera's format (`hw-encode camera ... delivers ...`).
2. `AnnexBSplitter` cuts the byte stream into access units at the delimiters. Each unit is sent to the renderer over IPC.
3. Renderer (`src/renderer/frame/hwStream.ts`): Discord gets a placeholder video track, one 288x162 frame per access unit. Chromium encodes this small picture cheaply. It is also what the streamer sees as their own stream. That stays a still card, "You are live, viewers see your headset view" (`liveCard.ts`), once the swap works: a copy of the picture was tried in 0.27.0, was choppy, and the owner did not want it. The `<video>` elements that show it are paused (`stillTile.ts`), or the page would draw the same card again for every access unit; the track itself runs on, because each of its frames carries one hardware picture to the viewers. They play again when the camera takes over. Every 10 s the log says what was sent (`hw-encode sending`).
4. The renderer finds the SSRC that Chromium uses for the placeholder through `getStats` (`outbound-rtp` whose `mediaSourceId` matches), and tells the worker.
5. Worker (`src/renderer/workers/vaapiH264.js`, Discord's encryption worker, which runs on the encoded frames): for frames with that SSRC it replaces each encoded placeholder frame with the next queued hardware access unit. It waits for a keyframe first, and drops the queue if it grows past 8 units. A frame of the placeholder's size that it does not swap is never sent.

**A change during the stream** (Discord's stream menu, `updateOngoingStream` in `screenShareFixes.ts`) restarts ffmpeg behind the same placeholder track and stream id: `changeHardwareStream` in `hwStream.ts`, `start` with `take` above 0 in `frameEncoder.ts`. Changes within 0.5 s count as one, the last wins, one restart runs at a time, and the same size and rate again restarts nothing: Discord applies the quality again after every mute. The camera stays held. A pick that is not sent as asked (60 fps with 1080p, 1080p without the encoder or account for it) is corrected in Discord's menu as well (`STREAM_UPDATE_SETTINGS`), because the menu hands on both values with every pick. A setting that gives no picture goes back to the last one that did; a paused camera is waited for; in the camera fallback the camera follows. The placeholder never gets track limits: Chromium keeps a frame rate by dropping frames, and each one is a picture that viewers miss.

### Fallbacks

Any of these switches Go Live to the normal software path (the placeholder is then fed from the headset camera):

- ffmpeg or the codec is missing, there is no SteamVR camera, or `FRAME_CORD_HWENC=0` (checked by the probe).
- Discord is not sending H.264 (the worker reports the codec).
- The SSRC is not found, or the worker never swaps a frame, within 8 s.
- ffmpeg stops while streaming (when it lost the camera: only if a fresh one loses it again within 4 s), or stops delivering pictures twice while the camera delivers (below).

On the Frame, a headset stream that runs in software says so once: "Streaming without the hardware encoder. Games may stutter."

Inside the encoder start there are more safeguards:

- Before the first stream the GPU has to give one picture with known colours back with the right ones (`gpuMayScale` in `frameEncoder.ts`, `colourCheck...` in `frameEncoderCore.ts`). It is asked while the Go Live dialog is open, together with the probe. If a colour is wrong the CPU scales until the app restarts; if no picture comes within 3 s (`FRAME_CORD_HWENC_CHECK_MS`), the CPU scales this stream. A change during a stream keeps the scaler that the stream has. ffmpeg does not notice wrong colours by itself ([why](PERFORMANCE.md#red-pictures-up-to-0270)).
- If the GPU scaling path gives no output within 6 s (`FRAME_CORD_HWENC_WATCHDOG_MS`), ffmpeg is killed. If it ends with zero frames, it is started again with CPU scaling.
- **One reader of the camera at a time.** The driver, v4l2loopback, forgets who holds buffers as soon as any reader asks for some or gives them back (`VIDIOC_REQBUFS` in 0.12.7 and 0.13.2), and every other reader gets `EINVAL` for its next picture. ffmpeg takes that for the end of the input and exits with 0. Chromium gives its buffers back only some time after the page has stopped the preview: with the next picture, or after 1 s without one. So at the start of a stream the main process waits until none of the app's own processes has the camera open (`cameraLetGo`, at most 1.5 s; `hw-encode waited ... ms` in the log, nothing when it did not have to). A quality change does not wait: what is open then is Discord's own webcam, and it stays open.
- An encoder that loses the camera all the same (`cameraLost`, by ffmpeg's message) is started afresh, with the same settings and the same wait, and the page notices nothing. If the fresh one loses it again within 4 s of its first picture (`FRAME_CORD_HWENC_STALL_MS`), the stream goes to software; after more than that it is a new loss and gets a fresh one too. It uses up the one restart that a stall has (below). `hw-encode the encoder lost the camera` in the log, with `again` when it was not the first time.
- ffmpeg can stop delivering without exiting, and viewers would keep a frozen picture. After 4 s without a frame (`FRAME_CORD_HWENC_STALL_MS`) the camera is asked, as a second reader, for ten frames (`cameraProbeArgs`). No answer within 3 s means the camera itself is silent (for example while nobody wears the headset; not verified on a device): ffmpeg is left running. When pictures can be had again, a fresh ffmpeg is started, because the old one's `fps` filter would repeat the last picture for the whole pause; this does not count as the restart. If the camera delivers, or cannot be asked, and ffmpeg gives nothing, it is killed and started once more; when that one stops or gives nothing too, the stream counts as ended and the page takes the camera. After 30 s of healthy output a later stall gets a restart again.
- ffmpeg runs in its own process group, under `setpriv --pdeathsig KILL` when that works, and is killed when the app quits. Nothing outlives the app.

## Frame Cord's own screens

- **Launch screen** (`static/views/splash.html`, `src/main/splash.ts`): in gamescope as large as the Discord window, and it stays until Discord has something to show (`revealWhen` in `frameRevealCore.ts`, 12 s at most). After 30 s, or when the start failed, it has a Quit button.
- **Settings page** (`src/renderer/frame/settingsPage.tsx`): on the Frame only what does something in gamescope; the file's head lists what is left out and why. Stored values are kept. Its About group carries the licence and the Frame Cord, Vesktop and Vencord source links, because gamescope has no menu or tray to open the About window from. Elsewhere it is Vesktop's page.
- **Settings section** (`src/renderer/frame/settingsSection.ts`), on the Frame only: Vencord's Settings plugin builds one section in Discord's settings. We wrap its `buildLayout` and `getInfoRows`, no patch of its code: the section is called "Frame Cord Settings" and holds Frame Cord, Plugins, Themes, and Vencord's own page last (notifications, custom CSS, Block Discord Analytics, its donation link). A page that Vencord renames or adds shows; if it builds the section in another way, the section stays as Vencord made it and `app.log` says so.
  - **Updater** is left out. Vencord loads its newest release after each start for the next one, from its own code (`Vencord.ts`), with or without that page. `keepVencordCurrent` switches that on for every start and its notice off, because the switches were on that page. The notice goes off only after Vencord's start: off from the beginning means a check every 30 minutes, which loads a new release again each time until the restart (9 MB, measured with Vencord's real updater against a stand-in for GitHub).
  - **Backup & Restore** is a group on our page (`renderer/frame/backup.ts`, `main/frameBackup.ts`): Vencord's file format plus `frameCord`, our settings, and `keyboard`, the language of our keyboard. Vencord's Cloud and detailed logging stay as they are when a backup is restored. Files from Vencord or Vesktop on a PC can be restored and ours there. It writes to and lists the Downloads folder instead of opening file dialogs. The page can only name files of that pattern.
  - **Cloud** shows only while it is on. It keeps Vencord's settings on Vencord's server and asks for access to the Discord account.
- **About** (`static/views/about.html`): version, licences and source links. Vesktop and Vencord stay credited there.
- Type and colours are in `static/views/frame.css`. Inter is embedded, cut down to the characters these screens use (`app/tools/subset-font.py`; a new character in a static screen needs a new cut).

## Camera on demand

SteamVR's camera feed (`steamvr-v4l2cam.service`) runs all the time and costs about 14 % of a core. Frame Cord (gamescope only, needs the systemd user unit) stops it while nothing uses it:

- At start, if the unit is active and no other process has the device open, the app stops it and writes the marker file.
- Go Live and the camera (any `getUserMedia` with video, wrapped by `src/renderer/frame/cameraOnDemand.ts`) ask the main process (`frameCamera.ts`, logic in `frameCameraCore.ts`) to start the feed and wait until frames flow.
- When the last user lets go, the feed stays on for a grace period (20 s), then is stopped again.
- It never touches the feed when another app is using it. On quit the app starts it again.
- `FRAME_CORD_CAMERA_ONDEMAND=0` turns this off.

## Lean mode

In gamescope, lean mode trims Chromium to save RAM and CPU next to a VR game. It turns off these features: `SpareRendererForSitePerProcess`, `MediaRouter`, `DialMediaRouteProvider`, `OptimizationHints`, `Translate`, `BackForwardCache`, and turns off spellcheck. `FRAME_CORD_LEAN=0` disables it and `=1` forces it on. The launch test measures memory with and without it. It saves next to nothing: four of the names are not in Electron 45.8.2 ([PERFORMANCE](PERFORMANCE.md#what-was-found-on-the-way)).

Also in gamescope, closing the window quits the app (there is no tray).

## Detailed logging

A switch in the settings, off by default ([DETAILED-LOG](DETAILED-LOG.md): what is written and how to read it). Patch 0053.

- `src/main/frameDetail.ts` starts and stops a recording and passes on what happens in the app. `frameDetailWorker.ts` is the recorder, a worker thread ("fc-detail") and a file of its own in `dist/js`: it reads `/proc` and `/sys` and writes all files. `frameDetailCore.ts` holds what can be tested without either.
- `src/renderer/frame/detail.ts` reports from the page every 10 s. `src/shared/frameDetail.ts` says what may be written.
- Chromium's counters and recorders of the page come through `webContents.debugger`. There is one such connection per page; `frameDebugger.ts` shares it with the Lite profile, which needs it for reduced motion.
- The SteamVR helper answers `figures` with its own counters and SteamVR's for the running game (`GetCumulativeStats`). It is only asked while the switch is on.

## vr-probe

`app/vr-probe` is phase 0 of the SteamVR overlay. It is a standalone C++ program, built with the pinned OpenVR SDK (`app/vr-probe/OPENVR`), and shipped in the app tarball next to `frame-cord` with `libopenvr_api.so`. It:

- registers as an overlay app and creates a dashboard overlay and a world overlay,
- logs every input event (mouse, scroll, keyboard, shown/hidden, quit),
- measures what re-uploading an image at 30 fps as a Vulkan texture (`SetOverlayTexture`) costs. `SetOverlayRaw` is never used: it crashed SteamVR's compositor on the Frame.

It only measures. Its results shaped the helper below.

`fc-input-probe` (same directory and build, shipped next to it) answers what an overlay app can read about hands and controllers, before a hands-free mute gesture or a controller menu is built: tracked devices (class, role, controller type, input profile), IVRInput finger curls through skeleton actions (it writes an action manifest with a skeleton binding for every controller type it sees), legacy controller buttons, and where each hand is relative to the head. It creates no overlay, polls at 10 Hz, stops after `--seconds` (default 60, at most 600) and removes its manifest files.

## SteamVR overlay (phase 1, opt-in)

Own VR window instead of relying on Steam's detach of the flat window. Off unless the setting "SteamVR window" (beta) is on or `FRAME_CORD_OVERLAY=1`, in gamescope **and** with `fc-overlay` next to the app binary (`FRAME_CORD_OVERLAY_BIN` overrides the path). Off means no change at all. The app side of the floating window is described in [OVERLAY-WINDOW](OVERLAY-WINDOW.md#10-how-the-app-does-it).

**With or without the tab.** While there is a flat window, the helper gets `--no-tab`: no dashboard overlay and no call bar, because the flat window is in Steam's menu already, and the tab next to it looks like a second Frame Cord. It does not matter how the app was started: up to 0.27.0 the app guessed that from its environment, and that most likely went wrong after a restart from its own update button. Only with `FRAME_CORD_OVERLAY_OFFSCREEN=1`, where no flat window exists, is there a tab; `FRAME_CORD_OVERLAY_TAB=1` or `0` overrides. The settings page has the tab's buttons (`{"t":"window","do":"show"|"put_back"}`). The log says which way it went. Where the tab exists, its picture is made from `app/assets/frame-cord.png` by `app/fc-overlay/tools/gen-thumbnail.py`. What follows describes the tab.

```
Discord page (offscreen BrowserWindow, 1280x800, 30 fps)
   | paint event: BGRA bitmap + dirty rectangle
   v
frameOverlay.ts --- /dev/shm/frame-cord-overlay-<uid> (header + 2 slots) ---> fc-overlay
   |  JSON lines on a Unix socket ($XDG_RUNTIME_DIR/frame-cord-overlay-<uid>.sock)    | VkImage (B8G8R8A8, created once)
   |  frame / quit        <---  hello, visible, mouse, scroll, error, bye             | SetOverlayTexture
   v                                                                                  v
webContents.sendInputEvent                                          dashboard overlay "Frame Cord" (SteamVR)
```

**Electron side** (`src/main/frameOverlay.ts`, pure parts in `frameOverlayCore.ts` and `frameOverlayGuard.ts`, wiring in `frameWindow.ts` as `OVERLAY` and in `mainWindow.ts`):

- `OVERLAY` keeps the flat window: a normal visible window, 1280x800, not full screen (`applyOverlayWindowOptions`), with device scale factor 1. Its frames are taken with `beginFrameSubscription` while somebody can see the page. `FRAME_CORD_OVERLAY_OFFSCREEN=1` paints offscreen instead, without splash or flat window, as the first version did; the `paint` details below are about that way.
- The app listens on the Unix socket and starts `fc-overlay` (restart with backoff 1, 2, 4, 8, 16, 30 s; a run longer than 60 s resets it; exit codes 2 and 5 are not retried). The shared memory file has a 4096 byte header (magic `FCOV`, version, width, height, stride, slots, frame counter, ready slot, dirty rectangle) and two slots of BGRA frames. Each paint is written into the slot the helper is not reading, then the header, then a `frame` line goes out.
- Painting follows the helper: off until it says hello, on until the first frame is out, then only while the dashboard tab is visible (`startPainting` plus a few full repaints on show, `stopPainting` on hide). On helper death painting stops again.
- Input: the helper's mouse (y already flipped to the top left origin), buttons and smooth scroll become `mouseMove`/`mouseDown`/`mouseUp` (with click counts, 500 ms / 5 px) and `mouseWheel` (100 px per scroll unit, `FRAME_CORD_OVERLAY_SCROLL`) for `sendInputEvent`.
- On quit, `will-quit` tells the helper to leave (the helper then finishes its 350 ms exit sequence on its own).

**Helper** (`app/fc-overlay`; files in [OVERLAY-WINDOW](OVERLAY-WINDOW.md#8-files); `vkup.hpp` is the probe's Vulkan code with partial uploads):

- `VR_Init` first as `VRApplication_Background`, which never starts SteamVR, and only if that worked as `VRApplication_Overlay`; without a running server it ends with exit code 3 (`app/vr-probe/src/vrconnect.hpp`, shared with the probes). Then `CreateDashboardOverlay("framecord.dashboard", "Frame Cord")`, 1.4 m wide, mouse input, smooth scroll and click stabilization on, a 256x256 thumbnail texture.
- Per frame notice: copies the dirty rectangle (today always the whole window, because Electron reports every frame as fully changed: [PERFORMANCE](PERFORMANCE.md#what-was-found-on-the-way)) from the shared slot into a persistent staging buffer, copies it into the VkImage, calls `SetOverlayTexture`. A frame whose slot was overwritten meanwhile is dropped and the next one is a full upload. Frames are uploaded only while the dashboard overlay is visible (events plus a 500 ms `IsOverlayVisible` check) or the floating window is seen, and once at the start so that the overlay has a texture.
- Event loop: 11 ms while the tab is visible or a hand is at the window, 33 ms while the window is shown, 50 ms while it is hidden, 100 ms in standby or with window and wrist buttons switched off. Mouse moves are coalesced per poll.
- Exit order: laser off, `HideOverlay`, 150 ms, `ClearOverlayTexture`/`DestroyOverlay`, 150 ms, `VR_Shutdown`, then the Vulkan objects. It exits when the socket closes, on `quit`, SIGTERM, SIGHUP, SteamVR's quit event (then it disconnects and waits until the server process is gone, at most 20 s, so that the helper the app starts next cannot reach a dying server), when the server process has died (no more SteamVR calls then), or after 10 consecutive `SetOverlayTexture` errors. Exit codes are listed at the top of `fc-overlay.cpp`.

Not in phases 1 and 2: lower frame rates on battery, hand-tracking input. A world overlay for the page is the floating window, below.

### Phase 2: keyboard, call bar, restart (same opt-in)

Protocol additions (JSON lines). Electron to helper: `kbd` (`show` 0/1, `multi`, `max`, `desc`), `bar` (`muted`, `deaf`, `call`), `restart_ack`. Helper to Electron: `key` (`h` = hex of the UTF-8 bytes of `cNewInput`), `kbd_done`, `kbd_closed`, `bar_click` (`id` = mute, deafen, leave, restart); `hello` also says whether the bar exists (`bar`).

**Keyboard.** `src/renderer/frame/overlayKeyboard.ts` (loaded everywhere, active only when `VesktopNative.frameOverlay.active`, i.e. overlay mode) reports focus into `input` (text-like types, not read-only), `textarea` and `contenteditable` elements, which includes Discord's Slate box, and blur (150 ms grace so that moving between fields does not flicker). It also reports a press into the already focused field, so that the keyboard comes back after the user closed it. Main (`KeyboardState` in `frameOverlayCore.ts`) turns that into `kbd` lines; the helper calls `ShowKeyboardForOverlay(dashboard, Normal, single line or multi line (value 1, the pinned header only has SingleLine), flags, description, max chars, "")` and `HideKeyboard` on blur. Flags are 5: `KeyboardFlag_Minimal` sends each key as it is pressed, and `ShowArrowKeys`. `KeyboardFlag_Modal` (2) is off, so the panel stays usable (`FC_OVERLAY_KBD_FLAGS` overrides). Up to 0.26.0 they were 0: by the comments in `openvr.h` SteamVR then collects the text for `GetKeyboardText`, which the helper never calls, so the tab's keyboard may have typed nothing. Not tried on a headset. The dashboard overlay also has `VROverlayFlags_EnableControlBarKeyboard`, which gives the dashboard's control bar a button for the keyboard. Characters (`VREvent_KeyboardCharInput`, overlay event only, so none twice) go back as `key`; main maps `\b` to a Backspace key event, `\n`/`\r` to Enter (keyDown, char, keyUp; Discord sends on Enter), tab to Tab, the ANSI arrow sequences of the minimal keyboard to arrow keys, everything else to `webContents.insertText`. `insertText` is asynchronous and not ordered with `sendInputEvent`, so every piece is awaited, every key until the page has seen its keyup (patch 0033, watched from an isolated script world, half a second at most, not while a page loads), and messages are queued. An offscreen window that was never shown has no page focus (clicking sets `document.activeElement` but no focus events fire), so main focuses the window (`BrowserWindow.focus()`) on mouse down and, offscreen, when the dashboard becomes visible. The floating window asks for SteamVR's keyboard in its own way, with the page's own keyboard as fallback and choice ([OVERLAY-WINDOW](OVERLAY-WINDOW.md#the-keyboard-of-a-field-in-the-window)).

**Call bar.** A second overlay `framecord.callbar` (640x96, 0.70 m wide, mouse input, `VisibleInDashboard`) drawn by the helper with `strips.hpp`: signed distance shapes, and labels that are pictures of the Inter font (`labels.hpp`), no font files. Buttons: Mute, Full mute (Deafen), Leave, Restart, and Pop out, which the helper handles itself (512x96 without it when the window is switched off). Muted/deafened/in-call state comes from the page (`src/renderer/frame/overlayCallBar.ts`: `MediaEngineStore.isSelfMute/isSelfDeaf`, `SelectedChannelStore.getVoiceChannelId`, change listeners, found through `Vencord.Webpack`); Mute/Deafen/Leave clicks go helper -> main -> page, where Discord's own `toggleSelfMute`, `toggleSelfDeaf`, `selectVoiceChannel(null)` run (fallbacks: the flux actions `AUDIO_TOGGLE_SELF_MUTE/DEAF`, `VOICE_CHANNEL_SELECT`). Everything is looked up by name with fallbacks, a miss is logged once (`[FrameCord] overlay call bar: ... not found`) and never throws. The bar is only redrawn while shown (power) and is shown and hidden with the dashboard tab. `SetOverlayTransformOverlayRelative` does not exist in the pinned OpenVR 2.18.4 header, so the bar is placed from four `GetTransformForOverlayCoordinates` samples of the dashboard overlay (only their positions are used, which makes the pose independent of the rotation convention): centred below the dashboard with a gap of 0.14 m (`--bar-gap`, `FRAME_CORD_OVERLAY_BAR_GAP`; it has to clear the dashboard's own control bar), re-checked every 200 ms while shown, re-sent only when it moved. If the samples fail or do not look like the dashboard plane (wrong size or not perpendicular), the bar stays hidden and the log says so; it is never fixed to the head.

**Restart.** Chosen: run the launcher (`~/.local/bin/frame-cord`, `FRAME_CORD_LAUNCHER`) detached (`frameRestart.ts`, shared with the update button), not `app.relaunch()` + `app.exit(0)`. The launcher stops a running instance with TERM (our normal quit, so the helper leaves SteamVR in the safe order) and starts a new one, and it treats exit status 0 as "the user quit", so an `exit(0)` would not be restarted. The launcher did not need a change. The click goes helper -> main; main answers `restart_ack` first and then spawns the launcher. If the helper gets no `restart_ack` within 5 s (`--restart-timeout`; hung renderer or main process), it starts the same launcher itself (double fork, `setsid`, stdio on /dev/null), so Restart works when Electron is stuck. The helper's exit order now is: `HideKeyboard` (if open), `HideOverlay` of the dashboard and the bar, 150 ms, `ClearOverlayTexture` of dashboard, thumbnail and bar, `DestroyOverlay` of the bar and then the dashboard, 150 ms, `VR_Shutdown`. `SetOverlayRaw` is still never used.

### Floating window and wrist buttons (same opt-in)

Discord as a window in the room, also during a game, with Pin, Block input and X under it, a mark at the corner that resizes it, and Mute and Full mute on the left wrist during a call. What it does, why, the lines between helper and app, and what is not verified yet are in [OVERLAY-WINDOW](OVERLAY-WINDOW.md). In short:

- Five more overlays, made after the ones above: `framecord.window`, `framecord.windowbar`, `framecord.corner`, `framecord.wrist`, and `framecord.frame`, by which tracked hands move the window. The window shows the same Vulkan image as the tab.
- The laser takes the controllers from the game, so the helper computes itself where each hand points, and switches the laser on only while a hand rests on the window or on the wrist buttons.
- The double press and the grab button are read from SteamVR's local web socket, or as SteamVR actions, whichever works.
- The app keeps the window's state for a helper that has to be started again. Size, distance and the button are in `~/.config/frame-cord/overlay-window.conf`.
