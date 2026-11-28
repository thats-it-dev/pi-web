"""Spike: watch buttons over the emulator's own button channel (what
`pebble emu-button` uses), not VNC keystrokes. POST .../push?b=down and
.../release?b=down. Every press is held >= HOLD and followed by >= GAP."""
import sys, time, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

from libpebble2.communication import PebbleConnection
from libpebble2.protocol.transfers import *  # noqa: F401,F403
from pebble_tool.sdk.emulator import ManagedEmulatorTransport
from pebble_tool.commands.emucontrol import send_data_to_qemu, QemuButton

import os
HOLD, GAP = 0.10, 0.10
CLICK = float(os.environ.get("CLICK_MS", "50")) / 1000
BITS = {
    "back": QemuButton.Button.Back, "up": QemuButton.Button.Up,
    "select": QemuButton.Button.Select, "down": QemuButton.Button.Down,
}
lock = threading.Lock()
conn = None
mask = 0
pressed_at = {}
last_change = 0.0


def connection():
    global conn
    if conn is None or not conn.connected:
        t = ManagedEmulatorTransport(sys.argv[1] if len(sys.argv) > 1 else "emery", None, vnc_enabled=True)
        conn = PebbleConnection(t)
        conn.connect()
        conn.run_async()
    return conn


def send(state):
    global conn, last_change
    try:
        send_data_to_qemu(connection().transport, QemuButton(state=state))
    except Exception:
        conn = None
        send_data_to_qemu(connection().transport, QemuButton(state=state))
    last_change = time.monotonic()


def wait_until(t):
    d = t - time.monotonic()
    if d > 0:
        time.sleep(d)


# --- frames: dump the emulator screen through the QEMU monitor at a steady
# rate (the VNC server polls slower and slower on a still screen, so its
# first frame after a tap comes late and animations lose frames).
import base64, io, json, socket
from PIL import Image

frame_cv = threading.Condition()
frame = (0, b"")
viewers = 0
DIM = {0, 33, 34, 66, 67, 100}
UNDIM = [min(255, round(v * 2.55)) for v in range(256)] * 3


def dump_loop():
    global frame
    path = "/dev/shm/pebble-spike-%d.ppm" % os.getpid()
    mon = None
    last = None
    while True:
        if viewers == 0:
            time.sleep(0.1); continue
        try:
            if mon is None:
                port = json.load(open("/tmp/pb-emulator.json"))["emery"]
                port = next(iter(port.values()))["qemu"]["monitor"]
                mon = socket.create_connection(("127.0.0.1", port)); mon.settimeout(3)
                buf = b""
                while not buf.endswith(b"(qemu) "): buf += mon.recv(4096)
            mon.sendall(("screendump %s\n" % path).encode())
            buf = b""
            while not buf.endswith(b"(qemu) "): buf += mon.recv(4096)
            raw = open(path, "rb").read()
        except Exception:
            mon = None; time.sleep(0.5); continue
        if raw == last:
            continue
        last = raw
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        if {v for band in img.split() for v, n in enumerate(band.histogram()) if n} <= DIM:
            img = img.point(UNDIM)  # backlight off: the emulator dims to 100/255
        out = io.BytesIO(); img.save(out, "PNG")
        with frame_cv:
            frame = (frame[0] + 1, base64.b64encode(out.getvalue()))
            frame_cv.notify_all()


threading.Thread(target=dump_loop, daemon=True).start()


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        global viewers
        if not urlparse(self.path).path.rstrip("/").endswith("frames"):
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        viewers += 1
        seen = 0
        try:
            while True:
                with frame_cv:
                    frame_cv.wait_for(lambda: frame[0] != seen, timeout=10)
                    n, data = frame
                if n == seen:
                    self.wfile.write(b": keepalive\n\n")
                else:
                    seen = n
                    self.wfile.write(b"data: " + data + b"\n\n")
                self.wfile.flush()
        except Exception:
            pass
        finally:
            viewers -= 1

    def do_POST(self):
        global mask
        u = urlparse(self.path)
        action = u.path.rstrip("/").rsplit("/", 1)[-1]
        b = parse_qs(u.query).get("b", [""])[0]
        if b not in BITS or action not in ("push", "release", "click"):
            self.send_response(400); self.end_headers(); return
        with lock:
            if action == "click" and not mask & BITS[b]:
                wait_until(last_change + GAP)
                send(mask | BITS[b])
                time.sleep(CLICK)
                send(mask)
            elif action == "push" and not mask & BITS[b]:
                wait_until(last_change + GAP)
                mask |= BITS[b]
                send(mask)
                pressed_at[b] = time.monotonic()
            elif action == "release" and mask & BITS[b]:
                wait_until(pressed_at[b] + HOLD)
                mask &= ~BITS[b]
                send(mask)
        print(f'{time.monotonic():.3f} {action} {b} mask={mask}', flush=True)
        self.send_response(204); self.end_headers()

    def log_message(self, *a):
        pass


ThreadingHTTPServer(("127.0.0.1", 6082), H).serve_forever()
