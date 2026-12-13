#!/usr/bin/env python3
"""Print name, current format and supported formats of V4L2 devices.

Read-only: opens each device, asks for its format with VIDIOC_G_FMT and
VIDIOC_ENUM_FMT, and closes it. Usage: v4l2-info.py [/dev/videoN ...]
"""
import fcntl
import glob
import os
import struct
import sys

def _iowr(nr, size):
    return (3 << 30) | (size << 16) | (ord("V") << 8) | nr

VIDIOC_ENUM_FMT = _iowr(2, 64)
VIDIOC_G_FMT = _iowr(4, 208)
CAPTURE, OUTPUT = 1, 2

def fourcc(v):
    return struct.pack("<I", v).decode("ascii", "replace")

def name_of(dev):
    try:
        with open("/sys/class/video4linux/%s/name" % os.path.basename(dev)) as f:
            return f.read().strip()
    except OSError:
        return "?"

def info(dev):
    print("%s  (%s)" % (dev, name_of(dev)))
    try:
        fd = os.open(dev, os.O_RDONLY | os.O_NONBLOCK)
    except OSError as e:
        print("  cannot open: %s" % e)
        return
    try:
        for buftype, label in ((CAPTURE, "capture"), (OUTPUT, "output")):
            buf = bytearray(struct.pack("<I", buftype) + bytes(204))
            try:
                fcntl.ioctl(fd, VIDIOC_G_FMT, buf)
            except OSError:
                continue
            w, h, pf, field, bpl, size, cs = struct.unpack_from("<7I", buf, 8)
            print("  %s format: %dx%d %s, bytes/line %d, colorspace %d" % (label, w, h, fourcc(pf), bpl, cs))
            fmts = []
            for i in range(32):
                eb = bytearray(struct.pack("<II", i, buftype) + bytes(56))
                try:
                    fcntl.ioctl(fd, VIDIOC_ENUM_FMT, eb)
                except OSError:
                    break
                desc = eb[12:44].split(b"\0")[0].decode("ascii", "replace")
                fmts.append("%s (%s)" % (fourcc(struct.unpack_from("<I", eb, 44)[0]), desc))
            if fmts:
                print("  %s formats: %s" % (label, ", ".join(fmts)))
    finally:
        os.close(fd)

devs = sys.argv[1:] or sorted(d for d in glob.glob("/dev/video*") if "SteamVR" in name_of(d) or "loopback" in name_of(d).lower() or d.endswith("99"))
for d in devs:
    info(d)
if not devs:
    print("(no SteamVR or loopback video devices found)")
