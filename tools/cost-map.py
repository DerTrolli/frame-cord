#!/usr/bin/env python3
"""Where does Frame Cord's RAM and CPU go? Records one flame graph per process, for both.

  cost-map.py record [--port 9333] [--secs 15] [--scene "in a call"] [--load] [--heap] [--beside-a-game] [-o FILE.json]
        Looks at a Frame Cord that runs with --remote-debugging-port=9333. --load loads Discord again while it looks, to
        see what a start costs. --heap loads it again as well and notes which script holds the memory (about 40 s).
        Both end a call. --beside-a-game only reads what Linux counts: no recording inside Chromium, so no names inside
        the processes, but nothing that a game could feel either.
  cost-map.py page FILE.json [FILE.json ...] [--lab LAB.json ...] [-o cost-map.html]
        One page with the flame graphs of these recordings and the comparisons of cost-lab.py. Works without a network.

The sizes come from Linux: PSS, so memory that processes share is counted once, and the CPU time of every thread, taken
before anything is recorded. Chromium's own tracing then says what is inside: memory by allocator, CPU by task and by
JavaScript function. A program outside Chromium (ffmpeg, fc-overlay, SteamVR's camera feed) has threads and libraries only.

What is kept: names of functions, files and libraries, sizes and times. No page addresses, no messages, no names of
people, servers or channels; the raw recording is never written to disk. While the port is open, every program on this
computer can use the Discord login: close Frame Cord afterwards and start it normally.
Needs only the standard library, no root, and changes no settings. How to run it: docs/PERFORMANCE.md.
"""
import argparse, base64, bisect, collections, datetime, glob, json, os, platform, re, socket, struct, sys, time, urllib.parse, urllib.request

MB = 1 << 20
CPU_CATEGORIES = ["toplevel", "base", "sequence_manager", "mojom", "v8", "devtools.timeline", "disabled-by-default-v8.cpu_profiler",
                  "blink", "cc", "gpu", "viz", "audio", "media", "webrtc", "blink.user_timing"]


