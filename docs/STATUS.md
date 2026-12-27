# Status

Checked Dec 26, 2026 against the code and the pull requests. The older dated log is in [HISTORY.md](HISTORY.md).

## In one paragraph

Frame Cord works as a Discord app on the Frame: voice, chat, camera and hardware-encoded Go Live have been used on the device. The floating SteamVR window with wrist buttons (off until switched on), the update button and Frame Cord's own launch screen came with 0.26.0 and are in use. **The owner tried 0.28.0 on Dec 26, with detailed logging on** ([results](#0280-on-the-headset)): the window took the controllers from Beat Saber, the stick did not always move it, tracked hands had no gesture for it, and Vencord's own updater and backups were still in the settings. The recording added three faults nobody had seen: the first Go Live fell back to software, the window was drawn 30 times a second for nothing, and one of the closer looks never ended. **0.29.0 fixes all of them. The test on the headset has begun** (Dec 27, [results so far](#0290-on-the-headset)): **Go Live has its right colours**, and a field in Frame Cord brings Steam's keyboard instead of the one that the owner installed. After the test comes the [work plan](ROADMAP.md#work-plan-dec-24-2026).

## Releases and what is installed

| Item | State |
| --- | --- |
| Newest version | [`app-v0.29.0`](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.29.0) (Dec 26), what is in it: [CHANGELOG](../CHANGELOG.md). CI publishes it from `main` after the build and the launch test. Before it: [0.28.0](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.28.0) (Dec 26), [0.27.1](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.27.1) (Dec 25), [0.27.0](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.27.0), [0.26.0](https://github.com/DerTrolli/frame-cord/releases/tag/app-v0.26.0) and [frame.25](https://github.com/DerTrolli/frame-cord/releases/tag/app-v1.7.3-frame.25) (Dec 24). |
| Vesktop | v1.7.3 with Electron 45.8.2 (`app/UPSTREAM`), 57 patches (52 in 0.28.0). 1.7.3 brings stricter rules for who may call into the app and which permissions a page gets, so camera, microphone and Go Live need a look on the headset. |
| On the owner's headset | **0.29.0** (Dec 27, the owner read it in the settings). |

## Pull requests

**0.29.0** is [PR 17](https://github.com/DerTrolli/frame-cord/pull/17), everything from the test of 0.28.0 in one update, merged on Dec 26 with the owner's go-ahead. The owner is testing it ([test round](DEVICE.md#test-round-for-0290), [results so far](#0290-on-the-headset)). Two choices in it are the owner's to change ([12 and 13 in the list](ROADMAP.md#open-choices-for-the-owner)).

0.28.0 is [PR 16](https://github.com/DerTrolli/frame-cord/pull/16), merged on Dec 26:

- **Detailed logging** ([what it writes](DETAILED-LOG.md)), a switch in the settings, off by default. The owner asked for it to test in a real call and have everything written down. Patch 0053, two small additions to the SteamVR helper, `tools/detail-log.py`. It ran on the headset on Dec 26 and wrote everything it should but one memory look ([results](#0280-on-the-headset)).
- Tools that show where RAM and CPU go for every process, and what was found ([PERFORMANCE](PERFORMANCE.md#flame-graphs-where-ram-and-cpu-go)). Measured on ARM64 at Discord's login page. The recording on the headset now comes from detailed logging.

0.27.1 is one pull request, 0.27.0 is [PR 14](https://github.com/DerTrolli/frame-cord/pull/14), 0.26.0 is one pull request as well. Before them, everything went into frame.25 through [PR 10](https://github.com/DerTrolli/frame-cord/pull/10), one merge that contains [PR 4](https://github.com/DerTrolli/frame-cord/pull/4) (installer, launcher, welcome screen), [PR 8](https://github.com/DerTrolli/frame-cord/pull/8) (window rules) and [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) (Go Live quality and colours). The work of PR 1, 2 and 3 came in with PR 4. [PR 6](https://github.com/DerTrolli/frame-cord/pull/6) is an old status table, replaced by this file. It can be closed.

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

What 0.27.0 does about the log: the encoder restarts when the resolution or frame rate really changes; a controller keeps its aim while SteamVR silences the action, and for a tracked hand SteamVR's own laser counts; the wrist buttons are on the back of the hand; every laser off, grab and wrist show or hide has its reason in the log, aim changes too (at most one of a kind per hand in 10 s, and the laser off line names the aim that counted), and Go Live its times. To read the next log: [stream lines](PERFORMANCE.md), [window lines](OVERLAY-WINDOW.md#what-the-log-says).

### 0.27.0 on the headset

What the owner reported on Dec 24, in part with somebody in the call.

| What | Result |
| --- | --- |
| Update by itself, notice, Restart now | Works. First update through the button |
| Frame Cords in SteamVR's bar | **Still two** |
| Wrist buttons | "Now correctly placed on my hand". **But they can be grabbed and moved**, which nobody had asked for and which will happen by accident. Not wanted |
| Go Live, 1080p | What is transmitted "seems to be smooth" |
| Go Live, colours | **Only black, white and red**, at 1080p, 720p and 480p, also with "prefer clarity" |
| Own view of the stream | Red and very choppy. **Not wanted at all** |
| Laser while moving, hands, Steam's keyboard, loading screen | Not reported |

What was found, and what 0.27.1 does about it:

- **Red picture: a cause is found and reproduced here** with ffmpeg 8.0.1, the headset's version ([details](PERFORMANCE.md#red-pictures-up-to-0270)). It was in the stream itself, so viewers saw it too. Fixed with patch 0049. That it is the headset's only fault is likely, not proven: the camera's format there was not read, and this cause gives black and red, **not the white** that the owner named. So the app now also checks the GPU's colours on the device before the first stream, and lets the CPU do the work if they are wrong, whatever the reason (patch 0052).
- **Own view: gone** (patch 0050). It is a still card, "You are live, viewers see your headset view". The second output of ffmpeg behind it is gone as well.
- **Two entries: likely** the helper's tab again. The app left it out only when it could tell that Steam had started it. After Restart now from 0.26.0 it could not, because the older launcher had not passed that on. 0.26.0 always had the tab and showed exactly two entries, so without it one should be left. Now there is never a tab while there is a flat window (patch 0051). The log of the run with two entries would prove it (`menu tab: on`). If it says `off`, the second entry has another cause and 0.27.1 does not remove it.
- **Wrist buttons: fixed to the hand.** Nothing moves them. A place saved by 0.27.0 is ignored. Of the same kind, found in the code: until the grab button had been used once, holding the trigger near the window's edge carried the window away. Gone too.

### 0.28.0 on the headset

What the owner reported on Dec 26, and what the recording of the same test says (two recordings, 4.6 and 3.4 minutes, the first with Beat Saber and Go Live). Nobody else was in the call.

| What the owner saw | What it was | How sure |
| --- | --- | --- |
| **Beat Saber pauses** when a hand comes near the open window and its corner marks appear | Our laser. While Beat Saber ran it came on by itself three times, for 0.6, 0.9 and 2.5 s; 0.15 s of rest was enough for it. While it is on, the game has no controllers | The laser: measured. That the game pauses because of it: very likely |
| **It pauses now and then with the window pinned and locked**, and hits do not vibrate while a hand points at the window | The same laser, twice for 0.5 s. The window was locked **without** Block input, which let the laser through. Block input was on for one second in the whole test. Besides that, our panels took SteamVR's own laser all the time | The two times: measured. The missing vibration: from the code and SteamVR's own header, not measured |
| **The stick does not always move the held window** | It only arrived while SteamVR's one laser was on our window and came from that hand. In at least 4 of the 7 longer grabs it was not | Measured, except which of the causes it was each time |
| **No gesture to move the window with tracked hands** | A fist was meant to do it, but nothing said so | Certain |
| **Vencord's Updater, Backup & Restore, Cloud** in the settings although everything is Frame Cord | Vencord puts them there | Certain |
| Resizing "works great" | In the second recording 4 of 5 resizes ended because the release got lost, not because it was seen. It works, but only through that safety net | Measured |

What only the recording showed:

| What | Cause |
| --- | --- |
| **The first Go Live fell back to software** after 2 pictures. The page then used about 75 % of a core for it. The second one ran on the hardware encoder at 1080p, 4202 pictures without a stop | The dialog's preview gave the camera back while ffmpeg was already reading it. On this driver that ends every other reader ([why](ARCHITECTURE.md#hardware-encoder-path)) |
| **The window was drawn 30 times a second** with nothing moving on it: 103 % of a core for all of Frame Cord with the window shown, 77 % hidden | The still card in the streamer's own tile was played as a video ([details](PERFORMANCE.md#what-was-found-on-the-way)) |
| **The closer look at the JavaScript memory never ended**, and our reader threw away everything after it | Electron silently drops an answer that is nested too deeply, and Discord's page has such deep calls |
| **The camera sends `RGB3` (24 bit), and the colour check on the GPU came back right** in 182 ms | The very format that made the stream red up to 0.27.0. With 0.28.0 the GPU gives the right colours back on the device. A person confirmed it on 0.29.0 ([below](#0290-on-the-headset)) |
| **No tab in SteamVR's menu** (`menu tab: off, started from Steam`) | As planned for one Frame Cord in the bar. Whether the owner saw one or two was not said |
| Beat Saber: 90 pictures a second, about 15 dropped in the 2.4 minutes it ran | Beside the call, the stream and the window |

What 0.29.0 does about it. **Tested here with recorded Beat Saber play, stand-ins and the mock of SteamVR, not tried on a headset:**

- **While a game runs**, hands that play never get our laser. It comes to calm hands only: four seconds without a fast move, then the hand rests on the window for 0.6 s and the wearer looks at it. It goes off at once when the hands move fast again, when a game starts and when the Steam menu closes over a game. Without the laser none of our panels takes the mouse at all. 14 public recordings of Beat Saber, each played through with window and laser in 540 different positions: the old rule switched it on 7347 times, the new one 27 times ([rule and numbers](OVERLAY-WINDOW.md#a-game-that-is-being-played)).
- **The stick** comes from the hand that holds the window, wherever SteamVR's laser is. The log says after each move what the stick did.
- **Tracked hands** get a thin frame around the window. A pinch on it moves the window.
- **One section, "Frame Cord Settings"**: our page, Plugins, Themes and last Vencord's own page. No Updater: Vencord still updates itself once per start, without a word. Backup and restore are on our page.
- **Go Live** waits until the preview has let go of the camera, and an encoder that loses it all the same is started afresh. Only one that loses it again within 4 s leaves the stream to software.
- **The streamer's own tile stands still** while the stream runs in hardware. Measured here: 30 pictures of the window a second before, none after.
- **Detailed logging:** no look can hang any more, and the reader reads recordings of 0.28.0 to their end.

### 0.29.0 on the headset

The [test round](DEVICE.md#test-round-for-0290), Dec 27, with detailed logging on. Not finished; the recording has not been read yet.

| Step | Result |
| --- | --- |
| 1. Update | The settings say 0.29.0. One or two Frame Cords in SteamVR's bar: asked, not answered |
| 2. Settings | One section, as planned |
| 3. Go Live, in a call with others | "stream works, colors are correct now". Microphone and the others' voices work. No message about software encoding "i think": the recording has to say |
| 4 to 8. Stick, tracked hands, Beat Saber | Not reported yet |

**New: the installed keyboard does not open.** The owner replaced SteamVR's keyboard with Full Keyboard. In Steam's own search field it opens. A field in Frame Cord brings Steam's own instead. **The cause is not proven.** Not known, and asked: whether that was the floating window or the flat one (for the flat one we ask for no keyboard at all, Steam brings it by itself), whether the Steam menu was open, and whether the installed keyboard has a setting for requests from other programs. Next: the owner's answers and the `window keyboard:` lines of their log. Looked into on Dec 27, against the mock:

- **Best guess: the replacement does not react to the way we ask.** Steam's search field very likely opens its keyboard inside Steam's own interface, we ask through SteamVR (`ShowKeyboard`). If the replacement only listens to the first, no change of timing helps. The second call, `ShowKeyboardForOverlay`, has probably never been made on this headset, because the first one brought a keyboard in the one case that is recorded.
- **A fault of ours, but not shown to be the cause:** the page reports a short press twice, when the trigger goes down and when it comes up (not in a message box that did not have the focus before). If no keyboard is visible in between, because a replacement has closed Steam's and is not there itself yet, 0.29.0 asks again and Steam's comes back. In the mock both are visible then, and the owner saw only Steam's. **Repaired for the next update**, together with a rule never to place a replacement.
- **Placing Steam's keyboard is a weaker suspect than first written here:** it happens in the same moment as the request, before any replacement can take over.
- **0.29.0 logs only the first keyboard that is visible.** A line that names Steam's does not prove that Steam's stayed. Two lines `ShowKeyboard` within half a second point to the fault above. The next update logs every change for 5 s after a request ([how to read it](OVERLAY-WINDOW.md#the-keyboard-of-a-field-in-the-window)).
- **In the recording of 0.28.0** the keyboard was closed again 12 ms after it opened, because the page said that the field had lost the focus. What was pressed is not in the recording. A dialog that takes the focus from its own field does the same in our test page. Nobody reported it.
- **Full Keyboard's repository and documents stay closed to us:** its licence forbids use with Claude. What we need has to come from our own log, from SteamVR's interface and from what the owner sees.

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
| Go Live, hardware encode, 720p30 | Used (Dec 14 and Dec 24). **Colours wrong up to 0.27.0** | A full Beat Saber song on frame.6. On 0.27.0 with somebody in the call: only black, white and red ([details](#0270-on-the-headset)). Fixed in 0.27.1; on 0.28.0 the device's own colour check was right, and **on 0.29.0 the owner, in a call with others, says that the colours are correct** (Dec 27). |
| Go Live at 480p, at 60 fps and at 1080p30 | 1080p30 "seems to be smooth" (Dec 24, 0.27.0). 480p gave a picture. 60 fps: **no recorded test** | 1080p is offered to Nitro accounts as a test. |
| Taking the headset off while streaming | **Not verified** | The stream waits for the camera and gets a fresh encoder (0.26.0). Seen only with a stand-in camera. |
| Game audio in Go Live | Partly | The app's audio source can be picked; a game-only source was not listed in one test. |
| Update check, install on next start | Tested over SSH (Dec 14), seen on Dec 24 | |
| Update notice and button | Works (Dec 24, 0.26.0 to 0.27.0) | |
| Launch screen, settings page, About | Launch screen and settings used (Dec 24) | From 0.26.0. About not reported. |
| Restart after a crash, camera feed restore, Lite on start | Tested over SSH (Dec 14) | |
| Camera feed off when unused | Tested over SSH | |
| Autostart with the headset | **Not verified** | The installer writes a `~/.config/autostart` entry. |
| Lite profile on battery | Unplugged behaviour not verified | Battery detection reads sysfs. |
| Rollback (`install.sh --rollback`) | Not verified on the device | Covered by installer tests. |
| Welcome screen, installer with `--check`, `--version`, `--yes` | **Not seen on the headset** | Built and tested offline. [What to check](TESTING.md#what-only-the-device-can-check). |
| SteamVR window and wrist buttons | **Used (Dec 24 and 26, 0.26.0 to 0.28.0), with faults** | Off until switched on in the settings. [Results](#0270-on-the-headset). During a game it took the controllers (0.28.0, [details](#0280-on-the-headset)), changed in 0.29.0. |
| Moving that window with tracked hands | **The owner found no gesture for it** (Dec 26, 0.28.0) | A fist was meant to do it, but nothing said so. Now a pinch on a frame around the window does it too ([how](OVERLAY-WINDOW.md#2-what-it-should-look-like)). Tested against the mock only. |
| Fist-to-face mute, controller menu | Not built | `fc-input-probe` ships to decide the design. |
| Quit fix of frame.24 | Not tried on the device | |

Automated tests (CI on ARM64): headset view, unit, end to end in Electron, probe and overlay against a mock OpenVR, installer, shell checks, and a launch test of the real build. See [TESTING](TESTING.md).

## Known bugs and risks

Found by reading code or from device runs; "not verified" means nobody has reproduced it.

1. **480p streams were probably garbled up to frame.24.** 854x480 does not fit the encoder's steps of 128. Read from the code and simulated, never seen on the headset ([details](PERFORMANCE.md#480p-is-probably-garbled-from-the-code-not-seen)). frame.25 pads the picture (patch 0036) and makes 720p the default. **To confirm on the headset.**
2. **Wrong colours in hardware Go Live up to 0.27.0: only black, white and red.** Seen by the owner on 0.27.0, very likely in every version with the hardware encoder ([cause](PERFORMANCE.md#red-pictures-up-to-0270)). Fixed in 0.27.1 (patch 0049), and the GPU's colours are checked on the device (patch 0052). An earlier fix for the colour matrix (patch 0037, frame.25) is also needed but did not help alone. **Confirmed on the headset with 0.29.0** (Dec 27).
3. **SteamVR tab only, fixed in frame.25, not tried on a headset:** the helper could start SteamVR (another project reports that this can leave the headset stuck on passthrough), it gave up silently when it could not start, a crashed app was not started again, Restart lowered the app's priority each time, and a letter typed quickly could overtake Enter or Backspace.
4. **Started from Steam, Go Live never got the hardware encoder.** Steam passes its own `LD_LIBRARY_PATH` (`~/.local/share/Steam/steamrtarm64`) to the launcher and everything after it. The system's ffmpeg then loads Steam's smaller `libavformat.so.62` and dies with `undefined symbol: avpriv_mpegts_parse_close`. Found on Dec 24 on SteamOS 0.5.12 and reproduced by hand there; with a clean environment ffmpeg works, so SteamOS is fine. Fixed twice: launcher v7 drops `LD_LIBRARY_PATH` and `LD_PRELOAD` (reaches installed headsets by itself), and the app starts ffmpeg without them (patch 0039, in 0.26.0). **To confirm on the headset**, started from Steam.
   **It also stayed hidden:** Go Live fell back to software encoding and said so only in `app.log`. From 0.26.0 it says so on screen. And up to frame.25, when ffmpeg stopped giving pictures in the middle of a stream, viewers kept a frozen picture; 0.26.0 restarts it.
5. A GPU that gives no picture in the colour check is asked again at every Go Live (up to 3 s). One that passes the check and then gives none in the stream still costs 6 s each time, as up to 0.27.0. The installer's self-update comes from `main` without a checksum.
6. **The renderer's cost, measured on Dec 26 (0.28.0):** about 39 % of a core in a call with a hardware stream and the window shown, 626 MB of RAM ([table](PERFORMANCE.md#on-the-headset-first-recording-dec-26)). The often quoted 53 % was frame.6.
7. **Release integrity:** the `.sha256` comes from the same release as the tarball, so it catches damage, not tampering.
8. A start on Dec 20 failed five times with "Missing X server or $DISPLAY" and could not be reproduced; frame.24 logs the start environment so a repeat can be diagnosed.
9. The bump pull requests that CI opens get no checks of their own (GitHub does not start workflows for them); run `app/build.sh --check` on the branch.
10. Do not start the SteamVR tab of frame.24 or older unless SteamVR runs (see 3).
11. Frame Cord is a modified Discord client. That is against Discord's Terms of Service; no bans for Vesktop were found on Dec 13.
12. **Up to 0.26.0, changing the quality of a running hardware stream does nothing** (from the code; the log of Dec 24 fits). 0.27.0 restarts the encoder. The owner changed the quality on 0.27.0, but it was not reported whether during a stream. To confirm.
13. 1080p30: an unpadded 1080p hung ffmpeg on Dec 14. The padded one streamed on 0.27.0 (Dec 24, the owner: "smooth"). If it gives no picture on another headset, the stream starts at 720p after 10 s and says so.
14. The SteamVR window: 0.26.0 had a laser that comes and goes and wrist buttons at the thumb ([details](#0260-on-the-headset)); 0.27.0 put the buttons in the right place, its laser was not reported on. The second Frame Cord in the bar was still there in 0.27.0, 0.27.1 should end it. In 0.28.0 the window took the controllers from Beat Saber ([details](#0280-on-the-headset)), changed in 0.29.0. Whether the laser gives the controllers back to a game, also after a crash of the helper, is tested against a mock only. Hence off by default and the start check.
15. The keyboard of the tab in the SteamVR menu may type nothing up to 0.26.0 (from the comments in `openvr.h`, [details](ARCHITECTURE.md#phase-2-keyboard-call-bar-restart-same-opt-in)). Changed in 0.27.0, to confirm on the headset.
16. **One settings section instead of Vencord's.** Up to 0.28.0 Discord's settings had a section "Vencord Settings" with Vencord's own Updater (which tells people to install Vesktop), Cloud and Backup & Restore, and Frame Cord last. The owner asked for one place on Dec 26. Changed in 0.29.0 ([how](ARCHITECTURE.md#frame-cords-own-screens)), tested with Vencord's real files and a stand-in for Discord. **Not seen in the real Discord or on the headset.**
17. Vencord updates itself only after Discord has loaded and logged in, from its own code in the page. If Discord changes so much that Vencord no longer gets there, a fixed Vencord does not arrive by itself; `~/.local/bin/frame-cord --repair` loads it again. From the code, never seen.
18. "Relaunch Discord" on Vencord's page and the restart that Vencord offers after a plugin was switched do not go through our launcher (`src/main/utils/relaunch.ts`). The launcher sees a normal exit and ends, so a later crash is not caught. From the code, not tried on the headset. Our own Restart buttons go through the launcher.
