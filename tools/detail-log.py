#!/usr/bin/env python3
"""Reads what the switch "Detailed logging" in Frame Cord's settings has recorded (docs/DETAILED-LOG.md).

  detail-log.py tables RECORDING [-o report.md]
        What everything used, side by side for each situation: only waiting, in a call, streaming, with the SteamVR window.
  detail-log.py flames RECORDING [-o detail-log.html]
        One flame graph per process and situation, for memory and CPU: the page of cost-map.py. Works without a network.

RECORDING is a folder with log.jsonl, the folder "detailed" with all of them (the newest is taken), or the .tgz of it.
All CPU numbers are percent of ONE core. Needs only the standard library.
"""
import argparse, collections, gzip, importlib.util, json, os, re, statistics, sys, tarfile, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("cost_map", os.path.join(HERE, "cost-map.py"))
cost_map = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cost_map)

SETTLE = 20  # seconds after a change that count for neither side, at the usual speed
LONGEST = 60  # seconds: a closer look that took longer was waiting for an answer that never came
TITLES = {"main": "Main process", "page": "Renderer", "window": "Another page", "gpu": "GPU process", "network": "Network service", "audio": "Audio service",
          "capture": "Video capture service", "zygote": "Zygote", "launcher": "Launcher (bash)", "ffmpeg": "ffmpeg (Go Live)", "helper": "SteamVR helper (fc-overlay)",
          "camera": "SteamVR's camera feed", "tracing": "Chromium's memory list (started by this recording)"}
KINDS = {"page": "renderer", "window": "web", "helper": "overlay"}  # as cost-map.py calls them
mean = lambda v: statistics.fmean(v) if v else None
middle = lambda v: statistics.median(v) if v else None
kind = lambda label: label.split("#")[0]
title = lambda label: TITLES.get(kind(label), kind(label)) + (" " + label.split("#")[1] if "#" in label else "")


# ---- reading ----------------------------------------------------------------------------------------------------------
def find(path, tmp):
    """The folder of one recording."""
    if os.path.isfile(path) and tarfile.is_tarfile(path):
        with tarfile.open(path) as t:
            t.extractall(tmp, filter="data")
        path = tmp
    if os.path.basename(path) == "log.jsonl":
        path = os.path.dirname(path) or "."
    runs = sorted(d for d, _, files in os.walk(path) if "log.jsonl" in files)
    if not runs:
        sys.exit(f"no log.jsonl in {path}")
    if len(runs) > 1:
        print(f"{len(runs)} recordings, reading the newest: {os.path.basename(runs[-1])}", file=sys.stderr)
    return runs[-1]


def lines(run):
    out = []
    for l in open(os.path.join(run, "log.jsonl"), encoding="utf-8"):
        try:
            out.append(json.loads(l))
        except ValueError:
            pass  # the last line of an app that was killed
    return ended(sorted(out, key=lambda r: r["t"]))


def ended(log):
    """In 0.28.0 the last part of a closer look never got its answer on Discord's real page, so the look "ended" with the
    app, minutes later. It was over when it wrote its last file: what came after counts like everything else."""
    for r in [r for r in log if r["k"] == "event" and r.get("what") == "look ends" and r.get("ms", 0) > LONGEST * 1000]:
        begun = r["t"] - r["ms"] / 1000
        r["t"] = max((x["t"] for x in log if x["k"] == "look" and begun < x["t"] < r["t"]), default=r["t"])
    return sorted(log, key=lambda r: r["t"])


def settle(log):
    return SETTLE * next((r for r in log if r["k"] == "start"), {}).get("everyMs", 2000) / 2000


