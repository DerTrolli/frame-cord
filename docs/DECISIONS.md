# Decisions

One line each, with the reason. Every agent reads this before working. Later rows win over earlier ones; ideas that were dropped are also listed in [ROADMAP.md](ROADMAP.md#rejected-or-replaced-with-the-reason).

| Date | Decision | Why |
| --- | --- | --- |
| 2026-12-13 | (Replaced the same day, see "our own app" below) Use Vesktop ARM64 unmodified as the Discord client; no fork | Active, GPL-3.0, ARM64 AppImage, Wayland screenshare with sound already works |
| 2026-12-13 | Study Necrosiak/Steamcord's gamescope portal shim; reuse only if its license allows | Closest prior art for Go Live from gamescope |
| 2026-12-13 | Install Babble-style: one-line script, home folder only, no sudo | User's preferred install experience; survives SteamOS updates |
| 2026-12-13 | Floating window: rely on Steam's detach first; separate VR window is a nice-to-have | User request |
| 2026-12-13 | Phase 0 is a read-only probe run from this repo | Decide window and capture routes from real device data |
| 2026-12-13 | Agent work follows the user's token rule book (see [WORKING-RULES](WORKING-RULES.md#models-and-effort)) | User request |
| 2026-12-13 | Shell scripts must pass `shellcheck -S warning` in CI | Cheap gate before review |
| 2026-12-13 | (Replaced: the repo is public) Repo stays private until the v1 beta; Phase 0 probe runs as a downloaded file or with a read-only token | User request |
| 2026-12-13 | Pin a tested Vesktop version; a scheduled CI job checks new Vesktop releases, runs the test gates and opens a PR to bump the pin | Upstream moves fast; updates must not break the app |
| 2026-12-13 | (Replaced: the update installs silently in the background) App checks for a new Frame Cord release on start and offers a one-click update, with rollback to the last good version | User request: auto-update |
| 2026-12-13 | v1 beta ships with full README, CONTRIBUTING, ARCHITECTURE and TESTING docs so forks can build and test easily | User request |
| 2026-12-13 | Pin Vesktop by version + SHA-256 in tools/try-vesktop.sh; tools/bump-vesktop.sh + weekly workflow propose bumps | Stale pin caused an outdated warning; bumps stay reviewable |
| 2026-12-13 | (Replaced: the headset camera is used, not the portal) Under gamescope, start Vesktop with XDG_SESSION_TYPE=wayland and --ozone-platform=x11 so Chromium uses the ScreenCast portal (PipeWire) instead of X11 capture | X11 capture can't see VR games and crashed on full screen; approach from Steamcord (BSD-3) |
| 2026-12-13 | (Replaced: the app reads the SteamVR V4L2 camera) Camera via PipeWire (WebRtcPipeWireCamera) instead of raw V4L2 | Raw V4L2 SteamVR camera showed swapped colours |
| 2026-12-14 | SteamVR overlay phase 0: standalone C++ `vr-probe` (app/vr-probe) shipped in the app tarball next to frame-cord with OpenVR v2.15.6 `libopenvr_api.so` (pinned, sha256-checked, BSD-3); tested against a mock lib | Measure real overlay input, keyboard and SetOverlayRaw cost on the Frame before choosing how to build the VR window |
| 2026-12-14 | Overlays never use `SetOverlayRaw`; vr-probe submits Vulkan textures (`SetOverlayTexture`, images created once), OpenVR v2.18.4, shutdown: hide, wait, clear, destroy, wait, VR_Shutdown | On the Frame (SteamVR 2.19.5) repeated SetOverlayRaw failed with error 23 after ~9 s and vrcompositor died with SIGBUS after the client left (same crash seen with another overlay) |
| 2026-12-14 | SteamVR overlay phase 1: separate C++ helper `fc-overlay` (app/fc-overlay) owns OpenVR (VRApplication_Overlay) and one dashboard overlay "Frame Cord" (1280x800, 1.4 m, thumbnail); Electron renders Discord offscreen and hands frames over in shared memory (/dev/shm/frame-cord-overlay-<uid>, two slots, dirty rectangle) with JSON lines on a Unix socket; opt-in with FRAME_CORD_OVERLAY=1, only in gamescope and only if the helper is installed | OpenVR must not run inside Electron (a SteamVR restart or an OpenVR crash must not take Discord down; the helper is restarted with backoff). Shared memory + socket keeps the 4 MB frames out of the pipe; the helper uploads only the dirty rectangle into a VkImage created once (0.09 ms per SetOverlayTexture on the Frame) |
| 2026-12-14 | Overlay: the main window becomes offscreen (`webPreferences.offscreen`, 30 fps, forced device scale factor 1) and paints only while the dashboard tab is shown (`stopPainting` otherwise); no splash window, no flat window in VR mode | Lite on battery: nothing is rendered or copied while the overlay is hidden. The opt-in flag keeps the flat window for everyone else until the overlay has been tried on the Frame. Keyboard input is not part of phase 1 |

## 2026-12-13: Build our own app from Vesktop source (patch queue)
- User asked for our own build instead of wrapping the Vesktop release. Frame Cord = Vesktop at the tag in app/UPSTREAM + app/patches/*.patch, built by app/build.sh and released by CI (app-v<app/VERSION>) only after all tests pass.
- Patch queue over a full fork: upstream bumps are a one-line pin change and CI shows at once whether our patches still apply.
- Go Live uses the SteamVR headset camera (whole view; the single-eye crops were removed in frame.3 because they zoomed in too far) as picker sources inside the app; game audio uses Vesktop's own venmic app-audio picker. The DevTools bridge (tools/golive.py) is kept only as a fallback for plain Vesktop.
- Own data folder (~/.config/frame-cord) and no Vesktop updater; tools/install.sh's launcher checks our releases on start and keeps the previous version for --rollback.
| 2026-12-14 | SteamVR overlay phase 2: keyboard via `ShowKeyboardForOverlay` (not modal), call bar as a second overlay drawn by the helper, Restart through the launcher, with the helper as a fallback when Electron does not answer within 5 s | The panel must stay usable while typing. The pinned OpenVR 2.18.4 has no `SetOverlayTransformOverlayRelative`, so the bar's pose is derived from `GetTransformForOverlayCoordinates` samples. `app.relaunch()` + `exit(0)` would not be restarted by the launcher (status 0 = user quit); running the launcher replaces the instance and needs no launcher change. A hung main process must not make Restart useless, hence the helper-side timeout |

## Later decisions

| Date | Decision | Why |
| --- | --- | --- |
| 2026-12-14 | Hardware Go Live: system ffmpeg `h264_v4l2m2m`, its frames swapped into Discord's encoded-transform worker by SSRC; software fallback on any failure | Chromium has no V4L2 encoder on Linux |
| 2026-12-14 | `steamvr-v4l2cam` is stopped while unused and restored on demand and on quit; never touched if another app uses it | Saves about 14 % of a core; the owner approved |
| 2026-12-14 | Never head-locked; hands-free mute is a fist at the face (both fists: full mute), with an optional controller menu later | Owner's wish |
| 2026-12-14 | Releases come from `app/VERSION` on `main`, not from tags | Cloud sessions cannot push tags |
| 2026-12-20 | Vulkan scaler stays the default, CPU scaler the fallback | A/B on the device: three times less CPU, no noticed stutter |
| 2026-12-23 | Go Live on the Frame: 720p30 by default, encoder input padded to 128x32 steps (patch 0036), colours converted and marked as BT.709 (patch 0037) | 480p saves next to nothing and is probably garbled; RGB without a named matrix gives wrong colours ([PERFORMANCE](PERFORMANCE.md)) |
| 2026-12-24 | A stored 480p30 moves to 720p once (patch 0038) | The picker stores the default, so the new one would reach only new users |
| 2026-12-14 | License: GPL-3.0-or-later | Matches Vesktop |
| 2026-12-14 | Stream placeholder is 128x72; ffmpeg dies with the app (`setpriv --pdeathsig`, own process group) | Chromium otherwise encodes and draws a blank 720p frame; no orphaned encoders after a crash |
| 2026-12-14 | Power profiles Auto/Full/Lite: Lite after 30 s of `Discharging` in `/sys/class/power_supply`, `FRAME_CORD_PROFILE` overrides | Electron's battery API does not work on Linux; calls and streams cost the power, idle only about 0.4 W (see `LITE-PLAN.md`) |
| 2026-12-18 | Own first-launch screen (patch 0032): Discord branch always stable, no tray, no autostart toggle (the installer owns autostart), no Vencord settings import, Rich Presence off by default | Vesktop's options do not fit the Frame and confuse first-time users; Rich Presence costs battery |
| 2026-12-18 | Installer output uses the shared Trolli Tools terminal helper (frame-hand-tests `trolli-tools/lib/style.sh`, STYLE.md section 14), copied verbatim between the `# >>> trolli-tools style v1` markers: "Done:" in green, "Note:" and "Problem:" in accent, never red; colour only on a terminal, never with `NO_COLOR` or `FRAME_CORD_NO_COLOR=1` | One look across all Trolli Tools installers; red means recording only. Change the helper there first, then copy |
| 2026-12-18 | `install.sh --check` is the bug-report tool: read-only, offline, redacts home path, user and host names, IP/MAC addresses, tokens and Discord ids | The repo is public; friends must be able to paste it without leaking personal data |
| 2026-12-18 | `install.sh --version` prints `installed=` and `available=` lines; `--yes` never prompts | Interface for the Trolli Tools menu adapter |
| 2026-12-18 | Frame Cord stays GPL-3.0-or-later; credits and `THIRD-PARTY-NOTICES.md` ship in the tarball | Vesktop and Vencord are GPL, so relicensing as MIT is not allowed; Electron and Chromium licences must travel with the binary |
| 2026-12-23 | Frame Cord moves to its own local Claude Code chat; hand tracking stays in the old project; only one of them uses the headset at a time | One repo, mostly device work; the owner agreed |
| 2026-12-23 | Own window: open at start; left D-pad double press hides and shows; a pinned window instead locks in place on the double press (no buttons, no moving); the next double press unlocks; a Block input button also stops clicks, only once locked; corner resizing, grab plus stick to move; the X only closes Frame Cord (gone only while locked), after "Are you sure you want to close Frame Cord?"; Mute and Full mute on the raised left wrist only in a call, working in every window state; no extra Mute, Leave, Hide or size buttons on the window; reopened from SteamVR's app list; nothing fixed to the head | Owner's choice, modelled on XSOverlay and Steam's windows ([OVERLAY-WINDOW](OVERLAY-WINDOW.md)) |
| 2026-12-23 | Every program of ours that talks to SteamVR connects as Background first and gives up when no server runs; it never starts one | Another project reports that a server started that way leaves the headset stuck on passthrough |
| 2026-12-23 | Window: the web socket is the first way to read the grab button, the SteamVR action the second | SteamVR's actions go quiet for overlay apps while the laser is on, and every grab happens then |
| 2026-12-24 | Everything open goes out as one update, 1.7.3-frame.25: PR 4, 8, 9 and 10, Vesktop 1.7.3, no 480p limit on battery, stored 480p moves to 720p once. The headset test comes after the release | The owner: "just merge everything into one big update, and I will then test everything on the update". The merges were left to Claude |
