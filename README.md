# Frame Cord

Discord as a standalone app on the Valve Steam Frame: autostarts with the headset, voice calls with the headset mic and speakers, and Go Live streaming of the game you are playing, with no PC needed.

Frame Cord is built from the open-source [Vesktop](https://github.com/Vencord/Vesktop) Discord client (pinned in `app/UPSTREAM`) plus a small patch queue in `app/patches/`. Go Live can stream the headset view (both eyes, left eye or right eye) with the game's audio.

> Status: **beta testing on the Frame.**

## Install on the Steam Frame

Open Konsole in VR (or over remote desktop) and paste one line.

While the repository is private, put a GitHub token with read access in place of `TOKEN`:

```bash
T=TOKEN; curl -fsSL -H "Authorization: Bearer $T" -H "Accept: application/vnd.github.raw" https://api.github.com/repos/DerTrolli/frame-cord/contents/tools/install.sh | FRAME_CORD_TOKEN=$T bash
```

Once the repository is public:

```bash
curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/install.sh | bash
```

This installs the latest release, adds Frame Cord to the menu and to autostart (in place of Vesktop's autostart), and sets up the launcher. The launcher checks for a new release every time it starts and installs it for the next start.

- Go back one version: `~/.local/share/frame-cord/install.sh --rollback`
- Remove everything and restore Vesktop's autostart: `~/.local/share/frame-cord/install.sh --remove`

## Building and testing

- `app/build.sh` builds the ARM64 app; `app/build.sh --check` only applies the patches and runs the checks and tests.
- `tests/install.test.sh` tests the installer against a fake GitHub.
- CI publishes a release (`app-v<app/VERSION>`) from `main` only when every check passes, including a launch test of the real ARM64 build.

## Docs

- [Decisions](docs/DECISIONS.md)
- [Status](docs/STATUS.md)
