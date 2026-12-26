# The headset: safety, testing, measurements, lessons

The host name, address and login for the owner's headset are deliberately not in this public repository. The owner has them in a private note; ask for it.

## Safety rules (owner's, not optional)

1. **One user of the headset at a time.** Another project (hand tracking) installs and tests on the same Frame. Check before you install, restart SteamVR or start a test.
2. **Offline first.** Builds, automated tests and the installer tests pass before anything goes to the device.
3. **Smoke test over SSH before the owner does anything.** With the headset unworn, time-boxed, checking that SteamVR's compositor still runs afterwards (commands below).
4. **Never push and activate on a live headset.** Announce each test, limit it (about 30 s where it can be), and make it switch itself off. Stop a test with `FRAME_CORD_STOP_AFTER=<seconds>` in the launcher's environment. Do not wrap the launcher in `timeout`: it signals the whole process group and produces crash dumps (`timeout -s TERM` on a plain ffmpeg or probe run is fine).
5. **Say "start test" before the owner tests anything**, then give one precise instruction and wait for "ready". No timers to race.
6. **Warn before interrupting a game**, and do not run heavy jobs while the headset is worn (head tracking has died under load).
7. **Never `SetOverlayRaw`.** On SteamVR 2.19.5 repeated calls failed with error 23 after about 9 s and `vrcompositor` died with SIGBUS after the client left.
8. The headset suspends a few minutes after it is taken off, which interrupts installs. Ask the owner to press the power button once and leave it on the desk, then install right away.

## Access

The owner authorized installs, updates, script runs, restarts and log pulls over SSH. Ask only for in-headset steps. A cloud session cannot reach the headset; a session on the owner's PC can.

## Looking at a device

```bash
~/.local/share/frame-cord/install.sh --version   # frame.25 or later
readlink ~/.local/share/frame-cord/app/current    # installed version, any release
tail -n 60 ~/.local/share/frame-cord/app.log      # app log, the last 5 runs are app.log.1..5
tail -n 40 ~/.local/share/frame-cord/launcher.log
coredumpctl list --since today                    # crashes
pgrep -x vrcompositor                             # same PID before and after a test
```

`tools/perf-check.sh` (read-only) records CPU, GPU clock and temperature while you play, stream at 720p and 480p, and stop. See [TESTING.md](TESTING.md).

## Smoke test over SSH

SteamVR must already be running. This is not invisible: the launcher borrows the live session's display, and it closes a running Frame Cord first. So do it with the headset unworn and no call or stream going.

```bash
pgrep -x vrcompositor
FRAME_CORD_UPDATE=0 FRAME_CORD_STOP_AFTER=30 ~/.local/bin/frame-cord
pgrep -x vrcompositor          # same number as before
tail -n 60 ~/.local/share/frame-cord/app.log
coredumpctl list --since today
```

Start what the owner should see from Konsole in VR.

## Putting a test build on the headset

Take the artifact `frame-cord-app` from the `app` run of a pull request, or build on a machine that can (`app/build.sh`, see [TESTING](TESTING.md)). Then:

