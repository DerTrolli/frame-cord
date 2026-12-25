#!/usr/bin/env python3
"""Measures what a Frame Cord stream costs on the Steam Frame. Run it on the headset (see docs/PERFORMANCE.md).

  stream-cost.py encoder [--secs 15]   Nobody has to wear the headset, no Discord. For 480p, 720p and 1080p:
                                       is the hardware encoder's picture correct (with and without
                                       padding), are its colours, and what does camera -> scale ->
                                       encode cost? About 4 minutes. Starts SteamVR's camera feed if it is off and
                                       puts it back afterwards.
  stream-cost.py watch [--secs 600]    Only looks: every 10 s, CPU per process and per thread of Frame Cord, ffmpeg,
                                       SteamVR's camera feed and the busiest others. Run it during a normal stream.

CPU is percent of ONE core. Battery watts are only printed while the battery discharges.
Changes no settings, needs no root, writes to ~/fc-stream-cost-<mode>.txt and a temporary folder.
"""
import argparse, fcntl, glob, os, re, shutil, signal, struct, subprocess, sys, tempfile, time

TICK = os.sysconf("SC_CLK_TCK")
UNIT = "steamvr-v4l2cam"
SIZES = [(854, 480), (1280, 720), (1920, 1080)]
OUT = None


def say(line):
    print(line, flush=True)
    if OUT:
        OUT.write(line + "\n")
        OUT.flush()


