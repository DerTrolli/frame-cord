# Frame Cord Lite: power-aware profiles (plan, Dec 14 2026)

Goal: full Frame Cord when the Frame is plugged in, a lighter mode on battery, and less
RAM/CPU overall. Decided with the user on Dec 14; since then, battery detection and the Full/Lite profile with its setting and `FRAME_CORD_PROFILE` (items 5, 6 and the detector) have been built (frame.13, patch 0018). The 480p30 limit for streams on battery (item 3) was built and taken out again before release, see there. Treat the rest as not built.

## What the numbers say
- Measured on the Frame: 17.2 W with Frame Cord closed, 17.6 W idle in the app, 20.0 W in a
  call with 720p30 hardware Go Live. Idle trimming can save at most ~0.4 W; calls and
  streams are where the power goes.
- Lean Chromium feature flags (frame.5) saved no RAM (~594 MB at the login screen).
  The next RAM levers are about process count.

## Battery detection
- Electron's `powerMonitor` battery events are macOS/Windows only, and
  `isOnBatteryPower()` historically always returns false on Linux. Log it, don't rely on it.
- Main source: `/sys/class/power_supply/*`. "On battery" = battery `status` is
  `Discharging` (a weak USB-C charger can be online while the battery still drains).
  Switch to Lite after 30 s of discharging; switch back to Full as soon as it charges.
- Unverified on the Frame: supply names, whether upowerd runs. Device check commands:
  `grep -H . /sys/class/power_supply/*/uevent` (plugged, unplugged, weak charger),
  `udevadm monitor --udev --subsystem-match=power_supply`,
  `busctl --system get-property org.freedesktop.UPower /org/freedesktop/UPower org.freedesktop.UPower OnBattery`.

## Levers (R = switch at runtime, S = at next start)
Calls and streams (biggest):
1. Stop painting when nobody looks (R): minimise/hide the window when the overlay is hidden,
   and background throttling on battery. Check that a call keeps working (audio pages are exempt).
2. Discord voice processing off on battery (R), with PipeWire's echo_cancel_source/ns_source as mic.
3. Go Live on battery: hardware path, 480p30 (R, next stream; never change a live stream). Built on Dec 17, never released, taken out on Dec 23: 480p saves next to nothing against 720p at the same frame rate and is probably garbled today ([PERFORMANCE](PERFORMANCE.md#short-answers)). The code is in the history of PR 4 (commit d07cb88).
4. Don't auto-watch others' streams / video tiles on battery (decoding is software on Linux).
Renderer idle (small):
5. Animation kill-switch CSS and hidden typing dots (R).
6. Reduced motion (R via CDP emulation).
7. GIF/emoji/sticker animation off locally (not the synced account setting).
Processes, CPU, RAM:
8. Network service in-process / audio service in-process (S, ~20-40 MB each; crash coupling risk). Measured Dec 26 on ARM64: 13 MB for the network service. The audio service has to stay on its own ([PERFORMANCE](PERFORMANCE.md#memory-and-background-use)).
9. `--enable-low-end-device-mode` (S). Measured Dec 26: changes nothing.
10. Keep Frame Cord off the prime core on battery (R, taskset on the process group).
11. GPU raster/ANGLE A/B on the device only (high risk, gated on the logged GPU status).

## Measuring
- CI (ubuntu-24.04-arm): smoke with `FC_PROFILE=full|lite`, 3 interleaved runs each, PSS +
  CPU over 60 s idle + CDP `Performance.getMetrics`; gate "lite <= full" within 10 %.
  Unit-test the power detector on fake sysfs trees.
- Device: perf-check samples battery `power_now` each second; A/B/A blocks of 5 min for
  closed / idle / call / call+480p / watching a stream / window hidden.

## UX
- Settings section "Frame Cord · Power" (Frame only): Auto / Always Full / Always Lite, live
  status ("On battery, 43 %, Lite"), per-lever toggles; env `FRAME_CORD_PROFILE`.
- A toast on each switch. Never change an active call or stream mid-flight.
- Later: profile chip on the overlay call bar.

## Phases
- P0: device checks above; log `[FrameCord] power ...` at start.
- P1: power detector + profile + settings section + CI measurements.
- P2: runtime levers 2, 3, 5, 6, 10.
- P3: lever 1 (with the hwStream timers made throttle-proof) and 4.
- P4: start-time levers 8, 9 with PSS proof; GPU A/B on the device.
- P5: overlay frame-rate cap and call-bar chip.
