# Roadmap

Priorities as of Dec 23, 2026, including the two research tracks the owner asked for (speed, and Discord's own VR window).

## Goal

Discord on the Steam Frame that just works without a PC or the desktop: start the headset, Discord is there, join a call with the headset's mic and speakers, and Go Live with the game and its sound, in a window you can place yourself. A polished product that friends can install with one line.

Within the owner's projects, hand tracking comes first and Frame Cord after it.

## Next, in order

1. **Get a confirmed baseline and check the encoder.** Read the installed version on the headset (not verified since frame.23). Then step 1 of the [measurement plan](PERFORMANCE.md#measurement-plan) (nobody wears the headset, about 4 minutes), which shows whether 480p is garbled today and whether [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) may be merged.
2. **Make it faster and lighter** (research below). Then steps 2 and 3 of the plan: a framecorder trial, and one live stream with the owner.
3. **Discord's own SteamVR window.** See the research below. Phases 1 and 2 of the overlay exist behind `FRAME_CORD_OVERLAY=1` and have never been used by hand in the headset.
4. **Ready for friends** ([PR 4](https://github.com/DerTrolli/frame-cord/pull/4), frame.25): welcome screen, friendlier installer, `install.sh --check`, friend README. It has merge conflicts with `main` and must be renumbered and re-tested; merging publishes it.
5. **Game-only audio** in Go Live (see known bugs).
6. **Fist-to-face mute, then a controller menu** (wishes below). Needs the worn input probe first.
7. README screenshots, then call it beta.

## Speed and load: research results

Full document with sources, commands and the ranked to-do list: [PERFORMANCE.md](PERFORMANCE.md).

- There is no 480p limit in frame.24: it is only the default, and 720p and 60 fps can be picked. PR 4 would add a 480p30 cap for streams started on battery; the research argues against it. **Open choice for the owner.**
- 720p costs about what 480p does (the source is always 1080p, same bitrate at 30 fps), so 720p30 should be the default (patch 0035, built).
- The biggest known saving is another capture path: SteamVR's picture straight from the GPU to the encoder, reusing code from framecorder (MIT) in a helper of our own. Large job, after the trial in step 2 of the plan.
- 1080p may be possible after padding, only as far as the Discord account allows it. Not proven.

## Own SteamVR window: research results

Full document with sources, previews and test steps: [OVERLAY-WINDOW.md](OVERLAY-WINDOW.md) (its unwired code is in draft [PR 8](https://github.com/DerTrolli/frame-cord/pull/8)). Read it before touching the overlay.

- Today the overlay is only a tab in the SteamVR menu, so it is not visible during a game.
- Verdict: finish our own overlay and reuse what Frametop and Frame Dock learned about lasers inside games, rather than building on another project.
- Order: (0) do not let the helper start SteamVR, (1) a small probe on the Frame (can an overlay read the D-pad and grab button during a game?), then the floating window in the helper, (2) app side as Electron patch 0040 with its own keyboard, a clean quit and an entry in SteamVR's app list, (3) Touch and Gaze select know the new overlays, (4) headset tests, (5) make it the default.
- Controls the owner decided (Dec 23): the window is open when Frame Cord starts; a double press down on the left D-pad hides and shows it; a pinned window stays on the double press but locks (no buttons, no moving or resizing), and a Block input button also stops clicks while locked; corner resizing, grab button plus stick to move; the X is always there and only closes the program, after "Are you sure you want to close Frame Cord?" (ending a call); Mute and Full mute on the raised left wrist, only during a call, in every state of the window. Details and the tracked-hand equivalents are in section 2 of the document.
- Not built yet: the window itself. `window.hpp` and `strips.hpp` are unit tested but not wired in.
- **Still open** (section 6 of the document, which also lists what is verified, what is assumed and what the first headset test must answer): whether pin and Block input survive a restart (planned: off) and the starting size. The owner confirmed that the next double press unlocks and that Block input works only once the window is locked.

## Unproven assumptions to check

| Assumption | Decides | How to check |
| --- | --- | --- |
| Padding fixes the 480p picture and does not break 720p on the real encoder | PR 9 | [Measurement plan](PERFORMANCE.md#measurement-plan) step 1, headset unworn |
| framecorder's capture path is clearly cheaper than camera plus ffmpeg | Whether to build our own capture helper | Step 2 |
| Where the renderer's cost is today | What to slim | Step 3, worn |
| An overlay can read the D-pad and grab button during a game | The window's controls | A small probe on the Frame ([OVERLAY-WINDOW](OVERLAY-WINDOW.md), step 1, findings B, C, G) |
| The laser can be aimed from the `pose/tip` action during a game | Using the window in a game | Probe, worn ([finding 4](OVERLAY-WINDOW.md#4-findings-that-shape-the-design)) |
| Connecting as an overlay can start SteamVR and leave the headset on passthrough | Safety fix before any overlay test | Read `openvr.h` and the helper, then fix first (step 0) |
| Accidental double ring pinches with tracked hands are rare | Whether the hand gesture can be used | Worn test |
| A SteamVR app-list entry shows up under Launch Apps | How Frame Cord is started again after X | Headset |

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