def read(path):
    try:
        with open(path, errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def cpu_seconds(stat):
    """user + system seconds from a /proc stat line; the name in brackets may hold spaces."""
    try:
        f = stat[stat.rindex(")") + 2:].split()
        return (int(f[11]) + int(f[12])) / TICK
    except (ValueError, IndexError):
        return None


def processes():
    """pid -> (name, cpu seconds, command line)"""
    out = {}
    for d in glob.glob("/proc/[0-9]*"):
        c = cpu_seconds(read(d + "/stat"))
        if c is not None:
            out[int(d[6:])] = (read(d + "/comm").strip(), c, read(d + "/cmdline").replace("\0", " "))
    return out


def label(name, cmd):
    """A readable name for one of ours (never the raw command line), or None for other programs."""
    if re.search(r"v4l2cam", name, re.I):
        return "camera feed"
    if name == "ffmpeg":
        return "ffmpeg"
    if name.startswith("frame-cord") and not re.search(r"\bbash\b", cmd):
        kind = re.search(r"--type=([\w-]+)", cmd)
        sub = re.search(r"--utility-sub-type=(\w+)", cmd)
        return "frame-cord " + (sub.group(1) if sub else kind.group(1) if kind else "main")
    if name == "fc-overlay":
        return "fc-overlay"
    return None


def total_cpu():
    v = [int(x) for x in read("/proc/stat").split("\n")[0].split()[1:9]]
    return (sum(v) - v[3] - v[4]) / TICK


def battery_watts():
    for d in glob.glob("/sys/class/power_supply/*"):
        if read(d + "/type").strip() == "Battery" and read(d + "/scope").strip() != "Device":
            if read(d + "/status").strip() != "Discharging":
                return None
            try:
                p = read(d + "/power_now").strip()
                if p:
                    return abs(int(p)) / 1e6
                return abs(int(read(d + "/current_now")) * int(read(d + "/voltage_now"))) / 1e12
            except ValueError:
                return None
    return None


def hottest():
    t = [int(x) for x in (read(z).strip() for z in glob.glob("/sys/class/thermal/thermal_zone*/temp")) if x.lstrip("-").isdigit()]
    return max(t) / 1000 if t else None


def fmt(v, unit=""):
    return "n/a" if v is None else f"{v:.1f}{unit}"


# ---- encoder -------------------------------------------------------------------------------------

def encode_args(w, h, fps, source, vf_in, out, frames=None, pad=True, colours=False):
    """The app's own pipeline (frameEncoderCore.ts). pad: fill up to the encoder's steps of 128 x 32 and crop
    back in the stream header (patch 0036); without it as in frame.24 and before. colours: for the camera's RGB.
    Hands it to the GPU as rgb0 (patch 0049; ffmpeg's own choice has three planes, and scale_vulkan reads one of
    them), or fails, and names the matrix, also in the stream header (patch 0037); without it scale_vulkan uses none."""
    pw, ph = -(-w // 128) * 128, -(-h // 32) * 32
    vf = f"{vf_in}{'scale,format=rgb0,' if colours else ''}hwupload,{'setparams=colorspace=bt709,' if colours else ''}scale_vulkan=w={w}:h={h}:format=nv12,hwdownload,format=nv12"
    if pad:
        vf += f",pad={pw}:{ph}"
    bsf = "dump_extra=freq=keyframe,h264_metadata=aud=insert" + (f":crop_right={pw - w}:crop_bottom={ph - h}" if pad else "")
    if colours:
        bsf += ":video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1"
    rate = str(round(min(max(w * h * fps * 0.08, 2.5e6), 8e6)))
    return ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk",
            *(["-noauto_conversion_filters"] if colours else []),
            *source, "-an", "-vf", vf, "-c:v", "h264_v4l2m2m", "-b:v", rate, "-maxrate", rate, "-bufsize", rate, "-g", str(fps), "-bf", "0",
            *(["-frames:v", str(frames)] if frames else []), "-bsf:v", bsf, "-f", "h264", out]


def run_encoder(cmd, out):
    """Runs one short encode; returns None or what went wrong."""
    if os.path.exists(out):
        os.remove(out)
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    except subprocess.TimeoutExpired:
        return "the encoder hung (stopped after 25 s)"
    if r.returncode or not os.path.exists(out) or not os.path.getsize(out):
        return f"exit {r.returncode}: {r.stderr.strip()[-200:]}"
    return None


def picture_check(w, h, tmp, pad, fps=30, again=True):
    """Encodes a known test picture on the hardware and compares it with the original. The picture goes in as NV12:
    scale_vulkan refuses YUV420P, and this check is about the layout, not about colours."""
    out, n = f"{tmp}/check.h264", 2 * fps
    src, name = f"testsrc2=size={w}x{h}:rate={fps}", f"{w}x{h} at {fps} fps, {'padded' if pad else 'as in frame.24'}"
    err = run_encoder(encode_args(w, h, fps, ["-f", "lavfi", "-i", src], "format=nv12,", out, n, pad), out)
    result, ok = f"FAILED, {err}", False
    if not err:
        r = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-i", out, "-f", "lavfi", "-i", src, "-lavfi",
                            f"[0]setpts=N/{fps}/TB,format=nv12[a];[1]trim=end_frame={n},format=nv12[b];[a][b]psnr=shortest=1", "-f", "null", "-"],
                           capture_output=True, text=True, timeout=60)
        psnr = re.search(r"PSNR.*average:(\S+)", r.stderr)
        size = re.search(r"Video: h264.*?(\d{3,4}x\d{3,4})", r.stderr)
        frames = re.findall(r"frame=\s*(\d+)", r.stderr)
        got = int(frames[-1]) if frames else 0
        db = float(psnr.group(1)) if psnr else 0.0
        ok = bool(size) and size.group(1) == f"{w}x{h}" and got == n and db >= 20
        verdict = "OK" if ok else "GARBLED" if psnr and db < 20 else "INCOMPLETE"
        result = (f"{verdict}, decoded {size.group(1) if size else '?'}, {got} of {n} frames, "
                  + (f"{db:.1f} dB, {os.path.getsize(out) * 8 / max(got, 1) * fps / 1e6:.2f} Mbit/s" if psnr else "no PSNR: " + r.stderr.strip()[-200:]))
    say(f"PICTURE {name}: {result}")
    if not ok and again and (err or "INCOMPLETE" in result):  # the encoder is known to fail now and then
        say("  once more:")
        picture_check(w, h, tmp, pad, fps, again=False)