def situations(log):
    """[(from, to, name)]: what went on; "hidden" is Discord's page out of sight. The time around a change and that of a
    closer look are left out."""
    now, since, spans, looking = {"call": False, "stream": False, "window": False, "hidden": False}, 0.0, [], None
    sent = encoded = False  # a stream in software shows in the call's figures, one with the hardware encoder in the encoder's
    after = settle(log)
    name = lambda: "+".join(k for k, v in now.items() if v) or "quiet"

    def cut(t, skip):
        nonlocal since
        if t > since:
            spans.append((since, t, name()))
        since = max(since, t + skip)
    for r in log:
        new = dict(now)
        if r["k"] == "event" and r.get("what") == "call":
            new["call"] = bool(r.get("inCall"))
        elif r["k"] == "rtc":
            # 0.28.0 said no while nobody watched
            sent = bool(r.get("sending")) or any(s.get("way") == "out" and s.get("kind") == "video" and (s.get("fps") or 0) > 0 for s in r.get("streams", []))
        elif r["k"] == "page":
            new["hidden"] = not r.get("visible", True)
        elif r["k"] == "main":
            new["window"] = bool((r.get("window") or {}).get("visible"))
            encoded = bool((r.get("encoder") or {}).get("running"))
        elif r["k"] == "event" and r.get("what") == "look begins":
            cut(r["t"], 0)
            looking = r["t"]
        elif r["k"] == "event" and r.get("what") == "slept" and looking is None:
            cut(r["t"] - r["seconds"], r["seconds"] + after)
        elif r["k"] == "event" and r.get("what") == "look ends" and looking is not None:
            since, looking = max(since, r["t"] + after / 10), None
        new["stream"] = sent or encoded
        if new != now:
            if looking is None:
                cut(r["t"], after)
            else:
                since = r["t"] + after
            now = new
    if looking is None:
        cut(log[-1]["t"], 0)
    return spans


