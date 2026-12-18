# Status

Last reviewed: 2026-12-18 on branch `claude/project-thread-axt9ch` (app 1.7.2-frame.25, not yet merged; `main` is at frame.23). Each release is in [CHANGELOG.md](../CHANGELOG.md).

## Where we are
| Area | State |
| --- | --- |
| App build (Vesktop v1.7.2 + 31 patches; v1.7.2 is still the newest Vesktop tag on Dec 18) | Builds and passes every CI check; CI publishes from `app/VERSION`. Latest release: `app-v1.7.2-frame.23` (Dec 14). |
| Voice call, mic, speakers, camera | Verified on the Frame (Dec 13). |
| Go Live of the headset view | Verified on the Frame. Hardware encode (frame.6): full Beat Saber song at 720p30, about 0.7 core instead of 1.1; call plus stream 20.0 W against 17.2 W with the app closed. |
| Game-only audio | Not verified: the venmic picker did not list a game-only source (suspect: the game's spatializer filter chain). Open. |
| Power profiles (Auto/Full/Lite) | Built (frame.13/14); frame.24 (draft PR) adds the 480p30 cap for new streams in Lite. Battery detection reads sysfs; the supply names on the Frame were confirmed by the smoke run (`battery=Charging`). Unplugged behaviour not yet checked. |
| SteamVR overlay, phases 1 and 2 (opt-in) | Built and run on the Frame without crashing the compositor (Dec 14). Interactive checks (pointer, keyboard, call bar, Restart) are still open. See the two device-test lists at the end of this file. |
| Hands-free mute (fist to face) | `fc-input-probe` ships (frame.22) to decide the design. Not built. |
| Ready for friends (frame.25) | Built and tested offline: own welcome screen (patch 0031), installer banner, preflight, next steps, `--check` report with redaction, `--version`/`--yes` for the Trolli Tools menu, README for first-time users, third-party notices in the tarball, bug report template. Not yet seen on the Frame: see "Morning device checks" below. |
| Upstream watch | Weekly `vesktop-bump` workflow; last run Dec 15 found nothing to bump. |

## Known problems and open questions
- Chromium's own video encode is software on Linux (no V4L2 encode), hence the ffmpeg path in `docs/ARCHITECTURE.md`.
- The renderer still uses about 53 % of a core while streaming (cause not yet profiled).
- `vrcompositor` coredumps on every SteamVR restart since Dec 13. It is probably a Valve bug exposed by other SteamVR devices, not Frame Cord (project data: `vrcompositor-restart-crashes.txt`).
- Never use `SetOverlayRaw` on the Frame (SIGBUS in the compositor); see DECISIONS.
- `tools/get.sh` (the Phase 0 probe bootstrap, not the installer) downloads `main` without a checksum. Low priority. `tools/install.sh` already checks each release tarball against its `.sha256` asset (integrity only: the asset comes from the same release).
- Lite plan (`docs/LITE-PLAN.md`): P1 and lever 3 are built; levers 1, 2, 4, 8 to 11 are not.

## Required for the v1 beta (user requirements)
- Full docs: README (screenshots still missing), CONTRIBUTING, ARCHITECTURE, TESTING, CHANGELOG (added Dec 17).
- Update check on app start with rollback (done), upstream watch (done).

## Morning device checks (frame.25, after merge and release)
Over SSH first (headless, time-boxed), then one in-headset step at a time:
1. SSH: `~/.local/share/frame-cord/install.sh --version` prints `installed=1.7.2-frame.24` or older and `available=1.7.2-frame.25`. Then `--check` exit 0, report has no user or host name, no IP, no path with the home folder.
2. SSH: update with `~/.local/share/frame-cord/install.sh --yes` (no prompts, no banner); `--version` shows frame.25.
3. SSH, only while Frame Cord is closed (the launcher closes a running instance), with a throwaway profile: `FRAME_CORD_UPDATE=0 XDG_CONFIG_HOME=$(mktemp -d) timeout -s TERM 60 ~/.local/bin/frame-cord` starts and logs the welcome screen without touching the real login (`app.log`).
4. In the headset (Trolli): with a fresh profile, the welcome screen is readable at arm's length, the toggle and both buttons work with the laser, Start opens Discord with the QR code.
5. In Konsole on the Frame: the installer's colours look right (orange prefix, green ticks, no red).

## Next
1. Interactive overlay checks on the Frame, then drop the opt-in flag if they pass.
2. Profile the renderer CPU while streaming; fix the game-only audio source.
3. Hands-free mute and the controller menu once the probe results are read.
4. Screenshots for the README.

---

# History (oldest first, kept for reference)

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

## 2026-12-13: Frame Cord app 1.7.2-frame.2
- Automated: upstream lint/format/types; 16 headset-view tests in Chromium with a fake camera; 12 installer tests against a fake GitHub; launch test of the real ARM64 build on an ARM64 runner (starts, own data folder, Vencord loads, up after 30 s). All pass on CI.
- Not yet tested on the Frame: real SteamVR camera layout (side by side?), game audio via venmic, picker inside VR.

## SteamVR overlay phase 1 (built, device-unverified)
- `app/fc-overlay` (C++ helper) + `src/main/frameOverlay*.ts`: Discord in a dashboard overlay "Frame Cord". Opt-in: `FRAME_CORD_OVERLAY=1`, gamescope only, helper must be in the tarball. Tested against the mock libopenvr, lavapipe and real Electron under xvfb; nothing of it has run on a Frame yet.
- Device test: start SteamVR, then `FRAME_CORD_OVERLAY=1 frame-cord` (from Konsole; the app must already be logged in to Discord, there is no keyboard yet). In `~/.local/share/frame-cord/app.log` look for `overlay: helper ready`, `helper: ... Vulkan device: ...` and `dashboard overlay create=0`. Open the SteamVR dashboard: a "Frame Cord" tab with an FC thumbnail. Check: picture sharp and right way up, pointer lands where the laser points (y flip), left click, double click, scroll direction and speed (`FRAME_CORD_OVERLAY_SCROLL`, default 100 px per unit), hidden dashboard -> `dashboard hidden` in the log and renderer CPU drops, SteamVR restart -> helper restarts (log `restarting the helper`), `top` for helper and renderer CPU while visible. Quit the app: SteamVR must not crash (`vrcompositor` still running).

## SteamVR overlay phase 2 (built, device-unverified)
- Keyboard (SteamVR keyboard for the overlay), call bar (Mute, Deafen, Leave call, Restart as a second small overlay under the dashboard tab) and a Restart that also works when Electron hangs. Same opt-in as phase 1. Details: `docs/ARCHITECTURE.md`, phase 2. Tested against the mock libopenvr and Electron under xvfb only.
- Device test: `FRAME_CORD_OVERLAY=1 frame-cord`, open the dashboard tab. (1) Keyboard: tap the message box: `keyboard shown (multi line, max 2000)` in `app.log`, the SteamVR keyboard appears and the dashboard tab stays clickable (not modal). Type: letters appear in Discord, backspace deletes, Enter sends. Tap the search box: single line. Close the keyboard with its own button and tap the box again: it comes back. Click a channel list entry: keyboard hides. Also try the keyboard button in the dashboard's control bar. If characters double or the Enter key is wrong: try `FC_OVERLAY_KBD_FLAGS=1` (minimal) in the environment. (2) Call bar: a strip with four buttons should appear below the tab, clear of the dashboard's control bar (default gap 0.14 m; `FRAME_CORD_OVERLAY_BAR_GAP=<metres>` changes it if it overlaps or floats too far) and follow when you move the dashboard; `call bar: cannot derive the dashboard pose` in the log means the fallback in front of the headset is in use. Join a voice channel: Leave turns red, Mute and Deafen toggle Discord's state and the bar follows; `[FrameCord] overlay call bar: ... not found` in the log means a Discord module was not found. (3) Restart: press Restart, the app should restart within a few seconds (`restart requested` in the log). With the page frozen (devtools: pause in the debugger) pressing Restart should still restart after 5 s (`Electron did not answer the restart request`). SteamVR must stay up through all of this.
