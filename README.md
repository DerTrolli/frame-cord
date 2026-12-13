# Frame Cord

Discord as a standalone app on the Valve Steam Frame: autostarts with the headset, voice calls with the headset mic and speakers, and Go Live streaming of the game you are playing, with no PC needed.

Frame Cord runs the open-source [Vesktop](https://github.com/Vencord/Vesktop) Discord client (ARM64 build) unmodified and adds the Frame-specific parts around it: installer, launcher, audio routing and game capture.

> Status: **Phase 0, device check.** Nothing is installed yet besides the read-only check script.

## Phase 0: run the device check

On the Steam Frame, open Konsole (desktop mode or remote desktop) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/get.sh | bash
```

What it does:

1. Downloads this repository to `~/.local/share/frame-cord`.
2. Runs `tools/probe.sh`, which only reads system information (no sudo, no installs, no settings changed) and writes `~/frame-cord-report.txt`.
3. Keeps watching for 15 minutes in the background. Start a game in VR during that time so the report shows what game capture is available.

While the repository is private, either set a read-only token first (`export FRAME_CORD_TOKEN=...`), or download `tools/probe.sh` and run `bash probe.sh`, then `bash probe.sh --watch 15` while you play.

Then send `~/frame-cord-report.txt` back. Your user name and device name are replaced with `<user>` and `<host>`.

To remove it: `rm -rf ~/.local/share/frame-cord ~/frame-cord-report.txt`

## Docs

- [Decisions](docs/DECISIONS.md)
- [Status](docs/STATUS.md)
