# Status

Checked Dec 23, 2026 against the code on `main`, the releases and the open pull requests. The older dated log is in [HISTORY.md](HISTORY.md). Nothing here was checked on the headset that day.

## In one paragraph

Frame Cord works as a Discord app on the Frame: voice, chat, camera and hardware-encoded Go Live have been used on the device. The newest release is frame.24. The opt-in SteamVR window exists but has never been used by hand in the headset. Both plans, speed and window, were checked on Dec 23 and can be built. The [work plan](ROADMAP.md#work-plan-dec-23-2026) has the order and what waits for the owner or the headset. The next device step is [session A](DEVICE.md#session-a-encoder-and-capture-nobody-wears-the-headset).

## Releases and what is installed

| Item | State |
| --- | --- |
| Newest release | [`app-v1.7.2-frame.24`](https://github.com/DerTrolli/frame-cord/releases/tag/app-v1.7.2-frame.24) (Dec 20): clean quit on TERM/INT/HUP, start-environment log line. `app/VERSION` on `main` matches. |
| Vesktop | v1.7.2 (`app/UPSTREAM`), 30 patches. **v1.7.3 is out since Dec 21** ("harden ipc & permission security", Electron 45.8.2). The weekly bump job of that day found it, could not download the ARM64 file (404, it is there now) and still ended green without a pull request. The job now fails in that case. |
| On the owner's headset | **Not verified since frame.23** (last seen in its log Dec 20, before frame.24 was published). The launcher installs a new release at app start for the start after it. |

## Open pull requests

| PR | What | State |
| --- | --- | --- |
| [#4](https://github.com/DerTrolli/frame-cord/pull/4) frame.25 "ready for friends" | Welcome screen, friendly installer, `install.sh --check/--version/--yes`, launcher v6, helper start fix, review fixes, bug-report template | Draft, brought up to date on Dec 23: `main` merged in, the seven things that blocked it are fixed ([list](ROADMAP.md#what-was-fixed-in-pr-4)), the 480p30 limit on battery is out (one commit, easy to put back). **Merging it reaches headsets at once** through `tools/install.sh`. The app part waits for the next version. |
| [#8](https://github.com/DerTrolli/frame-cord/pull/8) | Unit-tested rules of Discord's own SteamVR window that are not wired in, with the review's fixes since Dec 23. The [plan](OVERLAY-WINDOW.md) and its drawings are on `main` | Draft. Can be merged at any time, nothing of it is compiled into the app. |
| [#9](https://github.com/DerTrolli/frame-cord/pull/9) | 720p30 default and usage log (patch 0035), padded encoder input (0036), right colours (0037), a stored 480p30 moves to 720p once (0038, waits for the owner) | Draft, not run on the headset. **Do not merge before [session A](DEVICE.md#session-a-encoder-and-capture-nobody-wears-the-headset) passes**: 0036 and 0037 also change the 720p path that works today. It keeps `app/VERSION`, so merging publishes nothing, but the next version ships it. |
| [#6](https://github.com/DerTrolli/frame-cord/pull/6) | Current-state table for the old STATUS | Draft, replaced by this file. Can be closed. |

PRs #1, #2 and #3 were closed without merging on their own: their work is in #4, so **none of it is on `main`** (including the fixes from the Dec 18 review).

## Code that is not on `main`

| Draft | Holds | State and order |
| --- | --- | --- |
| [PR 9](https://github.com/DerTrolli/frame-cord/pull/9), branch `claude/project-thread-g4dpvd` | Patches 0035 to 0038, their tests, `tools/stream-cost.py` (same file as here) | **Waits for the headset:** merge only after step 1 of the [measurement plan](PERFORMANCE.md#measurement-plan) passes |
| [PR 8](https://github.com/DerTrolli/frame-cord/pull/8), branch `claude/project-thread-1k1xzo` | `window.hpp`, `strips.hpp`, `labels.hpp` and their test, not wired into the helper | Ready to merge. The wiring waits for the first [headset probe](OVERLAY-WINDOW.md#what-the-first-headset-test-must-answer). Nothing in it has run on a headset |
| [PR 4](https://github.com/DerTrolli/frame-cord/pull/4), branch `claude/project-thread-axt9ch` | frame.25: welcome screen (0032), helper start fix (0031), installer and launcher, notices | **Waits for** the owner's go-ahead. Its `tools/install.sh` changes reach headsets as soon as they are merged |

**All three together with this pull request were tried on Dec 23** in a scratch copy: no conflicts, every patch applies and our tests pass (below). How they get to `main`: [work plan](ROADMAP.md#how-the-drafts-get-to-main).

| What was tested on Dec 23, on x64 with stand-ins for the headset | Result |
| --- | --- |
| `main`: installer, headset view, unit, end to end, probe, overlay | All pass |
| PR 4: installer and launcher, with stand-ins for the app, the overlay helper and GitHub | 50 of 50 |
| This pull request with the updated PR 4, 8 and 9 merged, Vesktop 1.7.2 | All pass (headset 31, unit 98, welcome screen 8, end to end 12, overlay core 14, renderer 8, window 851 checks, helper 25, overlay end to end 22, probes all) |
| Patches 0031, 0032, 0035 and 0036 on Vesktop 1.7.3 with Electron 45.8.2 | All pass, overlay end to end included |
| Patches 0037 and 0038 on Vesktop 1.7.3 | They apply; headset view 31 and unit 98 pass, the rest was not run with them |
| The helper fixes and patch 0033 of this pull request | Helper 25 of 25, overlay end to end 22 of 22, probes all |

Not run there: upstream's own lint and type checks (no access to the npm registry, CI does it), any ARM64 build, anything on a headset.

## Features

| Area | In the headset | Notes |
| --- | --- | --- |
| Voice call, mic, speakers | Tested (Dec 13) | With the Vesktop base app; used since. |
| Discord camera (headset view) | Tested (Dec 13) | Colours correct. |
| Go Live, hardware encode, 720p30 | Tested (Dec 14, frame.6) | A full Beat Saber song. Colours very likely wrong, see known bugs. |
| Go Live at 480p (the default) and 60 fps | **No recorded test with the hardware encoder** | See known bugs. |
| Game audio in Go Live | Partly | The app's audio source can be picked; a game-only source was not listed in one test. |
| Update check, install on next start | Tested over SSH (Dec 14) | |
| Restart after a crash, camera feed restore, Lite on start | Tested over SSH (Dec 14) | |
| Camera feed off when unused | Tested over SSH | |
| Autostart with the headset | **Not verified** | The installer writes a `~/.config/autostart` entry. |
| Lite profile on battery | Unplugged behaviour not verified | Battery detection reads sysfs. |
| Rollback (`install.sh --rollback`) | Not verified on the device | Covered by installer tests. |
| Welcome screen, installer with `--check`, `--version`, `--yes` | **Not seen on the headset** | Built and tested offline. [What to check](TESTING.md#what-only-the-device-can-check). |
| SteamVR window (`FRAME_CORD_OVERLAY=1`) | **Never used by hand** | Start tests over SSH on frame.18 to frame.20 left the compositor running (0.29 ms per frame on frame.18). Pointer, scroll, keyboard, call bar and Restart are untested. |
| Fist-to-face mute, controller menu | Not built | `fc-input-probe` ships to decide the design. |
| Quit fix of frame.24 | Not tried on the device | |

Automated tests (CI on ARM64): headset view, unit, end to end in Electron, probe and overlay against a mock OpenVR, installer, shell checks, and a launch test of the real build on `main`. See [TESTING](TESTING.md).

## Known bugs and risks

Found by reading code or from device runs; "not verified" means nobody has reproduced it.

1. **The default 480p stream is probably garbled.** It is 854x480, and the encoder expects rows in steps of 128 while ffmpeg writes others. Read from the code and simulated, not seen on the headset ([details](PERFORMANCE.md#480p-is-probably-garbled-from-the-code-not-seen)). The same code reads past the end of a 720p picture, which has been harmless so far. Fix in [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) (patch 0036), not merged. PR 9 also moves people who already have 480p stored.
2. **Until PR 4 is merged, `tools/get.sh` deletes an installed Frame Cord** (verified by reading): it replaces `~/.local/share/frame-cord`, where the app is installed. It is the old Phase 0 probe bootstrap; do not run it. Fixed in PR #4.
3. **If `fc-overlay` cannot be started** (missing, not executable), the app logs it and never retries (`main`, overlay only). Fixed in PR #4.
4. **Other review findings from Dec 18.** Fixed on Dec 23: a slow reader could make `fc-overlay` lose lines to the app, and a rare torn frame. Still open on `main`: a failed Vulkan scaler is retried on every Go Live (6 s delay each time); the installer's self-update comes from `main` without a checksum.
5. **The renderer's current cost is unknown.** The often quoted 53 % of a core was measured on frame.6; frame.7 then shrank what it processes, and nobody has measured since.
6. **Release integrity:** the `.sha256` comes from the same release as the tarball, so it catches damage, not tampering.
7. A start on Dec 20 failed five times with "Missing X server or $DISPLAY" and could not be reproduced; frame.24 logs the start environment so a repeat can be diagnosed.
8. The bump pull requests that CI opens get no checks of their own (GitHub does not start workflows for them); run `app/build.sh --check` on the branch.
9. **The overlay helper could start SteamVR**, which another project reports can leave the headset stuck on passthrough. Fixed on Dec 23 in the helper and all probes, tested against the mock, not tried on a headset. It ships with the next version; until then do not start frame.24's overlay unless SteamVR runs.
10. Frame Cord is a modified Discord client. That is against Discord's Terms of Service; no bans for Vesktop were found on Dec 13.
11. **Wrong colours in hardware Go Live** (since frame.6, with the Vulkan scaler). Pure red arrives as 201,0,0, green and blue shift, greys are right. Reproduced on Dec 23 with the same filter on a PC, not looked at on the headset ([details and fix](PERFORMANCE.md#wrong-colours)). Fix in PR 9 (patch 0037), not merged.
12. **With the overlay on, a crashed app is not started again** and the camera feed is not restored, because the closing helper counts as another running Frame Cord (`tools/install.sh`, from the code). The Restart button also lowers the app's priority a step each time. Both fixed in PR 4 (launcher v6), tested with stand-ins, not on a headset.
13. **Changing the quality of a running hardware stream does nothing**, and going from 60 to 30 fps probably makes it stutter until it is restarted (from the code).
14. A helper that has given up leaves no visible window, and a button held while the tab closes stays pressed in the page (from the code, overlay only).
15. **Typed quickly in the SteamVR tab, a letter could overtake Enter or Backspace** (`a`, Enter, `b` became `ab`, Enter), overlay only, in every version up to frame.24. Found on Dec 23 because a test failed once in CI, then reproduced in Electron on x64: 19 of 200 tries. Fixed the same day (patch 0033): 0 of 1200 tries, as long as the page answers within about a second. It ships with the next version. Not tried on a headset.
