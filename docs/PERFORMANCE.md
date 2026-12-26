# Performance: what a stream costs and how to make it cheaper

Research of 2026-12-23, against release frame.24. It answers three questions: can the 480p limit go up, does scaling down save power, and what else would make Frame Cord lighter. It ends with a measurement plan and a ranked to-do list. Everything needed to continue is in this file.

How to read it: **measured** means measured on the headset, with the date. **From the code** means read in source code, not seen on the headset. **Expected** means nobody has measured it yet.

## Feasibility check (Dec 23)

Every claim below was checked against the sources named, and what runs without a headset was run. **Verdict: the plan holds.** Corrections are worked into the text. What changed:

| Claim | Verdict |
| --- | --- |
| 480p is garbled today, padding cures it | **Very likely.** ffmpeg and driver sources agree, and the hand-recording work measured the same fault (12.4 to 12.5 dB at a width of 1056) and the same cure. Headset: step 1 |
| 720p works today | Right layout, but the encoder is given 16 lines past the picture, and ffmpeg sets a negative crop in the driver. Patch 0036 removes both |
| The colours are right | **Refuted**, see [wrong colours](#wrong-colours). New |
| The new 720p default reaches everybody | **Refuted.** The picker stores the default the first time, and a stored value wins. Needs a one-time switch |
| 60 fps works | **Doubtful.** ffmpeg tells the encoder the frame rate only on its input side, so it is told 30. Whether bitrate and speed hold is for step 1 |
| `-maxrate` and `-bufsize` limit the stream | **Refuted**: they do nothing for this encoder (from the code) |
| Changing the quality of a running stream works | **Refuted** for the hardware path up to 0.26.0: ffmpeg keeps its settings. 0.27.0 restarts it behind the same stream (tested with stand-ins and between two pages in Electron, not on the headset) |
| ffmpeg cannot make keyframes on request | **Refuted**: it can, over its input commands (tried with ffmpeg 6.1 and a software encoder). But the Linux 7.2 driver source has no such control for this encoder. Step 1 asks the device |
| framecorder's path works "without copies" | One copy on the GPU remains. No copies through the CPU |
| framecorder's 5 to 7 % applies to us | **Not comparable**: another source (the panels), HEVC and sound. Step 2 |
| Throttling the hidden window helps (to-do 8) | **Refuted as written**: on Linux a covered window does not count as hidden, and the app asks to stay unthrottled |
| `tools/stream-cost.py` can clear patch 0036 | It could not: its picture check always failed. **Fixed** in this repository |

## Short answers

1. **There is no 480p limit in frame.24.** 480p at 30 fps is only the default. The Go Live picker also offers 720p and 60 fps, plugged in and on battery alike. Anything above 720p is cut to 720p (`clampQuality` in `src/renderer/frame/sources.ts`). PR 4 had a real limit, 480p30 for streams started on battery. The findings below argue against it, so it was taken out there on Dec 23.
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
| Renderer | **Measured** 53 % on frame.6 (Dec 14), out of date | Not by design: the stand-in track was 128x72 until 0.26.0 and is 288x162 from 0.27.0, since 0.27.1 with a still card on it. The own tile no longer plays it ([why](#what-was-found-on-the-way)). Its cost on the Frame is **not measured**. On a PC the software encoder took 0.15 ms per picture at 128x72 and 0.37 ms at 320x180 |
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

### Wrong colours

**Found Dec 23, by running it.** ffmpeg's `scale_vulkan` takes the colour matrix from its input. For an RGB picture that is "none", so the encoder gets green as brightness instead of a real conversion, while viewers convert back with BT.709.

| Picture | Should be sent (Y, Cb, Cr) | Is sent | Viewers see |
| --- | --- | --- | --- |
| red 255,0,0 | 63, 102, 240 | 16, 128, 240 | 201,0,0 |
| green 0,255,0 | 173, 42, 26 | 235, 16, 16 | 54,255,18 |
| blue 0,0,255 | 32, 240, 118 | 16, 240, 128 | 0,0,237 |
| any grey | same | same | right |

ffmpeg also marks that picture as full range. Whether the Frame's encoder writes this into the stream, which would shift the brightness too, is not verified. Patch 0037 names the range as well.

- Run with FFmpeg 8.1.4 on software Vulkan. The headset has 8.0.1, whose source does the same. The last column is calculated. **Nobody has reported it from the headset**, and the Discord camera path is not affected.
- **Fix:** `setparams=colorspace=bt709` between `hwupload` and `scale_vulkan`. With it, all four pictures come out exactly right. The stream header should also name the matrix (`h264_metadata`), so that viewers need not guess. Built as patch 0037, in frame.25. The CPU scaler fallback has a smaller fault: it converts with the older BT.601 matrix (red gives 81, 90, 240) and does not say so. `out_color_matrix=bt709` cures it (also run here).
- `tools/stream-cost.py encoder` checks both on the headset.
- **This was not enough:** all of these runs fed 32-bit pictures, the camera sends 24-bit ones. See the next section.

### Red pictures up to 0.27.0

**Seen by the owner on Dec 24 with 0.27.0**, at 1080p, 720p and 480p: only black, white and red, no other colour. The own preview of that version was made from the same scaled picture, so **viewers must have got the same**, probably since the hardware encoder exists.

Why, from the source of FFmpeg 8.0.1, the headset's version, and by running it (and 8.1.4) on software Vulkan here:

1. The camera hands out RGB in a format that the GPU driver does not take. 24-bit RGB (3 bytes per pixel) is one that the software GPU here does not take, and we expect the same of the headset's driver; 32-bit with blue first is one that a driver may refuse. ffmpeg then quietly converts before `hwupload`.
2. ffmpeg picks `gbrp` for that, which keeps green, blue and red in three separate planes.
3. `scale_vulkan` reads only the first plane (`vf_scale_vulkan.c`, `scale_bilinear(0, ...)`). It takes green for red, and green and blue for zero.

| Picture | 0.27.0 | with patch 0049 |
| --- | --- | --- |
| white 255,255,255 | 255,1,0 | 255,255,255 |
| skin 200,150,120 | 150,0,0 | 200,150,120 |
| red, blue | black | red, blue |

**The white is not explained.** The owner named black, white and red. This cause turns white into red, so it cannot give a white spot. Either that was said loosely, or the headset's driver has a second fault. Patch 0052 is there for the second case.

- **Fix, patch 0049:** `scale,format=rgb0` before `hwupload`: the same picture in one plane with 4 bytes per pixel, red first. As far as we know Vulkan demands this format of every driver (from memory, the specification could not be opened here). `-noauto_conversion_filters` forbids ffmpeg to convert by itself. If a driver refuses `rgb0` all the same, ffmpeg stops at once and the app goes over to the CPU scaler, whose colours were always right.
- **Tried here** with 24-bit and 32-bit pictures, red first and blue first, with drivers that take everything, that refuse blue first, and that take only planes (the last two played by a filter): always the right colours, or a clean stop.
- Offering `bgr0` as well, our first idea, stays red with a 32-bit blue-first camera on a driver that refuses it.
- **Check on the device, patch 0052:** at the first Go Live, while the dialog is open, the app sends one picture with six stripes (white, red, green, blue, grey, skin) through the same GPU filters at 1280x720, and compares what comes back with BT.709, 6 of 255 allowed. Right: the GPU scales, and is not asked again until the app restarts. Wrong: the CPU scales every stream. No picture within 3 s, or an error: the CPU scales this one. (On the headset the whole start, from ffmpeg's to the confirmed stream, took 1.3 s at 720p and 2.3 s at 1080p in the log of 0.26.0, so one picture should be there in time.) Tried here with ffmpeg 8.0.1 and 8.1.4: right for the app's filters (0.2 s), wrong for those of 0.27.0 and frame.24. It does not cover the encoder behind it.
- **What the CPU costs instead:** 22 against 7 % of a core for the whole of ffmpeg at 720p30, measured on the headset on Dec 20 ([numbers](DEVICE.md)). Its colours were always right.
- **Why no test found it:** the runs above, `stream-cost.py` and our automated tests all fed 32-bit pictures. They now feed 24-bit ones, and one test looks at the colours on the viewer's side (`e2e`). The tests with the real GPU filters need an ffmpeg with working Vulkan (`FRAME_CORD_TEST_FFMPEG`, see [TESTING](TESTING.md)); the one in CI has none and skips them. There, a stand-in for the upload guards the fix.
- Which format the camera has, and what the headset's driver takes, was **not read on the headset**; the red picture says that they do not match. From 0.27.1 the log names the camera's format (`hw-encode camera ... delivers ...`) and the result of the check (`hw-encode colour check: ...`, with the colours that came back if they are wrong).
- **To confirm on the headset**, by somebody who watches the stream.

### 1080p

- Dec 14: ffmpeg gave no frames for 1920x1080 and hung. 1080 is not a multiple of 32, 1088 is. Whether padding cures the hang is **not verified**.
- framecorder records 1920x1080 on the same encoder by asking for the real size and setting a crop (`src/encoder.rs`, `set_crop`), so the hardware can do it.
- Discord's [caps page](https://support.discord.com/hc/en-us/articles/33694251638295-Discord-Account-Caps-Server-Caps-and-More) lists 720p30 for free accounts in Go Live, 1080p60 for Nitro Basic and source quality for Nitro. (The Nitro Basic value could not be confirmed a second time on Dec 23.) Vesktop offers higher sizes to everyone. Whether Discord's servers reject them is not verified. We should offer 1080p only as far as the account allows it.

**Built for 0.26.0 as "1080p (test)", not verified on a headset.** 30 fps only, Nitro and Nitro Classic only (Nitro Basic is left out because the sources disagree; one constant, `PREMIUM_TYPES_WITH_1080`). ffmpeg gets 5.0 Mbit/s (the same 0.08 bits per pixel and frame), WebRTC may send up to 6.0. The picture is padded to 1920x1088, cropped to 1080 in the H.264 header and marked level 4.0. Without a picture within 10 s the stream runs at 720p on the hardware encoder instead.

To check on the headset: `tools/stream-cost.py encoder` (padded 1080p), then one stream with a viewer: picture, sharpness, game frame times, and the upload.

### Quality at the same bitrate

- We send a full keyframe every second, so that new viewers and viewers who lost data recover quickly. Discord's [encoder article](https://discord.com/blog/from-blocky-to-brilliant-improving-video-quality-on-discord-go-live-on-amd-gpus) aims for one a minute and says a keyframe is 6 to 10 times as big as a normal frame. Fewer keyframes would give a visibly better picture for the same data (**expected**).
- That needs keyframes on request: the browser tells us when a viewer needs one (`keyframerequest` in [WebRTC Encoded Transform](https://www.w3.org/TR/2026/WD-webrtc-encoded-transform-20260611/); support in our Electron 45 not checked). ffmpeg can pass on such a request, but the driver source of Linux 7.2, the kernel last seen on the headset, has no control for it on this encoder. Step 1 asks the device. Without it, a longer distance between keyframes means a viewer who lost data sees a frozen picture for that long.
- The bitrate is fixed for the whole stream (from the code). Chromium's own bandwidth control only steers the placeholder. On weak Wi-Fi the stream does not get smaller. An own helper can change the bitrate live (`set_bitrate`).

## Existing projects

Dates and licences were read from the repositories on 2026-12-23 unless marked. Frame Cord is GPL-3.0; MIT, Apache-2.0 and BSD code can go into it if the notices are kept.

| Project | What it solves for us | Activity, licence | Use |
| --- | --- | --- | --- |
| [framecorder](https://github.com/coah80/framecorder) | Steam Frame recorder. GPU picture straight to the encoder, no camera feed, no copies through the CPU. Its docs give 5 to 7 % of a core at 1080p **72 fps including audio** (their measurement) | 0.2.1, 29 Nov 2026, MIT | **Reuse code**, see below |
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

Alternative worth a look before starting: write it in C++ beside `fc-overlay`, whose SteamVR and Vulkan code we already have and test. Then only the encoder part comes from framecorder.

1. Take `tiles.rs`, `gpu.rs`, `gpu_copy.rs`, `headset_view.rs`, `encoder.rs`, `openvr.rs`, the flat part of `lut.rs` and `shaders/convert.comp`. Keep the MIT notice in THIRD-PARTY-NOTICES (that file is on `main`).
2. H.264 only, 720p or 1080p, output on stdout. framecorder writes mp4, mkv or MPEG-TS without the markers our `AnnexBSplitter` looks for, so the helper should send each frame with its length in front. Commands on stdin: keyframe, bitrate, stop. Audio is not needed, venmic does that.
3. The app starts it instead of ffmpeg. ffmpeg stays as the fallback, with the same watchdog.
4. It must check that SteamVR runs before connecting. framecorder's README warns that an overlay app can otherwise start SteamVR's server and leave the headset stuck on passthrough.
5. It should be paced to 30 fps, as SteamVR draws the view for whoever records. framecorder takes its pace and its picture buffer from the display, which we have to replace.
6. End it with SIGTERM and wait. A killed process that still holds SteamVR's picture is a risk we do not take.
7. The picker's preview and the ffmpeg fallback still need the camera feed.

framecorder states that SteamVR ignores requests for another size of this view on the Frame, so a smaller source picture is not possible.

What it removes for certain: the camera feed process and ffmpeg's copies. **Measured** cost of those two today: 12 to 17 % plus 7 to 11 % of a core. What the helper itself would cost at 30 fps is not measured.

## Flame graphs: where RAM and CPU go

Asked for by the owner on Dec 26. `tools/cost-map.py` looks at one running Frame Cord and draws, for every process, what its RAM and its CPU time are spent on.

- **The sizes come from Linux.** RAM is PSS from `/proc/PID/smaps`: memory that several processes share is split between them, so the sum is right. CPU is the time that Linux counted per thread. Both are read first, before anything is switched on in the app.
- **What is inside comes from Chromium.** One memory dump (memory by allocator), then a recording of at most 10 s (tasks and JavaScript functions), over the DevTools port. `--heap` also shows which script holds the JavaScript memory.
- **Nothing private is kept**: only names of functions, script files and libraries, and numbers. No page addresses, no messages. The raw recording comes over the connection and is never written to the disk.
- `tools/cost-lab.py` starts a built app again and again with one switch changed at a time and compares. What needs a minute to show is counted against a run that waited as long: RAM falls by about 12 MB in that minute by itself. Not for the headset.
- The job [`cost-map`](../.github/workflows/cost-map.yml) runs both on ARM64 with the newest release and Discord's real login page, in every pull request that touches these tools. Its artifacts hold the recordings and `lab.json`.

```bash
python3 -I tools/cost-map.py page REC.json [REC.json ...] --lab */lab.json -o cost-map.html   # the page with the graphs
```

### On the headset

**The first way since 0.28.0 is the switch [Detailed logging](DETAILED-LOG.md):** no port, no cable, during normal use. What follows is the way with this tool, for what that log cannot say.

**Not done yet.** The method was checked in the sources of Electron 45.8.2, Chromium 156 and Linux 7.2, and tried on ARM64 in CI, not on the Frame. It needs no root and installs nothing. Rules in [DEVICE.md](DEVICE.md) apply: the owner's go-ahead, headset unworn, nobody else on it.

```bash
ssh frame 'cat > /tmp/cost-map.py' < tools/cost-map.py
ssh frame 'pgrep -x vrcompositor'   # note the number
ssh frame 'FRAME_CORD_UPDATE=0 FRAME_CORD_RESTARTS=0 FRAME_CORD_STOP_AFTER=600 ~/.local/bin/frame-cord --remote-debugging-port=9333' &
ssh frame 'ss -ltn | grep 9333'     # must say 127.0.0.1 and nothing else
ssh frame 'python3 -I /tmp/cost-map.py record --scene "logged in, idle" -o /tmp/idle.json'
```

- **While the port is open, every program on the headset can use the Discord login.** It closes only with the app. `FRAME_CORD_STOP_AFTER` ends the app after ten minutes; close it earlier when done, check that port 9333 is gone and that `vrcompositor` still has its number, then start normally.
- In a game use `--beside-a-game`: it reads `/proc` only. The recording inside Chromium takes 10,000 samples a second in every JavaScript thread (fixed in V8), which a game could feel.
- `--load` and `--heap` load Discord again and end a call.
- Graphics memory is listed on its own. On the Frame's driver it is not part of PSS (from the kernel source).
- Never take a heap snapshot (`.heapsnapshot`): it holds messages and the login.

### On the headset, first recording (Dec 26)

0.28.0, logged in, [detailed logging](DETAILED-LOG.md) on, the owner in a call without anybody else. CPU is percent of **one** core of eight, RAM is PSS. Averages without 20 s after each change and without the closer looks; the times say how much is left, so read the short ones as a hint.

| | Window shown, no call | Call, window shown | Call, 720p stream **in software** | Call, 1080p30 in hardware, window shown, Beat Saber running |
| --- | --- | --- | --- | --- |
| Length | 1.8 min | 0.2 min | 0.1 min | 1.8 min |
| Discord's page | 17 % | 33 % | 90 % | 39 % |
| Main process | 7 % | 7 % | 5 % | 20 % |
| GPU process | 6 % | 4 % | 16 % | 13 % |
| SteamVR's camera feed | | | 12 % | 18 % |
| ffmpeg, Go Live | | | | 9 % |
| Capture of the camera in Chromium | | | 8 % | 1 % |
| Sound | 0 % | 5 % | 5 % | 6 % |
| SteamVR helper | 1 % | 1 % | 0 % | 3 % |
| **All of Frame Cord** | **33 %** | **50 %** | **136 %** | **108 %** |
| RAM | 871 MB | 1010 MB | | 1337 MB |

- RAM with the stream: page 626 MB, ffmpeg 190, main process 188, GPU process 139, camera feed 59, the rest 134. The JavaScript of the page holds 130 to 160 MB of it.
- **With the window hidden** the same stream took 78 % instead of 105 % in all (10 s and 48 s in the middle of the same game): the main process 3 instead of 21 %, the GPU process 10 instead of 13 %, the helper 0.5 instead of 2.6 %. That was the still card in the own tile ([below](#what-was-found-on-the-way)), gone since 0.29.0. The new figure is **not measured** on the headset.
- The game: 90 pictures a second in the 2.4 minutes it ran, 17 dropped, 989 of 13072 shown twice by SteamVR (reprojected).
- The headset: hottest sensor 96 °C on average with the game, 19 W from the battery, 2.9 GB of RAM still free.
- Not in it: a long quiet time, a call with somebody, Krisp off, the page out of sight. The memory look at the JavaScript hung (fixed in 0.29.0), so which script holds the memory is not known yet.

### Result on ARM64, Discord's login page (Dec 26)

| Process | RAM idle | of it Linux could throw out | CPU idle | RAM right after loading | CPU while loading (15 s) |
| --- | --- | --- | --- | --- | --- |
| Discord's page (renderer) | 276 MB | 63 MB | 0.24 % | 435 MB | 12.5 % |
| Main process | 98 MB | 58 MB | 0.04 % | 102 MB | 1.1 % |
| Network service | 34 MB | 17 MB | 0.01 % | 33 MB | 0.4 % |
| Two zygotes, templates for new processes | 31 MB | 22 MB | 0.00 % | 31 MB | 0.0 % |
| Audio service | 25 MB | 14 MB | 0.01 % | 25 MB | 0.0 % |
| GPU process | 23 MB | 9 MB | 0.14 % | 24 MB | 0.8 % |
| **All** | **486 MB** | 182 MB | 0.44 % | **651 MB** | 14.9 % |

Inside Discord's page, idle: JavaScript 76 MB, C++ objects 62 MB, Chromium's program 60 MB, loaded files, nearly all scripts, 47 MB, page elements 16 MB, page data 5 MB. Of the C++ objects about 23 MB are the background picture of the login page. Logged in it is not shown; whether it leaves the memory then is not checked.

Read it with care: nobody is logged in, no graphics chip, no sandbox, no call. It says how the parts compare and what a switch does to them, **not what the headset uses**. The older figures (594 and 613 MB at the login page) come from the smoke test: a first start with an empty folder, counted after 30 s, when V8 has not cleaned up yet.

**What single switches change** (128 starts, median difference in RAM). As it is: 17 starts with about 497 MB and 19 with about 516 MB. The heavier ones hold the login page's background picture twice, by chance; each start is compared only with starts of its own kind.

| Changed | RAM | Lowest to highest | Starts |
| --- | --- | --- | --- |
| Script text packed and used files let go | -39 MB | -41 to -37 | 6 |
| Script text packed | -22 MB | -24 to -17 | 6 |
| Used script files let go | -18 MB | -19 to -17 | 6 |
| Network inside the main process | -13 MB | -14 to -10 | 8 |
| Small young heap (4 MB) | -3 MB | -3 to -1 | 4 |
| Small young heap (2 MB) | -3 MB | -3 to -2 | 4 |
| GPU work inside the main process | -3 MB | -4 to 0 | 8 |
| One raster thread | -2 MB | -4 to -2 | 4 |
| V8 optimizes for size | -2 MB | -3 to +2 | 4 |
| 60 s after a clean-up signal | 0 MB | -1 to +1 | 8 |
| Without lean mode | 0 MB | -1 to +1 | 6 |
| Low-end device mode | 0 MB | -2 to +1 | 4 |
| Lite profile | +1 MB | -1 to +1 | 6 |
| Graphics driver in use (software) | +71 MB | +69 to +73 | 4 |

A switch that changes V8 needs a warm-up of its own: V8's stored code only fits the switches it was made with. Without that, "V8 optimizes for size" seemed to save 24 MB, which was only the missing code, and every start cost 1 s more CPU. Keeping no loaded files (`--disable-features=MemoryCacheStrongReference`) saved 8 MB in 4 starts of an earlier run. It was not tried together with the others.

### What was found on the way

| Finding | How sure |
| --- | --- |
| **Chromium can pack the text of Discord's scripts away, but only for a page in the background** (`LessAggressiveParkableString`, on by default). Ours never counts as one. `--disable-features=LessAggressiveParkableString` packs it 60 s after the start: **22 MB less** in 6 starts. In 2 of them it cost about 3 s more CPU once, why is open | From Chromium's code and measured. The price: the first call into a packed script waits until it is unpacked, 4 to 6 ms for a 5 MB script on x64. Not measured on the headset |
| **Every script file that has run stays in memory with V8's code cache for it**, about 19 MB, as long as its `<script>` element is in the page. Discord leaves them in. Taking them out after the start lets go of it: **18 MB less**, and **39 MB less** together with the packed text (6 starts each, none of the last with extra CPU) | Measured. All functions still worked on a test page. Discord logged in is not tried |
| Loading Discord takes 1.7 to 2.5 s of CPU, about 2 s of it in the page, and 30 % of the page's part is V8 cleaning up. Vencord's own functions take about 0.2 s of it | Measured on ARM64, login page |
| At rest the app takes 0.2 to 2.5 % of a core, with or without any switch. The jumps are most likely V8's late clean-up, so small CPU differences at rest say nothing | Measured |
| Chromium's report does not say what is in "C++ objects (malloc)" (62 to 82 MB of the page). About 23 MB are **the background picture of Discord's login page**, an SVG of 1440x900, and by chance it is there twice | Measured: gone when the page is loaded without SVG pictures. The rest is open: Chromium's own sampler (`Memory.getSamplingProfile`) did not answer within 90 s here |
| Four of the six names in our lean list (`MediaRouter`, `DialMediaRouteProvider`, `OptimizationHints`, `Translate`) are not in Electron 45.8.2, and Electron switches the spare renderer off itself. That is why lean mode saves nothing | Certain: searched in the program and measured |
| Electron reports the whole window as changed for every frame (`frame_subscriber.cc:165`). So the floating window copies 4 MB several times for a blinking cursor, and the helper's partial upload is never used | Certain: read, and seen in the real Electron (8 of 8 frames for a change of 4x20 pixels) |
| While Go Live ran, the still card in the streamer's own tile was a new video picture for every encoded frame, and each one made Electron hand over the whole window again. The recording of 0.28.0 shows it: 29.8 pictures of the window a second with nothing moving on the page, and 103 % of a core for everything together, ffmpeg and camera feed too, with the window shown against 77 % hidden (main process 21 against 3 %). Now the tile stands still (`stillTile.ts`): it is paused, and Discord, which plays it again as soon as it hears of a pause, does not hear of it. Viewers get their 30 pictures as before | The cause is certain: in the recording one video plays and nothing else on the page draws more than a few times a second, and the real Electron does the same here with a page like Discord's. Measured here, not on the headset: 30.0 pictures a second before, 0.0 after; the main process 21 % of a core before, 0 % after |
| Discord stops receiving other people's video after 30 s out of sight. Ours never counts as out of sight (`backgroundThrottling: false`) | From the code of both (Discord build 701370). Cost not measured |
| `backgroundThrottling: false` also keeps the drawn tiles of a hidden page and V8 in its fast, memory-hungry mode. Leaving throttling on and adding `--disable-background-timer-throttling` and `--disable-renderer-backgrounding` would stop only the drawing | From Chromium's code. Whether gamescope ever reports a window as hidden is not known |
| Krisp noise cancellation is on by default in web clients and keeps running while muted | From Discord's code. Cost not measured |
| Linux Chromium never notices that RAM is short, so Discord does not shrink by itself when a game needs it | From the code |
| Our `usage` log line counts RSS, which counts shared memory once per process. Sums of it are too high. How the 840 MB of Dec 13 were counted is not written down | Certain. Compare only PSS with PSS |


## Memory and background use

**Measured**: about 594 MB at the login screen; turning off Chromium features in frame.5 saved none of it.

| Idea | What we know | Verdict |
| --- | --- | --- |
| Stop drawing while the window is not visible | The app sets `backgroundThrottling: false` (`mainWindow.ts`), so a hidden window keeps running at full rate (from the code). Must not disturb a call or the frame swap | Worth a test. In overlay mode it already stops when hidden |
| Network service inside the main process (`--enable-features=NetworkServiceInProcess2`; the name without the 2 does nothing) | Saves 13 MB (measured on ARM64). A crash there would take the app down | Possible, small |
| Audio service inside the main process | Go Live finds it by its name to keep the call out of the stream's sound (`venmic.ts`) | No |
| `--enable-low-end-device-mode` | Changes nothing (measured on ARM64). It also allows 16-bit colours | No |
| Smaller limits for drawn tiles (`--force-gpu-mem-available-mb`, `--force-gpu-mem-discardable-limit-mb`) | Helped Steam's own web helper on a small ARM device ([MicroDeck PR 23](https://github.com/xXJSONDeruloXx/MicroDeck/pull/23): 764 to 627 MB in one pair of runs, 771 to 671 in the other). Needs a real graphics chip to test | Only on the headset |
| Clean-up signal to Chromium when a game starts | On Linux it never reaches the page (from the code). Sent by hand it changes nothing either, against a start that waited as long (measured). | No |
| Let the kernel move a hidden Discord into compressed swap when a game starts (cgroup `memory.reclaim`) | Not tried. Unknown whether the headset has zram and hands the memory controller to user services. A call could stutter when pages come back | Look at the headset first |
| V8 lite mode | [V8's figures](https://v8.dev/blog/v8-lite): 22 % smaller heap, but it turns off code optimization. Most savings are in normal V8 already | No, costs CPU |
| Not watching others' streams on battery | Video decoding is in software here (from the code: hardware decoding is off) | Good, but changes what people see: a setting |
| Newer Electron | Discord gained 17 % CPU from Electron 42 (article above). We are on 45.5 | Done, comes with Vesktop |

Idle costs only 0.4 W (measured), so streams and calls matter more.

## Measurement plan

Tool: `tools/stream-cost.py`, run here from start to end with stand-ins (FFmpeg 8.1 on software Vulkan, a software encoder, a test picture as camera), not yet on the headset. It needs only python3 and ffmpeg, which the headset has. CPU numbers are percent of one core. Steps 1 and 2 together are [session A](DEVICE.md#session-a-encoder-and-capture-nobody-wears-the-headset).

### Step 1: encoder check, nobody wears the headset, about 4 minutes

Needs: SteamVR running, headset awake on the desk, no game, no stream. Unplugged if watts are wanted. It turns SteamVR's camera feed off and on and puts it back.

```bash
ssh frame 'cat > /tmp/stream-cost.py' < tools/stream-cost.py
ssh frame 'timeout -s TERM 480 python3 /tmp/stream-cost.py encoder'
ssh frame 'pgrep -a ffmpeg; systemctl --user is-active steamvr-v4l2cam'   # no ffmpeg, feed as before
```

First come the padded pictures and the colours, then the costs forwards and backwards, and last the pictures without padding, because those may read past the end of a frame.

| Line | Good | Then |
| --- | --- | --- |
| `KEYFRAME ON REQUEST` | yes | Fewer keyframes are possible with ffmpeg (to-do 9). No: only with a restart of the encoder |
| `PICTURE 854x480` and `1280x720 at 30 fps, padded` | `OK`: right size, 60 of 60 frames, over 20 dB (the garbled ones were at 10 to 13) | Patch 0036 may be merged. If not, do not merge it |
| `PICTURE 1920x1080 at 30 fps, padded` | `OK` | 1080p is possible, see to-do 6 |
| `PICTURE 1280x720 at 60 fps, padded` | `OK`, near 4.4 Mbit/s | 60 fps can stay. If the bitrate is far off, fix it first |
| `COLOURS as in frame.24` / `as the app does it` | `WRONG` / `OK` | Patches 0037 and 0049 do what they should |
| `COST 480p30` against `COST 720p30` | Within the noise of the two passes | Confirms short answer 2. If 480p is clearly cheaper, keep it for battery |
| `PICTURE 854x480 at 30 fps, as in frame.24` | `GARBLED` is what we expect | 480p was broken up to frame.24, patch 0036 fixes it |

One failed picture is repeated once by itself: this encoder drops a frame now and then (hand-recording work: 1 of 70 takes, and 2 of 14 failed at 16 Mbit/s).

The mirror picture is still while nobody wears the headset, so the costs are a lower bound.

### Step 2: framecorder trial, nobody wears the headset, 2 minutes

Shows what the new path costs before we build anything. This runs a third-party program without installing it and without root. Do not run its installer. It needs the headset **awake with its panels on** and opens the display device; if no picture comes, the packet count is 0. Its headset source can cost the game some frames, so never run it during one. Note the compositor's process id before and after.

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

How to read the stream's lines (from 0.27.0):

- `stream-stats` with `"placeholder":true` is the small stand-in track. Its OpenH264 and its size say nothing about the stream; `viewersGet` beside it does.
- `stream-quality` is the size, rate and highest bitrate that Discord was told. It comes again after every mute; that restarts nothing. Up to 0.26.0 the line was "Applied stream quality", and its numbers were those of the stand-in.
- `hw-encode sending`, every 10 s: `units`, `keys` and `bytes` came from the encoder, `rtpBytes` is what WebRTC sent in that time. Over a whole line the two should be close. Far less means that the picture does not go out.
- `pli` and `fir` count requests for a new keyframe since the start. A few when somebody joins are normal. A count that keeps rising points to a receiver that cannot decode. `nack` and `lost` are about the network. They come from the other end of the connection, with Discord its server, and are left out when it reports none. Whether Discord passes on what a viewer asks for is **not verified**.
- `hw-encode changed to ... N ms without a picture` is how long viewers saw a still picture.
- `camera ready` says when the unit ran, the device was there and the feed's program had it open, within the fixed 3.5 s. Shorten the wait only when these times say what to wait for.

This settles what the renderer costs now, and which of its threads (page, workers, WebRTC) the cost sits in. With patch 0035 every later stream logs the same per process, so no further sessions are needed for that.

Optional, for game frame times and GPU load: run `frame-perf-overlay --dump-metrics --vr --count 840` next to it (release from its repository). Not tried by us.

## Ranked to-do list

Ranked by expected benefit against effort and risk.

| # | What | Benefit | Effort, risk | State |
| --- | --- | --- | --- | --- |
| 1 | Pad the encoder input (patch 0036) | Correct 480p, no read past the picture at 720p | Small. Also changes the working 720p path, so look at the picture in the [test round](DEVICE.md#test-round-for-0260) | In frame.25 |
| 2 | 720p30 as default (patch 0035) | Sharper picture, same bitrate | Small, low | In frame.25 |
| 3 | Drop the 480p cap on battery from PR 4 | Battery users keep 720p, and are not moved onto the garbled size | Small | Done, the cap never shipped |
| 3a | Right colours (new patch 0037) | Viewers see the game's real colours | Small, low | In frame.25 |
| 3b | Move a stored 480p30 to 720p once (patch 0038) | The new default reaches everybody | Small, low | In frame.25 |
| 3c | Restart ffmpeg when the quality of a running stream changes | Today the choice does nothing until the next stream | Small, medium: touches the running stream | Built for 0.27.0, headset check open |
| 4 | Log what a stream costs (patch 0035) | Shows where the CPU goes from normal use | Small, low: one line every 10 s, only while streaming | In frame.25 |
| 5 | Own capture and encode helper from framecorder | Removes camera feed and copies; allows keyframes on request and live bitrate | Large: Rust helper, CI build, fallback. Medium risk: talks to SteamVR | After step 2 |
| 6 | Offer 1080p, as far as the account allows | Sharper for viewers | Small once step 1 passes, more bitrate and encoder work | After step 1 |
| 7 | Slim down the renderer | It is the largest part of the RAM ([flame graphs](#flame-graphs-where-ram-and-cpu-go)) | See 11 to 16 | After a recording on the headset |
| 8 | Throttle the hidden window | None as written, see the check above | | Dropped |
| 9 | Fewer keyframes, on request | Better picture at the same bitrate | With ffmpeg if the device has the control, else with 5 | After step 1 |
| 10 | Memory switches | Small: 13 MB for the network service, next to nothing for the others (measured on ARM64) | Tiny | Owner's choice |
| 10a | **Pack the text of the scripts, let go of used script files** ([what was found](#what-was-found-on-the-way)) | 39 MB less RAM at the login page | Small: one switch in `main.ts`, one line after the start. A pause of some ms when a packed script is needed | Best saving so far. Owner's choice, then a check logged in |
| 11 | **Flame graphs on the headset**, logged in: idle, in a call, with Go Live. With [detailed logging](DETAILED-LOG.md), no open port; `cost-map.py` ([how](#on-the-headset)) only if that leaves a question open | Decides 12 to 16 | Small | **First recording done** ([numbers](#on-the-headset-first-recording-dec-26)), more with the [test round for 0.29.0](DEVICE.md#test-round-for-0290) |
| 12 | The still card in the own tile is not played as a video | CPU in every stream with the window in view | Small, low: `stillTile.ts`, no patch of Discord's code | **In 0.29.0** (patch 0058), headset check open |
| 13 | Floating window: compare rows, send only what changed. Compare with what is in the **same** slot, there are two | Little, since 12: Electron's own two copies of each picture stay. Tried here: one changing line of text costs 0.12 instead of 3.9 MB per picture, the helper 0.9 instead of 4.1 % of a core, the main process about the same | Small, low. The helper's partial upload has never been seen on the Frame's GPU | Built and tested on Dec 26, left out of 0.29.0 |
| 14 | Tell Discord when nobody sees it (visibility only, never focus), and stop drawing while hidden | CPU in calls with video, and RAM | Medium: must come back at once | After 11 |
| 15 | Krisp off or lighter, also while muted | CPU in every call | Small, but friends may hear more noise | Try by hand first: change it in Discord's voice settings, then join the call again |
| 16 | Small clean-ups: lean list, badge counting, statistics in calls without video, PSS instead of RSS in the log | Next to nothing | Small, low | Together with other work |

Dropped: software scaling (three times the CPU, measured), HEVC (crashes in ffmpeg, and the swap only handles H.264), AV1 (no hardware encoder), other Discord clients, anything that needs the user's token.

## Notes for whoever continues

- Patch numbers: [work plan](ROADMAP.md#how-the-drafts-got-to-main).
- When the hardware encoder ends without a frame, the app may skip its retry with the CPU scaler, and a GPU that passes the colour check but gives no picture in the stream is tried again on every stream (from the code).
- The cloud environment could not reach the npm registry, so `app/build.sh --check` only runs in CI (`app.yml`, on every push to a branch).
