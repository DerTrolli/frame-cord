#!/usr/bin/env python3
"""Compares switches: starts a built Frame Cord again and again, each time with one thing changed, and measures it.

  cost-lab.py APPDIR OUTDIR [--rounds 3] [--settle 35] [--only NAME,NAME] [--record]

For the build server (.github/workflows/cost-map.yml) and a PC, never for the headset: it uses a throwaway HOME, a virtual
screen and Discord's login page. The variants take turns, so that slow changes of the machine hit all of them alike.
--record also takes flame graphs of the app as it is (tools/cost-map.py). Needs xvfb and an internet connection.
"""
import argparse, importlib.util, json, os, re, shutil, signal, socket, statistics, subprocess, sys, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("cost_map", os.path.join(here, "cost-map.py"))
cm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cm)

NOT_COPIED = shutil.ignore_patterns("Singleton*", "*.sock")
CLEAN_UP = ("Memory.simulatePressureNotification", {"level": "critical"})
# The script elements of the page have done their work, but each one keeps its file and V8's code cache for it in memory
LET_GO = "document.querySelectorAll('script[src]').forEach(s => s.remove())"
PACKED = ["--disable-features=LessAggressiveParkableString"]
# name: (switches, environment, for the page once it is there: JavaScript, or a list of files to load it again without; or a message
# to Chromium after --settle, seconds to wait after --settle, the variant to count against)
VARIANTS = {
    "as it is": ([], {}),
    "without lean mode": ([], {"FRAME_CORD_LEAN": "0"}),
    "Lite profile": ([], {"FRAME_CORD_PROFILE": "lite"}),
    "network inside the main process": (["--enable-features=NetworkServiceInProcess2"], {}),
    "GPU work inside the main process": (["--in-process-gpu"], {}),
    "small young heap (2 MB)": (["--js-flags=--max-semi-space-size=2"], {}),
    "small young heap (4 MB)": (["--js-flags=--max-semi-space-size=4"], {}),
    "V8 optimizes for size": (["--js-flags=--optimize-for-size"], {}),
    "low-end device mode": (["--enable-low-end-device-mode"], {}),
    "one raster thread": (["--num-raster-threads=1"], {}),
    "60 s later": ([], {}, None, 60),  # RAM falls by itself after a start, so what needs a minute has a partner that waits as long
    # Chromium packs the text of scripts, but only in a page in the background, which ours never is, and 60 s after its start
    "script text packed": (PACKED, {}, None, 60, "60 s later"),
    "used script files let go": ([], {}, LET_GO, 60, "60 s later"),
    "script text packed and used files let go": (PACKED, {}, LET_GO, 60, "60 s later"),
    # Up to 15 MB of loaded files are kept for five minutes, for a next page that Discord hardly ever loads
    "loaded files not kept": (["--disable-features=MemoryCacheStrongReference"], {}, None, 60, "60 s later"),
    "60 s after a clean-up signal": ([], {}, CLEAN_UP, 60, "60 s later"),
    # What a kind of file costs: the page is loaded once more, without it
    "loaded again": ([], {}, [], 0),
    "loaded again without fonts": ([], {}, ["*.woff*", "*.ttf*", "*.otf*"], 0, "loaded again"),
    "loaded again without SVG pictures": ([], {}, ["*.svg*"], 0, "loaded again"),
    "loaded again without other pictures": ([], {}, ["*.png*", "*.jp*g*", "*.webp*", "*.avif*", "*.gif*"], 0, "loaded again"),
    "graphics driver in use (software)": (None, {}),  # without --disable-gpu: Mesa's software driver plays the GPU
}


class App:
    def __init__(self, exe, home, variant):
        switches, env = VARIANTS[variant][:2]
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        os.makedirs(home + "/sysfs", exist_ok=True)
        self.log = open(home + "/lab.log", "w")
        self.p = subprocess.Popen(["xvfb-run", "-a", "-s", "-screen 0 1920x1080x24", exe, "--no-sandbox", "--ozone-platform=x11",
                                   *(["--disable-gpu", *switches] if switches is not None else []), f"--remote-debugging-port={self.port}"],
                                  env={**os.environ, "HOME": home, "XDG_CONFIG_HOME": home + "/.config", "XDG_CURRENT_DESKTOP": "gamescope",
                                       "FRAME_CORD_SYSFS": home + "/sysfs", **env}, stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)

    def ready(self, limit=90):
        """Waits until Discord's page has drawn something and Vencord is there."""
        end = time.monotonic() + limit
        while time.monotonic() < end:
            if self.p.poll() is not None:
                raise RuntimeError("Frame Cord ended")
            try:
                dt = cm.DevTools(self.port)
                session = cm.attach(dt)
                if session and dt("Runtime.evaluate", session, expression="typeof Vencord !== 'undefined' && !!document.querySelector('#app-mount *')", returnByValue=True)["result"].get("value"):
                    return dt
            except (OSError, RuntimeError):
                pass
            time.sleep(1)
        raise RuntimeError("Discord's page did not come")

    def stop(self):
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(self.p.pid, sig)
            except ProcessLookupError:
                break
            time.sleep(2)
        self.p.wait()
        self.log.close()


