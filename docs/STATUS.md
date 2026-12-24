# Status

Checked Dec 24, 2026 against the code and the pull requests. The older dated log is in [HISTORY.md](HISTORY.md).

## In one paragraph

Frame Cord works as a Discord app on the Frame: voice, chat, camera and hardware-encoded Go Live have been used on the device. **0.26.0** brought the floating SteamVR window with wrist buttons (off until switched on), an update button, Frame Cord's own launch screen and settings page, new Go Live choices. **The owner tried it on Dec 24** ([results](#0260-on-the-headset)): the window opens and can be used, and there were six faults. **The newest version is 0.27.0, not yet tried on a headset** ([test round](DEVICE.md#test-round-for-0270)): fixes for them, for what the log of that day showed, a loading screen for Go Live, and Steam's keyboard, or the installed one, in the floating window ([step 6](OVERLAY-WINDOW.md#step-6-steams-keyboard-in-the-window)). Tested with stand-ins only. **Still open: does a viewer see the hardware stream?** After that comes the [work plan](ROADMAP.md#work-plan-dec-24-2026).

## Releases and what is installed

| Item | State |
| --- | --- |
| Newest version | [`app-v0.27.0`](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.27.0) (Dec 24), what is in it: [CHANGELOG](../CHANGELOG.md). CI publishes it from `main` after the build and the launch test. Before it: [0.26.0](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.26.0) and [frame.25](https://github.com/DerTrolli/frame-cord/releases/tag/app-v1.7.3-frame.25) (Dec 24). |
| Vesktop | v1.7.3 with Electron 45.8.2 (`app/UPSTREAM`), 47 patches (42 in 0.26.0). 1.7.3 brings stricter rules for who may call into the app and which permissions a page gets, so camera, microphone and Go Live need a look on the headset. |
| On the owner's headset | **0.26.0** (Dec 24, the owner's terminal). It had installed itself in the background. |

## Pull requests

0.27.0 is [PR 14](https://github.com/DerTrolli/frame-cord/pull/14), 0.26.0 is one pull request as well. Before them, everything went into frame.25 through [PR 10](https://github.com/DerTrolli/frame-cord/pull/10), one merge that contains [PR 4](https://github.com/DerTrolli/frame-cord/pull/4) (installer, launcher, welcome screen), [PR 8](https://github.com/DerTrolli/frame-cord/pull/8) (window rules) and [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) (Go Live quality and colours). The work of PR 1, 2 and 3 came in with PR 4. [PR 6](https://github.com/DerTrolli/frame-cord/pull/6) is an old status table, replaced by this file. It can be closed.

| What was tested on Dec 24, on x64 with stand-ins for the headset | Result |
| --- | --- |
| The app of 0.26.0 | All pass: headset view 33, unit 115, welcome screen 8, end to end 17, settings and picker 13, launch screen 10, update button 47 |
| The SteamVR window and tab, against a mock of SteamVR | All pass: app side 28, page 10, rules 1769 checks, helper 25, window and wrist buttons 29, end to end with real Electron 38, probes all |
| The same for 0.27.0 | All pass: headset view 40, unit 133, welcome screen 8, end to end 29, settings and picker 26, launch screen 10, update button 47; app side 33, page 10, rules 2255 checks, helper 27, window and wrist buttons 59, end to end with real Electron 41, probes all |
| Installer and launcher, with stand-ins for the app, SteamVR and GitHub | 72 of 72 |

CI runs upstream's own lint and type checks and builds and launches the real ARM64 app, since Dec 24 on pull requests too.

### 0.26.0 on the headset

What the owner reported on Dec 24. Nobody else was in the call.

| What | Result |
| --- | --- |
| Update, version on the card, update check | Works, shows 0.26.0 |
| Launch screen | Good, "I really like the design" |
| Floating window, switched on in the settings | Opens. Window, its keyboard and the wrist buttons "work"; in the same report nothing appeared on the wrist. Later: the wrist buttons do show and their clicks work, but they sit **on the front of the grip, where the thumb rests**, not on the back of the hand, and vanish when the controller is turned |
| Laser of the window | Comes and goes, above all around moving the window with grip; then nothing can be clicked |
| Number of windows | Two: the flat window in Steam, and the tab in the SteamVR menu with the old "FC" picture, **in red, though the code draws it blue**. Closing one closes both (it is one program) |
| Cursor | Moving it over the window in the Steam menu also shows in the floating window |
| Go Live dialog | Takes 5 to 10 s to appear; pressing again opened it several times. Its preview shows the headset view |
| Go Live stream | **Black in the owner's own view**, with and without the floating window. Whether a viewer sees the game is **not known** |

What was found, and what 0.27.0 does about it (causes marked "likely" need the logs):

- **Black own view: certain.** With the hardware encoder Discord got a blank stand-in track, so the streamer always saw black. Nobody had noticed, because from Steam the encoder never ran before 0.26.0. The stand-in now carries a small copy of what the encoder gets.
- **Slow dialog: likely** the start of the camera feed (3.5 s fixed) plus three more steps, one after the other. The dialog now opens first. **Several dialogs: certain,** nothing stopped a second press. Now it is refused.
- **Laser: likely** the rule that a hand must rest before the laser comes. It allowed less shaking the farther the window was away. New limits, a longer hold after a move, and the log says why there is no laser. More in the log below.
- **Two windows: likely** the helper's tab. Started from Steam it is left out now; the settings page has its buttons.
- **Red picture: likely** red and blue change places on the way into SteamVR's menu when the image is BGRA. The picture is the app's icon now, in RGBA.
- **Cursor: not changed.** All views show one page, so what one pointer points at lights up in all of them. Whether the owner saw that or an arrow is to be asked.

What the log of that day says (two sittings, read by the owner's other agent and again here):

| Question | Answer | How sure |
| --- | --- | --- |
| Which encoder | All 6 Go Lives ran on the hardware encoder, none fell back | Measured |
| Is its picture black | A copy made with the same settings during a live stream had a normal brightness (24.96 to 27.24, black is about 16) | Measured on a copy. **What a viewer gets is not proven** |
| What is the 128x72 OpenH264 track in `stream-stats` | The stand-in, as Chromium sees it before the hardware picture takes its place | Certain, from the code |
| Camera feed until ready | About 3.5 s, a fixed wait | Measured |
| Encoder start to "streaming" | 1.2 to 2.3 s | Measured |
| "Applied stream quality" during a stream | Never reached the encoder. In the last stream all 8 lines after the first come 0.20 to 0.23 s after a Mute or Full mute click, so Discord applies the quality again on a mute; they are not choices of the owner | Measured |
| Aim source and laser | The source mostly changes **because** the laser went on or off: SteamVR silences our pointing action 7 to 28 ms after "laser on" and gives it back 9 to 58 ms after "laser off" (39 of 49 changes) | Measured |
| Laser flickering, off and back within 0.2 s without a double press | Three times, each with a **tracked hand** pointing. There the last known offset stands in for the silent action, and a hand is not rigid, so our ray drifts off the window while SteamVR's own laser is still on it | **Likely**, not proven |
| Laser offs with Frame's controllers | In the longest run 15 of 21 had no change of the aim source while the laser was on. Over all runs 9 of 37 came in the same moment as a double press, which is meant to do that | Measured. **The cause of the others is not known**, the released version logged none |

What 0.27.0 does about the log: the encoder restarts when the resolution or frame rate really changes; a controller keeps its aim while SteamVR silences the action, and for a tracked hand SteamVR's own laser counts; the wrist buttons are on the back of the hand and can be moved; every laser off, grab and wrist show or hide has its reason in the log, aim changes too (at most one of a kind per hand in 10 s, and the laser off line names the aim that counted), and Go Live its times. To read the next log: [stream lines](PERFORMANCE.md), [window lines](OVERLAY-WINDOW.md#what-the-log-says).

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
| Go Live, hardware encode, 720p30 | Tested (Dec 14, frame.6) | A full Beat Saber song. **frame.25 changed this path** (padding, colours). On 0.26.0 the owner's own view was black; no viewer was there. |
| Go Live at 480p, at 60 fps and at 1080p30 | **No recorded test with the hardware encoder** | See known bugs. 1080p is offered to Nitro accounts as a test. |
| Taking the headset off while streaming | **Not verified** | The stream waits for the camera and gets a fresh encoder (0.26.0). Seen only with a stand-in camera. |
| Game audio in Go Live | Partly | The app's audio source can be picked; a game-only source was not listed in one test. |
| Update check, install on next start | Tested over SSH (Dec 14), seen on Dec 24 | |
| Update notice and button | Check for updates works (Dec 24) | The notice and the update by button can first be seen with the version after 0.26.0. |
| Launch screen, settings page, About | Launch screen and settings used (Dec 24) | From 0.26.0. About not reported. |
| Restart after a crash, camera feed restore, Lite on start | Tested over SSH (Dec 14) | |
| Camera feed off when unused | Tested over SSH | |
| Autostart with the headset | **Not verified** | The installer writes a `~/.config/autostart` entry. |
| Lite profile on battery | Unplugged behaviour not verified | Battery detection reads sysfs. |
| Rollback (`install.sh --rollback`) | Not verified on the device | Covered by installer tests. |
| Welcome screen, installer with `--check`, `--version`, `--yes` | **Not seen on the headset** | Built and tested offline. [What to check](TESTING.md#what-only-the-device-can-check). |
| SteamVR window, wrist buttons and the tab in the SteamVR menu | **Used once (Dec 24, 0.26.0), with faults** | Off until switched on in the settings. [Results](#0260-on-the-headset). During a game: not reported. |
| Fist-to-face mute, controller menu | Not built | `fc-input-probe` ships to decide the design. |
| Quit fix of frame.24 | Not tried on the device | |

Automated tests (CI on ARM64): headset view, unit, end to end in Electron, probe and overlay against a mock OpenVR, installer, shell checks, and a launch test of the real build. See [TESTING](TESTING.md).

## Known bugs and risks

Found by reading code or from device runs; "not verified" means nobody has reproduced it.

1. **480p streams were probably garbled up to frame.24.** 854x480 does not fit the encoder's steps of 128. Read from the code and simulated, never seen on the headset ([details](PERFORMANCE.md#480p-is-probably-garbled-from-the-code-not-seen)). frame.25 pads the picture (patch 0036) and makes 720p the default. **To confirm on the headset.**
2. **Wrong colours in hardware Go Live from frame.6 to frame.24.** Pure red arrived as 201,0,0, green and blue shifted, greys were right. Reproduced with the same filter on a PC ([details](PERFORMANCE.md#wrong-colours)). Fixed in frame.25 (patch 0037). **To confirm on the headset.**
3. **SteamVR tab only, fixed in frame.25, not tried on a headset:** the helper could start SteamVR (another project reports that this can leave the headset stuck on passthrough), it gave up silently when it could not start, a crashed app was not started again, Restart lowered the app's priority each time, and a letter typed quickly could overtake Enter or Backspace.
4. **Started from Steam, Go Live never got the hardware encoder.** Steam passes its own `LD_LIBRARY_PATH` (`~/.local/share/Steam/steamrtarm64`) to the launcher and everything after it. The system's ffmpeg then loads Steam's smaller `libavformat.so.62` and dies with `undefined symbol: avpriv_mpegts_parse_close`. Found on Dec 24 on SteamOS 0.5.12 and reproduced by hand there; with a clean environment ffmpeg works, so SteamOS is fine. Fixed twice: launcher v7 drops `LD_LIBRARY_PATH` and `LD_PRELOAD` (reaches installed headsets by itself), and the app starts ffmpeg without them (patch 0039, in 0.26.0). **To confirm on the headset**, started from Steam.
   **It also stayed hidden:** Go Live fell back to software encoding and said so only in `app.log`. From 0.26.0 it says so on screen. And up to frame.25, when ffmpeg stopped giving pictures in the middle of a stream, viewers kept a frozen picture; 0.26.0 restarts it.
5. A failed Vulkan scaler is retried on every Go Live (6 s delay each time). The installer's self-update comes from `main` without a checksum.
6. **The renderer's current cost is unknown.** The often quoted 53 % of a core was measured on frame.6; frame.7 then shrank what it processes, and nobody has measured since.
7. **Release integrity:** the `.sha256` comes from the same release as the tarball, so it catches damage, not tampering.
8. A start on Dec 20 failed five times with "Missing X server or $DISPLAY" and could not be reproduced; frame.24 logs the start environment so a repeat can be diagnosed.
9. The bump pull requests that CI opens get no checks of their own (GitHub does not start workflows for them); run `app/build.sh --check` on the branch.
10. Do not start the SteamVR tab of frame.24 or older unless SteamVR runs (see 3).
11. Frame Cord is a modified Discord client. That is against Discord's Terms of Service; no bans for Vesktop were found on Dec 13.
12. **Up to 0.26.0, changing the quality of a running hardware stream does nothing** (from the code; the log of Dec 24 fits). 0.27.0 restarts the encoder. To confirm on the headset, with a viewer.
13. **1080p30 may give no picture.** An unpadded 1080p hung ffmpeg on Dec 14; the padded one was never tried. Then the stream starts at 720p after 10 s and says so.
14. The SteamVR window of 0.26.0: laser comes and goes, wrist buttons at the thumb instead of the back of the hand, a second Frame Cord in the menu, black own view and a slow dialog in Go Live ([details](#0260-on-the-headset)). Changed in 0.27.0, to confirm on the headset. Whether its laser gives the controllers back to a game, also after a crash of the helper, is tested against a mock only. Hence off by default and the start check.
15. The keyboard of the tab in the SteamVR menu may type nothing up to 0.26.0 (from the comments in `openvr.h`, [details](ARCHITECTURE.md#phase-2-keyboard-call-bar-restart-same-opt-in)). Changed in 0.27.0, to confirm on the headset.
16. Vencord's own Updater tab still tells people to install Vesktop. That text is Vencord's.
