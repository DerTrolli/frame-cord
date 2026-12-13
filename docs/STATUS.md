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
- Babble is registered as an external SteamVR driver in ~/.config/openvr/openvrpaths.vrpath. XSOverlay is installed.
- Vesktop 1.6.7 ARM64 bundles venmic-arm64.node, so screenshare audio should work without compiling.

## Next
- User runs `tools/try-vesktop.sh` (Phase 0b): login, voice call, Go Live during a game, then sends `~/frame-cord-vesktop-report.txt`.
- Then choose the window route and the game capture route; write the Phase 1 spec.

## Required for the v1 beta (user requirements)
- Full docs: README with screenshots, CONTRIBUTING (setup, build, test on a Frame), ARCHITECTURE, TESTING checklist, CHANGELOG.
- Update check on app start, update with rollback.
- Upstream watch: pinned Vesktop version, scheduled CI bump PRs gated by tests.

## Known leftovers
- `get.sh` downloads `main` without a checksum. Phase 1 moves to tagged releases with SHA-256 checks, like Babble.
