# Roadmap

Priorities as of Dec 23, 2026. The owner asked for two research tracks first (speed, and Discord's own VR window); their results fill the marked places below.

## Goal

Discord on the Steam Frame that just works without a PC or the desktop: start the headset, Discord is there, join a call with the headset's mic and speakers, and Go Live with the game and its sound, in a window you can place yourself. A polished product that friends can install with one line.

Within the owner's projects, hand tracking comes first and Frame Cord after it.

## Next, in order

1. **Get a confirmed baseline.** Read the installed version on the headset (not verified since frame.23), update to the newest release, and check voice, Go Live at the default 480p30 and at 720p30 with someone watching. 480p may be broken ([STATUS](STATUS.md#known-bugs-and-risks)).
2. **Make it faster and lighter.** See the research below. The known biggest cost is the renderer, about 53 % of a core while streaming.
3. **Discord's own SteamVR window.** See the research below. Phases 1 and 2 of the overlay exist behind `FRAME_CORD_OVERLAY=1` and have never been used by hand in the headset.
4. **Ready for friends** ([PR 4](https://github.com/DerTrolli/frame-cord/pull/4), frame.25): welcome screen, friendlier installer, `install.sh --check`, friend README. It has merge conflicts with `main` and must be renumbered and re-tested; merging publishes it.
5. **Game-only audio** in Go Live (see known bugs).
6. **Fist-to-face mute, then a controller menu** (wishes below). Needs the worn input probe first.
7. README screenshots, then call it beta.

<!-- RESEARCH-PERF: filled from the "Make Frame Cord faster and lighter" research -->
## Speed and load: research results

_Pending: that research was still running when this was written._

<!-- RESEARCH-OVERLAY: filled from the "Give Discord its own SteamVR window" research -->
## Own SteamVR window: research results

Full document with sources, previews and test steps: [docs/OVERLAY-WINDOW.md](https://github.com/DerTrolli/frame-cord/blob/claude/project-thread-1k1xzo/docs/OVERLAY-WINDOW.md) (draft [PR 8](https://github.com/DerTrolli/frame-cord/pull/8); once merged it is `docs/OVERLAY-WINDOW.md`). Read it before touching the overlay.

- Today the overlay is only a tab in the SteamVR menu, so it is not visible during a game.
- Verdict: finish our own overlay and reuse what Frametop and Frame Dock learned about lasers inside games, rather than building on another project.
- Order: (0) do not let the helper start SteamVR, (1) floating window in the helper, (2) app side as Electron patch 0040 with its own keyboard, (3) Touch and Gaze select know the new overlays, (4) headset tests, (5) make it the default.
- Not built yet: the window itself. `window.hpp` and `strips.hpp` are unit tested but not wired in.
- **Open choice for the owner:** how to call the window in a game (recommended: buttons on the left wrist), which wrist, starting size.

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
| 1080p or higher Go Live, other frame rates than 30 and 60 | Capped to 480p or 720p at 30 or 60 fps to protect the game (frame.4). The speed research may change the default. |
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
