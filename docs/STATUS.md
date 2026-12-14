# Status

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
