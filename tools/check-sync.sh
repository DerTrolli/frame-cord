#!/usr/bin/env bash
# Fail if the helper functions copied into try-vesktop.sh differ from probe.sh.
set -euo pipefail
cd "$(dirname "$0")"
python3 -I - probe.sh try-vesktop.sh <<'PY'
import re, sys
def funcs(path):
    src = open(path).read()
    out = {}
    for name in ("have", "video_nodes", "game_processes", "redact"):
        m = re.search(r"^%s\(\) \{.*?^\}$" % name, src, re.S | re.M) or re.search(r"^%s\(\) \{.*?\}$" % name, src, re.M)
        out[name] = m.group(0) if m else None
    return out
a, b = funcs(sys.argv[1]), funcs(sys.argv[2])
bad = [n for n in a if a[n] is None or a[n] != b[n]]
if bad:
    sys.exit("Out of sync between probe.sh and try-vesktop.sh: " + ", ".join(bad))
tv = open(sys.argv[2]).read()
m = re.search(r"<<'GOLIVE_PY'\n(.*?)GOLIVE_PY\n", tv, re.S)
if not m or m.group(1) != open("golive.py").read():
    sys.exit("golive.py embedded in try-vesktop.sh is out of date")
print("helpers in sync")
PY
