# Discord in its own SteamVR window

Goal: use Frame Cord outside the SteamVR menu, also inside a running game, the way XSOverlay works on a PC. It must cost little CPU, GPU and battery, and it must be clear how to call it, move it and get rid of it.

Written 2026-12-23, controls changed the same day after Trolli's feedback. This is the place to start for anyone who continues the overlay. How the existing overlay works is in [ARCHITECTURE.md](ARCHITECTURE.md), "SteamVR overlay".

## 1. Where we stand

**Is it still locked to the SteamVR menu? Up to frame.25, yes.** It is a dashboard tab, and SteamVR shows dashboard tabs only while its menu is open. The window is now built in the helper and in the app (beta, off until switched on) and works against a mock of SteamVR. The owner used it once on Dec 24 with 0.26.0, with faults ([what they saw](STATUS.md#0260-on-the-headset)). What the later versions showed on the headset is in [STATUS](STATUS.md#0290-on-the-headset).

| Part | State |
|---|---|
| Discord as a tab in the SteamVR menu, with a call bar under it (Mute, Deafen, Leave, Restart) and SteamVR's keyboard | Built and tested against a mock. Opt-in: the setting "SteamVR window" (beta), or `FRAME_CORD_OVERLAY=1`. |
| Tab started on a real Frame over SSH (phase 1, frame.18) | Done on 2026-12-14: 0.29 ms per submitted frame, the compositor survived. |
| Looking at it and using it in the headset | **Not verified.** Neither phase has a recorded in-headset test. |
| The floating window and the wrist buttons in the helper (step 1): laser, moving, resizing, double press, pin, lock, Block input, the X with its question, state after a restart | Built Dec 24, tested against a mock with scripted head, hands and buttons. The owner used it once on Dec 24 with 0.26.0, with faults ([what they saw](STATUS.md#0260-on-the-headset)). |
| New button rows in the Trolli Tools style (`strips.hpp`, `labels.hpp`) | In use, also for the call bar in the menu tab. |
| The app side (step 2, patch 0043): the setting, a keyboard inside the window, leaving the call before closing, protection after a bad run, `install.sh --window-check` | Built Dec 24, tested against the mock with real Electron. Used on the Frame that day as part of 0.26.0; the protection after a bad run and the call's end before closing were **not verified** there. |
| Steam's keyboard, or the installed one, in the window (step 6, patch 0044, for 0.27.0) | Built Dec 24, tested against the mock with real Electron. On the headset (Dec 27) a field in Frame Cord brought Steam's own, **not the installed one** ([what we know](STATUS.md#0290-on-the-headset)) |

## 2. What it should look like

Trolli described these controls in several messages on 2026-12-23. They follow XSOverlay (which Trolli uses on PC) and Steam's own windows. The pictures are drawings, not headset pictures. The buttons and corner marks are rendered by the real code.

| Open and close | During a call |
|---|---|
| ![Window in a game](overlay-window/in-game.png) | ![Wrist buttons](overlay-window/wrist.png) |
| **Move** | **Resize** |
| ![Carrying the window](overlay-window/move.png) | ![Pulling a corner](overlay-window/resize.png) |
| **Locked above a game** | **Close Frame Cord** |
| ![Locked window above a game](overlay-window/locked.png) | ![Question after the X](overlay-window/close.png) |
| **Typing in a game** (Frame Cord's own keyboard) | **From the SteamVR menu** |
| ![Keyboard inside the window](overlay-window/keyboard.png) | ![Pop out in the menu tab](overlay-window/menu-tab.png) |

| Action | Controllers | Tracked hands |
|---|---|---|
| Show, hide, lock or unlock the window, in a call or not | Press down on the left D-pad twice, quickly | Touch thumb and ring finger of the left hand twice, quickly |
| Move | Point at the window, hold the grab button | Pinch the frame around the window and hold it. Or point at the window, make a fist and hold it |
| Nearer or farther while moving | Stick of the same hand: forward is away, back is closer. Pushing and pulling the hand works too. | Push and pull the hand (the window goes 3 times as far). The hand counts against the head, so walking and turning around only carry the window along |
| Resize | Pull a corner with the trigger | Pull a corner with a pinch |
| Pin, Block input, X, Yes, No, clicks in Discord | Trigger | Pinch |
| Wrist buttons (Mute, Full mute) | Other hand's laser and trigger | Other hand's laser and pinch |

The rules, as tested in `window.hpp`:

- **Start:** the window is open when Frame Cord starts.
- **Double press:** see the table. A pinned window is locked in place instead of hidden. Trolli's example is Beat Saber: the window hangs out of the way above, can be read by looking up, and cannot be touched by accident.

  | State | Pin, Block input, X, corners | Move with grab, frame or fist | Clicks in Discord | Double press |
  |---|---|---|---|---|
  | Open | visible | yes | yes | hides it |
  | Hidden | gone | no | no | shows it |
  | Open and pinned, Block input on or off | visible | yes | yes | locks it |
  | Locked | gone | no | yes | unlocks it |
  | Locked with Block input | gone | no | no | unlocks it |

- **Block input:** can be switched on only while the window is pinned, and works only once it is locked. Our laser then never comes on for the window, so the game keeps the controllers.
- **While a game runs** the laser column is stricter in every state: hands that play never get it, calm hands that rest on the picture for 0.6 s do, and without the laser nothing of ours takes the mouse ([section 9](#a-game-that-is-being-played)). With the Steam menu open the window is used as without a game.
- **Tracked hands:** the same table. While a hand points at the window, a thin line runs around it, 2.2 % of the window's width outside the picture. It turns orange when the laser is on it: a pinch there takes the window, and opening the fingers lets it go. It can be taken up to 8 % of the width outside the picture, but not at a corner, which resizes. A pinch that begins in the picture stays Discord's, wherever it goes. Asked for by the owner on Dec 26: in hand tracking mode nothing said how to move the window. **Not tried on a headset.** Controllers get no frame: they have the grab button, and it would take them from a game more often. A fist or a pinch never moves a locked window. A double ring pinch by accident unlocks it, so that risk matters most here.
- **Way out:** "Show window" in Frame Cord's settings (in the flat window in Steam's menu) shows and unlocks the window, in case the double press cannot be read; "Put window back" closes it. Where the SteamVR menu has a Frame Cord tab (only without a flat window, or when asked for), its Pop out button does the same. While the window is locked, that button says "Unlock".
- **After a restart:** pin, lock and Block input are off, and the window opens in front, because its old place may no longer make sense. Size and distance are kept. If only the helper restarts while the app keeps running, it gets everything back, place included, so nothing jumps in front of a running game.
- **Wrist buttons:** Mute and Full mute (Discord's Deafen) on the back of the left hand, facing outward, turned in quarter turns so that the text stands upright. They are fixed there: nothing moves them, a grab with the laser on them does nothing (0.27.0 let people move them, which nobody had asked for and which happens by accident; a place saved then is ignored). They work during a Discord call whenever the wrist is raised, whatever state the window is in. The double press never hides them.
- **Raised wrist:** all of these must hold for 0.2 s. The numbers are starting values, tested with made-up poses and not yet on a person.

  | Condition | To appear | To stay |
  |---|---|---|
  | Height compared with the eyes | from 0.25 m below to 0.30 m above | from 0.32 m below to 0.30 m above |
  | Distance from the eyes | under 0.8 m | same |
  | Back of the hand turned to the face, off by at most | 60 degrees | 80 degrees |
  | Head turned to the wrist, off by at most | 25 degrees | 40 degrees |

  Height is checked first, so a wrist lower than that, for example in the lap, never shows them, even when turned to the face and looked at.
- **X:** there whenever the window is open and not locked, and it does one thing: it closes the program, after asking "Are you sure you want to close Frame Cord?". It never hides or minimizes the window and does not replace the double press. Yes counts only 0.5 s after the question appears, so a double click on the X cannot answer it. No, 10 s without an answer, or a double press takes the question away. The window, the X and any call then stay as they were.
- **Closing during a call** leaves the voice channel and stops a running stream first, then quits. That is the app's part, see step 2.
- **Resize:** the shape stays the same and the opposite corner stays in place. From 0.5 to 2.6 m wide.
- **Move:** the window stays level and turns to the head, 0.3 to 4 m away.
- **Place:** it stays where it was put. When shown again it returns there if that is still in front and in reach, otherwise it opens straight ahead.
- **No Mute, Leave, Hide, Bigger or Smaller buttons and no move bar on the window.** Discord's own Mute and Leave are in the picture.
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
2. Our addition: the laser must rest on the window for 0.15 s, so that swings in a rhythm game do not take the controllers. Resting means slower than 1 m/s over 0.1 s, plus 0.02 rad of shaking times the distance; without that a window 2 m away or farther often got no laser (simulation, Dec 24). 70 ms beside the window do not start it anew. It holds for 0.3 s after leaving, 1 s after a move or a resize, and a held button keeps it. The unit test covers simulated swings only: one of 2 m/s or more never takes it. **For a game that was not enough** (Dec 26): in recorded play this rule still took the controllers about once in four minutes. Section 9 has the rule for games.
3. **(theirs)** The laser starts at the controller's `tip`, about 40 degrees below the controller's own axis. `GetComponentStateForDevicePath` fails while a game runs, `GetComponentState` works. (Frametop, same documents.)
4. Our hand tracking driver moves `/pose/tip` while running, for gaze and touch. So read the laser from an IVRInput pose action on `/user/hand/*/pose/tip`, as WayVR does, and fall back to the render model's tip. An overlay reading that action during a game on the Frame is **not verified yet**. An earlier test of ours read the trigger as "not ready" that way. With tracked hands there is no fallback, because a hand has no render model with a tip. **From the log of Dec 24:** during use it works, but SteamVR silences the action 7 to 28 ms after our laser goes on and gives it back after it goes off. So a controller then aims with the offset learned while the action spoke; a tracked hand is not rigid, so SteamVR's mouse moves on the window count as well (0.27.0).
5. **(theirs)** Set each overlay's mouse scale to its texture size, and do not rely on `SetOverlayIntersectionMask`: it works for SteamVR's laser, but not for `ComputeOverlayIntersection`, which `Aim` needs.
6. Taking input through global action set priorities is an experimental SteamVR developer setting, so we avoid it.
7. SteamVR 2.19 no longer interrupts laser dragging on grip presses or short tracking loss, and 2.18 improved focus for grab and resize handles. [2.19](https://gamingonlinux.com/2026/12/steamvr-2-19-is-out-now-with-better-streaming-quality), [2.18](https://www.gamingonlinux.com/2026/10/steamvr-2-18-brings-linux-fixes-steam-frame-improvements-new-aurora-environment/).

**D-pad double press and grab button during a game**

These findings are lettered so that the numbers around them stay the same.

- **A. The D-pad is on the left controller only**, with its own `dpad_down` click. [Valve's Frame input page](https://partner.steamgames.com/doc/steamhardware/steamframe/input).
- **B. Whether an overlay can read it during a game is not settled.** WayVR reads its open and close buttons as normal SteamVR actions, without taking them from the game ([input.rs](https://github.com/wayvr-org/wayvr/blob/main/wayvr/src/backend/openvr/input.rs)). Frametop's authors write that SteamVR input reaches only the app that has input focus, so a background app gets nothing ([design-session.md](https://github.com/Frametop/frametop/blob/main/docs/design-session.md)). Our own trigger test also read nothing. This has to be tried on the Frame first.
- **C. (theirs) There is a second way that works during games.** SteamVR's controller settings page gets live button states over a local web socket (127.0.0.1:27062). Frametop uses it for its double click gesture, and its voice typing listens to D-pad down this way ([vrws.py](https://github.com/Frametop/frametop/blob/main/input/vrws.py), MIT). It is undocumented, so a SteamVR update could break it. Frametop measured about 160 messages a second, so our cost must be measured. SteamVR sometimes does not answer a request, so ask again after a second of silence.
- **D. The game gets the press too**, in both ways. The only way to keep it from the game is SteamVR's experimental "overlay input overrides" setting. That would take every D-pad down press from the game, also single ones, so we do not use it. [Valve's discussion](https://github.com/ValveSoftware/openvr/issues/1236).
- **E. It can clash with a game.** A game that uses D-pad down reacts to both presses. Games without a Frame binding fall back to their Touch binding, where Valve puts Y on D-pad left, up and right. That leaves D-pad down for X, but Valve's page does not say so. The button must therefore be changeable, in SteamVR's binding page or in our settings. Games have not been checked one by one.
- **F. It matches XSOverlay.** Its default on Index controllers is a double tap on the left A button, and pinned overlays stay visible when its layout mode closes. [VRChat wiki](https://wiki.vrchat.com/wiki/Community:XSOverlay).
- **G. (theirs) The grab button may not reach us during a game.** Frame Dock tells its users to grab with the trigger because "some games keep the grip to themselves", and it stops a grab when SteamVR withholds the button. While the laser is on, SteamVR's actions go quiet for overlay apps, and a grab always happens with the laser on. **So the web socket comes first for grab**, the SteamVR action second (changed Dec 23). If neither works, the window cannot be moved, only put back in front from the settings. (Up to 0.27.0 holding the trigger on the window's edge moved it as well until a grab button had worked once. Taken out in 0.27.1: the grab button worked on Dec 24, and a slow click at the edge of Discord carried the window away.) If the button is read past SteamVR's laser, a game may react to it as well, for example by picking something up.
- **H. Tracked hands already send matching buttons.** Our hand driver turns a fist into grip, and its table for Frame controllers turns D-pad down into a left ring finger pinch ([fht_hand_remapping.json](https://github.com/DerTrolli/trolli-hand-tracking/blob/main/drivers/steamvr/fht/resources/input/fht_hand_remapping.json)). How often a double ring pinch happens by accident, and whether the laser stays steady while making a fist, is **not verified yet**. If it misfires, the fallback is Show window in Frame Cord's settings. The driver calls it a fist once middle, ring and little finger are 70 % closed (`grip_on` in its source).

- **I. (theirs) While the window is held, the game should get neither stick nor grab.** SteamVR's laser takes the controllers from the game while it is on (finding 1), and a held window keeps it on. The press that starts the grab also falls in that time, because the laser must already rest on the window. Whether both hands are taken, and whether nothing slips through at the start and end, is **not verified yet**. The stick reaches our helper as scroll events, but only while SteamVR's laser is on one of our overlays (finding M).
- **J. Starting it from SteamVR's app list** needs an entry there. The installer makes a desktop menu entry today, not a SteamVR one. framecorder registers itself with a `.vrmanifest` file ([apps.rs](https://github.com/coah80/framecorder/blob/main/src/apps.rs)), and our Trolli Tools do the same. Whether the Frame then lists it under Launch Apps is **not verified yet**. The fallback is to add Frame Cord to Steam as a non-Steam app. **Update Dec 23:** SteamVR's "Launch a program" list is Steam's scan of `~/.local/share/applications`, and our installer already writes an entry there. So it may need no work at all. One look in the headset settles it.
- **M. The stick did not always move the held window (the owner, Dec 26, with 0.28.0).** Up to then the helper saw it only as the scroll events of SteamVR's laser, while the grab button came from the web socket. SteamVR has one laser for both hands, and it goes to the hand that pulls its trigger, not to the one that grabs. Against the mock the window is held and no scroll event comes when that laser is the other hand's, when the window was taken just beside its edge (allowed up to 8 cm), when another overlay is in front, and for a while when it is carried fast by its edge (at 2 m/s, 5 cm from the edge, 4 of 48 came). **(theirs)** The web socket sends every component that changed, sticks included: `/input/thumbstick/x` and `y` on the Frame's controller, numbers from -1 to 1, up is positive, and the whole state after each request (Frametop, `input/vrws.py`, `game_pause.py`, `vrpad.py`, commit 0052ea5). `y` is what we need: SteamVR's scrolling turns a sideways push into up or down as well (Frametop, `docs/design-input.md`). Frametop also writes that a squeezed grip switches that hand to SteamVR's own gamepad mode while its laser is on (`docs/reference.md`). Our grab button is the grip, so this may take the laser away, too: a guess. **Which of these it was in the headset is not known**, and that the web socket delivers the stick there is **not verified by us**.
- **N. Which hands there are on the Frame (Dec 26, from the sources).** No word of hand tracking by the Frame or SteamVR itself was found; Valve's input page names one type, `frame_controller`. So "hand tracking mode" is a driver somebody installed, and what reaches us depends on it:

  | Who | Type we see | Pinch | Fist |
  |---|---|---|---|
  | Our driver (`fht_hand`), Touch and Gaze select on top of it | `fht_hand` | SteamVR's laser click | `grip` |
  | Frametop's hands | `frame_controller`, model "Frametop hand" | `trigger` | `grip`. For us they are controllers, so no frame |
  | Frametop's 3D mouse | `ft_pointer`, by default on no hand, so our laser does not come on for it | left button: `trigger` | none |
  | Anything else | a name we do not know | SteamVR's laser click | not readable: we have no name for it |

  What all have in common is the click SteamVR sends to the overlay under its laser. So the frame is an overlay of its own and needs no name of a type or a button.

**Keyboard**

8. **(theirs)** With the menu closed, SteamVR's keyboard opened but was not drawn. Placing it by hand shows it, but SteamVR moves it again and takes the laser. So the floating window got its own keyboard, and the menu tab keeps SteamVR's.

- **K. The owner wants the installed keyboard instead of ours (Dec 24):** Steam's own, or a replacement that is installed on the headset, because of layouts and sizes. **(theirs)** There are two calls. `ShowKeyboardForOverlay` is accepted on the Frame but shows nothing during a game, the plain `ShowKeyboard` does show the keyboard there. That comes from a mod in which the game itself asks ([SkyrimVR Frame Keyboard Summoner](https://github.com/Beatboxace/SkyrimVR-frame-keyboard-summoner), read only as a search result). A user report says a SteamVR beta has repaired the first call. **Not verified:** whether a helper like ours, which is not the game, may ask while a game runs, whether the laser reaches that keyboard then, and whether the game gets its controllers back when it closes. See [step 6](#step-6-steams-keyboard-in-the-window).
- **L.** Whether a replacement opens when a program asks SteamVR for the keyboard is **not verified**. On Dec 27 Full Keyboard did not open for a field in Frame Cord, but it is not known whether SteamVR was asked at all ([what we know](STATUS.md#0290-on-the-headset)). **Do not open or clone Full Keyboard's repository with Claude:** its licence forbids any use with Claude models. We need nothing from it.

**Stability**

9. Never use `SetOverlayRaw`. It crashed the Frame's compositor (DECISIONS, 2026-12-14). Use Vulkan `SetOverlayTexture`.
10. Never scan overlay handles, only `FindOverlay` by key. A scan in our touch helper froze head tracking and passthrough.
11. **(theirs)** The compositor can crash when an overlay app quits while the headset leaves standby. Clear the textures, destroy the overlays, wait 200 ms, only then free the images, and make no SteamVR calls after `VR_Shutdown`. Our helper waits 150 ms after hiding and again 150 ms after destroying, and frees the images after that, so it already meets this.
12. **Fixed Dec 23.** [framecorder's README](https://github.com/coah80/framecorder#readme) says that connecting as an overlay app can start SteamVR's server, and that a server started this way leaves the headset stuck on passthrough. `openvr.h` promises "never starts SteamVR" only for `VRApplication_Background`. The helper and all probes now connect once as Background, and give up with exit code 3 if that fails (`app/vr-probe/src/vrconnect.hpp`). Do not try to reproduce the fault on a headset. A second gap was closed with it: after SteamVR quits, the helper waits until the server process is gone, because the app starts a new helper one second later.

**More from the sources, for whoever wires the window** (from the code, Dec 23)

- Create an overlay with an absolute position first. The touch helper of our hand tracking skips overlays that are attached to a device.
- `ComputeOverlayIntersection` hits nothing while the headset is in standby.
- A moved window can slip off the laser for a moment. Frametop puts an invisible larger overlay behind it to catch that.
- SteamVR can switch to a temporary room position. The window must not jump then.
- Outside a game, the Steam menu counts as open, so buttons read as actions may show nothing there. Test in a game.
- A process that uses SteamVR actions may read zeros from the old `GetControllerState`. So a zero from `fc-input-probe` proves nothing.

**Cost**

13. Today the page is painted at up to 30 frames per second and copied through shared memory. It already stops when the tab is hidden.
14. Dmabuf import into Vulkan works on the Frame's GPU according to [framecorder's docs](https://github.com/coah80/framecorder/blob/main/docs/how-it-works.md), and Frametop hands dmabufs to SteamVR. Electron's shared-texture offscreen mode might then remove the copies. Whether our Electron version delivers dmabufs on the Frame is **not verified yet**. Measure the current cost first.

General reference: [Valve's overlay overview](https://github.com/ValveSoftware/openvr/wiki/IVROverlay_Overview) and the pinned `openvr.h` v2.18.4.

## 5. The plan

### Step 0: safe start
**Done Dec 23** (finding 12), with mock tests for "SteamVR is not running", "SteamVR quits slowly" and "SteamVR dies". Not tried on a headset.

### Step 1: the window in the helper (`app/fc-overlay`)
**Built Dec 24**, as described here. `floating.hpp` connects everything; the details that were decided while building are in [section 9](#9-how-the-helper-does-it).

- `strips.hpp` replaces `bar.hpp`. The menu bar grows from 512 to 640 pixels and from 0.56 to 0.70 m, so existing tests for size and colour change.
- **Best before the first real test: a small probe on the Frame** (findings B, C and G): log D-pad down and grip, through a SteamVR action and through the web socket, with and without a game. The helper does not wait for the result: it tries both ways and logs which one works. **Built Dec 23:** `fc-game-probe` with `tools/game-probe.py`, which also answers whether the laser works on a test panel. How to run it: [DEVICE](DEVICE.md#session-b-buttons-and-laser-in-a-game-worn-once).
- New overlays, created after the existing ones so that handle numbers in the mock stay the same: `framecord.window`, `framecord.windowbar` (Pin, Block input and X, 512x96, under the bottom right; the question is 896x96 in the same place), `framecord.corner` (128x128, one overlay that sits at the corner nearest to the laser), `framecord.wrist` (256x96, about 10 cm wide).
- The window uses the same Vulkan image as the menu tab. No second copy of the page.
- Connect the rules in `window.hpp`: `Aim` decides about the laser, `Grab` moves, `Resize` pulls a corner, `DoublePress` and `Open` show, hide, pin, lock and block (`controls()` and `clicks()` say what may take the laser), `Quit` asks before closing, `open_pose` places, `wrist_seen` shows the wrist buttons.
- The call state for the wrist buttons already reaches the helper (`call` in the `bar` message).
- A blocked window also gets `VROverlayInputMethod_None`, so that the laser of the open SteamVR menu passes it by too. When a window locks or hides during a press or a grab, release the button in Discord and end the grab.
- The helper reports place, pin, lock and block to the app when they change, and gets them back after a helper restart.
- A grab counts only if the button goes down while the laser is on the window, so an object held in the game does not grab it. A move ends when the button is released, when the hand is lost for over 1 s or comes back pointing where the window could only follow with a leap, or when the window is hidden.
- Default bindings for `frame_controller`, `fht_hand`, `knuckles`, `oculus_touch` and `ft_pointer`.
- Loop times: 11 ms while in use, about 33 ms while shown, at most 50 ms while hidden. (100 ms could miss a quick second press when the button is read by polling. The web socket reports every change, so it has no such limit.)
- **What the wiring must keep to**, or the fixes of Dec 23 in PR 8 do not work (each rule is commented and tested there): give `Aim` one combined hit for picture, corners and button row, or it flickers between them, and call its `reset()` when the window hides or locks; ask `Grab::alive()` in every loop and call `carry()` only while the hand is tracked; use the free functions `double_press()` and `put_back()`, which also take the X question away; the menu button calls `Open::show()` while the window is hidden or locked. Two limits stay: leaning only the head toward a held window brings it closer until the head is back, and a wide window held far from its middle leaves the laser when that points steeply up or down.
- The labels are pictures of a font (Inter). Its licence ships as `LICENSE.inter.txt`.
- The laser serves one hand or both, sources disagree. The first press with the other hand may only move the laser there.
- A locked window can still stop the fingers of our Touch feature. With Block input the helper sets the window's input method to None, which any program can read with `GetOverlayInputMethod`. Touch has to respect that (step 3). During a game None alone does not mean Block input: all our panels have it while our laser is off ([section 9](#a-game-that-is-being-played)).
- Options: `--no-window`, `--no-wrist`, `--wrist left|right`, `--window-hidden`, `--state PATH`. Settings are kept in `~/.config/frame-cord/overlay-window.conf`.
- The mock has a "world" mode for this: `OPENVR_MOCK_WORLD`, described at the top of `app/vr-probe/mock/mock_openvr.cpp`.

### Step 2: the app side (Electron patch 0043)
**Built Dec 24.** How it works is in [section 10](#10-how-the-app-does-it). Not tried on a Frame.

- Off until "SteamVR window" is switched on in the settings (Frame Cord's section, beta) or `FRAME_CORD_OVERLAY=1` is set. Off means no overlay code runs in SteamVR.
- The normal flat window stays. Its pictures are copied to the helper, only while the menu tab or the window can be seen.
- A keyboard inside the page, German and English, for the floating window. The menu tab keeps SteamVR's.
- Yes after the X leaves the voice channel, then quits, so that the launcher does not start the app again.
- The window's place, pin, lock and Block input are kept and handed to a helper that was started again.
- After a run that did not end by a normal quit, a helper that crashed three times in a row, or a compositor that went away, the window stays off until it is switched on again.
- `install.sh --window-check`: the start test over SSH, one command (section 7).
- No entry of its own in SteamVR's app list: finding J says the desktop entry the installer already makes is what SteamVR lists. One look in the headset settles it.

### Step 3: Touch and Gaze select (in `frame-hand-tests`)
Both find overlays through a fixed list of keys (`touch/touchd/touchd.cpp` and `gazehit`). Add `framecord.dashboard`, `framecord.callbar`, `framecord.window`, `framecord.windowbar`, `framecord.corner`, `framecord.wrist` and `framecord.frame`. An overlay whose input method is None takes nothing: a window with Block input, which has to be skipped, or during a game any of ours while our laser is off (section 9). How Touch tells the two apart is open; one that skips both cannot use the window in a game. Corners and the frame must answer to a pinch only, never to touch. Until then Touch cannot use the window at all: it parks the hand's laser far away and does not know our overlays (from its source, Dec 26).

### Step 4: tests on the headset
See section 7.

### Step 5: make it the default
Drop the opt-in once step 4 has passed. Then update README, STATUS, DECISIONS and ARCHITECTURE.

**Later, not part of this:** resizing with two hands, a shared-texture path without copies, and mute by holding a fist close to the face. The fist gesture waits for the result of `fc-input-probe`.

### Step 6: Steam's keyboard in the window
**Built Dec 24 for 0.27.0** (asked for by the owner that day, findings K and L), tested against the mock only. On the headset (Dec 27) a field in Frame Cord brought Steam's own, **not the installed one**. Whether that was the floating window is not known ([what we know](STATUS.md#0290-on-the-headset)). Ours stays as the fallback and as a choice. How it works is in sections [9](#the-keyboard-of-a-field-in-the-window) and [10](#10-how-the-app-does-it).

1. The helper asks SteamVR for the keyboard when a field in the window is pressed: `ShowKeyboard` first, `ShowKeyboardForOverlay` with the window second.
2. A keyboard counts only when one of the known keyboard overlays is visible. SteamVR's opened event is not enough, because "accepted but not drawn" was seen elsewhere. If neither call brings one, the page's own keyboard opens.
3. A visible keyboard is one more target of the window's aim rules, so the laser stays on while a hand points at it. Hiding or locking the window, the menu tab, standby and quitting close the keyboard.

**What only the headset can answer:** whether either call draws a keyboard for a helper during a game, whether its characters arrive (ours carry our user value, a replacement may not keep it), whether `ComputeOverlayIntersection` hits another program's keyboard overlay (if not, the laser goes off there and the keyboard cannot be used in a game), where `SetKeyboardTransformAbsolute` really puts it, and whether the game gets its controllers back. Also open, because the helper only sees what `IsOverlayVisible` says: whether that is true for a keyboard that is not drawn (then nothing falls back; choose Frame Cord's own in the settings), and whether a keyboard stays open when the helper dies while it is up (kill `fc-overlay` over SSH and look).

## 6. Decided, verified, assumed, open

For whoever judges whether this can be built. "Finding" refers to section 4.

### Decided by Trolli (2026-12-23)
Record these in DECISIONS.md.

- The window opens when Frame Cord starts.
- Double press down on the left D-pad hides and shows it, in a call or not.
- A pinned window stays where it is on a double press. Its Pin, Block input and X buttons disappear and it cannot be moved or resized. Before the double press it can still be moved and used.
- The next double press unlocks it, and its buttons come back.
- Block input: the window takes no clicks while it is locked. Before that it has no effect. Trolli confirmed the table in section 2.
- The grab button moves it. The stick of the same hand moves it away (forward) or closer (back).
- Corners resize it, like Steam's windows.
- The X only closes the program, never hides the window, and disappears only while the window is locked. It asks first: "Are you sure you want to close Frame Cord?". Trolli confirmed this wording and meaning separately.
- After closing, it is started again from SteamVR's app list.
- No Mute, Leave, Hide, Bigger or Smaller buttons and no move bar on the window.
- Mute and Full mute on the left wrist, only during a call, only when the wrist is held up and turned to the face. Not from the lap. They work in every state of the window.
- Never fixed to the head.

### Verified

| What | How |
|---|---|
| Submitting the page as a Vulkan texture works on the Frame and the compositor survives | Start test over SSH, 2026-12-14 |
| `SetOverlayRaw` crashes the compositor, scanning overlay handles breaks head tracking | Happened on the Frame, 2026-12-14 |
| The released menu tab, keyboard, call bar and restart work together | Automated tests with a mock of SteamVR and real Electron, not in the headset |
| The new rules (double press, pin, lock, Block input, X question, move, stick, corners, raised wrist) do what section 2 says | Unit test with made-up movements, not on a person |
| The left controller has a D-pad that SteamVR reports as `dpad_down` | Valve's documentation |
| Our hand driver sends grip for a fist and has a D-pad down replacement | Its source code |

### Assumptions, checked Dec 23

**Verdict: the window can be built as planned.** Nothing refutes it. "Confirmed" here means confirmed in the source code of programs that do it, not by us on a headset.

| Assumption | Verdict | If it is wrong |
|---|---|---|
| SteamVR's laser can be switched on for our window during a game and gives the controllers back afterwards | **Confirmed in the code** of Frametop and Frame Dock (finding 1). On our headset: session B | The window can only be used with the menu open. This would stop the plan. |
| The D-pad can be read during a game | **Confirmed in the code** for the web socket (C). As a SteamVR action: sources disagree (B), session B | Another button, or only Show window in the settings |
| The grab button can be read during a game | **Partly refuted** as a SteamVR action: it goes quiet while the laser is on (G). Web socket: it worked on Dec 24, not known whether during a game | Only Put window back in the settings |
| The laser can be aimed from `pose/tip` during a game | **Only on the headset** (session B). Controllers have a second way, tracked hands have none | With tracked hands: Touch and Gaze only |
| The game gets neither stick nor grab while the window is held | **Confirmed in the code** for what SteamVR hands to the game (I). Start and end of the grab: only on the headset | The game reacts while the window is moved |
| The double press rarely disturbs games | **Only on the headset** (E) | Change the button |
| A fist keeps the laser steady, and double ring pinches are rare by accident | **Only on the headset** (H) | Show window and Put window back in the settings |
| The raised wrist limits fit a person | **Only on the headset** | Change the numbers |
| The Frame lists Frame Cord in its app list | **Probably already does** (J) | Add it to Steam as a non-Steam app |
| Steam's keyboard can be used in the window during a game | **Only on the headset** (8, K) | Our own keyboard in the page, chosen in the settings |
| The window is cheap enough while shown | **Only on the headset**: the total cost was never measured | Lower frame rate |
| Shared textures (14) can remove the copies | **Not for this plan**: Electron gives file handles that need an extra native module to pass on | Keep the copies |

### What the first headset test must answer
In this order, because each answer can change what gets built. The first two need only the probe ([session B](DEVICE.md#session-b-buttons-and-laser-in-a-game-worn-once)), not the finished window.

1. During a game, does the helper see D-pad down and grab: through a SteamVR action, and through the web socket?
2. During a game, does the laser come on for a test panel, do clicks and the stick arrive, and does the game get its controllers back?
3. What does the game do on the double press, on the grab and on the stick?
4. Does the released menu tab work at all in the headset? It has never been looked at.
5. What do CPU, GPU and battery show with the page hidden, shown and scrolling?

### Still open

| Question | Plan until answered | Alternative |
|---|---|---|
| Pin and Block input after a restart | Off | Remembered |
| Starting size | 1.0 m wide, 1.2 m away, slightly below eye height | Decide in the headset |
| Overlap with Frame Dock, which also uses the left wrist | Accept it, `--wrist right` exists as an option | |

## 7. Testing

**Offline, without a headset**

```
PARTS=window app/tests/overlay.sh <patched source dir>   # rules and button rows, needs only g++ and curl
PARTS=floating app/tests/overlay.sh <patched source dir> # the window and the wrist buttons, helper against the mock
PARTS=e2e app/tests/overlay.sh <patched source dir>      # the app side: real Electron, the real helper and the mock
tests/install.test.sh window_check                       # install.sh --window-check against stand-ins
app/tests/overlay.sh <patched source dir>                # everything for the overlay
```

To look at the button rows, build `app/tests/overlay/window-test.cpp` and give it a directory. It writes each row there as a picture. `app/fc-overlay/tools/gen-labels.py` makes `labels.hpp` again after a label changes.

`FC_SANITIZE=1` in front of it builds the helper with `-fsanitize=address,undefined`.

CPU cost of the helper alone against the mock, on a 2.1 GHz Xeon, without any picture to upload, 25 s each. This says what our own loop costs, not what SteamVR's calls cost on the Frame:

| State | One core | Wakeups per second |
|---|---|---|
| Window and wrist buttons switched off | 0.04 % | 10 |
| Window hidden | 0.2 % | 20 |
| Window shown, not used | 0.3 % | 30 |
| Laser on the window | 0.9 % | 97 |

**On the Frame, over SSH or in Konsole, before anyone uses it in the headset.** Announce it first. SteamVR must already run, nobody is in a call, and the headset is not worn. One command:

```
~/.local/share/frame-cord/install.sh --window-check
```

It starts the installed Frame Cord with the window for 45 s and closes it again, compares the compositor's process id before and after, looks for crash dumps and overlay errors, and prints "Passed." or "Problem: ...". A Frame Cord that was running is closed for it and started again afterwards. It never starts SteamVR. Exit code 0 or 1. After a problem the window is marked as off (the settings page says so). It passes only if the app ran for the whole time: if it ended early, that is a problem, and if Frame Cord was started a second time meanwhile, the test says so and changes nothing.

- With an app from frame.25 it works too, but that version has only the menu tab, and it says so.
- The installed `install.sh` refreshes itself from `main` at app starts, so the command exists once this is merged and Frame Cord was started once after that.
- The check needs the gamescope session's display. From a plain SSH shell the launcher borrows it, as for every start over SSH. In a Konsole of the KDE desktop the check does the same.
- To see more: `grep -i -E 'overlay|helper' ~/.local/share/frame-cord/app.log | tail -40`. The lines are in section 9.

**In the headset, only after that said "Passed".** One step at a time. After each, say what you saw.

1. Konsole or the settings: in Discord's settings, Frame Cord's section "SteamVR window (beta)", switch "SteamVR window" on, press Restart now. Join no call yet.
2. Look around: a window with Discord stands in front of you. Point at it and press the trigger on a channel. Scroll with the stick.
3. Press down on the left D-pad twice: the window goes. Twice again: it comes back. If nothing happens, open the Steam menu, Frame Cord, settings, Show window (0.26.0: the Frame Cord tab in the SteamVR menu, Pop out).
4. Hold grab on the window and move it. Push the stick forward and back while holding. Pull a corner. With tracked hands: point at the line around the window until it turns orange, pinch, hold and move, let go.
5. **On 0.26.0** the keyboard is Frame Cord's own, in the lower half of the window: type a word, press Delete and Enter, switch DE/EN, press Hide. **From 0.27.0:** without a game, press into the message box. Steam's keyboard should appear under the window; one you installed instead comes where it likes (up to 0.29.0 we place it too). Say which keyboard you see, or whether Frame Cord's own appeared in the window after about 3 s. Point at it and type a word, press Delete and Enter. Does each letter arrive once? Close it, press the box again. Then, with a game running, do the same and say whether the game gets the controllers back when you point away. Frame Cord's own keyboard can be chosen under "Keyboard in the window": type, switch DE/EN, press Hide. The log says which way was used: `grep "keyboard" ~/.local/share/frame-cord/app.log | tail -20`.
6. Open the SteamVR menu. **There is one Frame Cord,** its own window, also after Restart now and after an update.
7. Join a voice channel. Raise your wrist and look at it: Mute and Full mute. Press them with the other hand.
8. Start a game. The window stays. Play with the window where your hands swing past it: the game may not pause, and every hit must vibrate. Then hold both hands still for four seconds, look at the window and rest one hand on the picture: after about half a second more the laser is there and clicks. Point away: the game has its controllers back. Note what the game does on the double press, the grab and the stick.
9. Pin, then double press: locked. Play the same again. Then the same with Block input on. If hits do not vibrate in one of the three states, say in which. Double press unlocks.
10. In a call, press X, then No: all stays. X, then Yes: the call ends for the others too, and Frame Cord does not start again.
11. Start Frame Cord again. Play for a while with the window hidden, then shown. Note battery, frame drops and anything odd.

If the laser stays away or the wrist buttons do not show, the log says why: `grep -E 'laser|grab button|held by|let go|the stick|wrist buttons' ~/.local/share/frame-cord/app.log | tail -40`. Try: point, rest, then press grab. If the laser is missing with one hand only, pull that hand's trigger once.

If something is wrong: switch "SteamVR window" off and Restart now. The normal flat window works as before.

## 8. Files

| Path | What |
|---|---|
| `app/fc-overlay/src/fc-overlay.cpp` | The helper: SteamVR, the menu tab, its keyboard and call bar, the connection to the app |
| `app/fc-overlay/src/floating.hpp` | The window and the wrist buttons: connects the rules to SteamVR |
| `app/fc-overlay/src/window.hpp` | The rules, without any SteamVR call |
| `app/fc-overlay/src/laser.hpp` | The switch that takes the controllers from the game, with its watchdog |
| `app/fc-overlay/src/keyboard.hpp` | SteamVR's keyboard for a field in the window: which call, whether it came, its text |
| `app/fc-overlay/src/buttons.hpp`, `websocket.hpp`, `json.hpp` | Double press, grab button and the stick: from SteamVR's web socket, or as SteamVR actions and scroll events |
| `app/fc-overlay/src/strip.hpp`, `strips.hpp`, `labels.hpp` | A button row as an overlay, how it looks, and its labels |
| `app/fc-overlay/src/vkup.hpp` | Vulkan images and uploads |
| `app/fc-overlay/tools/gen-labels.py`, `fonts/` | Makes the labels from the Inter font (SIL Open Font License, `fonts/OFL.txt`) |
| `app/tests/overlay/window-test.cpp`, `floating.mjs` | Tests of the rules, and of the helper with all of it |
| `app/patches/0024`, `0025`, `0029` | Electron side of the released overlay |
| `app/patches/0044` | Steam's keyboard in the window, app side: the router, the setting, the fallback |
| `app/patches/0043` | The app side of the window: `src/main/frameOverlay*.ts`, `frameWindow.ts`, `src/renderer/frame/overlayScreenKeyboard.ts`, the settings section `FrameWindow.tsx` |
| `app/tests/overlay/flat.cjs` | The app side end to end, with a normal flat window |

Credits: the approach to lasers in games comes from Frametop and Frame Dock (both MIT), and up to 0.26.0 the wrist position from Frame Dock. The web socket protocol in `tools/game-probe.py` and the server check in `vrconnect.hpp` follow Frametop and Frame Dock; the code is our own.

## 9. How the helper does it

### Lines between helper and app

JSON lines on the Unix socket, as for the menu tab ([ARCHITECTURE](ARCHITECTURE.md#steamvr-overlay-phase-1-opt-in)). Both sides ignore a line whose `t` they do not know, and a missing field counts as 0. That is all the version tolerance there is, so keep to it: add lines and fields, never change what one means.

From the helper to the app:

| Line | When and what |
|---|---|
| `{"t":"hello", ..., "v":2, "window":1, "wrist":1, "kbd":1}` | As before, plus: `v` 2 means this helper knows the lines in this section; whether the window and the wrist buttons could be made; `kbd` 1 that it understands `"win":1` |
| `{"t":"kbd_none","once":1}` | SteamVR brought no keyboard for the window, neither way. The app opens the page's own: for this field with `once`, without it for the rest of the run |
| `key`, `kbd_done`, `kbd_closed` | As for the menu tab's keyboard, also for the window's |
| `{"t":"visible","v":1}` | **Same meaning as always: somebody can see the page, so paint.** Now true for the menu tab or for the window (open, in view, headset worn). Going from one to the other sends nothing |
| `{"t":"surface","s":"win"}` or `"tab"` | Where the page is used now: where it was pressed last, or the only one of the two that is on. Comes before the mouse line of a press there. For the choice of keyboard |
| `{"t":"win","open":1,"pin":0,"lock":0,"block":0,"w":1.250,"pose":"12 numbers"}` | The state of the window after every change, not while it is being moved. `w` is its width in metres. `pose` (three rows of four, separated by commas) is missing until it was placed once. **Keep the line as it is, nothing in it needs to be understood** |
| `{"t":"bye","quit":1}` | The helper ends. `quit` only when SteamVR quits: its compositor may then be gone before its server, which is no crash |
| `{"t":"quit_app"}` | Yes was pressed after the X: leave the call, then end the program |
| `mouse`, `scroll`, `bar_click` | As before. The window's clicks look the same as the tab's; the wrist buttons send `bar_click` with `mute` or `deafen` |

From the app to the helper:

| Line | When and what |
|---|---|
| the last `win` line, unchanged | Right after `hello`, when an earlier helper of this same app sent one. The window is then exactly as it was, and stays hidden, locked or blocked in front of a running game |
| `{"t":"win","fresh":1}` | Right after `hello`, when there is none: the app has just started. The window opens |
| `{"t":"quit_ack"}` | At once after `quit_app` |
| `{"t":"kbd","show":1,"win":1,"multi":1,"max":2000,"desc":"..."}` | A field in the floating window wants SteamVR's keyboard. Only sent to a helper whose `hello` says `kbd` |
| `kbd`, `bar`, `restart_ack`, `frame`, `quit` | As before. Without `win`, `kbd` still means SteamVR's keyboard for the menu tab: while the tab is closed it is answered with `kbd_closed`. `show` 0 closes whichever is open |

What happens when one side is older:

- **Old app, new helper:** the app never answers `hello` with a `win` line. The helper waits 1.5 s and then opens the window as after a fresh start. After a crash of the helper alone, pin, lock and Block input are lost. Yes after the X is not answered: after 5 s the helper ends the launcher and the app itself. Tested with the app of frame.25 (`e2e.mjs`) up to a click in the page; the ending is tested with a stand-in for the app.
- **Helper of 0.26.0, newer app:** no `kbd` in `hello`, so the app never sends `win` and the window gets the page's keyboard. An app of 0.26.0 never sends `win` to a newer helper and ignores `kbd` in `hello`.
- **New app, old helper:** no `v` in `hello`. The helper ignores the `win` line, never sends `surface` or `quit_app`, and there is only the menu tab. Do not give an old helper the options below: it would end with exit code 2, and the app does not start it again. App and helper ship in one tarball, so this only happens with `FRAME_CORD_OVERLAY_BIN`.

Options: `--no-window`, `--no-wrist` (with both, the helper behaves as in frame.25: no pose, no button and no laser is touched), `--wrist left|right`, `--window-hidden`, `--state FILE`.

### The keyboard of a field in the window

In `keyboard.hpp`. On the headset (Dec 27, 0.29.0) a field in Frame Cord brought Steam's own, not the installed one. Whether that was this window is not known ([what we know](STATUS.md#0290-on-the-headset)). **What is marked with (next) is not in 0.29.0.**

- **Asking.** `ShowKeyboard` with a user value of our own, not modal, `KeyboardFlag_Minimal` (each key is sent as it is pressed) and arrow keys. Always for several lines and 2000 characters, because an open keyboard also serves the next field. If the call fails or no keyboard is visible after 1.5 s: `ShowKeyboardForOverlay` with the window, after a `HideKeyboard` if SteamVR had accepted the first call. The call that worked is tried first next time.
- **None comes.** `kbd_none` with `once`: the page's own keyboard for this field. After a second field without one `kbd_none` without `once`, and from then on at once for the rest of the run: the first time may only have been slow. `KeyboardAlreadyInUse` never counts towards that. One that appears up to 3 s after we gave up is closed again.
- **Somebody else's.** One that was visible before we asked, a game's for example, is not ours: not asked, moved, pointed at or closed, and this field gets the page's own. In the 2 s after ours closed it is taken for ours.
- **Is it there?** `FindOverlay` of `org.framekeyboard.panel` (the replacement; first in the list (next), because Steam's may still count as visible behind it), `valve.steam.gamepadui.keyboard`, `system.keyboard` and `valve.steam.keyboard`, then `IsOverlayVisible`. By key only, never a scan.
- **Text.** Events of the global queue count only with our user value. Events of the window's own queue count as they are. If two queues bring the same, the one that spoke first counts.
- **Closed.** A "closed" event within 2 s of asking does not count by itself: a replacement may be hiding SteamVR's. SteamVR's own overlay then no longer counts as visible, even if SteamVR still says so. No keyboard visible for 1 s does count. Later the event counts. A new press into the field while none is visible asks again. The same press does not (next), unless it is held until the keyboard counts as closed: a press is reported twice, when the trigger goes down and when it comes up, and in between a replacement may have closed SteamVR's without being there itself yet.
- **Place.** Once, when it first appears: `SetKeyboardTransformAbsolute`, under the window's lower edge, 0.15 m nearer and tilted back 35 degrees. The numbers are guesses. A replacement is not placed (next).
- **In the log of 0.29.0:** `window keyboard: ShowKeyboard result=0` for each call and `there` with the first keyboard that was visible. That one need not have stayed.
- **In the log (next)** each line starts with `window keyboard:`. `wanted, before it` lists the known keyboards, hidden or visible, the game and the Steam menu. For 5 s after a call every change of that list is logged with the seconds since the call, and so are `placed`, a second request of the same press, and what SteamVR says about opened and closed. No typed text. How to read it:
  - The replacement stays `hidden` and Steam's `visible`: it does not react to our call.
  - Steam's goes `hidden` and comes back: look at what stands right before, `placed` or a new `ShowKeyboard`.
  - Both are `visible`: Steam's came back, or never went.
  - The replacement is `visible` and Steam's `hidden`: it opened. Whether its text and our laser work is still to be checked.
  - The replacement is not in the list: SteamVR knows no overlay of that name. It is not running, makes it only when it opens, or calls it something else.
  - No line at all: SteamVR was not asked. The field was not in the floating window, the window is locked, a keyboard was open already, Frame Cord's own is chosen, or SteamVR's was given up in this run.
- **We close it** (`HideKeyboard`, `kbd_closed`) when the window is hidden, locked or closed, when the menu tab is used, in standby and before the helper leaves SteamVR. Not when SteamVR's server is gone.

### Who has the controllers

`VROverlayFlags_MakeOverlaysInteractiveIfVisible` takes them from the game. It is set in one place, `laser.hpp`, on the window or on the wrist buttons, never on both bars or the corner. It goes off:

- 0.3 s after no hand points at the window, or at a visible keyboard that a field of it asked for (about 1 s after a move, a resize or a jump of the aim), or 1 s after the hand of a held button left it (a release can get lost);
- at once when the window hides or locks with Block input, in standby, and before anything else when the helper leaves for any reason it can still react to;
- after 0.5 s when the helper's loop hangs: a second thread does it. If that call hangs too, the process ends itself after 3 s with exit code 8;
- when the helper crashes or is killed: SteamVR removes the overlays of a program that is gone. **Not verified on the Frame.**

### A game that is being played

On Dec 26 the owner played Beat Saber with the window open. It paused when a hand came near the window and the corner mark appeared, and with the window pinned the controllers did not vibrate while they pointed at it. While our laser is on, the game does not get the controllers. That Beat Saber answers this with a pause, and that vibration goes missing with the input, is likely and not measured. There are two ways to it, and both are closed while a game runs:

1. **Our own laser. Proven** from the code and in recorded play that it comes on. The corner mark only shows while it is switched on, so the pauses with the mark in sight come with it. 0.15 s of rest is no sign that somebody means the window: sabres stop for longer than that again and again.
2. **SteamVR's laser without our flag. Likely, not measured by us.** Our panels took the mouse all the time (`VROverlayInputMethod_Mouse`), also with our laser off. By Frametop's account SteamVR then turns its laser on by itself with the first click on a panel, and off again when it leaves ([design](https://github.com/Frametop/frametop/blob/main/docs/design.md#visibility-and-vr-games)). An open report about OpenVR has the title "Shown non-dashboard overlay with mouse input blocks input to main scene" ([1429](https://github.com/ValveSoftware/openvr/issues/1429); we could not read more than the title). This could explain lost vibration with no laser to be seen. With Block input on it does not: a window locked that way has taken no mouse since 0.26.0.

What the helper does now:

- **A game runs** when SteamVR names a process that draws the scene (`GetCurrentSceneProcessId`), looked up five times a second. By Frametop's account there is none in the Frame's home, and flat games count as none, so for those the old rule stays. With the Steam menu open the game has lost the controllers anyway, and the window is used as without a game.
- **Without our laser nothing of ours takes the mouse:** window, bar, corner, frame and wrist buttons get `VROverlayInputMethod_None` and are plain pictures. They take it again just before our laser goes on. Frame Dock switches its panel in the same way.
- **The laser comes on** when all of this holds (`Playing` and `Aim` in `window.hpp`), for the wrist buttons too:
  - neither hand moved faster than 3 m/s or turned faster than 600 degrees per second in the last 4 s;
  - the hand rests for 0.6 s in one spot (0.1 rad, at least 5 cm). Without a game it is 0.15 s anywhere;
  - the head looks within 40 degrees of that spot;
  - the spot is on the picture. Corners, bar and the edge around it are there once the laser is on, but do not turn it on.
- **It goes off at once** when a hand moves that fast again, and when a game starts or the Steam menu closes over it: what was enough for the laser before is not enough for the game. Not while a button is held.
- **A locked window without Block input** follows the same rule. `Open::LOCKED_IN_GAME` set to false would leave the controllers alone until the game ends or the Steam menu opens.

**Checked with recorded play** (Dec 26): 14 public Beat Saber replays, 58 minutes, different players and headsets. The real rules ran over each with the window in 180 places (0.8 to 2.5 m away, left to right, 35 cm lower to 70 cm higher than the eyes, 0.6 to 1.6 m wide) and the laser 0, 20 and 40 degrees below the controller's axis, 7560 runs. The replays are not in the repository.

| | Before | Now |
|---|---|---|
| Laser came on | 7347 times, 0.23 a minute | 27 times, 0.0009 a minute |
| The same with the window 0.8 m away | 0.57 a minute | 0.0005 a minute |
| Runs in which it came on at least once | 32 % | 0.4 % |
| Time without controllers | 0.7 % | 0.02 % |

The 27 are two moments: hands at rest after the last note of one song (23), and one break of more than 4 s in another (4). The wrist buttons never showed in all 58 minutes, so their laser could not come on.

**The other way round,** simulated with a hand that shakes by up to 1 degree: hands that were calm get the laser 0.66 s after they arrive, 95 of 100 within 0.76 s (without a game 0.22 and 0.30 s). Straight after playing it takes 4.6 s from the last fast move. A hand that is thrown at the window faster than 600 degrees per second waits those 4 s too (fewer than 5 in 100 of the simulated ones).

**Not covered:** games in which a hand is held still for long, a rifle for example, with the window behind the target. There only Block input or a hidden window is safe. Not tried on a headset.

### Which button source

Each button of each hand takes the first source that answers. The web socket counts once the controller has sent anything over it. If then a press arrives only as a SteamVR action, and the web socket does not follow within 0.3 s, the action counts from there on, so the first double press can be lost once. The two are never added up: a press that arrives twice, a moment apart, would look like a double press.

**The stick** while the window is held has two sources as well, never both at once ("Stick" in `buttons.hpp`, finding M). The web socket comes first: it knows the stick wherever SteamVR's laser is. SteamVR's scroll events count when the web socket does not know the stick, when the controller has said nothing for 1.5 s, or when they have come for 0.3 s without a word about the stick from the web socket. All the way forward or back is as fast as before, a factor of e^1.2 = 3.3 per second, and any smaller push at least three tenths of that. Between the two it may feel different from before: how many scroll steps SteamVR sends for half a push was never measured.

**Where the stick can do nothing.** The window goes no farther than 4 m from the hand and no nearer than 0.3 m, both along the laser. A window that is taken off its middle stops earlier on the way in, because it stays level and turned to the eyes with the taken point on the laser: in a simulation with random places 1 m wide ones stopped at 0.32 m on average and 1.2 m at worst, 2.6 m wide ones at 0.7 m and 2.1 m. At each of these it just stops, and goes the other way at once. The log says that it was a limit.

The default bindings are written to `$XDG_RUNTIME_DIR/frame-cord-overlay/` at every start. The button of the Frame's controller can be changed with `button = NAME` in `~/.config/frame-cord/overlay-window.conf`, with SteamVR's name for it (`dpad_up`, `x`, ...). This changes both sources.

Nothing but the grab button moves the window, and for everything that is not a known controller a pinch on the frame around it (`framecord.frame`, `by_frame()` in `floating.hpp`). The trigger or a pinch in the picture clicks and drags in Discord, everywhere in it. The frame lies 8 mm behind the window and 4 mm behind the corner mark, so SteamVR gives it only a press that misses both. It ends with SteamVR's release; if that gets lost, with the web socket's, with the next pinch, when the hand is gone for 1 s, or when it becomes a controller.

### What the log says

In the app log, once each unless it changes. Nothing in it names a device by its serial number.

```
web socket: connected, the left controller answers
buttons: the double press comes from the web socket        (or: from a SteamVR action)
buttons: the grab button comes from ...
aim: the right hand points with the last known offset (the pose action is silent), the ray moved 0.2 degrees
laser on: the right hand is at the window
laser off after 4.1 s: the hand left the window, aimed with the last known offset
game: running                                             (or: running, the Steam menu is open; none)
laser off after 0.9 s: a game runs and the hands move fast, aimed with the last known offset
laser off after 1.6 s: a game got the controllers back, aimed with the pose action
no laser: the right hand points at the window, but a game runs and the hands moved fast a moment ago
window: held by the right hand (grab button, from the web socket)
window: let go after 2.3 s: the grab button was let go, 1.4 m from the head
window: the stick (from the web socket) was pushed for 1.2 s: 2.05 m away, 0.00 m closer, 0.3 s of it at a limit, 4.0 m from the hand; no scroll events came
window: held by the right hand (pinch on the frame)
window: open, pinned (window bar)
wrist buttons: on the left hand, -6.0,1.0,11.0 cm from the controller (right, up, back), face turned -90 degrees about up, top turned 90 degrees, from the grip's usual place
wrist buttons: hidden: the wrist is not turned to the face (84 degrees off)
```

The `aim:` lines come at most once in 10 s for each kind and hand. The aim that counted is in the `laser off` line.

The line about the stick comes once for each grab with a controller. "was not pushed" or "was not seen, the web socket does not know it" although the wearer did push it: nobody heard it. "no scroll events came" next to a push from the web socket: SteamVR's laser was not on the window, up to 0.28.0 the stick was dead then. "still pushed at the end" with "the grab button was let go": the grip came loose while the thumb pushed.

**Open:** a tracked hand aims with its last offset while the laser is on. If the hand points elsewhere without moving where SteamVR tracks it, our laser may stay on although SteamVR's own has left the window, and a game waits for its controllers. Nobody has seen this. The log would say "SteamVR's laser is not on it".

If `buttons:` never appears after several double presses, neither source works on the Frame. Show window in Frame Cord's settings is the way to use the window then (or Pop out in the menu tab, where there is one).

### Starting values nobody has checked in a headset

Bar 40 x 7.5 cm, 1.5 cm under the window. Corner mark 10 cm, can be taken up to 3.4 cm outside the picture. Frame for hands 8 % of the window's width, so 8 cm at 1 m. Wrist buttons 10 cm wide, 6 cm out from the middle of the hand and 3 cm toward the arm. The middle of the hand is the render model's handgrip if it has one, else, on the Frame's controller, 8 cm behind and 1 cm above the point that SteamVR tracks: 0.26.0 had the buttons 5 cm above and 8 cm behind it, and the owner saw them on the front of the grip. For tracked hands it is the device's own point, a guess. Stick: SteamVR's scroll steps times 10 is the deflection (`Stick` in `buttons.hpp`; counts only when the web socket does not have it). The others are constants at the top of the private part of `Floating` in `floating.hpp`.

## 10. How the app does it

Code in the patched Vesktop: `src/main/frameWindow.ts` (on or off, protection, the settings page), `frameOverlay.ts` (the helper, the picture, input, keyboard, quitting), `frameOverlayCore.ts` and `frameOverlayGuard.ts` (logic without Electron).

**On or off.** Decided once at each start. Only in gamescope and with `fc-overlay` next to the app. `FRAME_CORD_OVERLAY` wins when it is set (`1` on, anything else off), also over the protection below. Without it the setting decides. Restart now on the settings page runs the launcher.

**The picture.** The window is a normal one: 1280x800, not full screen, shown as usual. While the helper says somebody can see the page, the app subscribes to its frames (`beginFrameSubscription`), at most 30 a second, and unsubscribes otherwise. A window of another size is shown as a whole with bars, and the laser is mapped to match. Whether such a window keeps drawing under gamescope while nothing shows it is **not verified**: the log says "the window delivers no frames" if it does not, and `FRAME_CORD_OVERLAY_OFFSCREEN=1` goes back to the offscreen window of the first version, without a flat window.

**The keyboard.** Where the page was last used (`surface`) decides. In the menu tab it is SteamVR's, as before. In the floating window it is SteamVR's too (`kbd` with `win`), or the replacement that answers to it, and Discord keeps the whole window. The page's own keyboard is used there when it is chosen in the settings ("Keyboard in the window", `frameKeyboard` `steam` or `own`; a change applies from the next field), when the helper says `kbd_none` (for that field, or for the rest of the run) or cannot ask. The log says once which one and why. The page's takes the lower half, Discord gets the upper half. Either one opens when a text field is pressed or a single-line field gets focus, so Discord putting the focus into the message box by itself opens nothing. Only the laser opens it: a press or a focus more than 1.5 s after the laser's last press comes from the flat window, which shows the same page and has Steam's keyboard. It types through the same path as SteamVR's characters. No autocorrect and no suggestions. German and English; the choice is kept in the app's state, the first one follows the system language. The keys keep clear of the window's edge, where the laser slips off.

**Quitting.** `quit_app` is answered with `quit_ack` at once, then the call is left, at most 2 s are waited for Discord to report it, and the app quits the normal way. If that hangs, it ends itself after 5 s.

**Protection.** `~/.config/frame-cord/overlay-run.json` is written before the helper starts and removed by a normal quit. Found at a start, the window stays off ("did not end cleanly"). It is also marked off when the helper failed three times in a row, or when SteamVR's compositor is gone while SteamVR's server runs (looked at every 5 s, twice in a row), except when SteamVR itself quits. A message at the start says that the window is off, the settings page says why and offers Switch it on again. Not verified: how Frame Cord is ended when Steam's Stop button is pressed or the headset is switched off. If that ends it without a normal quit, the window is off at the next start.

**Environment.** `FRAME_CORD_OVERLAY_WRIST=left|right|off` (else the setting), `FRAME_CORD_OVERLAY_WINDOW=0` starts hidden, `FRAME_CORD_OVERLAY_OFFSCREEN=1` (above).
