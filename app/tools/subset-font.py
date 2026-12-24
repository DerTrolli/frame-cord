#!/usr/bin/env python3
"""Cuts an OpenType font with CFF outlines (Inter) down to the characters our own screens use.

Usage: subset-font.py IN.otf OUT.otf

Only needs Python. Glyph numbers stay as they are, so kerning (GPOS) keeps working: unused glyphs
and unused subroutines are emptied, the character map is rewritten and GSUB is dropped.
The fonts in the app (static/fonts, patch "own launch screen") were made with this from Inter
(SIL Open Font License 1.1, see static/fonts/OFL.txt).
"""
import struct
import sys

# ASCII, Latin-1 and the punctuation the style sheet allows
CODEPOINTS = sorted(set(range(0x20, 0x7F)) | set(range(0xA0, 0x100)) | {0x2013, 0x2014, 0x2019, 0x2026, 0x2713})


def u16(b, o):
    return struct.unpack_from(">H", b, o)[0]


def u32(b, o):
    return struct.unpack_from(">I", b, o)[0]


def read_cmap(cmap):
    """codepoint -> glyph from the best Unicode subtable (format 12 or 4)."""
    subtables = []
    for i in range(u16(cmap, 2)):
        platform, _, offset = struct.unpack_from(">HHI", cmap, 4 + i * 8)
        if platform in (0, 3):
            subtables.append((u16(cmap, offset), offset))
    out = {}
    for fmt, o in sorted(subtables):  # 4 first, 12 (the fuller one) wins
        if fmt == 4:
            n = u16(cmap, o + 6) // 2
            ends, starts, deltas, ranges = (o + 14, o + 16 + 2 * n, o + 16 + 4 * n, o + 16 + 6 * n)
            for s in range(n):
                delta, rng = u16(cmap, deltas + 2 * s), u16(cmap, ranges + 2 * s)
                for c in range(u16(cmap, starts + 2 * s), u16(cmap, ends + 2 * s) + 1):
                    if rng == 0:
                        g = (c + delta) & 0xFFFF
                    else:
                        g = u16(cmap, ranges + 2 * s + rng + 2 * (c - u16(cmap, starts + 2 * s)))
                        g = (g + delta) & 0xFFFF if g else 0
                    if g and c != 0xFFFF:
                        out[c] = g
        elif fmt == 12:
            for i in range(u32(cmap, o + 12)):
                start, end, glyph = struct.unpack_from(">III", cmap, o + 16 + 12 * i)
                for c in range(start, end + 1):
                    out[c] = glyph + c - start
    return out


def write_cmap(mapping):
    """A format 4 table (all our characters are in the Basic Multilingual Plane)."""
    codes = sorted(mapping)
    segments = [[c, c, mapping[c]] for c in codes[:1]]
    for c in codes[1:]:
        start, end, glyph = segments[-1]
        if c == end + 1 and mapping[c] == glyph + c - start:
            segments[-1][1] = c
        else:
            segments.append([c, c, mapping[c]])
    segments.append([0xFFFF, 0xFFFF, 0])
    n = len(segments)
    search = 2 * 2 ** (n.bit_length() - 1)
    body = struct.pack(">HHHH", 2 * n, search, n.bit_length() - 1, 2 * n - search)
    body += b"".join(struct.pack(">H", s[1]) for s in segments) + b"\0\0"
    body += b"".join(struct.pack(">H", s[0]) for s in segments)
    body += b"".join(struct.pack(">H", (s[2] - s[0]) & 0xFFFF if s[0] != 0xFFFF else 1) for s in segments)
    body += b"\0\0" * n
    sub = struct.pack(">HHH", 4, len(body) + 6, 0) + body
    return struct.pack(">HHHHIHHI", 0, 2, 0, 3, 20, 3, 1, 20) + sub


def read_index(b, o):
    """CFF INDEX at o -> (items, end offset)."""
    count = u16(b, o)
    if not count:
        return [], o + 2
    size = b[o + 2]
    offsets = [int.from_bytes(b[o + 3 + i * size : o + 3 + (i + 1) * size], "big") for i in range(count + 1)]
    base = o + 3 + (count + 1) * size - 1
    return [b[base + offsets[i] : base + offsets[i + 1]] for i in range(count)], base + offsets[-1]


