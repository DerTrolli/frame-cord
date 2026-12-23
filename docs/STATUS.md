# Status

Checked Dec 23, 2026 against the code on `main`, the releases and the open pull requests. The older dated log is in [HISTORY.md](HISTORY.md). Nothing here was checked on the headset that day.

## In one paragraph

Frame Cord works as a Discord app on the Frame: voice, chat, camera and hardware-encoded Go Live have been used on the device. The newest release is frame.24. The opt-in SteamVR window exists but has never been used by hand in the headset. The next step is a confirmed baseline on the device, then speed work and the window ([ROADMAP](ROADMAP.md)).

## Releases and what is installed

| Item | State |
| --- | --- |
| Newest release | [`app-v1.7.2-frame.24`](https://github.com/DerTrolli/frame-cord/releases/tag/app-v1.7.2-frame.24) (Dec 20): clean quit on TERM/INT/HUP, start-environment log line. `app/VERSION` on `main` matches. |
| Vesktop | v1.7.2 (`app/UPSTREAM`), 30 patches. The weekly bump job ran on Dec 21 without error and opened no pull request. |
| On the owner's headset | **Not verified since frame.23** (last seen in its log Dec 20, before frame.24 was published). The launcher installs a new release at app start for the start after it. |

## Open pull requests

| PR | What | State |
| --- | --- | --- |
| [#4](https://github.com/DerTrolli/frame-cord/pull/4) frame.25 "ready for friends" | Welcome screen, friendly installer, `install.sh --check/--version/--yes`, Lite 480p30 cap, overlay spawn fix, overnight review fixes, bug-report template | Draft. CI was green on its own branch. **Conflicts with `main`** in `app/VERSION` and `docs/STATUS.md` (keep frame.25) and its patch numbers 0030 to 0032 overlap with `main`'s 0030. Its text calls the Lite cap "frame.24", but the released frame.24 does not contain it. Needs a rebase, renumbering and `app/build.sh --check` again. |
| [#8](https://github.com/DerTrolli/frame-cord/pull/8) | Unit-tested parts of Discord's own SteamVR window that are not wired in. The [plan](OVERLAY-WINDOW.md) and its drawings are on `main` | Draft. |
| [#9](https://github.com/DerTrolli/frame-cord/pull/9) | 720p30 default, padded encoder input (patches 0035, 0036), stream usage log, `tools/stream-cost.py` | Draft, not run on the headset. **Do not merge before step 1 of the [measurement plan](PERFORMANCE.md#measurement-plan) passes**: 0036 also changes the 720p path that works today. It keeps `app/VERSION`, so merging publishes nothing, but the next version bump ships it. |
| [#6](https://github.com/DerTrolli/frame-cord/pull/6) | Current-state table for the old STATUS | Draft, replaced by this file. Can be closed. |

PRs #1, #2 and #3 were closed without merging on their own: their work is in #4, so **none of it is on `main`** (including the Lite 480p30 cap and the fixes from the Dec 18 review).

## Code that is not on `main`

| Draft | Holds | State and order |
| --- | --- | --- |
| [PR 9](https://github.com/DerTrolli/frame-cord/pull/9), branch `claude/project-thread-g4dpvd` | Patches 0035 (720p30, usage log) and 0036 (padded encoder input), `tools/stream-cost.py` (needed for step 1 of the measurement plan, **only on this branch**) | **Waits for the headset:** merge only after step 1 of the [measurement plan](PERFORMANCE.md#measurement-plan) passes |
| [PR 8](https://github.com/DerTrolli/frame-cord/pull/8), branch `claude/project-thread-1k1xzo` | `window.hpp`, `strips.hpp`, `labels.hpp` and their test, not wired into the helper | **Waits for** the first [headset probe](OVERLAY-WINDOW.md#what-the-first-headset-test-must-answer) and the rest of the build steps. Nothing in it has run on a headset. Its plan and pictures are already on `main` |
| [PR 4](https://github.com/DerTrolli/frame-cord/pull/4), branch `claude/project-thread-axt9ch` | frame.25: welcome screen, installer changes, Lite cap, review fixes | **Waits for** a rebase, new checks and the owner's decision to release. Conflicts with `main`. Its `tools/install.sh` changes reach headsets as soon as they are merged |

Whether all patches apply together has not been tried.

## Features

| Area | In the headset | Notes |
| --- | --- | --- |
| Voice call, mic, speakers | Tested (Dec 13) | With the Vesktop base app; used since. |
| Discord camera (headset view) | Tested (Dec 13) | Colours correct. |
| Go Live, hardware encode, 720p30 | Tested (Dec 14, frame.6) | A full Beat Saber song. |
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

1. **The default 480p stream is probably garbled.** It is 854x480, and the encoder expects rows in steps of 128 while ffmpeg writes others. Read from the code and simulated, not seen on the headset ([details](PERFORMANCE.md#480p-is-probably-garbled-from-the-code-not-seen)). The same code reads past the end of a 720p picture, which has been harmless so far. Fix in [PR 9](https://github.com/DerTrolli/frame-cord/pull/9) (patch 0036), not merged.
2. **`tools/get.sh` deletes an installed Frame Cord** (verified by reading, on `main`): it replaces `~/.local/share/frame-cord`, where the app is installed. It is the old Phase 0 probe bootstrap; do not run it. Fixed in PR #4.
3. **If `fc-overlay` cannot be started** (missing, not executable), the app logs it and never retries (`main`, overlay only). Fixed in PR #4.
4. **Other review findings from Dec 18** are not fixed on `main`: a partial socket write in `fc-overlay` can corrupt its line protocol; a rare torn frame in the overlay shared memory; a failed Vulkan scaler is retried on every Go Live (6 s delay each time); the installer's self-update comes from `main` without a checksum.
5. **The renderer's current cost is unknown.** The often quoted 53 % of a core was measured on frame.6; frame.7 then shrank what it processes, and nobody has measured since.
6. **Release integrity:** the `.sha256` comes from the same release as the tarball, so it catches damage, not tampering.
7. A start on Dec 20 failed five times with "Missing X server or $DISPLAY" and could not be reproduced; frame.24 logs the start environment so a repeat can be diagnosed.
8. The bump pull requests that CI opens get no checks of their own (GitHub does not start workflows for them); run `app/build.sh --check` on the branch.
9. **The overlay helper may start SteamVR** if it is not running, which another project reports can leave the headset stuck on passthrough. It connects without checking first, and ARCHITECTURE used to say it never starts SteamVR. Not verified, not fixed. Fix it before the next overlay test ([plan, finding 12](OVERLAY-WINDOW.md)).
10. Frame Cord is a modified Discord client. That is against Discord's Terms of Service; no bans for Vesktop were found on Dec 13.
