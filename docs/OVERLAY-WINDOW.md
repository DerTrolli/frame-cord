# Discord in its own SteamVR window

Goal: use Frame Cord outside the SteamVR menu, also inside a running game, the way XSOverlay works on a PC. It must cost little CPU, GPU and battery, and it must be clear how to call it, move it and get rid of it.

Written 2026-12-23. This is the place to start for anyone who continues the overlay. How the existing overlay works is in [ARCHITECTURE.md](ARCHITECTURE.md), "SteamVR overlay".

## 1. Where we stand

**Is it still locked to the SteamVR menu? Yes.** The overlay on `main` (frame.24) is a dashboard tab, and SteamVR shows dashboard tabs only while its menu is open.

| Part | State |
|---|---|
| Discord as a tab in the SteamVR menu, with a call bar under it (Mute, Deafen, Leave, Restart) and SteamVR's keyboard | Built and tested against a mock. Opt-in: `FRAME_CORD_OVERLAY=1`. |
| Tab started on a real Frame over SSH (phase 1, frame.18) | Done on 2026-12-14: 0.29 ms per submitted frame, the compositor survived. |
| Looking at it and using it in the headset | **Not verified.** Neither phase has a recorded in-headset test. |
| Rules for the floating window: laser, moving, wrist, view check, settings (`app/fc-overlay/src/window.hpp`) | Written, unit tested. **Not wired into the helper.** |
| New button rows in the Trolli Tools style (`strips.hpp`, `labels.hpp`) | Written, unit tested. **Not wired in.** They will replace `bar.hpp`. |
| The floating window itself, wrist buttons, keyboard for use in a game | **Not built.** |

Nothing in this branch changes how the released app behaves.

## 2. What it should look like

These are drawings, not headset pictures. The button rows are rendered by the real code.

| In a game | Calling it from the wrist |
|---|---|
| ![Window in a game](overlay-window/in-game.png) | ![Wrist buttons](overlay-window/wrist.png) |
| **From the SteamVR menu** | **Typing in a game** |
| ![Pop out in the menu tab](overlay-window/menu-tab.png) | ![Keyboard inside the window](overlay-window/keyboard.png) |

- **Show and hide.** "Pop out" in the menu tab, or Show on the wrist buttons. Hide on the window's bar or on the wrist. The window starts hidden.
- **Wrist buttons.** Show/Hide and Mute, on the left wrist. They appear only when the wrist is turned to the face and looked at, and are pressed with the other hand's laser.
- **Move.** Hold Move with the trigger or a pinch and the window follows the laser. It stays level and turns to the head. The stick moves it nearer or farther (0.3 to 4 m). A press shorter than 0.15 s does not move it.
- **Size.** Smaller and Bigger, in steps of 15 %, from 0.5 to 2.6 m wide.
- **Place.** It stays where it was put. When shown again it opens in the old place if that is still in front and in reach, otherwise straight ahead.
- **Never fixed to the head.** Trolli rejected a head-locked display (removed in frame.21).

## 3. Can we build on an existing project?

**Verdict: finish our own overlay, and reuse what others learned about lasers in games.** None of the projects below shows Frame Cord by itself as a light window. The two that can show any app run a whole desktop session for it. Our helper already draws Discord, has input and a call bar, and can stop painting when nobody looks.

MIT and GPL-3.0 code can both go into Frame Cord (GPL-3.0), with credit and the licence text in the third-party notices.