# ---- tables -----------------------------------------------------------------------------------------------------------
def tables(run):
    log = lines(run)
    start, spans = next((r for r in log if r["k"] == "start"), {}), situations(log)
    begun = max(0, log[0]["t"]) + settle(log)  # the start of the app counts for nothing
    spans = [(max(a, begun), b, n) for a, b, n in spans if b > begun]
    names = list(dict.fromkeys(n for _, _, n in spans))
    length = {n: sum(b - a for a, b, m in spans if m == n) for n in names}
    where = lambda t: next((n for a, b, n in spans if a < t <= b), None)
    by = {n: collections.defaultdict(list) for n in names}
    for r in log:
        n = where(r["t"])
        if n:
            by[n][r["k"]].append(r)
    out = [f"# Detailed log of {start.get('at', '?')}", "",
           f"Frame Cord {start.get('version')}, Electron {start.get('electron')}, {start.get('os')}, {start.get('cores')} cores, {start.get('memory')} MB. Settings: "
           + ", ".join(f"{k} {v}" for k, v in (start.get("settings") or {}).items()), "", "CPU is percent of one core, memory in MB."]

    def table(head, rows, note=""):
        rows = [r for r in rows if any(c not in (None, "") for c in r[1:])]
        if rows:
            cell = lambda c: "" if c is None else f"{c:.1f}" if isinstance(c, float) else str(c)
            out.extend(["", f"## {head}", "", *([note, ""] if note else []), "| | " + " | ".join(names) + " |", "|---" + "|---:" * len(names) + "|"])
            out.extend("| " + " | ".join(cell(c) for c in r) + " |" for r in rows)

    def of(k, pick, how=mean):
        """One row: how(values) for each situation."""
        got = []
        for n in names:
            v = []
            for r in by[n][k]:
                try:
                    x = pick(r)
                except (KeyError, IndexError, TypeError, ZeroDivisionError):
                    continue
                if x is not None:
                    v.append(x)
            got.append(how(v))
        return got

    table("Time", [["minutes, without changes and closer looks", *(round(length[n] / 60, 1) for n in names)]])
    labels = lambda k: list(dict.fromkeys(l for n in names for r in by[n][k] for l in r["p"]))
    # a process that was not there for all of the time counts as 0 while it was not: this is what it cost
    used = lambda l: lambda r: r["p"].get(l, 0)
    cpu = sorted(([title(l), *of("cpu", used(l))] for l in labels("cpu")), key=lambda r: -max(c or 0 for c in r[1:]))
    table("CPU", cpu + [["**all of Frame Cord**", *of("cpu", lambda r: float(sum(r["p"].values())))]])
    ram = sorted(([title(l), *of("pss", lambda r: r["p"][l]["pss"], middle)] for l in labels("pss")), key=lambda r: -max(c or 0 for c in r[1:]))
    table("Memory", ram + [["**all of Frame Cord**", *of("pss", lambda r: float(sum(p["pss"] for p in r["p"].values())), middle)],
                           ["swapped out", *of("pss", lambda r: float(sum(p["swap"] for p in r["p"].values())), middle)]],
          "PSS: what processes share is split between them, so the rows add up.")
    table("Graphics", [[title(l) + ", MB", *of("graphics", lambda r: float(r["p"][l]["mb"]), middle)] for l in labels("graphics")]
          + [[title(l) + ", busy %", *of("graphics", lambda r: float(r["p"][l]["busy"]))] for l in labels("graphics")])

    totals = {n: collections.defaultdict(lambda: [0, 0, 0]) for n in names}
    for n in names:
        for r in by[n]["threads"]:
            for l, ts in r["p"].items():
                for name, c, w, runs in ts:
                    for i, x in enumerate((c, w, runs)):
                        totals[n][(l, name)][i] += x / len(by[n]["threads"])
    top = sorted({k for n in names for k in totals[n]}, key=lambda k: -max(totals[n][k][0] if k in totals[n] else 0 for n in names))[:25]
    table("Busiest threads", [[f"{title(l)}: {name}", *(" / ".join(f"{x:.1f}" for x in totals[n][(l, name)]) if (l, name) in totals[n] else None for n in names)] for l, name in top],
          "CPU / time it waited for a core that another program had / how often it ran per second.")

    counters = [("script", "JavaScript, %"), ("layout", "layout, %"), ("style", "styles, %"), ("compile", "compiling, %"), ("tasks", "all tasks, %"), ("heap", "JavaScript memory, MB"),
                ("nodes", "elements"), ("listeners", "listeners"), ("workers", "workers"), ("layouts", "layouts per second"), ("styles", "style updates per second")]
    table("Discord's page", [[text, *of("counters", lambda r: float(r[k]), mean)] for k, text in counters]
          + [["slow frames per minute", *of("page", lambda r: float(r["slowFrames"]), lambda v: mean(v) * 60_000 / start.get("everyMs", 2000) / 5 if v else None)],
             ["worst slow frame, ms", *of("page", lambda r: r["worstMs"], lambda v: max(v, default=None))],
             ["visible, % of the time", *of("page", lambda r: 100.0 * r["visible"])], ["animations", *of("page", lambda r: float(r["animations"]))]])
    slow = {n: collections.Counter() for n in names}
    for n in names:
        for r in by[n]["page"]:
            slow[n].update(dict(r.get("by") or []))
    worst = sorted({k for n in names for k in slow[n]}, key=lambda k: -max(slow[n][k] for n in names))[:10]
    table("Scripts in slow frames, ms in all", [[k, *(slow[n][k] or None for n in names)] for k in worst])

    streams = lambda r, way, kd: [s for s in r["streams"] if s["way"] == way and s["kind"] == kd]
    one = lambda way, kd, f: lambda r: float(streams(r, way, kd)[0][f])
    table("Call and streams", [["my voice, kbit/s", *of("rtc", one("out", "audio", "kbps"))], ["voices that arrive", *of("rtc", one("in", "voices", "streams"))],
                               ["lost packets, each time", *of("rtc", one("in", "voices", "lost"))], ["round trip, ms", *of("rtc", one("out", "audio", "roundTripMs"))]]
          + [[f"{text}: {f}", *of("rtc", one(way, "video", f))] for way, text in (("out", "video sent"), ("in", "video received")) for f in ("kbps", "fps", "msPerPicture", "keys")]
          + [[f"{text}: size", *of("rtc", lambda r, way=way: streams(r, way, "video")[0]["size"], lambda v: collections.Counter(v).most_common(1)[0][0] if v else None)]
             for way, text in (("out", "video sent"), ("in", "video received"))])

    def per_second(k, *path):
        """Growth of a counter that only grows, inside each situation."""
        got = []
        for n in names:
            grown = secs = 0
            for a, b, m in spans:
                if m != n:
                    continue
                last = None
                for r in log:
                    if r["k"] != k or not a < r["t"] <= b:
                        continue
                    x = r
                    for p in path:
                        x = (x or {}).get(p) if isinstance(x, dict) else None
                    if x is not None and last and x >= last[1]:
                        grown, secs = grown + x - last[1], secs + r["t"] - last[0]
                    last = (r["t"], x) if x is not None else None
            got.append(grown / secs if secs else None)
        return got
    tenth = lambda v: [x / 10 if x is not None else None for x in v]
    table("SteamVR window", [["pictures of the page per second", *per_second("main", "window", "frames")], ["skipped per second", *per_second("main", "window", "skipped")],
                             ["copied, MB per second", *per_second("main", "window", "mb")], ["copying in the main process, %", *tenth(per_second("main", "window", "ms"))],
                             ["uploads per second", *per_second("helper", "uploads")], ["uploading in the helper, %", *tenth(per_second("helper", "upload_ms"))]])
    table("Go Live encoder", [["pictures per second", *per_second("main", "encoder", "pictures")], ["Mbit/s", *[x * 8 / 1e6 if x is not None else None for x in per_second("main", "encoder", "bytes")]],
                              ["key frames per minute", *[x * 60 if x is not None else None for x in per_second("main", "encoder", "keys")]]])
    game = lambda f: [a / b if a is not None and b else None for a, b in zip(per_second("helper", f), per_second("helper", "frames"))]
    table("The game", [["program", *of("helper", lambda r: r["game"] if r["game"] != "none" else None, lambda v: collections.Counter(v).most_common(1)[0][0] if v else None)],
                       ["pictures shown per second", *per_second("helper", "presents")], ["dropped per minute", *[x * 60 if x is not None else None for x in per_second("helper", "dropped")]],
                       ["reprojected per minute", *[x * 60 if x is not None else None for x in per_second("helper", "reprojected")]],
                       ["its CPU, ms per picture", *game("game_cpu_ms")], ["its graphics, ms per picture", *game("game_gpu_ms")], ["SteamVR's graphics, ms per picture", *game("steamvr_gpu_ms")],
                       ["time there is, ms per picture", *game("target_ms")]])

    table("The headset", [["cores busy, all together %", *of("sys", lambda r: float(sum(r["cores"])))], ["other programs, CPU %", *of("others", lambda r: float(r["cpu"]))],
                          *[[f"{what} waiting, % of the time", *of("sys", lambda r, k=k: float((r.get("waiting") or {}).get(k, 0)) if "waiting" in r else None)]
                            for k, what in (("cpu some", "something for a core"), ("memory some", "something for memory"), ("memory full", "everything for memory"), ("io some", "something for the disk"))],
                          ["memory available, MB", *of("sys", lambda r: r["mem"]["available"], middle)], ["swapped out, MB", *of("sys", lambda r: r["mem"]["swapped"], middle)],
                          ["zram holds, MB", *of("sys", lambda r: r["zram"]["holds"], middle)], ["zram takes, MB", *of("sys", lambda r: r["zram"]["takes"], middle)],
                          ["graphics clock, MHz", *of("sys", lambda r: float(r["gpuMhz"]))], ["hottest sensor, °C", *of("sys", lambda r: r["hottest"][0][1], lambda v: max(v, default=None))],
                          ["battery, W", *of("sys", lambda r: float(r["battery"]["watts"]) if r["battery"]["status"] == "Discharging" else None)]])
    busy = {n: collections.Counter() for n in names}
    for n in names:
        for r in by[n]["others"]:
            together = collections.Counter()
            for name, c, _ in r["top"]:
                together[name] += c
            for name, c in together.items():
                busy[n][name] += c / len(by[n]["others"])
    top = sorted({k for n in names for k in busy[n]}, key=lambda k: -max(busy[n][k] for n in names))[:12]
    table("Other programs, CPU", [[k, *(busy[n][k] if k in busy[n] else None for n in names)] for k in top])
    out += ["", "## What happened", ""]
    for r in log:
        if r["k"] in ("event", "voice", "error", "stop") and not str(r.get("what", "")).startswith("window "):
            rest = {k: v for k, v in r.items() if k not in ("t", "k", "what")}
            out.append(f"- {int(r['t'] // 60)}:{r['t'] % 60:04.1f} {r.get('what') or r['k']}" + (f" {json.dumps(rest, ensure_ascii=False)}" if rest else ""))
    return "\n".join(out) + "\n"


