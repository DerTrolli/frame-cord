# Roadmap

Priorities as of Dec 24, 2026, including the two research tracks the owner asked for (speed, and Discord's own VR window).

## Goal

Discord on the Steam Frame that just works without a PC or the desktop: start the headset, Discord is there, join a call with the headset's mic and speakers, and Go Live with the game and its sound, in a window you can place yourself. A polished product that friends can install with one line.

Within the owner's projects, hand tracking comes first and Frame Cord after it.

## Work plan (Dec 24, 2026)

**Verdict: both plans can be built, and the window now is.** What is left to prove needs the headset. The test round comes first; two sessions that give the numbers behind it are prepared ([DEVICE](DEVICE.md#the-next-two-sessions)). What was checked, and how, is in [OVERLAY-WINDOW, section 6](OVERLAY-WINDOW.md#6-decided-verified-assumed-open) and at the top of [PERFORMANCE](PERFORMANCE.md#feasibility-check-dec-23).

"Owner" means it waits for a decision or a merge, "headset" that it needs the device.

| # | Task | After | Needs | State |
| --- | --- | --- | --- | --- |
| 1 | Prepare: helper never starts SteamVR and survives its restarts, in-game probe, corrected `stream-cost.py`, bump job, this plan | | | **Done**, in frame.25 |
| 2 | Window rules (PR 8) | 1 | | **Done** |
| 3 | **Test round for 0.26.0** ([steps](DEVICE.md#test-round-for-0260)), with what frame.25 left open | 15 | Headset, the owner | **Begun Dec 24** ([results](STATUS.md#0260-on-the-headset)). Goes on with 0.27.1: [its own round](DEVICE.md#test-round-for-0271) |
| 6 | Session A for the numbers, nobody wears it: encoder picture, colours, 60 fps, padded 1080p, keyframe control, framecorder trial | 1 | Headset, owner's go-ahead, a session on the owner's PC | Prepared |
| 4 | Headset session B, worn once: buttons and laser during a game | 1 | Headset, owner wears it | Prepared. Only needed if the window's own log does not answer it |
| 5 | Installer, launcher, welcome screen, helper start fix (PR 4) | 1 | | **Done**, in frame.25. Not seen on the headset |
| 7 | Move to Vesktop 1.7.3 (security fixes, Electron 45.8.2) | 1 | | **Done**, in frame.25 |
| 8 | 720p default (0035), padding (0036), right colours (0037), a stored 480p moves to 720p once (0038) (PR 9) | 1 | | **Done**, in frame.25. Picture and colours to confirm in the test round |
| 9 | One release with 5, 7 and 8 | 5, 7, 8 | | **Done**: 1.7.3-frame.25, Dec 24. The test round comes after it, by the owner's choice |
| 10 | Window in the helper ([step 1](OVERLAY-WINDOW.md#step-1-the-window-in-the-helper-appfc-overlay)) | | | **Done**, in 0.26.0. Built for both ways of reading the buttons. Not tried on a headset |
| 11 | Window, app side (patch 0043, [step 2](OVERLAY-WINDOW.md#step-2-the-app-side-electron-patch-0043)), without Touch and Gaze select | 10 | | **Done**, in 0.26.0. Not tried on a headset |
| 17 | **Steam's keyboard, or the one installed instead, in the window** ([step 6](OVERLAY-WINDOW.md#step-6-steams-keyboard-in-the-window)). Asked for by the owner on Dec 24. Also the first update that the update button can show | 15 | | **In 0.27.0** (Dec 24). On the headset (Dec 27, 0.29.0) a field in Frame Cord brought Steam's own, **not the installed one** ([what we know](STATUS.md#0290-on-the-headset)). The cause is not proven. Better log lines and one repaired fault wait for the next update |
| 18 | **What the first test of 0.26.0 found:** black own view, slow and repeated Go Live dialog, unsteady laser, wrist buttons in the wrong place, quality changes that do nothing, second Frame Cord in the menu; and a loading screen for Go Live ([results](STATUS.md#0260-on-the-headset)) | 3 | The next log for what is only likely | **In 0.27.0** (Dec 24). Open: is the cursor in the floating window an arrow or only a highlight |
| 19 | **What the first test of 0.27.0 found:** red stream, a preview nobody wants, two Frame Cords in SteamVR's bar, wrist buttons that move ([results](STATUS.md#0270-on-the-headset)) | 18 | | **In 0.27.1** (Dec 25). Colours confirmed on the headset with 0.29.0 (Dec 27). Still to confirm: one entry in the bar |
| 20 | **Flame graphs: where RAM and CPU go, for every process** ([PERFORMANCE](PERFORMANCE.md#flame-graphs-where-ram-and-cpu-go)). Asked for by the owner on Dec 26 | | One recording on the headset, logged in: owner's go-ahead | **Recorded on Dec 26** through 21 ([numbers](PERFORMANCE.md#on-the-headset-first-recording-dec-26)). The window that was drawn 30 times a second is fixed in 0.29.0; the other savings are in the [to-do list](PERFORMANCE.md#ranked-to-do-list) |
| 21 | **Detailed logging**: a switch that writes down what everything uses while the owner tests in a real call ([DETAILED-LOG](DETAILED-LOG.md)). Asked for by the owner on Dec 26 | | | **In 0.28.0** (Dec 26, patch 0053). Used the same day: it named the cause of nearly everything the owner reported. One look hung, fixed in 0.29.0 (patch 0054) |
| 22 | **Moving the window with tracked hands**: a pinch on a frame around it. Asked for by the owner on Dec 26 | | Headset, worn, with hand tracking | **In 0.29.0**, tested against the mock only. In Touch mode the window cannot be used before 16 |
| 23 | **What the first test of 0.28.0 found:** the window takes the controllers from a game, the stick does not always move it, two updaters in the settings, the first Go Live in software, 30 pictures a second for nothing ([results](STATUS.md#0280-on-the-headset)) | 21 | The owner: the [test round](DEVICE.md#test-round-for-0290) | **In 0.29.0** (patches 0054 to 0058). To confirm on the headset |
| 16 | Touch and Gaze select know the window and leave a locked one alone ([step 3](OVERLAY-WINDOW.md#step-3-touch-and-gaze-select-in-frame-hand-tests)) | 12 | The hand-tracking project | To do |
| 12 | Window on the headset (steps 9 and 10 of the test round), then default | 11 | Headset, worn | |
| 13 | Own capture helper `fc-stream` | 6 | Owner, after the trial's numbers | Only if the trial shows a clear gain |
| 14 | Game-only audio, fist-to-face mute, controller menu, README screenshots, beta | 9 | Headset for each | |
| 15 | **0.26.0**, one update with 10, 11, the update button, Frame Cord's own look and launch screen, 720p30 for everybody once, a 1080p30 choice, and the own version numbers | | | **Done**, Dec 24. The window is off by default |

### How the drafts got to `main`

The owner decided on Dec 24: everything in one update, tested on the headset afterwards. PR 4, 8 and 9 were merged into PR 10, Vesktop 1.7.3 added, and that reached `main` as one merge, so `main` never held a half of it.

- **Patch numbers:** 0001 to 0058 are used, without 0034. The next one is 0059.
- **Easy to take back:** the 480p limit on battery (commit `3698f1b` took it out).
- If the picture or the colours are wrong on the headset: take 0036 or 0037 out and release a fix. On one headset `install.sh --rollback` goes back to the version before.

### What was fixed in PR 4

1. `install.sh --check` could put lines from Discord's page into a report that people post publicly. Its filter looked for `CONSOLE(`, but Electron 45 writes `INFO:CONSOLE:1]`. Now only our own and Chromium's own lines pass, and they are redacted. A page line that only starts like ours is recognised by its source. Same in `try-vesktop.sh`.
2. The redaction missed e-mail addresses, MAC addresses with underscores, tokens and invite links.
3. With the overlay on, a crashed app was not started again and the camera feed was not restored: the helper that was still closing counted as another running Frame Cord. The launcher now waits for that helper, at most about 5 s.
4. The Restart button gave the app a lower priority each time (nice 5, 10, 15, 19).
5. `get.sh` could accept an archive with links in it, which it means to refuse.
6. README said more than was tested.
7. The changelog listed work under frame.24 that never shipped with it.

### Open choices for the owner

| # | Choice | Recommendation |
| --- | --- | --- |
| 1 to 4 | Push to the drafts, no 480p limit on battery, Vesktop 1.7.3, a stored 480p moves to 720p once | **Decided Dec 23 and 24: yes, in frame.25** |
| 5 | Pin and Block input after a restart | Off |
| 6 | Starting size of the window | 1.0 m wide, 1.2 m away, then decide in the headset |
| 7 | Close [PR 6](https://github.com/DerTrolli/frame-cord/pull/6) (replaced by STATUS) | Yes |
| 8 | When may sessions A and B run? | After the test round, from a session on the owner's PC. A first, nobody wears the headset. B needs one song |
| 9 | Which Discord plan is the 1080p test for? | Today Nitro and Nitro Classic. Nitro Basic is left out: sources disagree whether it may stream 1080p |
| 10 | Holding the window with a controller and pushing the hand away moves it 3 times as far as the hand, besides the stick. The owner decided on the stick only; the push is from us (found Dec 24) | Ask whether it bothers. For tracked hands it has to stay, they have no stick |
| 11 | The window took the laser, and with it the controllers from the game, also when it is outside the view (found Dec 24, from the code) | **Done for games on Dec 26:** only calm hands, and only while the head looks there ([rule](OVERLAY-WINDOW.md#a-game-that-is-being-played)). Without a game it is as before |
| 12 | May a locked window without Block input be clicked while a game runs? | Yes, by the strict rule, as decided on Dec 23. Never would be one constant (`LOCKED_IN_GAME`); then locking would be enough to be safe in every game, and Block input would only matter without one |
| 13 | Vencord's Cloud page (keeps plugin settings on Vencord's server) | Hidden, unless it was already in use. Vencord's own page stays, last in the section, because its options are nowhere else |

## Speed and load: research results

Full document with sources, commands and the ranked to-do list: [PERFORMANCE.md](PERFORMANCE.md).

- There is no 480p limit in frame.24: it is only the default, and 720p and 60 fps can be picked. PR 4 had a 480p30 limit for streams started on battery; the research argues against it, so it never shipped.
- 720p costs about what 480p does (the source is always 1080p, same bitrate at 30 fps), so 720p30 is the default since frame.25 (patch 0035).
- **Hardware Go Live has had wrong colours all along** (found Dec 23 by running the same filter here): pure red arrives as a darker red, green and blue shift, only grey is right. One more filter word fixes it (patch 0037, in frame.25) ([details](PERFORMANCE.md#wrong-colours)).
- **Where the RAM goes** (Dec 26, ARM64, login page): more than half is Discord's own page. The best saving found so far is 39 MB of about 500, by packing the text of Discord's scripts and letting go of script files that have been used (10a of the to-do list in [PERFORMANCE](PERFORMANCE.md#flame-graphs-where-ram-and-cpu-go)). It still has to be tried logged in, and the owner decides. Savings in our own part, in calls and in streams are 12 to 16 there; a recording on the headset decides which are worth building.
- The biggest known saving is another capture path: SteamVR's picture straight from the GPU to the encoder, reusing code from framecorder (MIT) in a helper of our own. Large job, after the trial in step 2 of the plan.
- 1080p at 30 fps is offered to Nitro accounts since 0.26.0, as a test: it may work after padding. Not proven.

## Own SteamVR window: research results

Full document with sources, previews and test steps: [OVERLAY-WINDOW.md](OVERLAY-WINDOW.md) (its code is in `app/fc-overlay/src` and patch 0043). Read it before touching the overlay.

- Up to frame.25 the overlay was only a tab in the SteamVR menu, so it was not visible during a game.
- Verdict: finish our own overlay and reuse what Frametop and Frame Dock learned about lasers inside games, rather than building on another project.
- Order: (0) do not let the helper start SteamVR, (1) a small probe on the Frame (can an overlay read the D-pad and grab button during a game?), then the floating window in the helper, (2) app side as Electron patch 0043 with its own keyboard, a clean quit and an entry in SteamVR's app list, (3) Touch and Gaze select know the new overlays, (4) headset tests, (5) make it the default, (6) Steam's keyboard instead of ours.
- Controls the owner decided (Dec 23): the window is open when Frame Cord starts; a double press down on the left D-pad hides and shows it; a pinned window stays on the double press but locks (no buttons, no moving or resizing), and a Block input button also stops clicks while locked; corner resizing, grab button plus stick to move; the X is always there and only closes the program, after "Are you sure you want to close Frame Cord?" (ending a call); Mute and Full mute on the raised left wrist, only during a call, in every state of the window. Details and the tracked-hand equivalents are in section 2 of the document.
- Built in 0.26.0, off by default, not tried in a headset: steps 0 to 2. Next: the test round, then steps 3 and 5.
- Mute, deafen and leave already work without any window: the app listens on `$XDG_RUNTIME_DIR/vesktop.sock` for `run-shortcut toggleMute` and the like (from the code). So the fist gesture does not have to wait for the window.
- **Still open** (section 6 of the document, which also lists what is verified, what is assumed and what the first headset test must answer): whether pin and Block input survive a restart (planned: off) and the starting size. The owner confirmed that the next double press unlocks and that Block input works only once the window is locked.

## Unproven assumptions to check

Checked Dec 23 by reading the sources and running what runs without a headset. The full tables are in the two research documents.

| Assumption | Decides | Verdict |
| --- | --- | --- |
| 480p is garbled today, padding fixes it and does not break 720p | PR 9 | **Very likely, only testable on the headset** (session A). The driver and ffmpeg sources agree with it, and the hand-recording work saw the same fault and the same cure at a width of 1056 |
| The stream's colours are right | A new patch | **Refuted** up to 0.27.0. Since 0.27.1 the GPU has to prove its colours on the device; on Dec 26 (0.28.0) it did. **Confirmed** by the owner in a call on Dec 27 (0.29.0) |
| framecorder's capture path is clearly cheaper than camera plus ffmpeg | Whether to build our own capture helper | **Only testable on the headset** (session A). Its 5 to 7 % is for another source, with sound |
| Where the renderer's cost is today | What to slim | **Measured on Dec 26** ([table](PERFORMANCE.md#on-the-headset-first-recording-dec-26)) |
| An overlay can read the D-pad and grab button during a game | The window's controls | **Web socket: confirmed in Frametop's code**, which relies on it in games. SteamVR actions: sources disagree. Both: session B |
| The laser can be aimed from the `pose/tip` action during a game | Using the window in a game | **Only testable on the headset** (session B). With controllers there is a second way (the model's tip), with tracked hands there is none |
| SteamVR's laser works on our window in a game, and the game gets its controllers back | The whole window | **Confirmed in two other projects' code**, not by us. Session B |
| Connecting as an overlay can start SteamVR | Safety | **Treated as true and fixed** (step 0). Never try to reproduce it |
| Accidental double ring pinches are rare | The hand gesture | **Only testable on the headset** |
| A list entry for starting Frame Cord exists | How it is started again after X | **Probably there already**: SteamVR's "Launch a program" list shows the desktop entries, and the installer writes one. One look in session B |

## The owner's wishes

- Discord starts with the headset, as its own app.
- A floating window that can be placed, resized and hidden. Steam's "detach" works as a stopgap but is clumsy (you cannot always return to the game, and game audio gets placed at the panel).
- Never head-locked.
- Mute by holding a fist close to the middle of the face for 1 to 2 s; both fists for full mute (mic and sound). No "leave call" gesture. Almost no false triggers.
- Optionally a radial menu on the controller.
- Good streams without making the game lag; game sound in the stream, not your own call.
- Auto-update with a way back.
- Looks like the other Trolli Tools ([style](WORKING-RULES.md#product)).

## Rejected or replaced, with the reason

| Idea | Why not |
| --- | --- |
| Use Vesktop unmodified with scripts around it | Screen share never reached the VR game and crashed; the owner asked for our own build. Replaced by the patch queue. |
| A full fork of Vesktop, or our own Discord client | A patch queue keeps updates a one-line pin change. |
| Capture through gamescope's PipeWire node or the screen-share portal | It only shows the flat 2D desktop. The SteamVR camera is used instead. |
| Left eye / right eye streams | The crops zoomed in far too much (removed in frame.3). |
| Other frame rates than 30 and 60, 1080p at 60 fps | Capped in frame.4 to protect the game. 1080p at 30 fps is a test since 0.26.0 ([PERFORMANCE](PERFORMANCE.md#1080p)). |
| Software encoding for Go Live | About one full core for about 20 fps. Kept only as the fallback. |
| Building Chromium to get a hardware encoder | Not needed: ffmpeg's frames are swapped into Discord's stream. |
| HEVC or AV1 streams | HEVC crashes ffmpeg's encoder path, there is no AV1 hardware encoder, and the swap path is H.264. |
| CPU scaler as the default | Three times the CPU of the Vulkan scaler with no measurable game benefit (Dec 20). It stays as the fallback. |
| `SetOverlayRaw` for the overlay | Crashes SteamVR's compositor. |
| Head-locked call bar | Unwanted by the owner; removed in frame.21. |
| Quit on window close kept in the tray | In gamescope there is no tray, so closing quits. |
| Flat window replaced by the overlay for everyone now | The overlay stays opt-in until it has been tried by hand on the headset. |
| Relicensing as MIT | Vesktop and Vencord are GPL; Frame Cord stays GPL-3.0-or-later. |

Also considered for the window: reusing an existing VR overlay (WayVR, Frametop). The window research compares them.
