# Frame Cord

Discord as a standalone app on the Valve Steam Frame: autostarts with the headset, voice calls with the headset mic and speakers, and Go Live streaming of the game you are playing, with no PC needed.

Frame Cord is built from the open-source [Vesktop](https://github.com/Vencord/Vesktop) Discord client (pinned in `app/UPSTREAM`) plus a small patch queue in `app/patches/`. Go Live streams the headset view, using the Frame's hardware video encoder, together with the game's audio.

> [!WARNING]
> **Work in progress, early beta.** Frame Cord is being tested on a single Steam Frame right now. Expect rough edges, and keep the regular Vesktop installed as a fallback (`install.sh --remove` restores it).

## Install on the Steam Frame

Open Konsole in VR (or over remote desktop) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/install.sh | bash
```

This installs the latest release, adds Frame Cord to the menu and to autostart (in place of Vesktop's autostart), and sets up the launcher. The launcher checks for a new release every time it starts and installs it for the next start. If Frame Cord crashes (for example when SteamVR restarts), the launcher starts it again after a few seconds, up to 5 times in a row; closing the window still quits it. Set `FRAME_CORD_RESTARTS=0` to turn this off.

To save power, Frame Cord switches off SteamVR's headset-camera feed (`steamvr-v4l2cam`) while nothing uses it and switches it back on for Go Live or the camera, and when Frame Cord quits. It never touches the feed if another app is using it. Set `FRAME_CORD_CAMERA_ONDEMAND=0` to leave the feed alone.

- Go back one version: `~/.local/share/frame-cord/install.sh --rollback`
- Remove everything and restore Vesktop's autostart: `~/.local/share/frame-cord/install.sh --remove`

## Building and testing

- `app/build.sh` builds the ARM64 app; `app/build.sh --check` only applies the patches and runs the checks and tests.
- `tests/install.test.sh` tests the installer against a fake GitHub.
- CI publishes a release (`app-v<app/VERSION>`) from `main` only when every check passes, including a launch test of the real ARM64 build.

## Credits and license

- [Vesktop](https://github.com/Vencord/Vesktop) by Vendicated and contributors (GPL-3.0-or-later). Frame Cord is Vesktop with the patches in `app/patches/`.
- [Vencord](https://github.com/Vendicated/Vencord) (GPL-3.0-or-later), which Vesktop loads.
- [venmic](https://github.com/Vencord/venmic) (MPL-2.0), used by Vesktop for per-app audio sharing.
- [OpenVR SDK](https://github.com/ValveSoftware/openvr) by Valve (BSD-3-Clause): `app/vr-probe` builds against its headers and ships its `libopenvr_api.so` (pinned tag and checksums in `app/vr-probe/OPENVR`; license text is in the app tarball as `LICENSE.openvr.txt`).
- [Steamcord](https://github.com/Necrosiak/Steamcord) (BSD-3-Clause): its gamescope screen share approach informed our early tests. No Steamcord code is included.

Frame Cord is licensed under the GNU General Public License v3.0 or later, see [LICENSE](LICENSE).

Frame Cord is not affiliated with Discord, Valve, or the Vencord/Vesktop projects. Like Vesktop, it is a third-party Discord client; using client mods is against Discord's Terms of Service, so use it at your own risk.

## Docs

- [Architecture](docs/ARCHITECTURE.md): patch queue, build and release, launcher, Go Live and the hardware encoder
- [Testing](docs/TESTING.md): every test suite, what CI runs, what only the Frame can check
- [Contributing](CONTRIBUTING.md): how to change a patch, release, and bump Vesktop
- [Decisions](docs/DECISIONS.md)
- [Status](docs/STATUS.md): current state first
- [Changelog](CHANGELOG.md)
- [Lite power plan](docs/LITE-PLAN.md)

## Settings (environment variables)

Set these in the environment of the launcher (`~/.local/bin/frame-cord`). The first block is read by the installer and launcher, the second by the app.

| Variable | Default | Effect |
| --- | --- | --- |
| `FRAME_CORD_UPDATE` | on | `0` stops the launcher from checking for updates |
| `FRAME_CORD_RESTARTS` | 5 | Restarts after a crash in a row; `0` turns restarting off |
| `FRAME_CORD_RESTART_DELAY` | 3 | Seconds before the first restart; it grows with each try |
| `FRAME_CORD_NICE` | 5 | Launcher runs the app with this `nice` value; `0` disables |
| `FRAME_CORD_REPO` | `DerTrolli/frame-cord` | GitHub repository to install from |
| `FRAME_CORD_API` | `https://api.github.com` | GitHub API address |
| `FRAME_CORD_TOKEN` | none | GitHub token with read access, for a private repository (saved with mode 600) |
| `FRAME_CORD_LEAN` | on in gamescope | `0` turns lean mode off, `1` forces it on |
| `FRAME_CORD_PROFILE` | `auto` | `full` or `lite` forces the power profile; `auto` switches to Lite after 30 s on battery. Lite: no animations, and new Go Live streams capped at 480p30 |
| `FRAME_CORD_LOG` | on in gamescope | `0` turns the file log (`~/.local/share/frame-cord/app.log`) off, `1` forces it on |
| `FRAME_CORD_OVERLAY` | off | `1` shows Discord as a SteamVR dashboard tab with keyboard and call bar (opt-in, gamescope only, see docs/ARCHITECTURE.md) |
| `FRAME_CORD_OVERLAY_SCROLL` | 100 | Pixels per scroll unit in the dashboard tab |
| `FRAME_CORD_OVERLAY_BAR_GAP` | 0.14 | Metres between the dashboard tab and the call bar |
| `FRAME_CORD_CAMERA_ONDEMAND` | on | `0` leaves SteamVR's camera feed alone |
| `FRAME_CORD_HWENC` | on | `0` turns hardware Go Live encoding off |
| `FRAME_CORD_FFMPEG` | `ffmpeg` | ffmpeg binary for hardware Go Live |
| `FRAME_CORD_HWENC_CODEC` | `h264_v4l2m2m` | ffmpeg encoder to use |
| `FRAME_CORD_HWENC_SCALER` | `vulkan` | `cpu` scales on the CPU instead of the GPU |
| `FRAME_CORD_HWENC_WATCHDOG_MS` | 6000 | Wait for the first frame before falling back to CPU scaling |
| `FRAME_CORD_HWENC_INPUT`, `_VF`, `_EXTRA` | none | Replace the ffmpeg input, replace the filter chain, add encoder options (for tests and tuning) |
| `FRAME_CORD_SETPRIV` | `setpriv` | `setpriv` binary used to make ffmpeg die with the app |

Tests and development also use `FRAME_CORD_OVERLAY_BIN`, `_SHM`, `_SOCKET`, `FRAME_CORD_SYSFS`, `FRAME_CORD_STOP_AFTER`, `FC_OVERLAY_KBD_FLAGS` (set `1` if the SteamVR keyboard doubles characters) and `FC_OVERLAY_DEBUG`; see the patches and tests that read them.

The Phase 0 scripts in `tools/` have a few more (`FRAME_CORD_REF`, `FRAME_CORD_WATCH_MIN`, `FRAME_CORD_REPORT_DIR`, `FC_EYE`, `FC_GOLIVE`); see the comments at the top of each script.