| Project | Solves | Last commit seen | Could show Frame Cord as is? | Licence |
|---|---|---|---|---|
| [Frametop](https://github.com/Frametop/frametop) | KDE desktop and floating app windows on the Frame, input inside games, hands, gaze | 2026-12-22 | By its design yes, as a flat window, but only with its whole desktop. Not tried. | MIT |
| [WayVR](https://github.com/wayvr-org/wayvr) | Desktop and app windows in VR, Frame build | 2026-12-21 | By its design yes, inside its desktop session. Not tried. Its docs warn against running it with the KDE desktop. | GPL-3.0 |
| [Frame Dock](https://github.com/guix8/framedock) | Wrist panel, dock, browser and own keyboard, used in games | 2026-11-26 | No. Its browser could open Discord's website, without Frame Cord's streaming. Closest to our design. | MIT |
| [WristXR](https://github.com/EncidXVII/WristXR) | Windows from the wrist, "Game input stays yours" | 2026-12-14 | Frame support is experimental. Not tried. | GPL-3.0 |
| [framecorder](https://github.com/coah80/framecorder) | Recorder with its own SteamVR menu tab | 2026-11-29 | No. Good example of a cheap tab: redraws only on change, sleeps when hidden (its README claims under 1 % of a core). | MIT |
| [sergulath](https://github.com/kein5/sergulath) | Command line tool to capture and test SteamVR overlays | 2026-12-24 (UTC) | No. Useful for start tests over SSH. | MIT |
| [frame-perf-overlay](https://github.com/sasaken1102r/frame-perf-overlay) | Performance panel on wrist or head | 2026-12-13 | No | MIT |
| [react-electron-openvr](https://github.com/imagitama/react-electron-openvr) | Electron to OpenVR packages | June 2026 | No. Our helper already covers this. | MIT |
| [SteamVR-Discord-Overlay](https://github.com/Larsundso/SteamVR-Discord-Overlay) | Shows who is in the voice channel | April 2026 | No | None stated that we can use |

## 4. Findings that shape the design

Findings marked **(theirs)** come from other projects' documents and have not been checked by us on a headset.

**Laser and buttons inside a game**

1. **(theirs)** `VROverlayFlags_MakeOverlaysInteractiveIfVisible` turns on SteamVR's laser during a game, but it also takes the controllers away from the game. So it is set on one overlay, only while a hand points at it, with a short delay after it leaves. [Frametop, "Visibility and VR games"](https://github.com/Frametop/frametop/blob/main/docs/design.md#visibility-and-vr-games). [Frame Dock](https://github.com/guix8/framedock) uses the same approach.
2. Our addition: the laser must rest on the window for 0.15 s, moving slower than 1 m/s, so that swings in a rhythm game do not take the controllers. It holds for 0.3 s after leaving, and a held button keeps it. The unit test covers simulated swings only.
3. **(theirs)** The laser starts at the controller's `tip`, about 40 degrees below the controller's own axis. `GetComponentStateForDevicePath` fails while a game runs, `GetComponentState` works. (Frametop, same documents.)
4. Our hand tracking driver moves `/pose/tip` while running, for gaze and touch. So read the laser from an IVRInput pose action on `/user/hand/*/pose/tip`, as WayVR does, and fall back to the render model's tip. An overlay reading that action during a game on the Frame is **not verified yet**. An earlier test of ours read the trigger as "not ready" that way.
5. **(theirs)** Set each overlay's mouse scale to its texture size, and do not rely on `SetOverlayIntersectionMask`. Grab with the trigger, because some games keep the grip.
6. Taking input through global action set priorities is an experimental SteamVR developer setting, so we avoid it.
7. SteamVR 2.19 no longer interrupts laser dragging on grip presses or short tracking loss, and 2.18 improved focus for grab and resize handles. [2.19](https://gamingonlinux.com/2026/12/steamvr-2-19-is-out-now-with-better-streaming-quality), [2.18](https://www.gamingonlinux.com/2026/10/steamvr-2-18-brings-linux-fixes-steam-frame-improvements-new-aurora-environment/).

**Keyboard**

8. **(theirs)** With the menu closed, SteamVR's keyboard opened but was not drawn. Placing it by hand shows it, but SteamVR moves it again and takes the laser. So the floating window needs its own keyboard, and the menu tab keeps SteamVR's.

**Stability**

9. Never use `SetOverlayRaw`. It crashed the Frame's compositor (DECISIONS, 2026-12-14). Use Vulkan `SetOverlayTexture`.
10. Never scan overlay handles, only `FindOverlay` by key. A scan in our touch helper froze head tracking and passthrough.
11. **(theirs)** The compositor can crash when an overlay app quits while the headset leaves standby. Clear the textures, destroy the overlays, wait 200 ms, only then free the images, and make no SteamVR calls after `VR_Shutdown`. Our helper waits 150 ms today.
12. **Possible problem in our current helper.** [framecorder's README](https://github.com/coah80/framecorder#readme) says that connecting as an overlay app can start SteamVR's server, and that a server started this way leaves the headset stuck on passthrough. The helper connects as `VRApplication_Overlay` without checking first. ARCHITECTURE.md says this "never starts SteamVR", but `openvr.h` promises that only for `VRApplication_Background`. Fix: connect once as `VRApplication_Background`, and give up with exit code 3 if that fails. **Not verified on our side, not fixed yet.** Do this before any new headset test.

**Cost**

13. Today the page is painted at up to 30 frames per second and copied through shared memory. It already stops when the tab is hidden.
14. Dmabuf import into Vulkan works on the Frame's GPU according to [framecorder's docs](https://github.com/coah80/framecorder/blob/main/docs/how-it-works.md), and Frametop hands dmabufs to SteamVR. Electron's shared-texture offscreen mode might then remove the copies. Whether our Electron version delivers dmabufs on the Frame is **not verified yet**. Measure the current cost first.

General reference: [Valve's overlay overview](https://github.com/ValveSoftware/openvr/wiki/IVROverlay_Overview) and the pinned `openvr.h` v2.18.4.

## 5. The plan

### Step 0: safe start
Add the background check from finding 12, with a mock test for "SteamVR is not running". Draft [PR 4](https://github.com/DerTrolli/frame-cord/pull/4) also changes how the helper is started, so merge or rebase around it.

### Step 1: the window in the helper (`app/fc-overlay`)
- Replace `bar.hpp` with `strips.hpp`. The menu bar grows from 512 to 640 pixels and from 0.56 to 0.70 m, so existing tests for size and colour change.
- New overlays, created after the existing ones so that handle numbers in the mock stay the same: `framecord.window`, `framecord.windowbar` (1024x96), `framecord.wrist` (256x96, about 10 cm wide).
- The window uses the same Vulkan image as the menu tab. No second copy of the page.
- Connect the rules in `window.hpp`: `Aim` decides about the laser, `Grab` moves, `open_pose` places, `wrist_seen` shows the wrist buttons.
- A move ends when the button is released over any of our overlays, when the hand is lost for over 1 s, or when the window is hidden.
- Default bindings for `frame_controller`, `fht_hand`, `knuckles`, `oculus_touch` and `ft_pointer`.
- Loop times: 11 ms while in use, about 33 ms while shown, 100 ms while hidden.
- Options: `--no-window`, `--no-wrist`, `--wrist left|right`, `--window-open`, `--state PATH`. Settings are kept in `~/.config/frame-cord/overlay-window.conf`.
- The mock needs mouse events for the new overlays, scripted head and hand poses, and pose actions.

### Step 2: the app side (Electron patch 0040)
- New line from helper to app: `{"t":"surface","s":"win"|"tab"}`, so the app knows which keyboard to use.
- Keyboard inside the page, German and English layout. It opens when a text field gets focus, shrinks Discord's area and types through the existing `typeText` path.
- Paint only if the tab is visible, or if the window is open, in view and the headset is not in standby.
- Environment: `FRAME_CORD_OVERLAY_WRIST=left|right|off`, `FRAME_CORD_OVERLAY_WINDOW=1`.
- Patch numbers in use elsewhere on 2026-12-23: 0030 to 0032 in PR 4 (`main` has its own 0030) and 0035 in the performance work.

### Step 3: Touch and Gaze select (in `frame-hand-tests`)
Both find overlays through a fixed list of keys (`touch/touchd/touchd.cpp` and `gazehit`). Add `framecord.dashboard`, `framecord.callbar`, `framecord.window`, `framecord.windowbar` and `framecord.wrist`. Move must answer to a pinch only, never to touch.

### Step 4: tests on the headset
See section 7.

### Step 5: make it the default
Drop the opt-in once step 4 has passed. Then update README, STATUS, DECISIONS and ARCHITECTURE.

**Later, not part of this:** resizing with two hands, a shared-texture path without copies, and mute by holding a fist close to the face. The fist gesture waits for the result of `fc-input-probe`.

## 6. Open choices

| Choice | Recommendation | Alternative |
|---|---|---|
| How to call the window in a game | Wrist buttons. They need no controller button and are meant to work with tracked hands too. | A controller button combination (WayVR uses left bumper + View), or only from the SteamVR menu |
| Which wrist | Left. Frame Dock also uses the left wrist, so they would overlap if both are installed. | Right, or off |
| Starting size | 1.0 m wide, 1.2 m away, slightly below eye height | Decide in the headset |

Trolli has not decided any of these yet. The first one is being asked separately. Record the answers in DECISIONS.md.

## 7. Testing

**Offline, without a headset**

```
PARTS=window app/tests/overlay.sh <patched source dir>   # rules and button rows, needs only g++ and curl
app/tests/overlay.sh <patched source dir>                # everything for the overlay
```

To look at the button rows, build `app/tests/overlay/window-test.cpp` and give it a directory. It writes each row there as a picture. `app/fc-overlay/tools/gen-labels.py` makes `labels.hpp` again after a label changes.

Results on 2026-12-23: the window part passed 177 of 177 checks, and the unchanged helper passed its 20 tests on a software Vulkan driver. The Electron parts passed in GitHub's checks on [PR 8](https://github.com/DerTrolli/frame-cord/pull/8) (21 of 21). The ARM64 build is skipped on pull requests, so it has **not been run** for this branch.

**On the Frame, over SSH, before anyone puts it on.** Announce it first, and never run it during a game.

```
pgrep -x vrserver && pgrep -x vrcompositor               # SteamVR must already run
FRAME_CORD_OVERLAY=1 FRAME_CORD_STOP_AFTER=60 ~/.local/bin/frame-cord
grep -i -E 'overlay|helper' ~/.local/share/frame-cord/app.log | tail -40
pgrep -x vrcompositor                                    # same number as before: it did not crash
```

The overlay also needs the gamescope session's environment, which a plain SSH shell may not have. The app log says whether the overlay started. Once step 1 exists, add `FRAME_CORD_OVERLAY_WINDOW=1` so that the window opens by itself.

**In the headset, only after that passed.** One instruction at a time, each run limited in time:

1. Menu tab: picture, laser position, click, scroll, keyboard, call bar.
2. Pop out, close the menu: the window stays, and it can be moved, resized and hidden.
3. In a game: the game keeps its controllers until a hand rests on the window, and gets them back afterwards.
4. Wrist buttons with controllers, then with hand tracking.
5. Typing in a game.
6. CPU use and battery draw with the window hidden, shown, and out of view.

## 8. Files

| Path | What |
|---|---|
| `app/fc-overlay/src/fc-overlay.cpp`, `vkup.hpp`, `bar.hpp` | The helper as released |
| `app/fc-overlay/src/window.hpp` | Rules for the floating window (new, not wired in) |
| `app/fc-overlay/src/strips.hpp`, `labels.hpp` | New button rows and label pictures (new, not wired in) |
| `app/fc-overlay/tools/gen-labels.py`, `fonts/` | Makes the labels from the Inter font (SIL Open Font License, `fonts/OFL.txt`) |
| `app/tests/overlay/window-test.cpp` | Unit test for the new parts |
| `app/patches/0024`, `0025`, `0029` | Electron side of the released overlay |

Credits: the approach to lasers in games comes from Frametop and Frame Dock (both MIT), and the wrist position from Frame Dock. No code was copied from them so far.
