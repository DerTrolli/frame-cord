# Changelog

Frame Cord versions are `<Vesktop version>-frame.<n>`; each is a release `app-v<version>` built by CI from `app/VERSION`. Dates are 2026. Reconstructed from the git history on Dec 17; see `git log -- app/VERSION` for the commits.

## 1.7.2-frame.24 (Dec 17, unreleased until merged)
- Lite (on battery) caps a new Go Live at 480p30 (Lite lever 3). The saved quality is kept and comes back when plugged in; a running stream is never changed.
- Overlay: a helper that cannot start (missing or not executable) now gives up with a clear log line instead of leaving the overlay silently dead; other spawn errors retry (patch 0031).
- Tools (Dec 18 review): `get.sh` installs the probe into `~/.local/share/frame-cord-probe` and no longer wipes an installed Frame Cord; the probe hides the user name everywhere; `try-vesktop.sh` keeps the Discord page's console lines out of the report; installer downloads are https-only and `~/.local/share/frame-cord` is private to your user; the release job is the only CI step that can write.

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
