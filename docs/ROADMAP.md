# Roadmap

Priorities as of Dec 23, 2026, including the two research tracks the owner asked for (speed, and Discord's own VR window).

## Goal

Discord on the Steam Frame that just works without a PC or the desktop: start the headset, Discord is there, join a call with the headset's mic and speakers, and Go Live with the game and its sound, in a window you can place yourself. A polished product that friends can install with one line.

Within the owner's projects, hand tracking comes first and Frame Cord after it.

## Work plan (Dec 23, 2026)

**Verdict: both plans can be built.** Nothing we found refutes the window or the speed work. What is left to prove needs the headset, and the first two sessions for it are prepared ([DEVICE](DEVICE.md#the-next-two-sessions)). What was checked, and how, is in [OVERLAY-WINDOW, section 6](OVERLAY-WINDOW.md#6-decided-verified-assumed-open) and at the top of [PERFORMANCE](PERFORMANCE.md#feasibility-check-dec-23).

"Owner" means it waits for a decision or a merge, "headset" that it needs the device.

| # | Task | After | Needs | State |
| --- | --- | --- | --- | --- |
| 1 | Prepare: helper never starts SteamVR and survives its restarts, in-game probe, corrected `stream-cost.py`, bump job, this plan | | Owner: merge. Publishes nothing | Built, offline tests pass |
| 2 | Merge [PR 8](https://github.com/DerTrolli/frame-cord/pull/8) (window rules, not compiled into anything) | 1 | Owner: merge. Publishes nothing | **Ready.** The review's fixes are in |
| 3 | **Headset session A**, nobody wears it: encoder picture, colours, 60 fps, keyframe control, framecorder trial | 1 | Headset, owner's go-ahead, a session on the owner's PC | Prepared |
| 4 | **Headset session B**, worn once: buttons and laser during a game | 1 | Headset, owner wears it | Prepared |
| 5 | Merge [PR 4](https://github.com/DerTrolli/frame-cord/pull/4): installer and launcher now, welcome screen and helper start fix with the next version | 1 | Owner: merge, choice 2. **`tools/install.sh` reaches headsets on merge** | **Ready for the owner.** Fixes are in, offline tests pass. Best after one run over SSH in a temporary home folder on the headset (can go with session A) |
| 6 | (Now part of 5) | | | |
| 7 | Move to Vesktop 1.7.3 (security fixes, Electron 45.8.2) | 1 | Owner: choice 3 | Tried: 3 of 34 patches need a small edit, our tests pass. Upstream's own checks and an ARM64 build have not run |
| 8 | [PR 9](https://github.com/DerTrolli/frame-cord/pull/9): 720p default (0035), padding (0036), right colours (0037), a stored 480p moves to 720p once (0038) | 3 | Headset result, choice 4 | Built, offline tests pass |
| 9 | One release with 5 to 8, one test round on the headset | 5, 6, 7, 8 | Owner: merge and release | |
| 10 | Window in the helper ([step 1](OVERLAY-WINDOW.md#step-1-the-window-in-the-helper-appfc-overlay)) | 2, 4 | | Rules built, wiring to do |
| 11 | Window, app side (patch 0040, [step 2](OVERLAY-WINDOW.md#step-2-the-app-side-electron-patch-0040)), then Touch and Gaze select | 6, 10 | | To do |
| 12 | Window on the headset, then default | 11 | Headset, worn | |
| 13 | Own capture helper `fc-stream` | 3 | Owner, after the trial's numbers | Only if the trial shows a clear gain |
| 14 | Game-only audio, fist-to-face mute, controller menu, README screenshots, beta | 9 | Headset for each | |

Tasks 2, 5, 6 and 7 do not wait for the headset. Task 10 can start on everything except how the buttons are read, which session B decides.

### How the drafts get to `main`

All drafts are up to date with `main` since Dec 23, and all of them merged together pass our tests ([STATUS](STATUS.md#code-that-is-not-on-main)). Order: this pull request, PR 8, PR 4, Vesktop 1.7.3, PR 9. In this order they merge without conflicts.

- **Patch numbers:** `main` ends at 0030. PR 4 has 0031 and 0032, PR 10 and PR 4 both carry 0033 (the same file, so the order of merging does not matter), PR 9 has 0035 to 0038, the window takes 0040.
- **Two choices are built as commits of their own**, so that a "no" is one revert: the 480p limit on battery taken out of PR 4 (choice 2), and patch 0038 in PR 9 (choice 4).
- `app/VERSION` changes only in the release step, so nothing is published early. That also makes a split of PR 4 unnecessary: on merge only the installer and launcher go out, the app part waits for the next version.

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
| 1 | May we push the fixes and rebases to the branches of PR 4, 8 and 9? | **Decided Dec 23: yes, done** |
| 2 | Drop PR 4's 480p30 limit for streams on battery? (Prepared that way, one revert puts it back) | Yes. 480p saves next to nothing, and without the padding fix it would move battery users onto the picture that is probably garbled |
| 3 | Move to Vesktop 1.7.3 with the next release? | Yes, it hardens the app's permission checks |
| 4 | People who already have 480p stored: switch them to 720p once? (Prepared that way, one revert takes it out) | Yes, otherwise the new default reaches only new users. A later choice of 480p stays |
| 5 | Pin and Block input after a restart | Off |
| 6 | Starting size of the window | 1.0 m wide, 1.2 m away, then decide in the headset |
| 7 | Close [PR 6](https://github.com/DerTrolli/frame-cord/pull/6) (replaced by STATUS) | Yes |
| 8 | When may sessions A and B run? | A first, nobody wears the headset. B needs one song |

## Speed and load: research results

Full document with sources, commands and the ranked to-do list: [PERFORMANCE.md](PERFORMANCE.md).

- There is no 480p limit in frame.24: it is only the default, and 720p and 60 fps can be picked. PR 4 had a 480p30 limit for streams started on battery; the research argues against it, so it is taken out there. **Open choice for the owner.**
- 720p costs about what 480p does (the source is always 1080p, same bitrate at 30 fps), so 720p30 should be the default (patch 0035, built).
- **Hardware Go Live has had wrong colours all along** (found Dec 23 by running the same filter here): pure red arrives as a darker red, green and blue shift, only grey is right. One more filter word fixes it (patch 0037, built) ([details](PERFORMANCE.md#wrong-colours)).
- The biggest known saving is another capture path: SteamVR's picture straight from the GPU to the encoder, reusing code from framecorder (MIT) in a helper of our own. Large job, after the trial in step 2 of the plan.
- 1080p may be possible after padding, only as far as the Discord account allows it. Not proven.

## Own SteamVR window: research results

Full document with sources, previews and test steps: [OVERLAY-WINDOW.md](OVERLAY-WINDOW.md) (its unwired code is in draft [PR 8](https://github.com/DerTrolli/frame-cord/pull/8)). Read it before touching the overlay.

- Today the overlay is only a tab in the SteamVR menu, so it is not visible during a game.
- Verdict: finish our own overlay and reuse what Frametop and Frame Dock learned about lasers inside games, rather than building on another project.
- Order: (0) do not let the helper start SteamVR, (1) a small probe on the Frame (can an overlay read the D-pad and grab button during a game?), then the floating window in the helper, (2) app side as Electron patch 0040 with its own keyboard, a clean quit and an entry in SteamVR's app list, (3) Touch and Gaze select know the new overlays, (4) headset tests, (5) make it the default.
- Controls the owner decided (Dec 23): the window is open when Frame Cord starts; a double press down on the left D-pad hides and shows it; a pinned window stays on the double press but locks (no buttons, no moving or resizing), and a Block input button also stops clicks while locked; corner resizing, grab button plus stick to move; the X is always there and only closes the program, after "Are you sure you want to close Frame Cord?" (ending a call); Mute and Full mute on the raised left wrist, only during a call, in every state of the window. Details and the tracked-hand equivalents are in section 2 of the document.
- Not built yet: the window itself. `window.hpp` and `strips.hpp` are unit tested but not wired in. Step 0 is done.
- Mute, deafen and leave already work without any window: the app listens on `$XDG_RUNTIME_DIR/vesktop.sock` for `run-shortcut toggleMute` and the like (from the code). So the fist gesture does not have to wait for the window.
- **Still open** (section 6 of the document, which also lists what is verified, what is assumed and what the first headset test must answer): whether pin and Block input survive a restart (planned: off) and the starting size. The owner confirmed that the next double press unlocks and that Block input works only once the window is locked.

## Unproven assumptions to check

Checked Dec 23 by reading the sources and running what runs without a headset. The full tables are in the two research documents.

| Assumption | Decides | Verdict |
| --- | --- | --- |
| 480p is garbled today, padding fixes it and does not break 720p | PR 9 | **Very likely, only testable on the headset** (session A). The driver and ffmpeg sources agree with it, and the hand-recording work saw the same fault and the same cure at a width of 1056 |
| The stream's colours are right | A new patch | **Refuted** by running the filter here. That the headset shows it too: session A |
| framecorder's capture path is clearly cheaper than camera plus ffmpeg | Whether to build our own capture helper | **Only testable on the headset** (session A). Its 5 to 7 % is for another source, with sound |
| Where the renderer's cost is today | What to slim | **Only testable on the headset**, worn, with PR 9's usage log |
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
| Other frame rates than 30 and 60, sizes above 720p | Capped in frame.4 to protect the game. 1080p is being looked at again ([PERFORMANCE](PERFORMANCE.md#1080p)). |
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