1. Rename the tarball and its `.sha256` to a test version that sorts below the next release, for example `frame-cord-1.7.3-frame.25.test1-arm64.tar.gz`. The installer takes the version from the file name. (The app's own log still shows the version from `app/VERSION`.)
2. Do not keep the released number: that overwrites the release and leaves nothing to roll back to. Do not use the next number: the real release would never install.
3. Copy both files over and run `~/.local/share/frame-cord/install.sh --from <tarball>`.
4. Smoke test as above.
5. When done: `~/.local/share/frame-cord/install.sh --rollback`.

This procedure was written from the installer's code and has **not been run** on the headset.

**Overlay only:** do not start it unless SteamVR is already running. Up to frame.24 connecting may start SteamVR's server and leave the headset stuck on passthrough (reported by [framecorder](https://github.com/coah80/framecorder#readme), not verified by us). Later versions check first, but that check has not been tried on a headset.

## Test round for 0.26.0

The owner does this after the release. One step at a time; stop at the first step that is clearly wrong and note what was on screen. Steps 1 to 5 are the update itself, 6 to 8 can wait, 9 and 10 are the new window and only need step 1. It includes what the round for frame.25 left open.

| # | Do this | Should happen | Why it is tested |
| --- | --- | --- | --- |
| 1 | Start Frame Cord **from Steam**, leave it open for two minutes, close it, start it again from Steam. Then look into Discord's settings, Frame Cord Settings | At the second start Frame Cord's own launch screen, no blank or white moment before Discord. You are still logged in. The card on top says version 0.26.0 | The update, the new launch screen and settings page |
| 2 | Join a call. Turn the camera on and off | You hear each other, the other person sees the headset view | New permission rules since frame.25 |
| 3 | Go Live, pick Headset view. Look at the choices before you start | 720p and 30 are preselected, 60 can still be picked | Everybody is put on it once |
| 4 | Stream a game for five minutes. The viewer looks at strong red, green and blue, and at the edges of the picture | Colours as in the headset. No stripes, no green or black bar, no stutter. **No** message that it streams without the hardware encoder | **The most important step:** the hardware encoder when started from Steam, its colours and its padding were never seen on a headset |
| 5 | Still streaming: take the headset off for a minute, put it on again | The viewer's picture is live again within a few seconds | New: the stream waits for the camera |
| 6 | Stop, then one minute each at 480p 30, at 720p 60 and, with Nitro, at 1080p (test). Stop in between: a running stream does not change | A clean picture each time. At 1080p either that, or a message and a 720p stream | Never tested with the hardware encoder |
| 7 | Close Frame Cord. Use passthrough and a game | Everything as before | Clean quit, camera feed restored |
| 8 | `~/.local/share/frame-cord/install.sh --check` in Konsole | A readable report, no red, no names or addresses in it | First run on the real system |
| 9 | SteamVR runs, no call, the headset lies on the table. In Konsole or over SSH: `~/.local/share/frame-cord/install.sh --window-check` | After about a minute "Passed." | The start check. **Never use the window in the headset before it passed** |
| 10 | The window in the headset, step by step: [OVERLAY-WINDOW, section 7](OVERLAY-WINDOW.md#7-testing) | See there. After switching the headset off with Frame Cord open, a message may say that the window is off: Frame Cord Settings, Switch it on again | Never used by hand |
| 11 | Welcome screen with a throwaway profile, steps in [TESTING](TESTING.md#what-only-the-device-can-check) | Readable, all buttons work | Only new users see it |

**After step 4, before you close the app,** look in Konsole which encoder ran:

```bash
grep -E 'streaming with the hardware encoder|hw-encode unavailable|retrying with CPU scaling|falling back to software' ~/.local/share/frame-cord/app.log
```

Good: only `streaming with the hardware encoder`. Any other line means the hardware path did not work, even if the stream looked fine. **It has to be a start from Steam,** not over SSH: Steam passes on its own library paths, and that alone kept the encoder from starting on Dec 24. `launcher.log` then says `started by Steam: left its library paths out`.

**If only the stream is wrong,** close Frame Cord and start it from Konsole without the hardware encoder. This lasts until it is closed:

```bash
FRAME_CORD_HWENC=0 ~/.local/bin/frame-cord
```

**If something is wrong:** `~/.local/share/frame-cord/install.sh --rollback`, then start Frame Cord again. That goes back to frame.25, and 0.26.0 is not installed again by itself. The app's log of the bad run is `~/.local/share/frame-cord/app.log`; after the next start it is `app.log.1`.

**The update button** can only be seen fully with the version after this one. Until then: Check for updates in the card says that this is the newest version.

## Test round for 0.27.1

The owner does this after the release, one step at a time. Steps 1 to 4 repeat what was wrong on 0.27.0 ([results](STATUS.md#0270-on-the-headset)). Step 3 needs somebody else in the call who watches the stream.

| # | Do this | Should happen | Why it is tested |
| --- | --- | --- | --- |
| 1 | Start Frame Cord from Steam, press Update and Restart now. Look at SteamVR's bar. If no update is offered: the card in the settings, Check for updates | One Frame Cord. The card in the settings says version 0.27.1; before it does, do not go on | There were two |
| 2 | In a call, raise your wrist, point at Mute with the other hand, hold grab and pull | Nothing moves. The trigger still mutes | They could be pulled away by accident |
| 3 | Go Live, Headset view, 720p. **Ask the other person to name colours:** what is blue, what is green, is anything white? | The same colours as in the headset | Everything was black, white and red |
| 4 | Look at your own stream | A still card: "You are live" | The own preview was choppy and not wanted |

Still open from 0.27.0, only if there is time:

| # | Do this | Should happen | Why it is tested |
| --- | --- | --- | --- |
| 5 | Point at the window, hold grab and move it for a while. Put it down, then the same with your hands instead of controllers | The laser stays while you move and does not blink | The laser came and went on 0.26.0 |
| 6 | Press share, press it again at once | One dialog. "Starting Go Live" covers the window until the stream runs | It took 5 to 10 s and opened several times |
| 7 | While streaming, change to 480p, then 720p at 60, then 720p at 30 in Discord's stream menu. Mute and unmute once | A short freeze at each change, then the new quality for the viewer. Nothing at the mute | Changes did nothing up to 0.26.0 |
| 8 | Press the message box in the window | Steam's keyboard, or the installed one, opens; what you type arrives. If none comes, Frame Cord's own opens within a few seconds | New in 0.27.0 |

Afterwards, before the app is started twice more:

```bash
grep -E 'menu tab|aim:|laser|held by|let go|the stick|wrist buttons|controller model|keyboard|go-live|hw-encode|stream-quality|stream-stats|camera ready' ~/.local/share/frame-cord/app.log
```

And once, for the two entries on 0.27.0, before the app has been started five more times (the launcher keeps five runs):

```bash
grep -H 'menu tab' ~/.local/share/frame-cord/app.log*
```

These lines hold no names, messages or addresses. How to read them: [stream](PERFORMANCE.md), [window](OVERLAY-WINDOW.md#what-the-log-says).

- `hw-encode colour check: right on the GPU`: the fix works as meant. `not right on the GPU, the CPU scales: ...`: viewers get the right colours, but only because the CPU took over; the line says what the GPU made of them. **Send that line.**
- `hw-encode retrying with CPU scaling`: the same, the GPU gave no picture.
- `hw-encode camera` names the camera's picture format.
- `menu tab: off` says that the app added nothing to SteamVR's bar. In the run of 0.27.0 with two entries it should say `on`. If it says `off` there, the second entry is not ours and 0.27.1 has not fixed it.

If the colours are wrong **and** the check says right, the fault is behind the GPU, in the encoder: [session A](#session-a-encoder-and-capture-nobody-wears-the-headset).

If something is wrong: `~/.local/share/frame-cord/install.sh --rollback` goes back to 0.27.0.

## Test round for 0.29.0

What the test of 0.28.0 found ([results](STATUS.md#0280-on-the-headset)) should be gone. The owner does this after the release, one step at a time, with detailed logging on: it says why, if something is still wrong. Leave the setting "SteamVR window (beta)" on.

| # | Do this | Should happen | It was |
| --- | --- | --- | --- |
| 1 | Start Frame Cord from Steam, press Update and Restart now | The card in the settings says version 0.29.0; before it does, do not go on. One Frame Cord in SteamVR's bar | |
| 2 | Look at the list on the left in Discord's settings | One section, "Frame Cord Settings": Frame Cord, Plugins, Themes, Vencord. No Updater, no Backup & Restore. On the Frame Cord page: Save a backup, Restore a backup | Two sections, two updaters |
| 3 | Switch **Detailed logging** on. Join a call and start Go Live **quickly**: pick the picture as soon as the dialog is there | No message about software encoding | The first Go Live fell back to software |
| 4 | Hold the window with grab and push the stick forward and back. Once with each hand | It moves every time | Not always |
| 5 | With your hands instead of controllers: point next to the window's edge until the thin line around it turns orange, pinch, move, let go | The window follows and stays | No gesture |
| 6 | Beat Saber, window open beside you: play a song | No pause, every hit vibrates | It paused near the window |
| 7 | The same with the window pinned and locked, without Block input | The same | Pauses, hits without vibration |
| 8 | After the song hold still, look at the window and point at it. Click something | After about 5 s the laser comes. Playing on takes it away again | New rule: is the wait too long? |
| 9 | Only with somebody in the call: **ask the viewer to name colours.** What is blue, what is green, is anything white? | The same colours as in the headset | Black, white and red up to 0.27.0 |
| 10 | End the call, switch Detailed logging off, hand it over (below) | | |

```bash
tar czf ~/frame-cord-detailed.tgz -C ~/.local/share/frame-cord detailed
```

What the log should say: `hw-encode waited ... ms for the page to let go of the camera` or no such line in step 3, and no `the encoder lost the camera`; `window: the stick (from the web socket) was pushed ...` in step 4; `window: held by the ... hand (pinch on the frame)` in step 5; `game: running` and no `laser on` during the songs in 6 and 7.

If something is wrong: `~/.local/share/frame-cord/install.sh --rollback` goes back to 0.28.0.

## The next two sessions

They give the numbers behind the test round above: the encoder's exact picture and colours, and what works during a game. Both need the owner's go-ahead and nobody else on the headset (rule 1). Nothing is installed: everything runs from `/tmp` and stops by itself. `frame` stands for the owner's SSH name of the headset. Run them from a session on the owner's PC.

The programs come from CI: open the `app` run of the newest commit that touched `app/`, download the artifact `frame-cord-test-tools`, unpack the zip, then:

```bash
ssh frame 'mkdir -p /tmp/fct && tar xz -C /tmp/fct --strip-components=1' < frame-cord-test-tools.tar.gz
```

Before and after each session, and compare:

```bash
ssh frame 'pgrep -x vrserver; pgrep -x vrcompositor; readlink ~/.local/share/frame-cord/app/current; coredumpctl list --since today | tail -5'
```

### Session A: encoder and capture, nobody wears the headset

Awake on the desk, SteamVR running, no game, no stream. This also reads the installed version, which nobody has checked since frame.23.

1. Encoder, colours and cost, about 4 minutes. What each line means: [PERFORMANCE, step 1](PERFORMANCE.md#step-1-encoder-check-nobody-wears-the-headset-about-4-minutes).

```bash
ssh frame 'timeout -s TERM 480 python3 /tmp/fct/stream-cost.py encoder'
```

2. The probe without a game, 15 s. It must connect, list the controllers and end by itself. This is the smoke check for session B.

```bash
ssh frame 'cd /tmp/fct && python3 game-probe.py --seconds 15 --panel; pgrep -x vrcompositor'
```

3. framecorder trial: [PERFORMANCE, step 2](PERFORMANCE.md#step-2-framecorder-trial-nobody-wears-the-headset-2-minutes). The panels must be on.

### Session B: buttons and laser in a game, worn once

Only after session A, step 2 passed. The owner starts a game (Beat Saber's menu is enough at first), says "ready", and only then:

```bash
ssh frame 'cd /tmp/fct && python3 game-probe.py --seconds 90 --panel'
```

What the owner does: left D-pad down five times, slowly; left and right grip five times each; both triggers. Then look at the grey panel ahead, point at it for a second, press the trigger on it, move the stick, point away, and use the game again.

| Question | Read it from |
| --- | --- |
| Which way sees the buttons in a game? | The table at the end: `web`, `action` and `legacy` for "in the game" and "in the game, laser on" |
| Does the laser come on and work? | `LASER on`, `PANEL press`, `PANEL first scroll`, and what the owner saw |
| Does the game get its controllers back? | The owner, after `LASER off` |
| Which way aims the laser? | `Aim: ... ray from the pose action` or `render model` |

One more look while the headset is on: is Frame Cord in SteamVR's "Launch a program" list? If time allows, repeat with hand tracking (ring pinch, fist, index pinch).

Afterwards copy `/tmp/fct/game-probe-*.log` and `~/fc-stream-cost-encoder.txt` back, delete `/tmp/fct`, and write the results into OVERLAY-WINDOW section 6, PERFORMANCE and STATUS.

## Device facts

- SteamOS 3 (Arch based), ARM64, Snapdragon 8 Gen 3, Adreno 750 (Turnip), 16 GB RAM. SteamVR runtime 2.19.5 and kernel 7.2 as seen Dec 13 to 14; updates will change them.
- The in-headset desktop (KDE) is a session nested inside gamescope. Frame Cord runs in the gamescope session, so it cannot capture that desktop's windows through gamescope.
- Gamescope's PipeWire video node carries only the flat 2D output, never the VR view. The VR view is on the SteamVR virtual camera (`steamvr-v4l2cam`, usually `/dev/video99`, 1920x1080 RGB).
- PipeWire with pulse; default sink and source are loopback devices over the built-in speakers and mic. `echo_cancel_source` and `ns_source` exist.
- Each app's audio goes through its own `spatialize_filter_chain`. venmic can link the raw app node, which gives clean stereo.
- Hardware codec: `qcom_iris` V4L2 M2M. ffmpeg has `h264_v4l2m2m`. HEVC encoding crashed ffmpeg in userspace; there is no AV1 hardware encoder.
- Chromium cannot use that encoder on Linux, hence the ffmpeg path.
- Chromium's GPU acceleration does come on, but late: the first `gpu` log line says software, the `gpu-late` line 15 s later shows compositing and raster enabled. `video_encode` stays software.
- Desktop apps are pinned to 5 cores.
- **Steam starts programs with its own `LD_LIBRARY_PATH`** (`~/.local/share/Steam/steamrtarm64`). System programs started from there can load Steam's libraries instead of the system's; ffmpeg died of it (Dec 24). A test over SSH does not show this. To see what a running Frame Cord was started with, read `/proc/<pid>/environ` of the launcher's `bash`: Electron overwrites its own, which then reads empty.
- The launcher's environment needs `XDG_CURRENT_DESKTOP=gamescope` for the Frame behaviour; launcher v5 fills it in from SSH.

## Measurements

Each line is one run on one day unless it says otherwise. None of them measures the game's frame time.

| What | Result | When, build |
| --- | --- | --- |
| Call + 1080p30 hardware stream + window shown, beside Beat Saber | Frame Cord 108 % of a core (page 39, main process 20, camera feed 18, GPU process 13, ffmpeg 9, sound 6), 1337 MB. Beat Saber 90 pictures a second. [More](PERFORMANCE.md#on-the-headset-first-recording-dec-26) | Dec 26, 0.28.0, 1.8 minutes |
| Power, Frame Cord closed / idle / call + 720p30 hardware stream | 17.2 W / 17.6 W / 20.0 W | Dec 14 |
| Go Live 720p30, Beat Saber, software encode | Frame Cord about 111 % of a core, about 20 fps reached, CPU to 88 °C within a minute | Dec 14, frame.3/4 |
| Same with hardware encode | about 68 % (app 57 % + ffmpeg 11 %), hottest zone avg 91 °C against 94 | Dec 14, frame.6, a different song |
| Renderer process while streaming | about 53 % of a core. **Out of date**: 39 % on 0.28.0 | Dec 14, frame.6 |
| Encode pipeline alone, 720p30 2.5 Mbit, Vulkan scaler / CPU scaler | ffmpeg 7 % / 22 % of a core | Dec 20, no game |
| Same while playing Beat Saber, two runs | no stutter noticed; GPU clock stayed at its 903 MHz maximum (one dip to 834); SoC 2 to 5 °C warmer with either scaler | Dec 20 |
| SteamVR camera feed running unused | about 14 % of a core (why it is stopped when idle) | Dec 14 |
| Memory | about 840 MB on the device with about 4 GB free (how it was counted is not written down, so do not compare it with PSS); the lean flags saved nothing measurable (about 595 MB at login in CI with and without) | Dec 13 to 14 |
| Overlay texture submit (`fc-overlay` smoke, 97 calls) | 0.29 ms average, 0.77 ms p95; upload 1.2 ms average | Dec 14, frame.18 |

## Lessons

- `SetOverlayRaw` crashes the compositor (above). `vr-probe` measured Vulkan submits at 0.09 ms with no errors.
- `vrcompositor` has dumped core on many SteamVR restarts since Dec 13, also before the overlay work. It looks like a Valve bug triggered by other SteamVR devices, but that is not proven. Compare coredump times with your test before blaming Frame Cord.
- A head-locked panel was wrong: the call bar followed the head whenever the panel pose was unknown. It now stays hidden instead (frame.21).
- Electron's battery events do not work on Linux; power state comes from `/sys/class/power_supply`.
- An older app instance makes a new one quit at once. The launcher stops the old one first.
- The perf script's redaction once turned the word "frame" into "<host>". Read logs with that in mind.
- The hardware encoder through ffmpeg sheared frames for a camera width of 1056, which is not a multiple of 128. 1280x720 works. The default 480p stream is 854x480, which is not aligned either and **has no recorded headset test**: see [STATUS](STATUS.md#known-bugs-and-risks). Do not pad or resize without reading [PERFORMANCE.md](PERFORMANCE.md#encoder-findings).
- `fc-input-probe` run headless (hands not connected) could not read finger curls (IVRInput error 13). It has to be run while the headset is worn and hands are tracked before a gesture design is chosen.
- **Two readers of `/dev/video99` get in each other's way.** On Dec 26 (0.28.0) the first Go Live lost the hardware encoder after 2 pictures: `ioctl(VIDIOC_DQBUF): Invalid argument`, exit 0. The dialog's preview was still closing. Reproduced here with Electron 45.8.2, a real ffmpeg and a stand-in for the driver ([why](ARCHITECTURE.md#hardware-encoder-path)). Which version of v4l2loopback the headset has was not read; ffmpeg's `does not permit changing the time per frame` says that it is older than 0.14.0 or changed by Valve. `modinfo v4l2loopback` would tell.
- A CI release only happens if the whole `app` build passes. CI's `shellcheck` can be stricter than a local one; watch both the `app` and `ci` workflows.