def measure(dt, secs):
    main = next(p["id"] for p in dt("SystemInfo.getProcessInfo")["processInfo"] if p["type"] == "browser")
    pids = cm.family(main)
    now = lambda: {p: cm.cpu_so_far(p, cm.threads(p)) for p in pids}
    a, t = now(), time.monotonic()
    time.sleep(secs)
    b, secs = now(), time.monotonic() - t
    out = {}
    for p, (kind, _) in pids.items():
        m = cm.memory(p)
        cpu = (b[p] - a[p]) / 1e9
        o = out.setdefault(kind, {"pss": 0, "uss": 0, "droppable": 0, "cpu": 0, "since_start": 0, "n": 0})
        for k, v in (("pss", m["pss"] / 1024), ("uss", m["uss"] / 1024), ("droppable", m["droppable"] / 1024), ("cpu", cpu / secs * 100), ("since_start", b[p] / 1e9), ("n", 1)):
            o[k] += v
    return out


def without(dt, files):
    """Loads the page again without some files."""
    session = cm.attach(dt)
    dt("Network.enable", session, maxTotalBufferSize=0, maxResourceBufferSize=0)
    dt("Network.setBlockedURLs", session, urls=files)
    dt("Page.enable", session)
    dt("Page.addScriptToEvaluateOnNewDocument", session, source="performance.setResourceTimingBufferSize(5000)")
    dt("Runtime.evaluate", session, expression="window.frameCordOld = true")
    dt("Page.reload", session)
    end = time.monotonic() + 90
    while time.monotonic() < end:
        time.sleep(1)
        r = dt("Runtime.evaluate", session, expression="!window.frameCordOld && !!document.querySelector('#app-mount *')", returnByValue=True)
        if r["result"].get("value"):
            return dt
    raise RuntimeError("Discord's page did not come back")


FILES = """JSON.stringify((() => {
  const kinds = {}, pictures = [], size = e => Math.round(e.decodedBodySize / 1024);
  for (const e of performance.getEntriesByType("resource")) {
    const kind = (e.name.split(/[?#]/)[0].match(/\\.([a-z0-9]{2,5})$/) || [, "other"])[1];
    (kinds[kind] ||= [0, 0])[0]++; kinds[kind][1] += size(e);
    if (/^(svg|png|jpe?g|webp|avif|gif)$/.test(kind)) pictures.push([kind, size(e)]);
  }
  return { kinds, pictures: pictures.sort((a, b) => b[1] - a[1]).slice(0, 12), shown: [...document.images].map(i => `${i.naturalWidth}x${i.naturalHeight}`),
    canvas: [...document.querySelectorAll("canvas")].map(c => `${c.width}x${c.height}`), svg: document.querySelectorAll("svg").length, video: document.querySelectorAll("video").length };
})())"""


def files(dt):
    """Which kinds of files the page has loaded: how many, and KB when unpacked. The largest pictures, what is shown. No names."""
    return json.loads(dt("Runtime.evaluate", cm.attach(dt), expression=FILES, returnByValue=True)["result"]["value"])


def inside(dt):
    """What Chromium says about Discord's page, in MB: its areas, and the large blocks in malloc. Read after the measuring."""
    dumps = cm.dump_values(dt.trace(["disabled-by-default-memory-infra"], lambda: dt("Tracing.requestMemoryDump", levelOfDetail="detailed"), memoryDumpConfig={"triggers": []}))
    page = max(dumps.values(), key=lambda d: d.get("web_cache", (0, 0))[0], default={})
    return {n: round(v[0] / cm.MB, 1) for n, v in page.items() if v[0] >= cm.MB and ("/" not in n or "/buckets/" in n and n.startswith("malloc"))}


def pictures(run):
    """How often the background picture of Discord's login page is in malloc: once or twice, by chance, 19 MB of RAM each time.
    Compare only like with like. (Found with the "loaded again" variants: without SVG pictures one group of blocks is gone.)"""
    return round(sum(v for n, v in run["page"].items() if re.search(r"allocated_objects.*bucket_0(229376|262144|327680)$", n)) / 22.5)


