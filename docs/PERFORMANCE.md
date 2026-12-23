# Performance: what a stream costs and how to make it cheaper

Research of 2026-12-23, against release frame.24. It answers three questions: can the 480p limit go up, does scaling down save power, and what else would make Frame Cord lighter. It ends with a measurement plan and a ranked to-do list. Everything needed to continue is in this file.

How to read it: **measured** means measured on the headset, with the date. **From the code** means read in source code, not seen on the headset. **Expected** means nobody has measured it yet.

## Short answers

1. **There is no 480p limit in frame.24.** 480p at 30 fps is only the default. The Go Live picker also offers 720p and 60 fps, plugged in and on battery alike. Anything above 720p is cut to 720p (`clampQuality` in `src/renderer/frame/sources.ts`). Open PR 4 would add a real limit: 480p30 for streams started on battery (its patch `0030-Frame-Cord-Lite-caps-...`). The findings below argue against that limit.
2. **Scaling down to 480p saves next to nothing compared with 720p.** SteamVR always delivers 1920x1080, and the picture has to be converted for the encoder whatever size is sent. At 30 fps both sizes also use the same 2.5 Mbit/s. 720p should be the default.
3. **1080p is possible later, but not proven.** The encoder hung on 1080p in our only try. By Discord's own table 1080p also needs a paid plan.
4. **The 480p stream is probably garbled on the headset today** (from the code, see below). Patch 0036 fixes it. The first step of the measurement plan checks it.
5. **The biggest known saving is a different capture path**: take SteamVR's picture on the GPU and hand it straight to the encoder. An MIT-licensed app for the Steam Frame, framecorder, already does this.
6. **The "renderer uses 53 % of a core" figure is out of date.** It was measured on frame.6. frame.7 then shrank the picture that the renderer has to process from 1280x720 to 128x72, and nobody has measured since.

## Where the resolution is decided

| Place | What it does |
| --- | --- |
| `src/renderer/frame/sources.ts` | Options 480/720 and 30/60, the default, and the cut to 720p |
| `src/renderer/patches/screenShareFixes.ts` | Reads the saved choice (`State.store.screenshareQuality`); a saved choice wins over the default |
| `src/renderer/frame/headsetView.ts` | Turns the height into a width: 480 gives 854x480, 720 gives 1280x720 |
| `src/main/frameEncoderCore.ts` | Bitrate: width x height x fps x 0.08, at least 2.5 and at most 8 Mbit/s; builds the ffmpeg command |
| `src/main/framePowerCore.ts`, `src/renderer/frame/power.ts` | Lite on battery: only animations and typing dots. It does not touch streams in frame.24 |

| Stream | Bitrate the code asks for |
| --- | --- |
| 480p30 | 2.5 Mbit/s (minimum) |
| 720p30 | 2.5 Mbit/s (minimum) |
| 480p60 | 2.5 Mbit/s (minimum) |
| 720p60 | 4.4 Mbit/s |
| 1080p30 | 5.0 Mbit/s |
| 1080p60 | 8.0 Mbit/s (maximum) |

## What each step costs

Path today: SteamVR draws the headset view on the GPU, its camera feed copies it into `/dev/video99` as 1920x1080 RGB, ffmpeg drops frames to 30 fps, uploads to the GPU, scales and converts to NV12, downloads, copies into the encoder. The H.264 frames go through the app to Discord's web code, where they replace the frames of a tiny placeholder video.

| Step | Cost | Depends on the stream size? |
| --- | --- | --- |
| SteamVR camera feed (`steamvr-v4l2cam`) | **Measured** 12 to 17 % of a core while running (Dec 14). Off while nothing uses the camera | No, always 1080p at the headset's refresh rate |
| SteamVR drawing the headset view | framecorder's docs: about 0.45 ms GPU per frame, only while something records it. Not measured by us | No |
| ffmpeg: read, scale on the GPU, encode at 720p30 | **Measured** 7 % of a core alone (Dec 20), 11 % in a song (Dec 14) | Slightly, not measured at other sizes |
| Same with scaling on the CPU | **Measured** 22 to 23 % (Dec 20) | Yes |
| Hardware encoder itself | **Measured** 3.1 mJ and 0.7 ms CPU per 1152x1024 frame at full speed (Dec 20, hand-recording work, frame-hand-tests PR 39). Not measured at stream speed | Yes, grows with the pixels |
| Renderer | **Measured** 53 % on frame.6 (Dec 14), out of date | Not by design: the placeholder is always 128x72 |
| Audio process, GPU process | **Measured** 9 % and 3 % (Dec 14, frame.6) | No |
| Wi-Fi | Not measured. Follows the bitrate | Only above the 2.5 Mbit/s minimum |

