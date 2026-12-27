# Changelog

Since 0.26.0 Frame Cord has its own version numbers ([rules](CONTRIBUTING.md#releasing)). Before that they were `<Vesktop version>-frame.<n>`, and 1.7.3-frame.25 counts as 0.25.0. Each version is a release `app-v<version>` built by CI from `app/VERSION`. Dates are 2026. Reconstructed from the git history on Dec 17; see `git log -- app/VERSION` for the commits.

## Next update (no version yet)
Prepared, not released. Tested with stand-ins for the headset only.

- **A press asks for the keyboard once.** It could ask twice, and the second time could bring Steam's own keyboard back over an installed one. An installed keyboard is not moved any more either. Whether this makes the installed keyboard open is not known.
- The log says which keyboard is visible for five seconds after a text field was pressed.

## 0.29.0 (Dec 26)
Fixes for what the first test of 0.28.0 in the headset found, and what its recording showed. Tested here with recorded Beat Saber play and stand-ins for the headset. **Not tried on a Frame yet.**

- **The SteamVR window leaves the controllers to the game you play.** Beat Saber paused or lost its vibration when a hand came near the window, also when it was locked. While a game runs the laser now comes only to calm hands: after about four seconds without a fast move, when you look at the window and point at it. It goes away as soon as you play on, when a game starts, and when you close the Steam menu over a game. The same holds for Mute and Full mute on the wrist.
- **The stick always moves the window you hold.** Before, it did nothing while SteamVR's laser was somewhere else.
- **Tracked hands can move the window:** point next to its edge until the thin line around it turns orange, pinch and hold.
- **One place for all settings.** "Frame Cord Settings" has Frame Cord, Plugins, Themes and Vencord's own page. Vencord's Updater button is gone: Vencord keeps itself current without asking, and Frame Cord's update button is the only one. Cloud shows only if you already use it. (Patch 0055.)
- **Backups on the Frame Cord page.** Save and restore the settings of Frame Cord and your plugins as one file in Downloads. Backups made with Vencord or Vesktop on a PC work too. (Patch 0055.)
- **The first Go Live keeps the hardware encoder.** It could fall back to software when you picked the picture quickly, because the dialog's preview still held the camera. If the camera is lost all the same, the encoder starts once more. (Patch 0056.)
- **Less work while you stream.** Your own "You are live" tile made the headset draw the whole window 30 times a second. It stands still now; viewers notice nothing. (Patch 0058.)
- **Detailed logging** no longer gets stuck in its first look at Discord's memory, and `tools/detail-log.py` reads recordings of 0.28.0 to their end. (Patch 0054.)

## 0.28.0 (Dec 26)
Detailed logging for tests, and the tools that read it. Everything of 0.27.1 is in it. Tested here only. **Not tried on a Frame.**

- **Detailed logging,** a switch in Frame Cord's settings under Logging, off until you switch it on. While it is on, Frame Cord writes down what every process, call, stream, the SteamVR window, the running game and the headset use: CPU, memory, waiting, clocks, heat, battery. No messages, no names of people or servers, no ids or addresses, and nothing is sent ([what is written](docs/DETAILED-LOG.md)). (Patch 0053.)
- `tools/detail-log.py` turns a recording into tables and flame graphs.
- `tools/cost-map.py` and `tools/cost-lab.py` show where RAM and CPU go for every process.

## 0.27.1 (Dec 25)
Fixes for what the first test of 0.27.0 in the headset found. Tested with stand-ins for the headset only, the colours with ffmpeg 8.0.1, the headset's version, on a software GPU. **Not tried on a Frame yet.**

- **Go Live has all its colours.** The stream was black, white and red, for viewers too. The headset's camera sends a picture format that the GPU does not take, and ffmpeg's detour lost everything but one colour. (Patch 0049.)
- **The GPU has to prove its colours.** Before the first stream it gets one picture with known colours. If they come back wrong, or not at all, the CPU does that step: right colours for a little more work. (Patch 0052.)
- **No preview of your own stream any more.** It was choppy and not wanted. Your own view is a still card that says that you are live. (Patch 0050.)
- **One Frame Cord in SteamVR's bar,** also after Restart now or an update. (Patch 0051.)
- **Mute and Full mute on the wrist stay where they are.** Nothing moves them any more, and a place saved by 0.27.0 is ignored.
- **Only the grab button moves the window.** Until it had been used once, holding the trigger near the window's edge carried the window away too.
- The log names the camera's picture format and the result of the colour check.

## 0.27.0 (Dec 24)
Fixes from the first test of 0.26.0 in the headset, and Steam's keyboard. Tested with stand-ins for the headset only. **Nothing of it was tried on a Frame.**

- **Go Live: you see your own stream again.** With the hardware encoder your own view was black. It is now a small copy of the picture, about five times a second; viewers get the full one. (Patch 0045.)
- **Go Live: the dialog opens at once,** its preview follows. Pressing share several times no longer opens several dialogs. (Patch 0045.)
- **Go Live says that it is starting.** From the press until the dialog is there, and from its Go Live button until the stream runs, the window is covered, names the step and takes no clicks. (Patch 0047.)
- **A new resolution or frame rate picked while you stream now reaches the stream.** Viewers see a short freeze while the encoder restarts. If the new setting gives no picture, the stream goes back to the one before and says so. "1080p (test)" can be picked during a stream too, if your account and the encoder allow it; otherwise a message says so, and Discord's menu shows what is really sent. (Patch 0048.)
- A saved 1080p could start a 1080p stream although the dialog showed 720p. (Patch 0048.)
- **SteamVR window: steadier laser.** It comes to a hand that shakes a little, also when the window is far away, and stays a moment longer after moving or resizing. It should no longer blink when SteamVR withholds where a hand points while the laser is on.
- **Wrist buttons on the back of the hand,** upright however the arm is held, and still there when the wrist turns a little. To move them, point at them with the other hand and hold grab; the place is kept for each side, and separately for controllers and tracked hands.
- In a locked window that still takes clicks, a text field opens Frame Cord's own keyboard.
- **The log says more:** why each laser goes off, how each grab begins and ends, where the wrist buttons are and why they come and go, how long each step of Go Live takes, and what really goes out to viewers.
- **One Frame Cord in the SteamVR menu.** Started from Steam, the window no longer adds a tab next to the app's own window. "Show window" (also unlocks) and "Put window back" are in the settings. Where the tab stays, it has Frame Cord's icon. (Patch 0046.)
- **Steam's keyboard, or the one installed instead, in the SteamVR window.** A pressed text field asks SteamVR for its keyboard and Discord keeps the whole window. If none appears, Frame Cord's own opens, after the second time for the rest of the run. A keyboard that a game has open is left alone. The setting "Keyboard in the window" picks Steam's or Frame Cord's (English or German). (Patch 0044.)
- **Keyboard of the tab in the SteamVR menu:** asks SteamVR to send each key as it is pressed. Before, SteamVR may have kept the text to itself (from the comments in its header file, not seen).
- Launcher v8 tells the app when Steam started it. This part does not wait for a release.

## 0.26.0 (Dec 24)
Built on Vesktop 1.7.3, like frame.25. Everything here is covered by automated tests with stand-ins for the headset. Nothing of it has been seen on a Frame yet.

- **SteamVR window (beta, off until you switch it on in Frame Cord's settings).** Discord as its own window in the room that stays when the Steam menu closes, also during a game. Press down on the left D-pad twice to hide or show it, hold grab to move it, pull a corner to resize it. Under it: Pin, Block input and X, which asks before it closes Frame Cord. For now it has its own keyboard, English and German; Steam's keyboard there is the next step (patch 0043).
- With the window on, Mute and Full mute appear on your raised left wrist during a call. The other wrist or none can be chosen.
- `install.sh --window-check` tries the window for 45 s and says whether SteamVR took it well. Run it once before you use the window. After a bad run the window stays off until you switch it on again, and Frame Cord says so at the start.
- **Update button (0040).** A notice at the top of Discord and a card in Frame Cord Settings: Check for updates, Update, Restart now. During a call or Go Live it asks first, or waits until the call has ended.
- **Frame Cord's own look (0041).** Launch screen, settings page, About, icons and names. The launch screen stays until Discord is there, says when Discord cannot be reached, and offers Quit after 30 s. The settings page shows only what works on the Frame; stored values are kept.
- **Go Live (0042).** Everybody starts from 720p at 30 fps once; what you pick afterwards stays. "1080p (test)" at 30 fps for Nitro accounts: without a picture the stream runs at 720p and says so. Go Live says when it runs without the hardware encoder. A frozen encoder is restarted once, and a paused headset camera is waited for.
- Started from Steam, Go Live gets the hardware encoder again (0039). The launcher has done this since Dec 24, now the app does it too.
- Hardware streams may send as much as the encoder makes. The limit was worked out from a small stand-in picture.

Installer and launcher. This part does not wait for a release:
- `install.sh --update`: an update without questions, with machine-readable output, for the app's button.
- A second install while Frame Cord runs no longer deletes the running version's folder, and `--rollback` still leads to the version that ran.
- `--version` finds the newest version also when the repository's latest release is something else.
- Running the installer again no longer turns start-at-login back on for somebody who had switched it off. `--autostart` turns it on.
- Launcher v7 leaves Steam's library paths out of everything it starts.

## 1.7.3-frame.25 (Dec 24)
- Vesktop 1.7.3 with Electron 45.8.2: upstream's security fixes for who may call into the app and which permissions a page gets.
- Go Live: 720p at 30 fps is the default (patch 0035), also for people who still have the old 480p default stored (0038, once; choose 480p again and it stays). Correct picture at 480p (0036) and right colours (0037; pure red arrived as 201,0,0). A stream logs what it costs, one line every 10 s.
- SteamVR tab: the helper never starts SteamVR and survives its restarts; no torn frames or lost lines; the keyboard and call bar no longer show up late or while hidden.
- Welcome screen: Frame Cord's own first screen in the Trolli Tools style replaces Vesktop's setup form (no Discord branch, tray, import or autostart options that do not fit the Frame; Rich Presence off by default to save battery). Strings a friend sees during first start say Frame Cord (patch 0032).
- Overlay: a helper that cannot start (missing or not executable) now gives up with a clear log line instead of leaving the overlay silently dead; other spawn errors retry (patch 0031).
- SteamVR tab: letters typed quickly no longer overtake Enter or Backspace (patch 0033).
- The release tarball carries `LICENSE.frame-cord.txt` and `THIRD-PARTY-NOTICES.md`; the build checks that Electron's and Chromium's licence files are there. The release job is the only CI step that can write.

Installer and launcher. `tools/install.sh` comes from `main` at every app start, so this part does not wait for a release:
- The shared Trolli Tools terminal style ("Done:", "Note:", "Problem:", never red), a banner, a free-space and system preflight, and "Next steps" after install.
- `--check` prints a health report for bug reports. It leaves the Discord page's own log lines out and removes common personal data. `--version` and `--yes` are for the Trolli Tools menu.
- Launcher v6: with the SteamVR overlay on, a crashed app is started again and the camera feed restored (the overlay helper that was still closing counted as another running Frame Cord). The Restart button no longer lowers the app's priority a step each time.
- Downloads are https-only and `~/.local/share/frame-cord` is private to your user.

Tools and docs:
- `get.sh` installs the probe into `~/.local/share/frame-cord-probe` and no longer wipes an installed Frame Cord; the probe hides the user name everywhere; `try-vesktop.sh` keeps the Discord page's console lines out of its report.
- README rewritten for people trying Frame Cord for the first time; bug report template.

## 1.7.2-frame.24 (Dec 20)
- Frame Cord quits the normal way on TERM, INT and HUP, so the camera feed and ffmpeg are cleaned up, with a forced exit after 8 s (patch 0030).
- The start environment is logged, to find out why a start once failed with "Missing X server or $DISPLAY".

## 1.7.2-frame.23 to .15 (Dec 14)
- .23: overlay call bar stays quiet while Vencord starts; every action logs which path worked.
- .22: `fc-input-probe` for the hands-free mute gesture.
- .21: window is always "Frame Cord"; call bar never head-locked; launcher v5.
- .20: own Frame Cord icon; launcher works from SSH and has a time box.
- .19: SteamVR overlay phase 2 (keyboard, call bar, Restart); the last 5 `app.log` runs are kept.
- .18: SteamVR overlay phase 1 (opt-in `FRAME_CORD_OVERLAY=1`).
- .17 to .16: placeholder backpressure fix; GPU status logged again 15 s after start.
- .15: Vulkan overlay probe, self-refreshing launcher, clean instance stop, GPU diagnostics.

## 1.7.2-frame.14 to .7 (Dec 14)
- .14, .13: power profiles (Lite on battery) and Frame Cord branding, then their hardening pass.
- .12, .11: two bug-hunt passes (encoder stream ids, SSRC resync, stall fallback, installer lock, crash log).
- .10: `app.log` always written; recovery from an update interrupted by power-off.
- .9: ships `vr-probe` (overlay phase 0).
- .8: ffmpeg dies with the app; headset camera feed only while needed.
- .7: 128x72 stream placeholder; GPU status logged.

## 1.7.2-frame.6 to .1 (Dec 13)
- .6: hardware-encoded Go Live (ffmpeg `h264_v4l2m2m`).
- .5 to .2: lean mode, Go Live options trimmed for the Frame (480p/720p, 30/60 fps), closing the window quits the app, own data folder, headset camera at stream size, automated tests (headset view, installer, ARM64 launch test).
- .1: first release: Vesktop v1.7.2 with Go Live from the SteamVR headset camera.