# ---- DevTools ---------------------------------------------------------------------------------------------------------
class DevTools:
    """A connection to the browser's DevTools socket."""

    def __init__(self, port):
        web = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            self.version = json.load(web.open(f"http://127.0.0.1:{port}/json/version", timeout=10))
        except OSError:
            raise ConnectionError(f"no Frame Cord answers on port {port}. Start it with --remote-debugging-port={port}") from None
        path = urllib.parse.urlparse(self.version["webSocketDebuggerUrl"]).path
        self.s = socket.create_connection(("127.0.0.1", port), timeout=90)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        self.f = self.s.makefile("rb")
        if b" 101 " not in self.f.readline():
            raise OSError("DevTools refused the connection")
        while self.f.readline().strip():
            pass
        self.n, self.events = 0, []

    def _send(self, op, data):
        n, mask = len(data), os.urandom(4)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else b"\xfe" + struct.pack(">H", n) if n < 65536 else b"\xff" + struct.pack(">Q", n))
        key = (mask * (n // 4 + 1))[:n]
        self.s.sendall(head + mask + (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(n, "big"))

    def _read(self):
        out = b""
        while True:
            head = self.f.read(2)
            if len(head) < 2:
                raise OSError("Frame Cord closed the connection")
            n = head[1] & 127
            if n == 126:
                n, = struct.unpack(">H", self.f.read(2))
            elif n == 127:
                n, = struct.unpack(">Q", self.f.read(8))
            data, op = self.f.read(n), head[0] & 15
            if op == 9:
                self._send(10, data)
            elif op == 8:
                raise OSError("Frame Cord closed the connection")
            elif op != 10:
                out += data
                if head[0] & 128:
                    return json.loads(out)

    def __call__(self, method, session=None, **params):
        self.n += 1
        me, msg = self.n, {"id": self.n, "method": method, "params": params}
        if session:
            msg["sessionId"] = session
        self._send(1, json.dumps(msg).encode())
        while True:
            r = self._read()
            if r.get("id") == me:
                if "error" in r:
                    raise RuntimeError(f"{method}: {r['error'].get('message')}")
                return r.get("result", {})
            if "method" in r:
                self.events.append(r)

    def trace(self, categories, during, **config):
        """Records while during() runs and returns the events. They come over the connection: as a stream, Chromium would
        put them into a file in /tmp first, with the addresses of pages in it."""
        self("Tracing.start", transferMode="ReportEvents", traceConfig={"includedCategories": categories, "excludedCategories": ["*"], **config})
        try:
            during()
        finally:
            self("Tracing.end")
            out, done = [], None
            while not done:
                for e in self.events:
                    if e["method"] == "Tracing.dataCollected":
                        out += e["params"]["value"]
                    elif e["method"] == "Tracing.tracingComplete":
                        done = e["params"]
                self.events = [] if done else [r for r in [self._read()] if "method" in r]
        if done.get("dataLossOccurred"):
            print("the recording was too long for Chromium's memory: its first part is missing", file=sys.stderr)
        return out


# ---- Linux -----------------------------------------------------------------------------------------------------------
def read(path):
    try:
        with open(path, "rb") as f:
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


def parents():
    out = {}
    for d in glob.glob("/proc/[0-9]*/stat"):
        s = read(d)
        if s:
            out[int(d.split("/")[2])] = int(s[s.rindex(")") + 2:].split()[1])
    return out


def inner_id(status):
    """The id that the process itself sees; Chromium's sandbox gives it a different one."""
    m = re.search(r"^NSpid:.*?(\d+)\s*$", status, re.M)
    return int(m.group(1)) if m else None


def threads(pid):
    """{thread: (name, nanoseconds of CPU, times it was woken, inner id)}"""
    out = {}
    for d in glob.glob(f"/proc/{pid}/task/*"):
        tid, name, sched, status = int(d.rsplit("/", 1)[1]), read(d + "/comm").strip(), read(d + "/schedstat").split(), read(d + "/status")
        if len(sched) == 3:
            cpu = int(sched[0])
        else:
            f = read(d + "/stat")
            f = f[f.rindex(")") + 2:].split() if ")" in f else ["0"] * 13
            cpu = (int(f[11]) + int(f[12])) * 1_000_000_000 // os.sysconf("SC_CLK_TCK")
        woken = re.search(r"^voluntary_ctxt_switches:\s+(\d+)", status, re.M)
        out[tid] = (name, cpu, int(woken.group(1)) if woken else 0, inner_id(status) or tid)
    return out


def cpu_so_far(pid, th):
    """Nanoseconds of CPU of a process. Its own counter also has the threads that have ended, but counts in steps of 10 ms."""
    f = read(f"/proc/{pid}/stat")
    f = f[f.rindex(")") + 2:].split() if ")" in f else ["0"] * 13
    alive, all_ = sum(t[1] for t in th.values()), (int(f[11]) + int(f[12])) * 1_000_000_000 // os.sysconf("SC_CLK_TCK")
    return all_ if all_ > alive + 20_000_000 else alive


def describe(pid, main):
    """(kind, title) of a process, or None if it is not worth a graph."""
    args, comm = read(f"/proc/{pid}/cmdline").split("\0"), read(f"/proc/{pid}/comm").strip()
    of = lambda name: next((a.split("=", 1)[1] for a in args if a.startswith(name + "=")), "")
    # Electron overwrites its arguments: they can all be in one string
    line = " ".join(args)
    kind = re.search(r"--type=([\w-]+)", line)
    sub = of("--utility-sub-type") or (re.search(r"--utility-sub-type=([\w.]+)", line) or [None, ""])[1]
    if pid == main:
        return "main", "Main process"
    if kind and kind.group(1) == "utility":
        name = sub.split(".")[-1]
        if name == "TracingService":  # it only runs because somebody records
            return None
        return {"NetworkService": ("network", "Network service"), "AudioService": ("audio", "Audio service"),
                "VideoCaptureService": ("capture", "Video capture service")}.get(name, ("utility", name or "Utility"))
    if kind:
        return {"renderer": ("renderer", "Renderer"), "gpu-process": ("gpu", "GPU process"), "zygote": ("zygote", "Zygote"), "broker": ("broker", "Sandbox helper")}.get(
            kind.group(1), (kind.group(1), kind.group(1)))
    if comm in ("Xvfb", "xvfb-run", "sh"):
        return None
    if comm == "bash":
        return "launcher", "Launcher (bash)"
    return {"ffmpeg": ("ffmpeg", "ffmpeg (Go Live)"), "fc-overlay": ("overlay", "SteamVR helper (fc-overlay)")}.get(comm, ("other", comm))


def family(main):
    """Frame Cord's processes: the main one, everything below it, its launcher, and SteamVR's camera feed."""
    par = parents()
    out = {main}
    while True:
        more = {p for p, pp in par.items() if pp in out} - out
        if not more:
            break
        out |= more
    up = par.get(main)
    if up and "frame-cord" in read(f"/proc/{up}/cmdline"):
        out.add(up)
    found = {p: describe(p, main) for p in out}
    for p in par:
        if re.search("v4l2cam", read(f"/proc/{p}/comm")):
            found[p] = ("camera", "SteamVR's camera feed")
    return {p: d for p, d in found.items() if d}


GRAPHICS = re.compile(r"libgallium|libvulkan|libGLX|libGL\b|libGL\.|libEGL|libGLES|libLLVM|libdrm|libgbm|swrast|zink|kgsl|_dri\.|libvk_|libglapi|libSPIRV|libshaderc|libX11-xcb")
DESKTOP = re.compile(r"libgtk|libgdk|libglib|libgio|libgobject|libgmodule|libcairo|libpango|libatk|libatspi|libharfbuzz|libfontconfig|libfreetype|libX|libxcb|libxkb|libwayland|libepoxy|librsvg|libpixman|libfribidi|libthai|libdbus")
SOUND = re.compile(r"libpulse|libpipewire|libasound|libspa|libsndfile|libopus|libav|libsw|libffmpeg|libx26|libvpx|libdav1d|libaom")


def mapping_kind(path, exe):
    base = os.path.basename(path.replace(" (deleted)", ""))
    if path == exe:
        return "program"
    if path.startswith(("/dev/shm", "/memfd:", "/SYSV")):
        return "shared"
    if path.startswith("/dev/dri") or "kgsl" in path or path.startswith("anon_inode:"):
        return "Graphics driver"
    if path.startswith("/dev/"):
        return "Other files"
    if base.endswith((".pak", ".dat", ".bin", ".asar")):
        return "Chromium's data files"
    if re.search(r"\.(ttf|otf|ttc|pcf|pfb)(\.gz)?$", base) or "fontconfig" in path and ".so" not in base:
        return "Fonts"
    for name, rx in (("Graphics driver", GRAPHICS), ("Desktop libraries (GTK, X11)", DESKTOP), ("Sound and video libraries", SOUND)):
        if rx.search(base):
            return name
    return "Other libraries" if ".so" in base else "Other files"


def memory(pid):
    """What Linux counts, in KB: {pss, uss, rss, swap, files: {kind: {name: pss}}, own: {...}, anon, heap, stack, shared}"""
    exe = os.path.realpath(f"/proc/{pid}/exe") if os.path.exists(f"/proc/{pid}/exe") else ""
    m = {"pss": 0, "uss": 0, "rss": 0, "swap": 0, "anon": 0, "stack": 0, "shared": 0, "code": 0, "relocated": 0, "droppable": 0,
         "files": collections.defaultdict(collections.Counter)}
    for block in re.split(r"\n(?=[0-9a-f]+-[0-9a-f]+ )", read(f"/proc/{pid}/smaps")):
        head = block.split("\n", 1)[0].split(None, 5)
        if len(head) < 5:
            continue
        v = {k: int(n) for k, n in re.findall(r"^(\w+):\s+(\d+) kB", block, re.M)}
        path, pss = head[5] if len(head) > 5 else "", v.get("Pss", 0)
        m["pss"] += pss
        m["rss"] += v.get("Rss", 0)
        m["uss"] += v.get("Private_Clean", 0) + v.get("Private_Dirty", 0)
        m["swap"] += v.get("SwapPss", 0)
        if not path or path == "[heap]" or path.startswith("[anon:"):
            m["anon"] += pss
            continue
        if path.startswith("["):
            m["stack"] += pss
            continue
        kind = mapping_kind(path, exe)
        # A page of a file that nobody has changed can be thrown away and read again; a changed one cannot
        changed = v.get("Pss_Dirty", min(pss, v.get("Private_Dirty", 0)))
        if kind == "shared":
            m["shared"] += pss
            continue
        m["droppable"] += pss - changed
        if kind == "program":
            m["code"] += pss - changed
            m["relocated"] += changed
        else:
            m["files"][kind][os.path.basename(path.replace(" (deleted)", ""))] += pss
    return m


def gpu_memory(pid):
    """KB that the graphics driver holds for this process (drm fdinfo), counted once per client."""
    seen = {}
    for f in glob.glob(f"/proc/{pid}/fdinfo/*"):
        t = read(f)
        client = re.search(r"^drm-client-id:\s*(\S+)", t, re.M)
        if client:
            size = collections.Counter()
            for k, n, u in re.findall(r"^drm-(resident|total)-\w+:\s*(\d+)\s*(KiB|MiB|)$", t, re.M):
                size[k] += int(n) * {"KiB": 1, "MiB": 1024, "": 1 / 1024}[u]
            seen[client.group(1)] = size["resident"] if "resident" in size else size["total"]
    return round(sum(seen.values()))


# ---- trees -----------------------------------------------------------------------------------------------------------
class Node:
    """A box of the flame graph: v is its own share, without the children."""
    __slots__ = ("v", "kids")

    def __init__(self):
        self.v, self.kids = 0, {}

    def at(self, path):
        n = self
        for name in path:
            n = n.kids.setdefault(name, Node())
        return n

    def add(self, path, value):
        self.at(path).v += value

    def total(self):
        return self.v + sum(k.total() for k in self.kids.values())

    def scale(self, f):
        self.v *= f
        for k in self.kids.values():
            k.scale(f)

    def out(self, name, smallest):
        """{n, v, c}: v with the children. What is too small to see is put together, Vencord's functions and others apart:
        Vencord wraps each of Discord's modules, so both stand side by side."""
        kids, small = [], {}
        for n, k in self.kids.items():
            t = k.total()
            if t >= smallest:
                kids.append(k.out(n, smallest))
            else:
                where = "" if " · " not in n else " · Vencord" if re.search(r" · (vencord|vesktop)", n, re.I) else " · other scripts"
                rest, count = small.get(where, (0, 0))
                small[where] = rest + t, count + 1
        kids += [{"n": f"{count} small one{'s' * (count > 1)}{where}", "v": round(rest, 2)} for where, (rest, count) in small.items() if rest >= smallest]
        o = {"n": name, "v": round(self.total(), 2)}
        if kids:
            o["c"] = sorted(kids, key=lambda k: -k["v"])
        return o


# ---- memory ---------------------------------------------------------------------------------------------------------
def dump_values(events):
    """{inner pid: {area: (bytes, bytes that are its own)}} from Chromium's memory dump. What an area holds for another one
    counts for the other one: the text of a script is in "web_cache" and not once more in "partition_alloc"."""
    out = collections.defaultdict(dict)
    for e in events:
        if e.get("ph") != "v":
            continue
        for name, a in e["args"]["dumps"].get("allocators", {}).items():
            at = a.get("attrs", {})
            size, own = ((int(at[k]["value"], 16) if at.get(k, {}).get("type") == "scalar" else None) for k in ("size", "effective_size"))
            if size or own:
                out[e["pid"]][name] = size or own, own or 0
    return out


SPACES = {"old_space": "JavaScript objects that stay", "new_space": "young JavaScript objects", "large_object_space": "large JavaScript objects",
          "new_large_object_space": "young large objects", "code_space": "compiled code", "code_large_object_space": "large compiled code",
          "trusted_space": "bytecode and code data", "trusted_large_object_space": "large bytecode", "read_only_space": "V8's own constants",
          "shared_space": "shared objects"}
PARTITIONS = {"array_buffer": "ArrayBuffers", "buffer": "strings and buffers", "fast_malloc": "Blink's C++ objects", "layout": "layout"}
AREAS = {"blink_gc": ("Page elements (Blink)", "DOM, styles, layout"), "blink_objects": ("Page elements (Blink)", "DOM, styles, layout"),
         "web_cache": ("Loaded files and pictures", "loaded files (web cache)"), "skia": ("Loaded files and pictures", "drawing (Skia caches)"),
         "canvas": ("Loaded files and pictures", "canvas pictures"), "font_caches": ("Loaded files and pictures", "font caches"),
         "parkable_strings": ("Page data", "long strings"), "parkable_images": ("Loaded files and pictures", "pictures"),
         "sqlite": ("Databases", "SQLite"), "leveldatabase": ("Databases", "LevelDB"), "site_storage": ("Databases", "storage of the page"),
         "net": ("Network and media", "network"), "media": ("Network and media", "media")}
# Not in a process's own memory: shared with others or in the graphics driver. "tracing" is this recording
ELSEWHERE = {"shared_memory", "global", "gpu", "cc", "discardable", "tracing", "gpumemorybuffer", "viz"}


def allocator_tree(d):
    """What Chromium says about a process's own memory, with names one can read. Values in KB."""
    root, own, size = Node(), (lambda n: d.get(n, (0, 0))[1] / 1024), (lambda n: d.get(n, (0, 0))[0] / 1024)
    for iso in ("main", "workers", "utility", "shared"):
        base, name = f"v8/{iso}", {"main": "the page", "workers": "workers", "utility": "Node.js", "shared": "shared"}[iso]
        used = 0
        for n in d:
            m = re.fullmatch(re.escape(base) + r"/(?:heap/)?(\w+_space)", n)
            if m:
                root.add(["JavaScript (V8)", name, SPACES.get(m.group(1), m.group(1))], own(n))
                used += own(n)
        if own(base) > used:
            root.add(["JavaScript (V8)", name, "V8's bookkeeping"], own(base) - used)
    for area, name in (("malloc", "C++ objects (malloc)"), ("partition_alloc", "Page data")):
        # What V8, the web cache and others took from here is under their names. Chromium leaves it in this one as well
        lent = sum(size(n) for n in d if n.startswith(area + "/allocated_objects/__"))
        whole = max(0, own(area) - lent)
        free = sum(own(n) for n in d if re.fullmatch(area + r"/partitions", n))
        used = max(0, whole - free)
        parts = {n.rsplit("/", 1)[1]: size(n) for n in d if re.fullmatch(area + r"/allocated_objects/partitions/\w+", n)} if area == "partition_alloc" else {}
        for n, v in parts.items():
            root.add([name, "in use", PARTITIONS.get(n, n)], used * v / (sum(parts.values()) or 1))
        if not parts:
            root.add([name, "in use"], used)
        root.add([name, "free, kept for later"], whole - used)
    for n in d:
        if "/" not in n and n not in ("v8", "malloc", "partition_alloc") and n not in ELSEWHERE:
            root.add(AREAS.get(n, ("Other parts of Chromium", n)), own(n))
    return root


OTHERS = {"launcher", "ffmpeg", "overlay", "camera", "other"}


def memory_tree(m, alloc, kind="main"):
    """One process in KB. Linux gives the sizes, Chromium what is inside its own part."""
    root, program = Node(), "Program" if kind in OTHERS else "Program (Chromium)"
    root.add([program, "code, can be read again"], m["code"])
    root.add([program, "changed at the start"], m["relocated"])
    for kind, names in m["files"].items():
        for name, v in names.items():
            root.add([kind, name], v)
    if m["shared"]:
        root.add(["Shared with other processes"], m["shared"])
    if m["stack"]:
        root.add(["Stacks"], m["stack"])
    known = alloc.total() if alloc else 0
    if known:
        if known > m["anon"]:
            alloc.scale(m["anon"] / known)  # reserved, but not all of it is in RAM: how much, is "known" in the recording
        for name, k in alloc.kids.items():
            root.kids[name] = k
    rest = m["anon"] - min(known, m["anon"])
    if rest:
        root.add(["Not named by Chromium" if known else "Own memory"], rest)
    return root


# ---- CPU ------------------------------------------------------------------------------------------------------------
WRAPPERS = {"ThreadController active", "AsyncTask Run", "v8.callFunction", "v8.run", "SimpleWatcher::OnHandleReady", "ThreadPool_RunTask", "BlinkScheduler_PerformMicrotaskCheckpoint",
            "ScopedBlockingCall", "ScopedBlockingCallWithBaseSyncPrimitives", "SequenceManager::DoIdleWork", "ThreadPoolDelayedTask"}
OUR_MEASURING = re.compile(r"perfetto|tracing\.mojom|memory_instrumentation|cpu_?profiler|TraceLog|devtools_|DevToolsSession", re.I)
LOOPS = {"ThreadController active", "SequenceManager::DoIdleWork"}  # the profiler wakes these up without any work


def script(url):
    """A script's file name. Never the address of a page: it can name a server or a channel."""
    if not url:
        return ""
    if url.startswith(("blob:", "data:")):
        return "script made by the page"
    if url.startswith(("node:", "electron/")):
        return "Node.js and Electron"
    base = re.split(r"[?#]", url)[0].rsplit("/", 1)[-1]
    if re.fullmatch(r"(Extracted)?WebpackModule\d+", base):
        return "Discord module changed by Vencord"
    return base if re.search(r"\.(m?js|cjs|wasm)$|^(Vencord|Vesktop)\w*$", base) else "script in the page"


def slice_name(e):
    a, name = e.get("args") or {}, e["name"]
    if name in ("ThreadControllerImpl::RunTask", "ThreadPool_RunTask"):
        f = re.sub(r"\(.*", "", a.get("src_func") or "")
        return "task: " + "::".join(f.split("::")[-2:]) if f else None
    if name in ("Receive mojo message", "Receive mojo reply"):
        return "message: " + (a.get("chrome_mojo_event_info", {}).get("mojo_interface_tag") or "?")
    if name == "FunctionCall" or name in WRAPPERS:
        return None
    return re.sub(r"\(anonymous namespace\)::|\(.*", "", name) or name


def js_name(f):
    where = script(f.get("url"))
    name = f.get("functionName") or "(no name)"
    if name in ("(program)", "(root)", "(idle)"):
        return None
    if name == "(garbage collector)":
        return "garbage collection"
    return f"{name} · {where}" if where else name


def cpu_trees(events):
    """{(inner pid, inner tid): (thread name, Node in microseconds of CPU)}"""
    names, slices, chunks, starts = {}, collections.defaultdict(list), collections.defaultdict(list), {}
    for e in events:
        key = e.get("pid"), e.get("tid")
        if e.get("ph") == "M" and e["name"] == "thread_name":
            names[key] = e["args"]["name"]
        elif e.get("ph") == "X" and "tdur" in e:
            slices[key].append(e)
        elif e["name"] == "Profile":
            starts[e["pid"], e["id"]] = e["tid"], e["args"]["data"]["startTime"]
        elif e["name"] == "ProfileChunk":
            chunks[e["pid"], e["id"]].append(e)
    samples = {}
    for key, list_ in chunks.items():
        if key not in starts:
            continue
        tid, t = starts[key]
        nodes, out = {}, []
        for e in sorted(list_, key=lambda e: e["ts"]):
            data = e["args"]["data"]
            for n in data.get("cpuProfile", {}).get("nodes", []):
                up = nodes.get(n.get("parent"), ())
                own = js_name(n["callFrame"])
                nodes[n["id"]] = up + ((own,) if own else ())
            for s, dt in zip(data.get("cpuProfile", {}).get("samples", []), data.get("timeDeltas", [])):
                t += dt
                out.append((t, dt, nodes.get(s, ())))
        samples[key[0], tid] = sorted(x for x in out if x[2] and x[1] > 0)
    result = {}
    for key, list_ in slices.items():
        root, js = Node(), samples.get(key, [])
        times = [s[0] for s in js]
        list_.sort(key=lambda e: (e["ts"], -e["dur"]))
        stack = []  # [end, names, own CPU, start, inner intervals, not to be counted, the name in the recording]
        def leave(top):
            end, path, own, start, inner, skip, raw = top
            if skip or raw in LOOPS and not inner:
                return
            node = root.at(path)
            # JavaScript that ran in this box and in none of the boxes inside it
            i, found, total = bisect.bisect_left(times, start), collections.Counter(), 0
            while i < len(js) and times[i] < end:
                if not any(a <= times[i] < b for a, b in inner):
                    found[js[i][2]] += js[i][1]
                    total += js[i][1]
                i += 1
            own = max(0, own)
            f = min(1, own / total) if total else 0
            for names_, v in found.items():
                node.add(names_, v * f)
            node.v += own - total * f
        for e in list_:
            while stack and e["ts"] >= stack[-1][0]:
                leave(stack.pop())
            name, up = slice_name(e), stack[-1][1] if stack else ()
            if stack:
                stack[-1][2] -= e["tdur"]
                stack[-1][4].append((e["ts"], e["ts"] + e["dur"]))
            skip = bool(stack and stack[-1][5] or OUR_MEASURING.search(name or e["name"]))
            stack.append([e["ts"] + e["dur"], up + ((name,) if name and (not up or up[-1] != name) else ()), e["tdur"], e["ts"], [], skip, e["name"]])
        while stack:
            leave(stack.pop())
        result[key] = names.get(key, ""), root
    return names, result


def merge(to, frm):
    to.v += frm.v
    for n, k in frm.kids.items():
        merge(to.kids.setdefault(n, Node()), k)


def cpu_tree(before, after, ended, secs, inner_pid, names, traced):
    """One process in thousandths of a core. The widths are Linux's, the parts inside are the recording's. Threads go by
    their names: after a reload Discord's helpers are new threads, with new numbers."""
    plain = lambda n: re.sub(r"[ /_-]?\d+$", "", n)
    shapes = {}
    for (pid, _), (name, shape) in traced.items():
        if pid == inner_pid:
            merge(shapes.setdefault(plain(name), Node()), shape)
    root, woken, share = Node(), 0, collections.Counter()
    for tid, (comm, cpu, wakes, inner) in after.items():
        old = before.get(tid, (comm, 0, 0, inner))
        name = names.get((inner_pid, inner)) or next((n for n in shapes if n[:15] == plain(comm) or n[:15] == comm), comm)
        woken += wakes - old[2]
        if "Perfetto" not in name:
            share[plain(name)] += max(0, cpu - old[1]) / 1e9 / secs * 1000
    share["threads that have ended"] = ended / 1e9 / secs * 1000
    for name, v in share.items():
        shape = shapes.get(name)
        whole = shape.total() if shape else 0
        if whole > 0:
            shape.scale(v / whole)
            merge(root.at([name]), shape)
        elif v > 0:
            root.at([name]).v += v
    return root, round(woken / secs)


# ---- JavaScript memory by script --------------------------------------------------------------------------------------
def attach(dt):
    """A session with Discord's page, or None."""
    page = next((t for t in dt("Target.getTargets")["targetInfos"] if t["type"] == "page" and "discord.com" in t["url"]), None)
    return page and dt("Target.attachToTarget", targetId=page["targetId"], flatten=True)["sessionId"]


MARK = "frame-cord-cost-map"


def mark(dt):
    """Leaves a mark in the recording, which tells the process that holds Discord's page from other renderers."""
    session = attach(dt)
    if session:
        dt("Runtime.evaluate", session, expression=f"performance.mark('{MARK}'); performance.clearMarks('{MARK}')")
        dt("Target.detachFromTarget", sessionId=session)


def load_again(dt):
    session = attach(dt)
    if session:
        dt("Page.reload", session)
        dt("Target.detachFromTarget", sessionId=session)


def heap_by_script(dt, secs):
    """Loads the page again and notes for every script what of its allocations is still there. Bytes, sampled by V8."""
    session = attach(dt)
    if not session:
        return None
    dt("HeapProfiler.enable", session)
    dt("HeapProfiler.startSampling", session, samplingInterval=16384)
    dt("Page.enable", session)
    dt("Page.reload", session)
    time.sleep(secs)
    before = dt("Runtime.getHeapUsage", session)
    dt("HeapProfiler.collectGarbage", session)
    after = dt("Runtime.getHeapUsage", session)
    head = dt("HeapProfiler.stopSampling", session)["profile"]["head"]
    dt("Target.detachFromTarget", sessionId=session)
    root = Node()

    def walk(n, path):
        name = js_name(n["callFrame"])
        where = script(n["callFrame"].get("url"))
        path = path or ([where] if where else [])  # the script that the work started from
        path = path + ([name] if name and path else [])
        if n.get("selfSize"):
            root.add(path or ["V8 itself"], n["selfSize"] / 1024)
        for k in n.get("children", []):
            walk(k, path)
    walk(head, [])
    return {"tree": root.out("JavaScript objects by script", root.total() / 600), "used": round(before["usedSize"] / 1024), "used_after_gc": round(after["usedSize"] / 1024)}


# ---- commands --------------------------------------------------------------------------------------------------------
def look_inside(dt, o):
    """Memory by allocator and CPU by task and function: (dumps, thread names, trees, inner pid of Discord's page)."""
    try:
        dumps = dump_values(dt.trace(["disabled-by-default-memory-infra"], lambda: dt("Tracing.requestMemoryDump", levelOfDetail="detailed"),
                                     memoryDumpConfig={"triggers": []}))
    except RuntimeError as e:
        print("no memory by allocator:", e, file=sys.stderr)
        dumps = {}

    def watch():
        mark(dt)
        if o.load:
            load_again(dt)
        time.sleep(o.secs if o.load else min(o.secs, 10))
    events = dt.trace(CPU_CATEGORIES, watch, recordMode="recordAsMuchAsPossible")
    return dumps, *cpu_trees(events), next((e["pid"] for e in events if e["name"] == MARK), None)


def record(o):
    dt = DevTools(o.port)
    info = dt("SystemInfo.getProcessInfo")["processInfo"]
    main = next(p["id"] for p in info if p["type"] == "browser")
    pids = family(main)
    # 1. undisturbed: only /proc is read
    start = {p: threads(p) for p in pids}
    so_far = {p: cpu_so_far(p, th) for p, th in start.items()}
    t0 = time.monotonic()
    if o.load:
        load_again(dt)
    time.sleep(max(0, o.secs - (time.monotonic() - t0)))
    secs, now = time.monotonic() - t0, family(main)
    for p in pids.keys() - now.keys():
        print(f"ended while it was measured, not in the result: {pids[p][1]}", file=sys.stderr)
    pids = now
    end = {p: threads(p) for p in pids}
    all_cpu = {p: cpu_so_far(p, end[p]) - so_far.get(p, 0) for p in pids}
    ram = {p: memory(p) for p in pids}
    gpu = {p: gpu_memory(p) for p in pids}
    inner = {p: inner_id(read(f"/proc/{p}/status")) or p for p in pids}
    # 2. what is inside, from Chromium
    dumps, names, traced, discord = {}, {}, {}, None
    if not o.beside_a_game:
        dumps, names, traced, discord = look_inside(dt, o)
    pages = [p for p in pids if pids[p][0] == "renderer"]
    if pages:
        page_pid = next((p for p in pages if discord in (p, inner[p])), None) or max(pages, key=lambda p: ram[p]["pss"])
        pids.update({p: ("web", "Another page") for p in pages if p != page_pid})
    out = []
    for p, (kind, title) in sorted(pids.items()):
        d = dumps.get(p) or dumps.get(inner[p])
        said = allocator_tree(d) if d else None
        named = round(said.total()) if said else 0  # before it is fitted to what is really in RAM
        mt = memory_tree(ram[p], said, kind)
        old = start.get(p, {})
        alive = sum(max(0, t[1] - old.get(i, (0, 0))[1]) for i, t in end[p].items())
        ended = all_cpu[p] - alive if all_cpu[p] > alive + 20_000_000 else 0
        ct, woken = cpu_tree(old, end[p], ended, secs, p if any(k[0] == p for k in names) else inner[p], names, traced)
        m = ram[p]
        if not m["pss"] and not ct.total():
            continue
        out.append({"kind": kind, "title": title, "threads": len(end[p]), "woken": woken, "gpu": gpu[p],
                    **{k: m[k] for k in ("pss", "uss", "rss", "swap", "droppable", "anon")}, "named": named,
                    "areas": {n: [round(v / 1024) for v in x] for n, x in (d or {}).items() if x[0] >= MB and re.fullmatch(r"\w+(/allocated_objects|/partitions(/\w+)?)?|web_cache/.*", n)},
                    "ram": mt.out(title, max(48, mt.total() / 700)), "cpu": ct.out(title, max(0.02, ct.total() / 700))})
    heap = heap_by_script(dt, 30) if o.heap else None
    mem = {k: int(v) for k, v in re.findall(r"^(\w+):\s+(\d+) kB", read("/proc/meminfo"), re.M)}
    r = {"version": 1, "made": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"), "scene": o.scene, "secs": round(secs, 1),
         "machine": {"arch": platform.machine(), "cores": os.cpu_count(), "ram_mb": mem.get("MemTotal", 0) // 1024, "free_mb": mem.get("MemAvailable", 0) // 1024,
                     "page_kb": os.sysconf("SC_PAGE_SIZE") // 1024},
         "app": (re.search(r"frame-cord/([\d.]+)", dt.version.get("User-Agent", "")) or [None, "?"])[1], "chrome": dt.version.get("Browser", "?"),
         "processes": out, "heap": heap}
    with open(o.out, "w") as f:
        json.dump(r, f, separators=(",", ":"))
    say(r)
    print(f"written: {o.out} ({os.path.getsize(o.out) // 1024} KB)")


def say(r):
    print(f"{r['scene']}: Frame Cord {r['app']}, {r['machine']['arch']}, {r['secs']} s")
    print(f"{'':34}{'RAM MB':>8}{'own MB':>8}{'CPU %':>8}{'woken/s':>9}{'threads':>9}")
    for p in sorted(r["processes"], key=lambda p: -p["pss"]):
        print(f"  {p['title'][:31]:32}{p['pss'] / 1024:8.1f}{p['uss'] / 1024:8.1f}{p['cpu']['v'] / 10:8.2f}{p['woken']:9}{p['threads']:9}")
    s = lambda f: sum(f(p) for p in r["processes"])
    print(f"  {'all':32}{s(lambda p: p['pss']) / 1024:8.1f}{s(lambda p: p['uss']) / 1024:8.1f}{s(lambda p: p['cpu']['v']) / 10:8.2f}{s(lambda p: p['woken']):9}{s(lambda p: p['threads']):9}")


def short(lab):
    """A comparison with only what the page shows."""
    blocks = re.compile(r"allocated_objects.*bucket_0(229376|262144|327680)$")
    return {"runs": [{**{k: r[k] for k in ("variant", "against") if k in r}, "processes": {n: {"pss": round(p["pss"], 3)} for n, p in r["processes"].items()},
                      "page": {n: v for n, v in r.get("page", {}).items() if blocks.search(n)}} for r in lab["runs"]]}


def page(o):
    pack = lambda files: json.dumps([short(d) if "runs" in d else d for d in (json.load(open(f)) for f in files)], separators=(",", ":")).replace("<", "\\u003c")
    template = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "cost-map.html")).read()
    with open(o.out, "w") as f:
        f.write(re.sub(r"/\*(RECORDINGS|LAB)\*/\[\]", lambda m: pack(o.files if m.group(1) == "RECORDINGS" else o.lab), template))
    print("written:", o.out)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="do", required=True)
    r = s.add_parser("record")
    r.add_argument("--port", type=int, default=9333)
    r.add_argument("--secs", type=float, default=15)
    r.add_argument("--scene", default="Frame Cord")
    r.add_argument("--load", action="store_true")
    r.add_argument("--heap", action="store_true")
    r.add_argument("--beside-a-game", action="store_true")
    r.add_argument("-o", "--out", default="cost-map.json")
    g = s.add_parser("page")
    g.add_argument("files", nargs="+")
    g.add_argument("--lab", nargs="*", default=[])
    g.add_argument("-o", "--out", default="cost-map.html")
    o = p.parse_args()
    try:
        (record if o.do == "record" else page)(o)
    except ConnectionError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