def change(runs, name, key):
    """What a variant changes: the median distance of its starts from the partner's starts of the same kind, None without any."""
    mine = [r for r in runs if r["variant"] == name]
    partner = mine[0].get("against", "as it is")
    total = lambda r: sum(p[key] for p in r["processes"].values())
    away = []
    for kind in {pictures(r) for r in mine}:
        base = [total(r) for r in runs if r["variant"] == partner and pictures(r) == kind]
        away += [total(r) - statistics.median(base) for r in mine if pictures(r) == kind and base]
    return statistics.median(away) if away else None


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("app")
    p.add_argument("out")
    p.add_argument("--rounds", type=int, default=3)
    p.add_argument("--settle", type=float, default=35)
    p.add_argument("--secs", type=float, default=10)
    p.add_argument("--only", default="")
    p.add_argument("--record", action="store_true")
    o = p.parse_args()
    exe, out = os.path.join(os.path.abspath(o.app), "frame-cord"), os.path.abspath(o.out)
    os.makedirs(out, exist_ok=True)
    names = [n for n in VARIANTS if not o.only or n == "as it is" or n in o.only.split(",")]
    unknown = [n for n in o.only.split(",") if n and n not in VARIANTS]
    if unknown:
        sys.exit("unknown variant: " + ", ".join(unknown))
    # Outside of OUTDIR: the build server publishes that one, and these homes hold the cookies of a browser
    work = tempfile.mkdtemp(prefix="cost-lab-")
    try:
        lab(o, exe, out, work, names)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def lab(o, exe, out, work, names):
    # A used installation: Vencord and Discord's files are there already
    warm = work + "/warm"
    os.makedirs(warm + "/.config/frame-cord")
    with open(warm + "/.config/frame-cord/state.json", "w") as f:
        f.write('{"firstLaunch": false}')
    def warm_up(home, name, tries=2):
        app = App(exe, home, name)
        try:
            app.ready()
            time.sleep(15)
            return
        except RuntimeError:  # Discord did not answer in time
            if tries == 1:
                raise
        finally:
            app.stop()
        warm_up(home, name, tries - 1)
    warm_up(warm, "as it is")
    # V8's stored code only fits the switches it was made with: without a warm-up of its own, a switch seems to save what is missing
    homes = {}
    for i, name in enumerate(n for n in names if VARIANTS[n][0] or VARIANTS[n][0] is None):
        homes[name] = f"{warm}-{i}"
        shutil.copytree(warm, homes[name], symlinks=True, ignore=NOT_COPIED)
        warm_up(homes[name], name)
    runs, failed = [], 0
    for r in range(o.rounds):
        for name in names if r % 2 == 0 else names[::-1]:
            home = work + "/run"
            shutil.rmtree(home, ignore_errors=True)
            shutil.copytree(homes.get(name, warm), home, symlinks=True, ignore=NOT_COPIED)
            app = App(exe, home, name)
            try:
                dt = app.ready()
                message, wait, against = (*VARIANTS[name][2:], None, 0, None)[:3] if len(VARIANTS[name]) > 2 else (None, 0, None)
                if isinstance(message, str):
                    dt("Runtime.evaluate", cm.attach(dt), expression=message)
                elif isinstance(message, list):
                    dt = without(dt, message)
                time.sleep(o.settle)
                if isinstance(message, tuple):
                    dt(message[0], **message[1])
                time.sleep(wait)
                m = measure(dt, o.secs)
                runs.append({"variant": name, "round": r + 1, "processes": m, "page": inside(dt), "files": files(dt), **({"against": against} if against else {})})
                s = lambda k: sum(v[k] for v in m.values())
                print(f"{r + 1} {name:36} {s('pss'):6.0f} MB in {s('n')} processes, own {s('uss'):6.0f} MB, {s('cpu'):6.2f} % of a core, {s('since_start'):5.1f} s of CPU so far", flush=True)
                if o.record and name == "as it is" and r == 0:
                    for scene, args in (("login page, idle", ["--secs", "15"]), ("login page, loading", ["--secs", "15", "--load"]), ("login page, which script holds the memory", ["--secs", "5", "--heap"])):
                        f = os.path.join(out, scene.replace(",", "").replace(" ", "-") + ".json")
                        subprocess.run([sys.executable, "-I", os.path.join(here, "cost-map.py"), "record", "--port", str(app.port), "--scene", scene, "-o", f, *args], check=True, timeout=300)
                        time.sleep(10)
            except (RuntimeError, OSError, subprocess.SubprocessError) as e:
                failed += 1
                print(f"{r + 1} {name:36} FAILED: {e}", flush=True)
                shutil.copy(home + "/lab.log", os.path.join(out, f"failed-{r + 1}-{name.replace(' ', '-')}.log"))
            finally:
                app.stop()
    with open(os.path.join(out, "lab.json"), "w") as f:
        json.dump({"runs": runs}, f)
    print(f"\n{'median of ' + str(o.rounds):44}{'RAM MB':>8}{'change':>8}{'own MB':>8}{'change':>8}{'CPU %':>8}{'start s':>9}   lowest to highest RAM")
    for name in names:
        t = {k: [sum(p[k] for p in r["processes"].values()) for r in runs if r["variant"] == name] for k in ("pss", "uss", "cpu", "since_start")}
        if not t["pss"]:
            print(f"{name:44} no run worked")
            continue
        m = {k: statistics.median(v) for k, v in t.items()}
        by = {k: f"{'?':>8}" if (c := change(runs, name, k)) is None else f"{c:+8.0f}" for k in ("pss", "uss")}
        against = next(r for r in runs if r["variant"] == name).get("against", "as it is")
        print(f"{name:44}{m['pss']:8.0f}{by['pss']}{m['uss']:8.0f}{by['uss']}{m['cpu']:8.2f}{m['since_start']:9.1f}   {min(t['pss']):.0f} to {max(t['pss']):.0f}, {sum(pictures(r) > 1 for r in runs if r['variant'] == name)} with the login picture twice{'' if against == 'as it is' else ', against: ' + against}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
