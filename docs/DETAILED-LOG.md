# Detailed logging

A switch in Frame Cord's settings, under Logging, since 0.28.0. **Off until you switch it on.** It writes down what every process, call, stream and the headset itself use while you test, so that one test in a real call answers many questions later. Asked for by the owner on Dec 26.

It stays on after a restart until you switch it off. The switch works at once, also during a call.

## What is written, and what never is

- **Written:** numbers and times, names of processes, threads, scripts and functions, names of the programs that run (a game too), which Vencord plugins run, Frame Cord's own log lines, and what is open by kind only ("server channel", "direct message").
- **Never:** messages, names of people, servers or channels, Discord's ids, addresses on the web or in the network, the name of your user account. Nothing of the kind is asked for, and every line goes through `clean()` (`src/shared/frameDetail.ts`) as the last step before the file. Of a closer look only sizes, times and the names of functions, script files and Chromium's own areas are kept. A test fills a made-up Discord with names, ids and addresses and looks for them in everything that was written.
- **Nothing is sent.** The files stay on the headset, only your own user can read them.

## Where

`~/.local/share/frame-cord/detailed/<date_time>/`, a folder for each time it was switched on or the app was started. One recording ends at 200 MB, all together stay under 500 MB (the oldest go first), and nothing is written with less than 1 GB free. The settings page says so when it has stopped.

To hand one over, pack the folder on the headset:

```bash
tar czf ~/frame-cord-detailed.tgz -C ~/.local/share/frame-cord detailed
```

## Reading it

On any computer with Python and this repository:

```bash
python3 tools/detail-log.py tables frame-cord-detailed.tgz -o report.md
```

Everything side by side for each situation: quiet, in a call, streaming, with the SteamVR window, with the page out of sight. 20 s after each change and the closer looks count for none.

```bash
python3 tools/detail-log.py flames frame-cord-detailed.tgz -o detail-log.html
```

A page with one flame graph per process, for memory and CPU, for each situation that lasted about a minute.

## The files

`log.jsonl` has one line per entry. `t` is seconds since the recording began, `k` says what it is. CPU is percent of **one** core, memory is in MB. With a normal speed (`everyMs` 2000):

| `k` | How often | What |
| --- | --- | --- |
| `start` | once | Versions, kernel, system, cores, memory, Frame Cord's settings that matter for speed, names of the start switches |
| `cpu` | 2 s | CPU of each process. `page` is Discord's page, `window` another one (the launch screen), `helper` the SteamVR window's program, `camera` SteamVR's camera feed, `ffmpeg` the Go Live encoder |
| `sys` | 2 s | Load of each core, how much of the time something waited for a core, memory or the disk (Linux "pressure"), memory, zram, clocks, the five hottest sensors, battery and its watts |
| `threads` | 10 s | Per process: thread name, CPU, time it waited for a core that another program had, how often it ran per second |
| `mem` | 10 s | Own memory (`anon`), files, shared, swapped out |
| `others` | 10 s, and when something starts or ends | The ten busiest programs that are not ours: name, CPU, memory |
| `pss` | 30 s | Memory with the shared part split between the processes, so that they add up |
| `graphics` | 30 s | Graphics memory and use of the graphics chip per process, if the driver says so |
| `counters` | 10 s | Discord's page: share of time in JavaScript, layout and styles, JavaScript memory, number of elements, listeners and workers |
| `page` | 10 s | What is open (kind only), visible or not, frames that took too long and the scripts that caused them, slow clicks |
| `rtc` | 10 s, in a call | Each video that goes out or comes in: bitrate, size, frames, time per frame, losses, who encodes; voices that arrive, all together (`hidden`: sound that was missing and had to be made up) |
| `voice` | when it changes | Discord's voice filters: Krisp, noise suppression, echo cancelling |
| `main` | 10 s | How late the main process was, what the SteamVR window copied, what the encoder delivered (counted since the start) |
| `helper` | 10 s, only while the setting "SteamVR window" is on | Uploads of the window, and SteamVR's own counters for the running game: frames shown, dropped, reprojected, times (counted since the game began) |
| `event`, `say` | when it happens | Page loads, call, window shown or hidden, plugins, `slept` (the headset was asleep, or its clock was set); our own `[FrameCord]` log lines |
| `look` | see below | Names the file of a closer look |

**Closer looks.** The first time that something goes on (a call, a stream, the SteamVR window), 45 s after it began and at least 2 minutes after the look before; then every 10 minutes, but not again during a stream. For 10 s: which functions run in Discord's page and in the main process (`cpu-*.json.gz`). The first time also Chromium's own memory list (`memory-*.json.gz`) and which script holds the JavaScript memory (`heap-*.json.gz`). `event` lines "look begins" and "look ends" mark the time, because looking costs something itself.

Good to know when reading:

- The page's CPU recording counts clock time, also while the page waited for a core. `threads` has the real CPU; the reader scales to it.
- In the main process the recording sees JavaScript only. "Idle" there means that no JavaScript ran, not that the thread did nothing.
- A thread that began or ended within the 10 s is missing in `threads`, but its time is in `cpu`.
- **0.28.0 only:** on Discord's real page the closer look at the JavaScript memory never ended, so the first look of a recording says "look begins" and nothing follows. Electron drops an answer of Chromium's debugger without a word when it is nested deeper than 200 levels, and Discord's calls go deeper. Since 0.29.0 the look asks for 64 levels, and every step of a look ends after 20 s at the latest. The reader ends such a look at the last file it wrote and counts the time after it again.
- If the recorder ever hung in a read that never returns, the app would not end by itself; the launcher ends it at the next start. Only made up in a test, not seen.
- Battery watts have no sign: `status` says whether it charges.

## What it costs

Measured in the test container (x64, 4 cores), **not on the headset**. In the first recording there (Dec 26) Beat Saber kept its 90 pictures a second:

- The recorder: 0.1 to 0.3 % of one core.
- Disk: about 4 to 6 MB an hour, estimated from what a run with 250 threads wrote. Each closer look adds 40 to 100 KB.
- **At the beginning of each closer look Discord's page stands still for a moment,** because that is how V8 starts its profiler: 0.3 to 1.2 s with a made-up page as heavy as Discord's. A Go Live picture passes through the page, so a viewer may see one short stop, about a minute after the stream has begun. That is why there is only one look per stream. No path was found by which it touches voice.