def write_index(items):
    if not items:
        return b"\0\0"
    offsets = [1]
    for item in items:
        offsets.append(offsets[-1] + len(item))
    size = (offsets[-1].bit_length() + 7) // 8
    return (
        struct.pack(">HB", len(items), size)
        + b"".join(o.to_bytes(size, "big") for o in offsets)
        + b"".join(items)
    )


def read_dict(d):
    """CFF DICT -> list of (operator, [raw operand bytes], [integer values or None])."""
    out, raw, values, i = [], [], [], 0
    while i < len(d):
        b0 = d[i]
        start = i
        value = None
        if b0 <= 21:
            op = (12, d[i + 1]) if b0 == 12 else (b0,)
            i += len(op)
            out.append((op, raw, values))
            raw, values = [], []
            continue
        if b0 == 28:
            value, i = struct.unpack_from(">h", d, i + 1)[0], i + 3
        elif b0 == 29:
            value, i = struct.unpack_from(">i", d, i + 1)[0], i + 5
        elif b0 == 30:  # real number: nibbles up to 0xf
            i += 1
            while d[i] & 0x0F != 0x0F and d[i] >> 4 != 0x0F:
                i += 1
            i += 1
        elif b0 < 247:
            value, i = b0 - 139, i + 1
        elif b0 < 251:
            value, i = (b0 - 247) * 256 + d[i + 1] + 108, i + 2
        else:
            value, i = -(b0 - 251) * 256 - d[i + 1] - 108, i + 2
        raw.append(d[start:i])
        values.append(value)
    return out


def write_dict(entries, replace):
    """Writes a DICT back; operators in `replace` get new offsets in the fixed 5 byte form."""
    out = b""
    for op, raw, _ in entries:
        if op in replace:
            out += b"".join(b"\x1d" + struct.pack(">i", v) for v in replace[op])
        else:
            out += b"".join(raw)
        out += bytes(op)
    return out


def bias(subrs):
    return 107 if len(subrs) < 1240 else 1131 if len(subrs) < 33900 else 32768


def walk(code, local, shared, used_local, used_shared, state):
    """Runs a Type 2 charstring far enough to know which subroutines it calls."""
    stack, i = state["stack"], 0
    while i < len(code):
        b0 = code[i]
        if b0 == 28:
            stack.append(struct.unpack_from(">h", code, i + 1)[0])
            i += 3
        elif b0 >= 32:
            if b0 < 247:
                stack.append(b0 - 139)
                i += 1
            elif b0 < 251:
                stack.append((b0 - 247) * 256 + code[i + 1] + 108)
                i += 2
            elif b0 < 255:
                stack.append(-(b0 - 251) * 256 - code[i + 1] - 108)
                i += 2
            else:
                stack.append(struct.unpack_from(">i", code, i + 1)[0] >> 16)
                i += 5
        elif b0 in (10, 29):
            subrs, used = (local, used_local) if b0 == 10 else (shared, used_shared)
            n = stack.pop() + bias(subrs)
            used.add(n)
            walk(subrs[n], local, shared, used_local, used_shared, state)
            i += 1
            if state["done"]:
                return
        elif b0 == 11:
            return
        elif b0 == 14:
            state["done"] = True
            return
        elif b0 in (1, 3, 18, 23):
            state["stems"] += len(stack) // 2
            stack.clear()
            i += 1
        elif b0 in (19, 20):
            state["stems"] += len(stack) // 2
            stack.clear()
            i += 1 + (state["stems"] + 7) // 8
        elif b0 == 12:
            stack.clear()
            i += 2
        else:
            stack.clear()
            i += 1