Software encoding for comparison: 480p took 97 % of a core and 720p took 111 % (**measured** Dec 14). So even then most of the cost did not depend on the size.

### Would sending the source resolution be cheaper than scaling?

No. The encoder does not take RGB: it takes NV12 or a compressed form of it ([kernel patch adding QC08C](https://lkml.iu.edu/hypermail/linux/kernel/2601.1/14292.html)). So every frame is converted anyway, and scaling happens in the same GPU step. At 1080p the scaling part is gone, but there is more to download, encode and send. How much more is what step 1 of the plan measures.

### Whole headset

**Measured** Dec 14: 17.2 W with Frame Cord closed, 17.6 W idle in the app, 20.0 W in a call with a 720p30 stream. So call plus stream cost 2.8 W. A per-size number does not exist.

## Encoder findings

### 480p is probably garbled (from the code, not seen)

- The iris encoder driver rounds its input to rows of N x 128 bytes and N x 32 lines (`iris_venc_s_fmt_input`, [iris_venc.c](https://codebrowser.dev/linux/linux/drivers/media/platform/qcom/iris/iris_venc.c.html)). For 854x480 that is rows of 896.
- ffmpeg 8.0.1, the version on the headset, does not look at the driver's row length. `v4l2_buffer_swframe_to_buf` in `libavcodec/v4l2_buffers.c` copies its own rows. Filters use rows aligned to `av_cpu_max_align()`, which is 16 on ARM (`libavutil/aarch64/cpu.c`). For 854 that is rows of 864.
- Rows written at 864 and read at 896 shear the picture. A simulation of just that mix-up on a test picture gave 9.8 dB against the original, which is unusable. The hand-recording work measured 12.5 dB on the headset for the same reason with a width of 1056.
- 720p has the right row length (1280 = 10 x 128) and a full song streamed fine. But the driver asks for 736 lines, and ffmpeg copies 736 lines of a 720 line picture, so it reads past the end of the picture. Harmless so far, but not safe.
- **Fix, patch 0036**: pad to 896x480, 1280x736 or 1920x1088 before the encoder, and write the crop into the H.264 header, so viewers still get 854x480, 1280x720 or 1920x1080. Tested here with a software encoder; not on the headset.

### 1080p

- Dec 14: ffmpeg gave no frames for 1920x1080 and hung. 1080 is not a multiple of 32, 1088 is. Whether padding cures the hang is **not verified**.
- framecorder records 1920x1080 on the same encoder by asking for the real size and setting a crop (`src/encoder.rs`, `set_crop`), so the hardware can do it.
- Discord's [caps page](https://support.discord.com/hc/en-us/articles/33694251638295-Discord-Account-Caps-Server-Caps-and-More) lists 720p30 for free accounts in Go Live, 1080p60 for Nitro Basic and source quality for Nitro. Vesktop offers higher sizes to everyone. Whether Discord's servers reject them is not verified. We should offer 1080p only as far as the account allows it.

### Quality at the same bitrate

- We send a full keyframe every second, so that new viewers and viewers who lost data recover quickly. Discord's [encoder article](https://discord.com/blog/from-blocky-to-brilliant-improving-video-quality-on-discord-go-live-on-amd-gpus) aims for one a minute and says a keyframe is 6 to 10 times as big as a normal frame. Fewer keyframes would give a visibly better picture for the same data (**expected**).
- That needs keyframes on request: the browser tells us when a viewer needs one (`keyframerequest` in [WebRTC Encoded Transform](https://www.w3.org/TR/2026/WD-webrtc-encoded-transform-20260611/); support in our Electron 45 not checked). ffmpeg cannot pass such a request to this encoder while it runs. An encoder helper of our own can (framecorder's `force_keyframe`).
- The bitrate is fixed for the whole stream (from the code). Chromium's own bandwidth control only steers the placeholder. On weak Wi-Fi the stream does not get smaller. An own helper can change the bitrate live (`set_bitrate`).

## Existing projects

Dates and licences were read from the repositories on 2026-12-23 unless marked. Frame Cord is GPL-3.0; MIT, Apache-2.0 and BSD code can go into it if the notices are kept.

| Project | What it solves for us | Activity, licence | Use |
| --- | --- | --- | --- |
| [framecorder](https://github.com/coah80/framecorder) | Steam Frame recorder. GPU picture straight to the encoder, no camera feed, no copies. Its docs give 5 to 7 % of a core at 1080p **72 fps including audio** (their measurement) | 0.2.1, 29 Nov 2026, MIT | **Reuse code**, see below |
| [frame-perf-overlay](https://github.com/sasaken1102r/frame-perf-overlay) | Reads frame time, dropped frames, GPU load and power rails on the Frame, also without its panel (`--dump-metrics --vr`). We had no GPU load or frame time so far | 13 Dec 2026, MIT | **Use as a tool** for measuring |
| [Vesktop](https://github.com/Vencord/Vesktop) | Our base. Its worker for hardware-encoded streams is where we swap frames | 1.7.2, 27 Nov 2026, GPL-3.0 | Already used |
| [Poyo's Frame Utils](https://github.com/Poyotoron/Frame-Utils) | Reads and sets SteamOS performance profiles over D-Bus | 9 Dec 2026, MIT | Idea only |
| [Sunshine PR 5717](https://github.com/LizardByte/Sunshine/pull/5717) | Zero-copy into V4L2 encoders, needs a patched ffmpeg | Open; licence of the parts not checked | Idea only, framecorder is closer |
| [v4l2loopback](https://github.com/v4l2loopback/v4l2loopback) | The driver behind `/dev/video99`. Its code has no DMABUF export, so the camera feed cannot be made zero-copy | 3 Dec 2026, GPL | Rules that route out |
| [Chromium's V4L2 encoder](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/media/gpu/v4l2/v4l2_video_encode_accelerator.cc) | Hardware encoding inside the browser, no swapping | Active, BSD | Not now: probably needs our own Electron build |
| [Discord-video-stream](https://github.com/Discord-RE/Discord-video-stream), [chigocord](https://github.com/Emanuel250YT/chigocord) | Go Live without a browser | Not checked further | **Do not use**: needs the user's token. Discord [forbids automated user accounts](https://support.discord.com/hc/articles/115002192352) |
| [gpu-screen-recorder](https://man.archlinux.org/man/gpu-screen-recorder.1.en), [wl-screenrec](https://github.com/russelltg/wl-screenrec) | GPU screen recording on Linux | Active | Not useful: no V4L2 encoder |
| Equibop, GoofCord, Steamcord | Other Discord clients on Electron | Not checked further | No lighter engine, same base technology |

Not looked at: Legcord, WebCord, Dissent, Abaddon, discordo, WiVRn, ALVR, Selkies.

Discord is also rewriting its desktop app in Rust. An early Windows build showed 290 MB of memory ([Wccftech, Nov 2026](https://wccftech.com/discord-is-ditching-electron-for-rust-with-early-windows-build-using-just-290mb-of-ram/)). The article names no Linux or ARM version. If one appears, much of this work changes. Discord is testing a "Game Mode" that cuts animations while a game runs ([Windows Latest, Sep 2026](https://www.windowslatest.com/2026/09/27/electron-is-one-of-windows-11s-biggest-ram-offenders-and-discords-game-mode-doesnt-fix-it/)); our Lite mode already does that part.

### How framecorder would fit

`framecorder --source headset` uses the same picture as our camera feed (SteamVR's headset view, `system.HeadsetView`, read through `IVROverlayView`). That mode needs no root. Its other source, the panels, also shows passthrough and menus but needs root rights, so it is not for us.

Plan for a helper `fc-stream`:

1. Take `gpu.rs`, `gpu_copy.rs`, `headset_view.rs`, `encoder.rs`, `openvr.rs`, the flat part of `lut.rs` and `shaders/convert.comp`. Keep the MIT notice in THIRD-PARTY-NOTICES (that file comes with PR 4).
2. H.264 only, 720p or 1080p, output on stdout in the format that `AnnexBSplitter` already reads. Commands on stdin: keyframe, bitrate, stop. Audio is not needed, venmic does that.
3. The app starts it instead of ffmpeg. ffmpeg stays as the fallback, with the same watchdog.
4. It must check that SteamVR runs before connecting. framecorder's README warns that an overlay app can otherwise start SteamVR's server and leave the headset stuck on passthrough.
5. It should be paced to 30 fps, as SteamVR draws the view for whoever records.

framecorder states that SteamVR ignores requests for another size of this view on the Frame, so a smaller source picture is not possible.

What it removes for certain: the camera feed process and ffmpeg's copies. **Measured** cost of those two today: 12 to 17 % plus 7 to 11 % of a core. What the helper itself would cost at 30 fps is not measured.

## Memory and background use

**Measured**: about 594 MB at the login screen; turning off Chromium features in frame.5 saved none of it.

| Idea | What we know | Verdict |
| --- | --- | --- |
| Stop drawing while the window is not visible | The app sets `backgroundThrottling: false` (`mainWindow.ts`), so a hidden window keeps running at full rate (from the code). Must not disturb a call or the frame swap | Worth a test. In overlay mode it already stops when hidden |
| Network and audio service inside the main process | `LITE-PLAN.md` guesses 20 to 40 MB each. No source found that confirms it. A crash there would take the app down | Only with a measurement |
| `--enable-low-end-device-mode` | No figures found for desktop Linux | Only with a measurement |
| V8 lite mode | [V8's figures](https://v8.dev/blog/v8-lite): 22 % smaller heap, but it turns off code optimization. Most savings are in normal V8 already | No, costs CPU |
| Not watching others' streams on battery | Video decoding is in software here (from the code: hardware decoding is off) | Good, but changes what people see: a setting |
| Newer Electron | Discord gained 17 % CPU from Electron 42 (article above). We are on 45.5 | Done, comes with Vesktop |

Idle costs only 0.4 W (measured), so streams and calls matter more.

## Measurement plan

Tool: `tools/stream-cost.py`, tried here with stand-ins for the headset, not yet on it. It needs only python3 and ffmpeg, which the headset has. CPU numbers are percent of one core.

### Step 1: encoder check, nobody wears the headset, about 4 minutes

Needs: SteamVR running, headset awake on the desk, no game, no stream. Unplugged if watts are wanted. It turns SteamVR's camera feed off and on and puts it back.

```bash
ssh frame 'cat > /tmp/stream-cost.py' < tools/stream-cost.py
ssh frame 'timeout -s TERM 480 python3 /tmp/stream-cost.py encoder'
ssh frame 'pgrep -a ffmpeg; systemctl --user is-active steamvr-v4l2cam'   # no ffmpeg, feed as before
```

First come the picture checks, then the costs forwards and backwards.

| Line | Good | Then |
| --- | --- | --- |
| `PICTURE 854x480 as in frame.24` | If far below the padded line (the simulation gave 9.8 dB): 480p is garbled today | Release patch 0036 soon |
| `PICTURE 854x480 padded`, `1280x720 padded` | 60 of 60 frames, above 30 dB, right size | Patch 0036 may be merged. If not, do not merge it |
| `PICTURE 1920x1080 padded` | Same | 1080p is possible, see to-do 6 |
| `COST 480p30` against `COST 720p30` | Within the noise of the two passes | Confirms short answer 2. If 480p is clearly cheaper, keep it for battery |

The mirror picture is still while nobody wears the headset, so the costs are a lower bound.

### Step 2: framecorder trial, nobody wears the headset, 2 minutes

Shows what the new path costs before we build anything. This runs a third-party program without installing it and without root. Do not run its installer.

```bash
ssh frame 'set -e; mkdir -p /tmp/fcr; cd /tmp/fcr
curl -fsSLo f.tgz https://github.com/coah80/framecorder/releases/download/v0.2.1/framecorder-arm64.tar.gz
echo "e0eb09b57834b859c4af6fa68f7b48d12ed4296a8a5cc0e6f4a716667b4477a8  f.tgz" | sha256sum -c
tar xzf f.tgz payload.tar; tar xf payload.tar bin/framecorder
timeout -s INT 90 bin/framecorder --source headset --codec h264 --width 1280 --height 720 --fps 30 --bitrate 3 --no-audio --duration 60 t.mp4
ffprobe -v error -count_packets -show_entries stream=codec_name,width,height,nb_read_packets -of csv t.mp4'
```

Read the `perf summary` line (recorder CPU, GPU, shader time). Compare with ffmpeg plus camera feed from step 1. Afterwards delete `/tmp/fcr`. SteamVR must still run (`pgrep vrcompositor`).

### Step 3: one live stream, Trolli wears the headset, one session

Needs steps 1 and 2 done, and a build with patches 0035 and 0036 installed. Start before the session:

```bash
ssh frame 'cat > /tmp/stream-cost.py' < tools/stream-cost.py
ssh frame 'timeout -s TERM 900 python3 /tmp/stream-cost.py watch --secs 840'
```

What Trolli does: join a call with someone watching, play one song without a stream, one with Go Live at 720p30, one at 480p30. Then say whether anything stuttered. The viewer says whether both pictures look right.

Then collect `~/fc-stream-cost-watch.txt` and the `usage`, `stream-stats` and `hw-encode` lines:

```bash
ssh frame 'grep -E "\[FrameCord\] (usage|stream-stats|hw-encode|go-live)" ~/.local/share/frame-cord/app.log | tail -n 200'
```

This settles what the renderer costs now, and which of its threads (page, workers, WebRTC) the cost sits in. With patch 0035 every later stream logs the same per process, so no further sessions are needed for that.

Optional, for game frame times and GPU load: run `frame-perf-overlay --dump-metrics --vr --count 840` next to it (release from its repository). Not tried by us.

## Ranked to-do list

Ranked by expected benefit against effort and risk.

| # | What | Benefit | Effort, risk | State |
| --- | --- | --- | --- | --- |
| 1 | Pad the encoder input (patch 0036) | Correct 480p, no read past the picture at 720p | Small. Also changes the working 720p path, so step 1 must pass first | Built, draft |
| 2 | 720p30 as default (patch 0035) | Sharper picture, same bitrate | Small, low | Built, draft |
| 3 | Drop the 480p cap on battery from PR 4 | Battery users keep 720p | Small. Decide after step 1 | Open, Trolli's decision |
| 4 | Log what a stream costs (patch 0035) | Shows where the CPU goes from normal use | Small, low: one line every 10 s, only while streaming | Built, draft |
| 5 | Own capture and encode helper from framecorder | Removes camera feed and copies; allows keyframes on request and live bitrate | Large: Rust helper, CI build, fallback. Medium risk: talks to SteamVR | After step 2 |
| 6 | Offer 1080p, as far as the account allows | Sharper for viewers | Small once step 1 passes, more bitrate and encoder work | After step 1 |
| 7 | Slim down the renderer | Unknown until step 3 | Unknown | After step 3 |
| 8 | Throttle the hidden window | Unknown | Medium: must not touch calls or streams | Test needed |
| 9 | Fewer keyframes, on request | Better picture at the same bitrate | Comes with 5 | After 5 |
| 10 | Memory switches | Probably small | Small, but only with before and after numbers | Low priority |

Dropped: software scaling (three times the CPU, measured), HEVC (crashes in ffmpeg, and the swap only handles H.264), AV1 (no hardware encoder), other Discord clients, anything that needs the user's token.

## Notes for whoever continues

- Patches: `main` ends at 0030. PR 4 has its own 0030, 0031 and 0032 and needs a rebase. The overlay work uses 0040. This branch uses 0035 and 0036; both also apply on top of PR 4's 480p patch.
- `app/VERSION` is unchanged here, so merging this does not publish a release. Patches reach the headset with the next version bump.
- The cloud environment could not reach the npm registry, so `app/build.sh --check` only runs in CI (`app.yml`, on every push to a branch).
