#!/usr/bin/env python3
"""A stand-in for SteamVR's web socket, for tools/game-probe.py and fc-overlay: fake-vrserver.py <port file> <script file>.

Serves /input/getstate.json and the input_server mailbox. It ignores the first subscription of the left hand (the real
one can do that too) and sends each line appended to the script file ("left /input/dpad_down/click 1", "left
/input/thumbstick/y -0.5"). Whoever asks again for a controller gets all it has said so far, as from SteamVR 2.19 (seen
by Frametop). "mute" makes it fall silent for good, which the real one can do too. "drop" ends the connection, "junk" sends
things no client expects. A later client gets only what is appended after it came."""
import base64
import hashlib
import json
import socket
import struct
import sys
import threading
import time

DEVICES = [
    {"root_path": "/devices/cv/SECRET-SERIAL", "side": "left", "controller_type": "frame_controller", "is_connected": True},
    {"root_path": "/user/hand/right", "side": "right", "controller_type": "fht_hand", "is_connected": True},
    {"root_path": "/user/gamepad", "side": "", "controller_type": "gamepad", "is_connected": True},
]


def value(comp, v):
    return v == "1" if comp.endswith(("/click", "/touch")) else float(v)


def frame(text):
    d = text.encode()
    return bytes([0x81]) + (bytes([len(d)]) if len(d) < 126 else bytes([126]) + struct.pack(">H", len(d))) + d


def read_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise OSError
        b += c
    return b


def client(s, script):
    head = b""
    while b"\r\n\r\n" not in head:
        head += s.recv(4096)
    text = head.decode()
    if "Referer: http://127.0.0.1:" not in text or "controllerbinding.html" not in text:
        s.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        return s.close()
    if text.startswith("GET /input/getstate.json"):
        body = json.dumps({"devices": DEVICES}).encode()
        s.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: %d\r\n\r\n" % len(body) + body)
        return s.close()
    key = [x.split(": ")[1] for x in text.split("\r\n") if x.lower().startswith("sec-websocket-key")][0]
    accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
    s.sendall(f"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n".encode())
    subscribed, ignored, said, lock = set(), [], {}, threading.Lock()
    clients.append(1)
    first = 0 if len(clients) == 1 else len(open(script, encoding="utf-8").read().splitlines())

    def tell(path, components):  # {}: all it has said so far
        with lock:
            said.setdefault(path, {}).update(components)
            if (components or said[path]) and "mute" not in said:
                s.sendall(frame(json.dumps({"type": "update_component_states", "device": path, "components": components or said[path]})))

    def feed():
        at = first
        while True:
            time.sleep(0.02)
            lines = open(script, encoding="utf-8").read().splitlines()
            for line in lines[at:]:
                if line == "drop":
                    return s.shutdown(socket.SHUT_RDWR)
                if line == "mute":
                    said["mute"] = True
                    continue
                if line == "junk":
                    deep = '{"device": ' + "[" * 5000
                    for text in ("", "{", "[1,2", '"\\', deep, '{"components": 3, "device": {}}', '{"device": "/user/hand/right", "components": [1]}'):
                        s.sendall(frame(text) if len(text) < 65536 else b"")
                    s.sendall(bytes([0x89, 2]) + b"hi" + bytes([0x01, 3]) + b'{"a' + bytes([0x80, 4]) + b'":1}')
                    continue
                side, comp, v = line.split()
                path = next(d["root_path"] for d in DEVICES if d["side"] == side)
                if path in subscribed:
                    tell(path, {comp: value(comp, v)})
            at = len(lines)

    threading.Thread(target=feed, daemon=True).start()
    while True:
        b0, b1 = read_exact(s, 2)
        n = b1 & 127
        if n == 126:
            n = struct.unpack(">H", read_exact(s, 2))[0]
        assert b1 & 128, "a client must mask its frames"
        mask, data = read_exact(s, 4), read_exact(s, n)
        msg = bytes(b ^ mask[i % 4] for i, b in enumerate(data)).decode()
        if msg.startswith("mailbox_send input_server "):
            m = json.loads(msg.split(" ", 2)[2])
            if m["type"] == "request_input_state_updates":
                if m["device_path"] == DEVICES[0]["root_path"] and not ignored:
                    ignored.append(1)
                    continue
                subscribed.add(m["device_path"])
                tell(m["device_path"], {})


def safe(s, script):
    try:
        client(s, script)
    except OSError:
        pass


clients = []
srv = socket.create_server(("127.0.0.1", 0))
with open(sys.argv[1], "w", encoding="utf-8") as f:
    f.write(str(srv.getsockname()[1]))
while True:
    threading.Thread(target=safe, args=(srv.accept()[0], sys.argv[2]), daemon=True).start()