def subset_cff(cff, keep):
    header = cff[: cff[2]]
    names, o = read_index(cff, cff[2])
    tops, o = read_index(cff, o)
    strings, o = read_index(cff, o)
    shared, _ = read_index(cff, o)
    top = read_dict(tops[0])
    by_op = {op: values for op, _, values in top}
    if (12, 30) in by_op:
        sys.exit("CID-keyed fonts are not handled")
    glyphs, _ = read_index(cff, by_op[(17,)][0])
    private_size, private_offset = by_op[(18,)]
    private = read_dict(cff[private_offset : private_offset + private_size])
    subrs_at = next((v[0] for op, _, v in private if op == (19,)), None)
    local = read_index(cff, private_offset + subrs_at)[0] if subrs_at is not None else []

    used_local, used_shared = set(), set()
    for g in keep:
        walk(glyphs[g], local, shared, used_local, used_shared, {"stack": [], "stems": 0, "done": False})
    glyphs = [c if g in keep else b"\x0e" for g, c in enumerate(glyphs)]
    local = [c if n in used_local else b"\x0b" for n, c in enumerate(local)]
    shared = [c if n in used_shared else b"\x0b" for n, c in enumerate(shared)]

    # charset: copy it, its length follows from the format and the glyph count
    at = by_op[(15,)][0]
    if at <= 2:
        sys.exit("predefined charsets are not handled")
    end, covered = at + 1, 1
    if cff[at] == 0:
        end += 2 * (len(glyphs) - 1)
    else:
        step = 3 if cff[at] == 1 else 4
        while covered < len(glyphs):
            covered += 1 + int.from_bytes(cff[end + 2 : end + step], "big")
            end += step
    charset = cff[at:end]

    encoded_glyphs, encoded_shared = write_index(glyphs), write_index(shared)
    encoded_local = write_index(local) if local else b""

    def private_dict(subrs_offset):
        return write_dict(private, {(19,): [subrs_offset]})

    new_private = private_dict(len(private_dict(0))) if local else private_dict(0)

    # An Encoding (16) is not used in an OpenType font (cmap does that), and its offset would be stale
    entries = [e for e in top if e[0] != (16,)]

    def top_dict(charset_at, glyphs_at, private_at):
        return write_dict(entries, {(15,): [charset_at], (17,): [glyphs_at], (18,): [len(new_private), private_at]})

    front = header + write_index(names)
    middle = write_index(strings) + encoded_shared
    start = len(front) + len(write_index([top_dict(0, 0, 0)])) + len(middle)
    top_index = write_index([top_dict(start, start + len(charset), start + len(charset) + len(encoded_glyphs))])
    return front + top_index + middle + charset + encoded_glyphs + new_private + encoded_local


def checksum(data):
    data += b"\0" * (-len(data) % 4)
    return sum(struct.unpack(f">{len(data) // 4}I", data)) & 0xFFFFFFFF


def subset(font):
    if font[:4] != b"OTTO":
        sys.exit("not an OpenType font with CFF outlines")
    tables = {}
    for i in range(u16(font, 4)):
        tag, _, offset, length = struct.unpack_from(">4sIII", font, 12 + i * 16)
        tables[tag] = font[offset : offset + length]
    mapping = read_cmap(tables[b"cmap"])
    mapping = {c: mapping[c] for c in CODEPOINTS if c in mapping}
    keep = {0} | set(mapping.values())
    tables[b"CFF "] = subset_cff(tables[b"CFF "], keep)
    tables[b"cmap"] = write_cmap(mapping)
    tables[b"head"] = tables[b"head"][:8] + b"\0\0\0\0" + tables[b"head"][12:]
    for tag in (b"GSUB", b"DSIG"):
        tables.pop(tag, None)

    n = len(tables)
    search = 16 * 2 ** (n.bit_length() - 1)
    out = b"OTTO" + struct.pack(">HHHH", n, search, n.bit_length() - 1, 16 * n - search)
    offset, records, body, head_at = 12 + 16 * n, b"", b"", 0
    for tag in sorted(tables):
        data = tables[tag]
        if tag == b"head":
            head_at = offset
        records += struct.pack(">4sIII", tag, checksum(data), offset, len(data))
        padded = data + b"\0" * (-len(data) % 4)
        body += padded
        offset += len(padded)
    font = out + records + body
    adjust = (0xB1B0AFBA - checksum(font)) & 0xFFFFFFFF
    return font[: head_at + 8] + struct.pack(">I", adjust) + font[head_at + 12 :], len(keep)


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    with open(sys.argv[1], "rb") as f:
        source = f.read()
    result, glyphs = subset(source)
    with open(sys.argv[2], "wb") as f:
        f.write(result)
    print(f"{sys.argv[2]}: {len(result)} bytes ({glyphs} glyphs kept, was {len(source)} bytes)")


if __name__ == "__main__":
    main()