def colour_check(tmp, colours):
    """One flat red, green and blue picture each, as RGB like the camera's. Prints Y, Cb, Cr as decoded."""
    good = {"red": (63, 102, 240), "green": (173, 42, 26), "blue": (32, 240, 118)}  # BT.709, TV range
    got, w, h = {}, 1280, 720
    for name, rgb in (("red", "FF0000"), ("green", "00FF00"), ("blue", "0000FF")):
        out = f"{tmp}/colour.h264"
        err = run_encoder(encode_args(w, h, 30, ["-f", "lavfi", "-i", f"color=c=0x{rgb}:size={w}x{h}:rate=30,format=rgb24"], "", out, 10, True, colours), out)
        if err:
            return say(f"COLOURS: FAILED, {err}")
        raw = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", out, "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"],
                             capture_output=True, timeout=30).stdout
        if len(raw) != w * h * 3 // 2:
            return say(f"COLOURS: FAILED, {len(raw)} bytes decoded")
        got[name] = (raw[w * (h // 2) + w // 2], raw[w * h + w // 2 * (h // 4) + w // 4], raw[w * h * 5 // 4 + w // 2 * (h // 4) + w // 4])
    ok = all(abs(a - b) <= 4 for n in good for a, b in zip(got[n], good[n]))
    say(f"COLOURS {'as the app does it' if colours else 'as in frame.24'}: {'OK' if ok else 'WRONG'}, "
        + ", ".join(f"{n} {got[n]} (should be {good[n]})" for n in good))


def keyframe_control():
    """Can the encoder make a keyframe on request (V4L2_CID_MPEG_VIDEO_FORCE_KEY_FRAME)? Decides how long the GOP may be."""
    for d in sorted(glob.glob("/sys/class/video4linux/video*")):
        name = read(d + "/name").strip()
        if "enc" not in name.lower():
            continue
        q = bytearray(struct.pack("II32s4i3I", 0x009909E5, 0, b"", 0, 0, 0, 0, 0, 0, 0))
        try:
            with open("/dev/" + os.path.basename(d), "rb+", buffering=0) as f:
                fcntl.ioctl(f, 0xC0445624, q)  # VIDIOC_QUERYCTRL
            say(f"KEYFRAME ON REQUEST {name}: yes")
        except OSError as e:
            say(f"KEYFRAME ON REQUEST {name}: no ({e.strerror})")


def camera_device():
    for d in sorted(glob.glob("/sys/class/video4linux/video*")):
        if "steamvr" in read(d + "/name").lower():
            return "/dev/" + os.path.basename(d)
    return None


def phase(name, secs, cmd, tmp):
    """Runs cmd (or nothing) for secs and measures the window after a 4 s warm-up."""
    out, err = f"{tmp}/live.h264", open(f"{tmp}/err", "w+")
    if os.path.exists(out):
        os.remove(out)
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=err) if cmd else None
    try:
        time.sleep(4)
        p0, all0, t0, bytes0 = processes(), total_cpu(), time.monotonic(), os.path.getsize(out) if os.path.exists(out) else 0
        watts = []
        while time.monotonic() - t0 < secs:
            time.sleep(1)
            watts.append(battery_watts())
        dt, p1, all1 = time.monotonic() - t0, processes(), total_cpu()
        bytes1 = os.path.getsize(out) if os.path.exists(out) else 0
        alive = proc is None or proc.poll() is None
    finally:
        if proc:
            proc.terminate()
            try:
                proc.wait(3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
    feed = sum(c - p0[pid][1] for pid, (n, c, cmdl) in p1.items() if pid in p0 and label(n, cmdl) == "camera feed")
    enc = p1[proc.pid][1] - p0[proc.pid][1] if proc and proc.pid in p0 and proc.pid in p1 else 0
    frames = "-"
    if proc and os.path.exists(out):
        r = subprocess.run(["ffprobe", "-v", "error", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", out], capture_output=True, text=True)
        frames = r.stdout.strip() or "0"
    w = [x for x in watts if x is not None]
    err.seek(0)
    bad = "" if alive else "  ENDED EARLY: " + err.read().strip()[-200:]
    err.close()
    say(f"COST {name}: ffmpeg {100 * enc / dt:.1f} %, camera feed {100 * feed / dt:.1f} %, whole headset {100 * (all1 - all0) / dt:.0f} %, "
        f"battery {fmt(sum(w) / len(w) if w else None, ' W')} ({len(w)} readings), {(bytes1 - bytes0) * 8 / dt / 1e6:.2f} Mbit/s, {frames} frames in the whole run, hottest {fmt(hottest(), ' C')}{bad}")


def encoder(secs):
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg not found")
    for n, _, cmd in processes().values():
        if label(n, cmd) == "ffmpeg":
            sys.exit("ffmpeg is already running (a stream or another job): stop that first")
    was_on = subprocess.run(["systemctl", "--user", "is-active", "-q", UNIT]).returncode == 0
    tmp = tempfile.mkdtemp(prefix="fc-stream-cost-")
    try:
        keyframe_control()
        for w, h in SIZES:
            picture_check(w, h, tmp, True)
        picture_check(1280, 720, tmp, True, fps=60)
        for fix in (False, True):
            colour_check(tmp, fix)
        subprocess.run(["systemctl", "--user", "stop", UNIT])
        phase("camera feed off", secs, None, tmp)
        subprocess.run(["systemctl", "--user", "start", UNIT])
        for _ in range(20):
            dev = camera_device()
            if dev:
                break
            time.sleep(0.5)
        else:
            say("no SteamVR camera: is SteamVR running?")
            return
        time.sleep(5)
        runs = [("no encoder", None)] + [(f"{h}p{fps}", (w, h, fps)) for (w, h), fps in [(s, 30) for s in SIZES]]
        # forwards and backwards, so that slow warming up does not favour one size
        for name, size in runs + runs[::-1]:
            cmd = size and encode_args(*size, ["-f", "v4l2", "-i", dev], f"fps={size[2]},", f"{tmp}/live.h264", colours=True)
            phase(name, secs, cmd, tmp)
        # Last, because without padding the encoder may read past the end of a frame
        for w, h in SIZES:
            picture_check(w, h, tmp, False)
    finally:
        subprocess.run(["systemctl", "--user", "start" if was_on else "stop", UNIT])
        shutil.rmtree(tmp, ignore_errors=True)
        say(f"camera feed is {'on' if was_on else 'off'} again, as before")


# ---- watch ---------------------------------------------------------------------------------------

def threads(pid):
    """tid -> (thread name, cpu seconds)"""
    out = {}
    for d in glob.glob(f"/proc/{pid}/task/[0-9]*"):
        c = cpu_seconds(read(d + "/stat"))
        if c is not None:
            out[os.path.basename(d)] = (read(d + "/comm").strip(), c)
    return out


def snapshot():
    procs = processes()
    ours = {pid: label(n, cmd) for pid, (n, _, cmd) in procs.items() if label(n, cmd)}
    return time.monotonic(), total_cpu(), procs, ours, {pid: threads(pid) for pid in ours}


def watch(secs, every=10):
    end, a = time.monotonic() + secs, snapshot()
    while time.monotonic() < end:
        time.sleep(every)
        b = snapshot()
        dt = b[0] - a[0]
        pct = lambda new, old: 100 * (new - old) / dt
        say(f"== {time.strftime('%H:%M:%S')} whole headset {pct(b[1], a[1]):.0f} %, battery {fmt(battery_watts(), ' W')}, hottest {fmt(hottest(), ' C')}")
        for pid, name in sorted(b[3].items(), key=lambda x: x[1]):
            if pid not in a[2]:
                continue
            rss = re.search(r"VmRSS:\s+(\d+)", read(f"/proc/{pid}/status"))
            say(f"  {name}: {pct(b[2][pid][1], a[2][pid][1]):.1f} %, {int(rss.group(1)) // 1024 if rss else 0} MB resident")
            old = a[4].get(pid, {})
            busy = sorted(((pct(c, old[t][1]), n) for t, (n, c) in b[4][pid].items() if t in old), reverse=True)
            busy = [f"{n} {p:.1f}" for p, n in busy[:8] if p >= 0.5]
            if busy:
                say("      threads: " + ", ".join(busy))
        other = sorted(((pct(c, a[2][pid][1]), n) for pid, (n, c, _) in b[2].items() if pid in a[2] and pid not in b[3]), reverse=True)
        say("  others: " + ", ".join(f"{n} {p:.0f}" for p, n in other[:6]))
        a = b


def main():
    global OUT
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("mode", choices=["encoder", "watch"])
    p.add_argument("--secs", type=int)
    a = p.parse_args()
    for s in (signal.SIGTERM, signal.SIGHUP):  # also when the SSH connection drops
        signal.signal(s, lambda *_: sys.exit(143))  # so that "finally" puts the camera feed back
    path = os.path.expanduser(f"~/fc-stream-cost-{a.mode}.txt")
    with open(path, "w") as OUT:
        try:
            encoder(a.secs or 15) if a.mode == "encoder" else watch(a.secs or 600)
        except KeyboardInterrupt:
            pass
        say(f"written to {path}")


if __name__ == "__main__":
    main()
