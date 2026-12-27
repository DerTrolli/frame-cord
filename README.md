# Frame Cord

**Discord for your Steam Frame.** Voice chat with the headset mic and speakers, and Go Live with the game you are playing, right on the Frame. No PC, no desktop juggling.

Part of **Trolli Tools**, a set of small add-ons for the Steam Frame ([hub](https://github.com/DerTrolli/frame-hand-tests)).

> [!WARNING]
> **Early beta.** Frame Cord has been tested on one Steam Frame so far. It is a third-party Discord client: using client mods breaks Discord's Terms of Service. Vencord's own README says no bans for client mods are known, but if losing your account would be a disaster, do not use any client mod (see [Discord and your account](#discord-and-your-account)).

## Install (one line)

On the Frame, open the desktop, start **Konsole** (the terminal) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/DerTrolli/frame-cord/main/tools/install.sh | bash
```

Everything goes into your home folder and needs no `sudo`, so a SteamOS update should not remove it.

**What it changes**
- Adds Frame Cord to the app menu and starts it when the Frame starts (use `--no-autostart` to skip that). Running the installer again keeps what you chose; `--autostart` turns it on again.
- If you had Vesktop starting at login, Frame Cord takes its place. `--remove` puts it back.
- Checks for a new Frame Cord version each time it starts and installs it for the next start.

## Updates

New versions install by themselves and are used from the next start. From 0.26.0 on, Frame Cord also shows it:

- When a newer version is available or ready, a notice at the top of Discord offers **Update** or **Restart now**. Close it and it stays away until the next start.
- The card **Frame Cord updates** at the top of **Frame Cord Settings** (in Discord's settings) always shows your version, with **Check for updates**.
- **Update** downloads, installs and restarts Frame Cord. During a call or Go Live it asks first: **Update now** or **After the call**.
- After `--rollback` the version you left is not announced again; the settings card still offers it.

## First start

1. Open **Frame Cord** from the app menu.
2. A short welcome screen appears. Press **Start**.
3. Log in with the **QR code**: open the Discord app on your phone and scan it. Typing a password in VR is no fun.
4. Join a voice channel. Your headset mic and speakers just work.

## Go Live with your game

In a voice channel, press **Go Live** (screen share) and pick **Headset view**. That is what you see in the headset. Frame Cord encodes it with the Frame's hardware video encoder, which costs far less CPU than encoding in software. It starts at **720p and 30 fps**, the setting we tested on a headset.

With Nitro, the picker also offers **1080p (test)** at 30 fps. It has not been tried on a headset yet. If it gives no picture, Frame Cord streams at 720p and says so. If a stream has to run without the hardware encoder, Frame Cord says that too, because games may stutter.

## The SteamVR window (beta)

Discord in its own window in the room, also while a game runs. It is off until you switch it on: in Discord's settings, Frame Cord's section **SteamVR window (beta)**, then **Restart now**.

- Press down on the left D-pad twice to hide or show it. Hold grab to move it; with tracked hands, pinch the frame around it and hold. Pull a corner to resize it.
- Text fields ask for Steam's keyboard, or the one you installed instead. Frame Cord's own (English or German) is used when none comes, or when you choose it. On the headset an installed one did not open yet (Dec 27, cause not known). Mute and Full mute appear on your wrist during a call.
- Before you use it in the headset, run the start test in Konsole or over SSH, with SteamVR running: `~/.local/share/frame-cord/install.sh --window-check`

The details and the test steps are in [docs/OVERLAY-WINDOW.md](docs/OVERLAY-WINDOW.md).

## What works today

| Feature | State |
| --- | --- |
| Voice chat, mic, speakers, camera | Tested on a Frame |
| Go Live of the headset view, hardware encoded | Tested on a Frame at 720p30 with a full Beat Saber song. On 0.27.0 the picture was only black, white and red, probably in the versions before it too; 0.27.1 corrects that, which nobody has seen on a Frame yet. 1080p ran smoothly once, 60 fps is not tested |
| Battery saver (Lite on battery: no animations) | Built; not checked unplugged yet |
| Updates in the background | Tested on a Frame |
| Update notice and button in the app (from 0.26.0) | Used on a Frame (Dec 24, 0.26.0 to 0.27.0) |
| Going back a version (`--rollback`) | Covered by automated tests, not tried on a Frame |
| Welcome screen, `install.sh --check` | Covered by automated tests, not tried on a Frame |
| Frame Cord's own launch screen and settings page | Covered by automated tests, not seen on a Frame yet |
| Sharing only the game's sound | Not reliable yet: the game may be missing from the audio picker |
| SteamVR window with wrist buttons (beta) | Off by default. Used on a headset, with faults that 0.27.1 is meant to fix |

## Troubleshooting

- **Something is wrong?** Run this in Konsole and paste the result into a [bug report](https://github.com/DerTrolli/frame-cord/issues/new/choose):
  ```bash
  ~/.local/share/frame-cord/install.sh --check
  ```
  It changes nothing and removes common personal data (your user name, home folder, addresses, e-mail, tokens, invite links). It cannot recognise every name, so read it before you post it: the repository is public.
- **It got worse after an update:** `~/.local/share/frame-cord/install.sh --rollback` goes back one version.
- **Remove it completely:** `~/.local/share/frame-cord/install.sh --remove`. Your Discord login stays in `~/.config/frame-cord` until you delete that folder.
- **The update button reports a problem:** press **Try again**, or update from Konsole with `~/.local/share/frame-cord/install.sh --yes`.
- **Logs:** `~/.local/share/frame-cord/app.log` (the app) and `launcher.log` (installs and updates).
- If Frame Cord crashes, for example when SteamVR restarts, it starts again by itself (up to 5 times in a row).

## Discord and your account

Frame Cord is [Vesktop](https://github.com/Vencord/Vesktop) with a small set of Frame patches, and Vesktop loads [Vencord](https://github.com/Vendicated/Vencord). Vencord's README says that client mods are against Discord's Terms of Service, that Discord has been fairly indifferent to them, and that no bans for using one are known; it also says not to use any client mod if your account is very important to you. The same applies to Frame Cord. Frame Cord turns on no Vencord plugins of its own.

## How it is built

Frame Cord is not a loose fork: it is Vesktop at a pinned, checksummed version plus a patch queue (`app/patches/`). Every release is built by CI and published only after these pass: Vesktop's own lint and type checks, our browser, unit and end-to-end tests (including hardware Go Live in Electron), installer tests against a fake GitHub, and a launch test of the real ARM64 build. There is no Steam Frame in CI. What was tried on a real one, and what was not, is listed in [Status](docs/STATUS.md). A weekly job checks for new Vesktop versions and opens a pull request only if all of that still passes.

Frame Cord is developed with help from AI coding assistants (Claude, by Anthropic). Each change is reviewed and tested as above.

## Building and testing (for contributors)

- `app/build.sh` builds the ARM64 app; `app/build.sh --check` only applies the patches and runs the checks and tests.
- `tests/install.test.sh` tests the installer against a fake GitHub.
- CI publishes a release (`app-v<app/VERSION>`) from `main` only when every check passes, including a launch test of the real ARM64 build.

## Docs

Working on Frame Cord, as a person or an agent? Start with [CLAUDE.md](CLAUDE.md).

- [Status](docs/STATUS.md): what works, what is untested, known bugs
- [Roadmap](docs/ROADMAP.md)
- [Performance research](docs/PERFORMANCE.md) and [own SteamVR window](docs/OVERLAY-WINDOW.md)
- [Detailed logging](docs/DETAILED-LOG.md): what the switch in the settings writes down, and how to read it
- [The headset](docs/DEVICE.md): safety rules, testing, measurements
- [Architecture](docs/ARCHITECTURE.md): patch queue, build and release, launcher, Go Live and the hardware encoder
- [Testing](docs/TESTING.md): every test suite, what CI runs, what only the Frame can check
- [Contributing](CONTRIBUTING.md): how to change a patch, release, and bump Vesktop
- [Decisions](docs/DECISIONS.md)
- [Changelog](CHANGELOG.md)
- [Lite power plan](docs/LITE-PLAN.md)

## Credits and license

- [Vesktop](https://github.com/Vencord/Vesktop) by Vendicated and contributors (GPL-3.0-or-later). Frame Cord is Vesktop with the patches in `app/patches/`.
- [Vencord](https://github.com/Vendicated/Vencord) (GPL-3.0-or-later), which Vesktop loads.
- [venmic](https://github.com/Vencord/venmic) (MPL-2.0), used by Vesktop for per-app audio sharing.
- [Electron](https://github.com/electron/electron) (MIT) and Chromium.
- [OpenVR SDK](https://github.com/ValveSoftware/openvr) by Valve (BSD-3-Clause) for the SteamVR helpers.
- [Steamcord](https://github.com/Necrosiak/Steamcord) (BSD-3-Clause): its gamescope screen share approach informed our early tests. No Steamcord code is included.

Full list with licences: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Frame Cord is licensed under the GNU General Public License v3.0 or later, see [LICENSE](LICENSE). It is not affiliated with Discord, Valve, or the Vencord/Vesktop projects.

## Settings (environment variables, advanced)

Set these in the environment of the launcher (`~/.local/bin/frame-cord`). The installer and launcher read the update, restart, nice and repository settings; the app reads the rest.

| Variable | Default | Effect |
| --- | --- | --- |
| `FRAME_CORD_UPDATE` | on | `0` stops the automatic update checks (launcher and app). **Check for updates** in the settings still works |
| `FRAME_CORD_RESTARTS` | 5 | Restarts after a crash in a row; `0` turns restarting off |
| `FRAME_CORD_RESTART_DELAY` | 3 | Seconds before the first restart; it grows with each try |
| `FRAME_CORD_NICE` | 5 | Launcher runs the app with this `nice` value; `0` disables |
| `FRAME_CORD_REPO` | `DerTrolli/frame-cord` | GitHub repository to install from |
| `FRAME_CORD_API` | `https://api.github.com` | GitHub API address |
| `FRAME_CORD_TOKEN` | none | GitHub token with read access, for a private repository (saved with mode 600) |
| `FRAME_CORD_LEAN` | on in gamescope | `0` turns lean mode off, `1` forces it on |
| `FRAME_CORD_PROFILE` | `auto` | `full` or `lite` forces the power profile; `auto` switches to Lite after 30 s on battery. Lite: no animations |
| `FRAME_CORD_LOG` | on in gamescope | `0` turns the file log (`~/.local/share/frame-cord/app.log`) off, `1` forces it on |
| `FRAME_CORD_OVERLAY` | the setting | `1` or `0` switches the SteamVR window on or off, whatever the setting says (gamescope only, beta, see [docs/OVERLAY-WINDOW.md](docs/OVERLAY-WINDOW.md)) |
| `FRAME_CORD_OVERLAY_WRIST`, `_WINDOW`, `_OFFSCREEN` | setting, on, off | Wrist buttons `left`, `right` or `off`; `_WINDOW=0` starts the window hidden; `_OFFSCREEN=1` paints off screen, without the flat window |
| `FRAME_CORD_OVERLAY_TAB` | off | `1` adds a tab in SteamVR's menu next to the flat window, for a start over SSH |
| `FRAME_CORD_OVERLAY_SCROLL` | 100 | Pixels per scroll unit in the dashboard tab |
| `FRAME_CORD_OVERLAY_BAR_GAP` | 0.14 | Metres between the dashboard tab and the call bar |
| `FRAME_CORD_CAMERA_ONDEMAND` | on | `0` leaves SteamVR's camera feed alone |
| `FRAME_CORD_HWENC` | on | `0` turns hardware Go Live encoding off |
| `FRAME_CORD_FFMPEG` | `ffmpeg` | ffmpeg binary for hardware Go Live |
| `FRAME_CORD_HWENC_CODEC` | `h264_v4l2m2m` | ffmpeg encoder to use |
| `FRAME_CORD_HWENC_SCALER` | the GPU, if its colours are right | `cpu` scales on the CPU instead |
| `FRAME_CORD_HWENC_CHECK_MS` | 3000 | Wait for the GPU's answer to the colour check before the CPU does the scaling |
| `FRAME_CORD_HWENC_WATCHDOG_MS` | 6000 | Wait for the first frame before falling back to CPU scaling |
| `FRAME_CORD_HWENC_INPUT`, `_VF`, `_EXTRA` | none | Replace the ffmpeg input, replace the filter chain, add encoder options (for tests and tuning) |
| `FRAME_CORD_PROFILE` | auto | `full` or `lite` overrides the power profile |
| `FRAME_CORD_OVERLAY_BIN`, `_SCROLL`, `_BAR_GAP` | built in | Overlay helper path, scroll pixels per step (100), call bar gap in metres (0.14) |
| `FRAME_CORD_STOP_AFTER` | none | For tests: quit after this many seconds |
| `FRAME_CORD_LOG` | on | `0` stops the app from setting up `app.log` itself |
| `FRAME_CORD_SETPRIV` | `setpriv` | `setpriv` binary used to make ffmpeg die with the app |

Tests and development also use `FRAME_CORD_OVERLAY_BIN`, `_SHM`, `_SOCKET`, `FRAME_CORD_SYSFS`, `FRAME_CORD_STOP_AFTER`, `FC_OVERLAY_KBD_FLAGS` (set `1` if the SteamVR keyboard doubles characters) and `FC_OVERLAY_DEBUG`; see the patches and tests that read them.

The Phase 0 scripts in `tools/` have a few more (`FRAME_CORD_REF`, `FRAME_CORD_WATCH_MIN`, `FRAME_CORD_REPORT_DIR`, `FC_EYE`, `FC_GOLIVE`); see the comments at the top of each script.
