# Status

Checked Dec 24, 2026 against the code and the pull requests. The older dated log is in [HISTORY.md](HISTORY.md). The owner started testing frame.25 on the headset the same day.

## In one paragraph

Frame Cord works as a Discord app on the Frame: voice, chat, camera and hardware-encoded Go Live have been used on the device. **The newest version is frame.25: everything that was open, in one update. The owner tests it on the headset now ([test round](DEVICE.md#test-round-for-frame25), [results so far](#frame25-on-the-headset)).** The next one is 0.26.0, with our own [version numbers](../CONTRIBUTING.md#releasing): floating window, update button, Frame Cord's own look. The opt-in SteamVR window exists but has never been used by hand in the headset. Both plans, speed and window, were checked on Dec 23 and can be built. The [work plan](ROADMAP.md#work-plan-dec-23-2026) has the order of what follows.

## Releases and what is installed

| Item | State |
| --- | --- |
| Newest version | [`app-v1.7.3-frame.25`](https://github.com/DerTrolli/frame-cord/releases/tag/app-v1.7.3-frame.25) (Dec 24), what is in it: [CHANGELOG](../CHANGELOG.md). CI publishes it from `main` after the build and the launch test. Before it: frame.24 (Dec 20). |
| Vesktop | v1.7.3 with Electron 45.8.2 (`app/UPSTREAM`), 37 patches in frame.25, 38 on `main`. 1.7.3 brings stricter rules for who may call into the app and which permissions a page gets, so camera, microphone and Go Live need a look on the headset. |
| On the owner's headset | **1.7.3-frame.25** (Dec 24, the owner's terminal). It had installed itself in the background. |

## Pull requests

Everything went into frame.25 through [PR 10](https://github.com/DerTrolli/frame-cord/pull/10), one merge that contains [PR 4](https://github.com/DerTrolli/frame-cord/pull/4) (installer, launcher, welcome screen), [PR 8](https://github.com/DerTrolli/frame-cord/pull/8) (window rules) and [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) (Go Live quality and colours). The work of PR 1, 2 and 3 came in with PR 4. [PR 6](https://github.com/DerTrolli/frame-cord/pull/6) is an old status table, replaced by this file. It can be closed.

**On `main`, but not used by the app:** the rules and button rows of the floating window (`window.hpp`, `strips.hpp`, `labels.hpp`) with their test. They are not wired into the helper. The wiring waits for the first [headset probe](OVERLAY-WINDOW.md#what-the-first-headset-test-must-answer).

| What was tested on Dec 23 and 24, on x64 with stand-ins for the headset | Result |
| --- | --- |
| All of frame.25 on Vesktop 1.7.3 with Electron 45.8.2 | All pass: headset view 31, unit 98, welcome screen 8, end to end 12, overlay core 14, renderer 8, window 851 checks, helper 25, overlay end to end 22, probes all |
| Installer and launcher, with stand-ins for the app, the overlay helper and GitHub | 52 of 52 |
| The same patches on Vesktop 1.7.2 | All pass |

CI runs upstream's own lint and type checks and builds and launches the real ARM64 app, since Dec 24 on pull requests too.

### frame.25 on the headset

What the owner reported on Dec 24:

| Step | Result |
| --- | --- |
| Update from the installed version | Works. `install.sh` said "Already up to date (1.7.3-frame.25)": the background update had been faster |
| Start | Works, "without any issues" |
| Voice call | Joined one |
| Go Live | A stream started at 720p30, but **encoded in software**: started from Steam, ffmpeg did not start (known bug 4). So padding and colours of the hardware path are still unseen. **Open:** the same test with the fixed launcher |
| Camera, 480p, 60 fps, closing, `--check` | Not reported yet |

The owner's wishes from it: 30 fps for everybody (a stored 60 stays today), resolution before frame rate, no Vesktop logo on the launch screen, and the floating window.

## Features

| Area | In the headset | Notes |
| --- | --- | --- |
| Voice call, mic, speakers | Tested (Dec 13, frame.25 on Dec 24) | |
| Discord camera (headset view) | Tested (Dec 13) | Colours correct. |
| Go Live, hardware encode, 720p30 | Tested (Dec 14, frame.6) | A full Beat Saber song. **frame.25 changes this path** (padding, colours), not seen on the headset yet. |
| Go Live at 480p and 60 fps | **No recorded test with the hardware encoder** | See known bugs. |
| Game audio in Go Live | Partly | The app's audio source can be picked; a game-only source was not listed in one test. |
| Update check, install on next start | Tested over SSH (Dec 14), seen on Dec 24 | |
| Restart after a crash, camera feed restore, Lite on start | Tested over SSH (Dec 14) | |
| Camera feed off when unused | Tested over SSH | |
| Autostart with the headset | **Not verified** | The installer writes a `~/.config/autostart` entry. |
| Lite profile on battery | Unplugged behaviour not verified | Battery detection reads sysfs. |
| Rollback (`install.sh --rollback`) | Not verified on the device | Covered by installer tests. |
| Welcome screen, installer with `--check`, `--version`, `--yes` | **Not seen on the headset** | Built and tested offline. [What to check](TESTING.md#what-only-the-device-can-check). |
| SteamVR window (`FRAME_CORD_OVERLAY=1`) | **Never used by hand** | Start tests over SSH on frame.18 to frame.20 left the compositor running (0.29 ms per frame on frame.18). Pointer, scroll, keyboard, call bar and Restart are untested. |
| Fist-to-face mute, controller menu | Not built | `fc-input-probe` ships to decide the design. |
| Quit fix of frame.24 | Not tried on the device | |

Automated tests (CI on ARM64): headset view, unit, end to end in Electron, probe and overlay against a mock OpenVR, installer, shell checks, and a launch test of the real build. See [TESTING](TESTING.md).

## Known bugs and risks

Found by reading code or from device runs; "not verified" means nobody has reproduced it.

1. **480p streams were probably garbled up to frame.24.** 854x480 does not fit the encoder's steps of 128. Read from the code and simulated, never seen on the headset ([details](PERFORMANCE.md#480p-is-probably-garbled-from-the-code-not-seen)). frame.25 pads the picture (patch 0036) and makes 720p the default. **To confirm on the headset.**
2. **Wrong colours in hardware Go Live from frame.6 to frame.24.** Pure red arrived as 201,0,0, green and blue shifted, greys were right. Reproduced with the same filter on a PC ([details](PERFORMANCE.md#wrong-colours)). Fixed in frame.25 (patch 0037). **To confirm on the headset.**
3. **SteamVR tab only, fixed in frame.25, not tried on a headset:** the helper could start SteamVR (another project reports that this can leave the headset stuck on passthrough), it gave up silently when it could not start, a crashed app was not started again, Restart lowered the app's priority each time, and a letter typed quickly could overtake Enter or Backspace.
4. **Started from Steam, Go Live never got the hardware encoder.** Steam passes its own `LD_LIBRARY_PATH` (`~/.local/share/Steam/steamrtarm64`) to the launcher and everything after it. The system's ffmpeg then loads Steam's smaller `libavformat.so.62` and dies with `undefined symbol: avpriv_mpegts_parse_close`. Found on Dec 24 on SteamOS 0.5.12 and reproduced by hand there; with a clean environment ffmpeg works, so SteamOS is fine. Fixed twice: launcher v7 drops `LD_LIBRARY_PATH` and `LD_PRELOAD` (reaches installed headsets by itself), and the app starts ffmpeg without them (patch 0039, from 0.26.0 on). **To confirm on the headset**, started from Steam.
   **It also stayed hidden:** Go Live falls back to software encoding and says so only in `app.log` ([what to look for](DEVICE.md#test-round-for-frame25)). If ffmpeg stops giving pictures in the middle of a stream without ending, viewers keep a frozen picture until Go Live is restarted. Both seen with a fake ffmpeg on Dec 24, the same in frame.24.
5. A failed Vulkan scaler is retried on every Go Live (6 s delay each time). The installer's self-update comes from `main` without a checksum.
6. **The renderer's current cost is unknown.** The often quoted 53 % of a core was measured on frame.6; frame.7 then shrank what it processes, and nobody has measured since.
7. **Release integrity:** the `.sha256` comes from the same release as the tarball, so it catches damage, not tampering.
8. A start on Dec 20 failed five times with "Missing X server or $DISPLAY" and could not be reproduced; frame.24 logs the start environment so a repeat can be diagnosed.
9. The bump pull requests that CI opens get no checks of their own (GitHub does not start workflows for them); run `app/build.sh --check` on the branch.
10. Do not start the SteamVR tab of frame.24 or older unless SteamVR runs (see 3).
11. Frame Cord is a modified Discord client. That is against Discord's Terms of Service; no bans for Vesktop were found on Dec 13.
12. **Changing the quality of a running hardware stream does nothing**, and going from 60 to 30 fps probably makes it stutter until it is restarted (from the code).
13. Running `install.sh` by hand (after a rollback, or with `--yes`) turns start-at-login back on for somebody who had switched it off. The background update keeps the choice. Seen with stand-ins, in older versions too.
14. A helper that has given up leaves no visible window, and a button held while the tab closes stays pressed in the page (from the code, overlay only).
