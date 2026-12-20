# Status

## Current state (2026-12-21)

Read this first; the sections below are the dated log.

| Item | State |
|---|---|
| Newest release | `app-v1.7.2-frame.24` (published 2026-12-20): clean quit on TERM/INT/HUP, start-environment log line. |
| On the headset | Not verified since frame.23. The launcher installs frame.24 on the next app start; check the version line in `~/.local/share/frame-cord/app.log`. |
| Voice, chat, camera | Work on the device (since Dec 13). |
| Go Live | Hardware H.264 (ffmpeg `h264_v4l2m2m`, Vulkan scaler) since frame.6; about 7 % of a core for the encode at 720p30. |
| Biggest cost left | The renderer, about 53 % of a core while streaming. Profiling needs a live Go Live. |
| Floating window | Opt-in SteamVR overlay (`FRAME_CORD_OVERLAY=1`), phase 2; Steam's detach works meanwhile. |
| Friend-ready build | PR 4 (frame.25): welcome screen, friendly installer, `install.sh --check`. Needs a version rebase onto frame.24; merging publishes a release (owner's call). |

Open: renderer profile, PR 4 rebase and merge decision, mute gesture design (probe `fc-input-probe` exists since frame.22).

## Done
- Research and plan: https://claude.ai/artifact/KA2VU67rHhyvx5bWGK8zBZ
- Phase 0 probe script (`tools/probe.sh`) and bootstrap (`tools/get.sh`), tested on generic Linux.

## Device facts from the Phase 0 probe (2026-12-13, SteamOS 0.5.11 VR, kernel 7.2)
- Konsole in the in-VR desktop runs inside the same "Gamescope VR Session" as SteamVR (kwin_x11 nested on gamescope's Xwayland :0). Same PipeWire, portals and D-Bus.
- Audio: PipeWire 1.6.8 + pipewire-pulse. Default sink/source are loopback devices over the built-in speaker and mic. echo_cancel_source and ns_source filters already exist.
- Video: gamescope publishes a PipeWire Video/Source node (BGRx/NV12, 1920x1080 seen while idle). xdg-desktop-portal-gamescope and -holo run; ScreenCast portal v5, source types 3.
- v4l2loopback is loaded (SteamVR passthrough camera forwarder uses it). Hardware video codec: qcom_iris (V4L2 M2M encoder and decoder).
- GPU: Adreno 750, Turnip, Vulkan 1.4, GL 4.3 via Zink. 16 GB RAM, about 6 GB free while idle. Desktop apps are pinned to 5 cores (affinity 0xf8).
- FUSE, Flatpak + Flathub (aarch64), python3, jq, cmake, gcc, ffmpeg (no H.264 encoders), GStreamer (no pipewiresrc) are present; node/npm are not.
- Babble is registered as an external SteamVR driver in ~/.config/openvr/openvrpaths.vrpath. XSOverlay was installed then; it is no longer installed.
- Vesktop 1.6.7 ARM64 bundles venmic-arm64.node, so screenshare audio should work without compiling.

## Phase 0b results (Vesktop 1.6.7 test, 2026-12-13)
- Vesktop ARM64 starts from Konsole in the in-VR desktop (X11 on gamescope's :0), with the Chromium sandbox working (no --no-sandbox needed).
- Voice call works with the headset mic and speakers. Screen share of the game works; the Discord camera shows the user's view (SteamVR v4l2 virtual camera).
- The gamescope PipeWire node stayed suspended in all snapshots, so game share likely used Chromium's X11 capture, not the portal. To confirm.
- Vesktop showed a "severely outdated" warning: 1.6.7 was pinned from a stale page; newest is 1.7.2 (27 Nov 2026). Pin bumped; weekly `vesktop-bump` workflow now opens PRs for new releases.

## Frame Cord releases (Dec 14)
- frame.6 hardware Go Live verified on device: full Beat Saber song at 720p30, streaming ~0.7 core instead of 1.1; renderer still ~53 % of a core (next to slim down).
- Launcher crash recovery: restarts the app after a crash (e.g. SIGTRAP when SteamVR restarts), with backoff, up to FRAME_CORD_RESTARTS (5) in a row; normal close or TERM ends it. The background update now also rewrites the launcher, so existing installs get launcher fixes.

- frame.7: hardware-stream placeholder is 128x72 (Chromium no longer encodes/draws 720p blank frames); GPU feature status logged at start.
- frame.8: ffmpeg dies with the app (setpriv --pdeathsig + own process group); headset camera feed on demand (stops steamvr-v4l2cam when unused, ~14% CPU; restores on quit, launcher backstop). Device-unverified: systemctl in the session, /dev/video99 while stopped.
- frame.10: app.log always written (also when started without the launcher; main-process lines included); installer test for an update interrupted by power-off (curl no longer holds the update lock).
- frame.21: the window is always called "Frame Cord" (plus the unread count), not after the open Discord page; the overlay call bar is never head-locked (stays hidden when the dashboard pose is unknown); launcher v5 also fills in XDG_CURRENT_DESKTOP when started from SSH. Next: fist-to-face mute gesture and an optional controller radial menu instead of the bar.
- frame.22: ships `fc-input-probe` next to `vr-probe`: lists tracked devices, reads IVRInput finger curls through skeleton actions, legacy controller buttons and hand-to-head positions, to decide how to build the fist-to-face mute and the controller menu.
- frame.23: overlay call bar lookups stay quiet while Vencord starts (no misleading "MediaEngineStore not found"), a click that does nothing always says why, and the log names which store lookup and which mute/deafen/leave path worked.

- frame.24: patch 0030, the app quits on TERM/INT/HUP the normal way (no GPU-process trap on close) and logs a `start env:` line.

## 2026-12-20: performance check of the hardware Go Live path (device)
- Encode pipeline alone at 720p30, 2.5 Mbit, from /dev/video99: `scale_vulkan` + h264_v4l2m2m uses ~7% of a core in ffmpeg, the CPU scaler ~22% (system idle ~94%). Two runs in Beat Saber (4 phases each, `tools`-less script kept in project files, not shipped): game CPU unchanged, GPU clock pinned at 903 MHz in every phase, SoC 2-5 C warmer with either scaler, no stutter noticed. Verdict: keep Vulkan as default, CPU scaler stays the fallback. No frame-timing or GPU-load number exists (the devfreq node has no busy counter).
- HEVC (crashes in ffmpeg userspace) and AV1 (no HW encode) are no options; Discord's swapped path is H.264 only anyway.
- Remaining cost: the renderer (~53% of a core while streaming) -> next step, needs a live Go Live to profile with and without the self-preview.
- Smoke start with DISPLAY and WAYLAND_DISPLAY unset worked; TERM during the run ended in a Chromium "GPU process isn't usable" trap. Patch 0030 quits on TERM/INT/HUP the normal way (will-quit cleanups run) with an 8 s forced exit, and logs the start environment (`start env:` line) to diagnose the unexplained 02:38 "Missing X server" start failure.
- Stream health on the device (sheared rows, dropped frames) is checked on the PC with `tools/hwenc/check_stream.py` from frame-hand-tests PR 39 (decode twice, per-frame PSNR); not part of CI because it needs a recording from the Frame.

## Next
- Retest (2026-12-13 evening): camera colours inverted; game not in Go Live picker (only Discord / entire screen); entire screen crashes Vesktop; Beat Saber would not resume after switching to the desktop. Portal-capture build sent for testing.
- 20:19 test: with WAYLAND_DISPLAY=gamescope-0 no crash; Vesktop's PipeWire stream connected to the gamescope node (both running). The picker shows only "Discord": the gamescope node is the flat 2D output, not the VR view. The SteamVR virtual camera (v4l2loopback, steamvr-v4l2cam "headset view overlay") does carry the headset view; next is reading its format to fix colours and using it as the Go Live source.
- Confirm what the game share and the camera show (flat view, one eye, both eyes) and stream quality.
- Phase 1: standalone launch without the desktop (non-Steam app entry or SteamVR driver), mic set to echo_cancel_source.
- Then choose the window route and the game capture route; write the Phase 1 spec.

## Required for the v1 beta (user requirements)
- Full docs: README with screenshots, CONTRIBUTING (setup, build, test on a Frame), ARCHITECTURE, TESTING checklist, CHANGELOG.
- Update check on app start, update with rollback.
- Upstream watch: pinned Vesktop version, scheduled CI bump PRs gated by tests.

## Known leftovers
- `get.sh` downloads `main` without a checksum. Phase 1 moves to tagged releases with SHA-256 checks, like Babble.

## 2026-12-13: Frame Cord app 1.7.2-frame.2
- Automated: upstream lint/format/types; 16 headset-view tests in Chromium with a fake camera; 12 installer tests against a fake GitHub; launch test of the real ARM64 build on an ARM64 runner (starts, own data folder, Vencord loads, up after 30 s). All pass on CI.
- Not yet tested on the Frame: real SteamVR camera layout (side by side?), game audio via venmic, picker inside VR.

## SteamVR overlay phase 1 (built, device-unverified)
- `app/fc-overlay` (C++ helper) + `src/main/frameOverlay*.ts`: Discord in a dashboard overlay "Frame Cord". Opt-in: `FRAME_CORD_OVERLAY=1`, gamescope only, helper must be in the tarball. Tested against the mock libopenvr, lavapipe and real Electron under xvfb; nothing of it has run on a Frame yet.
- Device test: start SteamVR, then `FRAME_CORD_OVERLAY=1 frame-cord` (from Konsole; the app must already be logged in to Discord, there is no keyboard yet). In `~/.local/share/frame-cord/app.log` look for `overlay: helper ready`, `helper: ... Vulkan device: ...` and `dashboard overlay create=0`. Open the SteamVR dashboard: a "Frame Cord" tab with an FC thumbnail. Check: picture sharp and right way up, pointer lands where the laser points (y flip), left click, double click, scroll direction and speed (`FRAME_CORD_OVERLAY_SCROLL`, default 100 px per unit), hidden dashboard -> `dashboard hidden` in the log and renderer CPU drops, SteamVR restart -> helper restarts (log `restarting the helper`), `top` for helper and renderer CPU while visible. Quit the app: SteamVR must not crash (`vrcompositor` still running).

## SteamVR overlay phase 2 (built, device-unverified)
- Keyboard (SteamVR keyboard for the overlay), call bar (Mute, Deafen, Leave call, Restart as a second small overlay under the dashboard tab) and a Restart that also works when Electron hangs. Same opt-in as phase 1. Details: `docs/ARCHITECTURE.md`, phase 2. Tested against the mock libopenvr and Electron under xvfb only.
- Device test: `FRAME_CORD_OVERLAY=1 frame-cord`, open the dashboard tab. (1) Keyboard: tap the message box: `keyboard shown (multi line, max 2000)` in `app.log`, the SteamVR keyboard appears and the dashboard tab stays clickable (not modal). Type: letters appear in Discord, backspace deletes, Enter sends. Tap the search box: single line. Close the keyboard with its own button and tap the box again: it comes back. Click a channel list entry: keyboard hides. Also try the keyboard button in the dashboard's control bar. If characters double or the Enter key is wrong: try `FC_OVERLAY_KBD_FLAGS=1` (minimal) in the environment. (2) Call bar: a strip with four buttons should appear below the tab, clear of the dashboard's control bar (default gap 0.14 m; `FRAME_CORD_OVERLAY_BAR_GAP=<metres>` changes it if it overlaps or floats too far) and follow when you move the dashboard; `call bar: cannot derive the dashboard pose` in the log means the fallback in front of the headset is in use. Join a voice channel: Leave turns red, Mute and Deafen toggle Discord's state and the bar follows; `[FrameCord] overlay call bar: ... not found` in the log means a Discord module was not found. (3) Restart: press Restart, the app should restart within a few seconds (`restart requested` in the log). With the page frozen (devtools: pause in the debugger) pressing Restart should still restart after 5 s (`Electron did not answer the restart request`). SteamVR must stay up through all of this.
