# Frame Cord

Discord as a standalone app on the Valve Steam Frame: autostarts with the headset, voice calls with the headset mic and speakers, and Go Live streaming of the game you are playing, with no PC needed.

Frame Cord is built from the open-source [Vesktop](https://github.com/Vencord/Vesktop) Discord client (pinned in `app/UPSTREAM`) plus a small patch queue in `app/patches/`. Go Live can stream the headset view (both eyes, left eye or right eye) with the game's audio.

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

- [Decisions](docs/DECISIONS.md)
- [Status](docs/STATUS.md)