# ---- flame graphs -----------------------------------------------------------------------------------------------------
def scaled(box, f):
    return {"n": box["n"], "v": round(box["v"] * f, 2), **({"c": [scaled(c, f) for c in box["c"]]} if "c" in box else {})}


def flames(run):
    """One recording for cost-map.py's page per situation that was looked at with its memory."""
    log = lines(run)
    start, looks, out = next((r for r in log if r["k"] == "start"), {}), [r for r in log if r["k"] == "look"], []
    load = lambda r: json.loads(gzip.open(os.path.join(run, r["file"])).read())
    near = lambda k, t: min((r for r in log if r["k"] == k), key=lambda r: abs(r["t"] - t), default={"p": {}})["p"]
    for m in (r for r in looks if r["what"] == "memory"):
        same = lambda what, of: next((load(r) for r in looks if r["what"] == what and r["of"] == of and r["situation"] == m["situation"]), None)
        dump, inside = load(m), {"main": same("cpu", "main"), "page": same("cpu", "page")}
        values, pids = cost_map.dump_values(dump["events"]), {p["name"]: p for p in dump["processes"]}
        pss, mem, gpu, everyone = near("pss", m["t"]), near("mem", m["t"]), near("graphics", m["t"]), []
        # threads: all lines of this situation, so that one moment does not decide
        spans = [(a, b) for a, b, n in situations(log) if n.replace("+hidden", "").replace("hidden", "quiet") == m["situation"]]
        ts = [r["p"] for r in log if r["k"] == "threads" and r["p"] and any(a < r["t"] <= b for a, b in spans)]
        for label, p in pss.items():
            pid = pids.get(label)
            d = values.get(pid["pid"]) or values.get(pid["inner"]) if pid else None
            said = cost_map.allocator_tree(d) if d else None
            named = round(said.total()) if said else 0
            k = KINDS.get(kind(label), kind(label))
            ram = cost_map.memory_tree({"code": 0, "relocated": 0, "files": {"Program, libraries and files": {"all": p["file"] * 1024}}, "shared": p["shm"] * 1024, "stack": 0, "anon": p["anon"] * 1024}, said, k)
            cpu, woken = cost_map.Node(), 0
            for t in ts:
                for name, c, _, runs in t.get(label, []):
                    cpu.add([re.sub(r"[ /_-]?\d+$", "", name)], c * 10 / len(ts))
                    woken += runs / len(ts)
            tree = cpu.out(title(label), 0.02)
            js = inside.get(label)
            if js and tree.get("c"):
                # the profiler watches the first thread. What it calls "(program)" is work outside JavaScript
                first = next((c for c in tree["c"] if c["n"] in ("electron", "frame-cord", "CrRendererMain", "CrBrowserMain")), tree["c"][0])
                factor = first["v"] / (js["busy"] or 1)
                if label == "main":  # there the profiler sees JavaScript only: what is left is Chromium's own work
                    factor = min(factor, 1000 / (js["busy"] + js["idle"] or 1))
                first["c"] = [scaled(c, factor) for c in js["tree"].get("c", [])]
            everyone.append({"kind": k, "title": title(label), "threads": mem.get(label, {}).get("threads", 0), "woken": round(woken), "gpu": round((gpu.get(label) or {}).get("mb", 0) * 1024),
                             "pss": round(p["pss"] * 1024), "uss": round(p["own"] * 1024), "rss": round(sum(mem.get(label, {}).get(x, 0) for x in ("anon", "file", "shm")) * 1024), "swap": round(p["swap"] * 1024),
                             "droppable": round(p["file"] * 1024), "anon": round(p["anon"] * 1024), "named": named, "areas": {}, "ram": ram.out(title(label), 48), "cpu": tree})
        heap = same("heap", "page")
        sys_ = next((r for r in log if r["k"] == "sys"), {})
        out.append({"version": 1, "made": start.get("at", "?")[:16].replace("T", " ") + " UTC", "scene": m["situation"].replace("+", " and "), "secs": round(sum(b - a for a, b in spans), 1),
                    "machine": {"arch": {"arm64": "aarch64"}.get(start.get("arch"), start.get("arch", "?")), "cores": start.get("cores"), "ram_mb": start.get("memory"), "free_mb": sys_.get("mem", {}).get("available", 0), "page_kb": 4},
                    "app": start.get("version", "?"), "chrome": "Chrome/" + start.get("chrome", "?"), "processes": everyone, "heap": heap and {"tree": heap["tree"]}})
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("do", choices=["tables", "flames"])
    p.add_argument("recording")
    p.add_argument("-o", "--out")
    o = p.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        run = find(o.recording, tmp)
        if o.do == "tables":
            text = tables(run)
            if o.out:
                open(o.out, "w", encoding="utf-8").write(text)
            else:
                print(text)
            return
        files = []
        for i, r in enumerate(flames(run)):
            files.append(os.path.join(tmp, f"{i}.json"))
            json.dump(r, open(files[-1], "w"))
        if not files:
            sys.exit("no closer look with memory in this recording: it needs about a minute in one situation")
        cost_map.page(argparse.Namespace(files=files, lab=[], out=o.out or "detail-log.html"))


if __name__ == "__main__":
    main()
