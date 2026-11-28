import base64
import http.client
import json
import os
import random
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import presses
import server

PROMPT = b"(qemu) "
# Lit-palette colours: a dim frame would be scaled up and a fade frame held back.
PPM_A = b"P6\n2 2\n255\n" + bytes([255, 0, 0]) * 4
PPM_B = b"P6\n2 2\n255\n" + bytes([0, 170, 85]) * 4
PPM_FADE = b"P6\n2 2\n255\n" + bytes([150, 0, 0]) * 4  # mid-fade: neither lit nor dim levels
PPM_A_DIM = b"P6\n2 2\n255\n" + bytes([100, 0, 0]) * 4  # A with the backlight off: un-dims to A


def big_lit_ppm(seed):
	"""A full emery-sized frame of noise in lit colours: its PNG is tens of kilobytes."""
	rng = random.Random(seed)
	return b"P6\n200 228\n255\n" + bytes(rng.choice((0, 85, 170, 255)) for _ in range(200 * 228 * 3))


class FakeMonitor:
	"""A QEMU monitor stand-in: one client at a time, like the real one."""

	def __init__(self, frames, banner=True, cycle=False):
		self.frames = frames
		self.banner = banner
		self.cycle = cycle  # serve the frames round and round instead of repeating the last
		self.connections = 0
		self.disconnected = threading.Event()
		self._n = 0
		self._sock = socket.socket()
		self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
		self._sock.bind(("127.0.0.1", 0))
		self._sock.listen(8)
		self.port = self._sock.getsockname()[1]
		threading.Thread(target=self._accept, daemon=True).start()

	def _accept(self):
		while True:
			try:
				conn, _ = self._sock.accept()
			except OSError:
				return
			self.connections += 1
			self.disconnected.clear()
			try:
				self._serve(conn)
			except OSError:
				pass
			finally:
				conn.close()
				self.disconnected.set()

	def _serve(self, conn):
		if not self.banner:
			while conn.recv(4096):
				pass
			return
		conn.sendall(b"QEMU monitor\r\n" + PROMPT)
		buf = b""
		while True:
			data = conn.recv(4096)
			if not data:
				return
			buf += data
			while b"\n" in buf:
				line, buf = buf.split(b"\n", 1)
				path = line.decode().split(" ", 1)[1]
				i = self._n % len(self.frames) if self.cycle else min(self._n, len(self.frames) - 1)
				frame = self.frames[i]
				self._n += 1
				with open(path, "wb") as f:
					f.write(frame)
				conn.sendall(b"screendump " + path.encode() + b"\r\n" + PROMPT)

	def close(self):
		self._sock.close()


class Stream:
	def __init__(self, port, timeout=3):
		self.conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
		self.conn.request("GET", "/frames")
		self.resp = self.conn.getresponse()

	def event(self):
		"""Next (name, data) event, skipping comments."""
		name, data = None, None
		while True:
			line = self.resp.fp.readline()
			if not line:
				raise EOFError
			line = line.decode().rstrip("\r\n")
			if line.startswith(":"):
				continue
			if line == "":
				if name or data:
					return name, data
				continue
			key, _, value = line.partition(": ")
			if key == "event":
				name = value
			elif key == "data":
				data = value

	def close(self):
		# An HTTP/1.0 response owns the socket; closing only the connection leaves it open.
		self.resp.close()
		self.conn.close()


class ServerTest(unittest.TestCase):
	def setUp(self):
		self.saved = {k: getattr(server, k) for k in
			("BANNER_TIMEOUT_S", "BUSY_RETRY_S", "NOT_RUNNING_RETRY_S", "POLL_S", "WATCHDOG_S",
				"FADE_HOLD_S", "SEND_TIMEOUT_S", "MIN_FRAME_S")}
		self.saved_hold = presses.MAX_HOLD_S
		server.BANNER_TIMEOUT_S = 0.2
		server.BUSY_RETRY_S = 0.2
		server.NOT_RUNNING_RETRY_S = 0.1
		server.POLL_S = 0.05
		server.WATCHDOG_S = 0.05
		self.tmp = tempfile.TemporaryDirectory()
		self.state_file = os.path.join(self.tmp.name, "state.json")
		self.cleanups = []
		self.sent = []
		self.connected_ports = []

	def tearDown(self):
		for fn in reversed(self.cleanups):
			fn()
		for k, v in self.saved.items():
			setattr(server, k, v)
		presses.MAX_HOLD_S = self.saved_hold
		self.tmp.cleanup()

	def write_state(self, monitor_port, pid=None, pypkjs=4242):
		state = {"emery": {"4.0": {"qemu": {"pid": pid or os.getpid(), "monitor": monitor_port},
			"pypkjs": {"port": pypkjs}}}}
		with open(self.state_file, "w") as f:
			json.dump(state, f)

	def start(self):
		def connect(port):
			self.connected_ports.append(port)
			return self.sent.append
		httpd = server.make_server("emery", 0, self.state_file, connect_buttons=connect)
		threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
		self.cleanups.append(httpd.server_close)
		self.cleanups.append(httpd.shutdown)
		self.httpd = httpd
		return httpd.server_address[1]

	def monitor(self, frames, **kw):
		m = FakeMonitor(frames, **kw)
		self.cleanups.append(m.close)
		return m

	def stream(self, port):
		s = Stream(port)
		self.cleanups.append(s.close)
		return s

	def post(self, port, path):
		c = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
		c.request("POST", path)
		status = c.getresponse().status
		c.close()
		return status

	def png_of(self, ppm):
		import frames
		return base64.b64encode(frames.ppm_to_png(ppm)).decode()

	def test_page_and_head(self):
		port = self.start()
		c = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
		c.request("GET", "/")
		r = c.getresponse()
		self.assertEqual(r.status, 200)
		self.assertIn("text/html", r.getheader("Content-Type"))
		self.assertIn(b"EventSource", r.read())
		c.request("HEAD", "/")
		r = c.getresponse()
		self.assertEqual(r.status, 200)
		r.read()
		c.request("GET", "/gesture.js")
		r = c.getresponse()
		self.assertEqual(r.status, 200)
		self.assertIn("javascript", r.getheader("Content-Type"))
		self.assertIn(b"createGestures", r.read())
		c.request("GET", "/layout.js")
		r = c.getresponse()
		self.assertEqual(r.status, 200)
		self.assertIn("javascript", r.getheader("Content-Type"))
		self.assertIn(b"layoutFor", r.read())

	def test_frames_stream_sends_changed_frames_only(self):
		m = self.monitor([PPM_A, PPM_A, PPM_B])
		self.write_state(m.port)
		s = self.stream(self.start())
		self.assertEqual(s.event(), ("status", "ok"))
		self.assertEqual(s.event(), ("frame", self.png_of(PPM_A)))
		self.assertEqual(s.event(), ("frame", self.png_of(PPM_B)))

	def test_no_viewers_no_monitor_connection(self):
		m = self.monitor([PPM_A])
		self.write_state(m.port)
		self.start()
		time.sleep(0.4)
		self.assertEqual(m.connections, 0)

	def test_monitor_released_when_last_viewer_leaves(self):
		m = self.monitor([PPM_A])
		self.write_state(m.port)
		s = self.stream(self.start())
		s.event()
		s.event()
		self.assertFalse(m.disconnected.is_set())
		s.close()
		self.assertTrue(m.disconnected.wait(1))

	def test_busy_when_no_banner(self):
		m = self.monitor([PPM_A], banner=False)
		self.write_state(m.port)
		s = self.stream(self.start())
		self.assertEqual(s.event(), ("status", "busy"))

	def test_not_running_then_recovers(self):
		dead = subprocess.Popen([sys.executable, "-c", ""])
		dead.wait()
		m = self.monitor([PPM_A])
		self.write_state(m.port, pid=dead.pid)
		s = self.stream(self.start())
		self.assertEqual(s.event(), ("status", "not-running"))
		self.write_state(m.port)
		self.assertEqual(s.event(), ("status", "ok"))
		self.assertEqual(s.event(), ("frame", self.png_of(PPM_A)))

	def test_click_reaches_sender(self):
		self.write_state(1)
		port = self.start()
		self.assertEqual(self.post(port, "/click?b=select"), 204)
		self.assertEqual(self.sent, [4, 0])
		self.assertEqual(self.connected_ports, [4242])

	def test_bad_button_and_action(self):
		self.write_state(1)
		port = self.start()
		self.assertEqual(self.post(port, "/click?b=home"), 400)
		self.assertEqual(self.post(port, "/poke?b=up"), 400)
		self.assertEqual(self.sent, [])

	def test_buttons_ignored_when_not_running(self):
		port = self.start()  # no state file at all
		self.assertEqual(self.post(port, "/click?b=up"), 204)
		self.assertEqual(self.sent, [])

	def test_held_button_expires(self):
		presses.MAX_HOLD_S = 0.2
		self.write_state(1)
		port = self.start()
		self.assertEqual(self.post(port, "/push?b=up"), 204)
		deadline = time.time() + 2
		while self.sent[-1:] != [0] and time.time() < deadline:
			time.sleep(0.05)
		self.assertEqual(self.sent, [2, 0])

	def test_new_pypkjs_port_after_restart(self):
		self.write_state(1, pypkjs=4242)
		port = self.start()
		self.assertEqual(self.post(port, "/click?b=select"), 204)
		self.write_state(1, pypkjs=4343)  # the emulator was restarted on another port
		self.assertEqual(self.post(port, "/click?b=select"), 204)
		self.assertEqual(self.connected_ports, [4242, 4343])
		self.assertEqual(self.sent, [4, 0, 4, 0])

	def wait_sent_zero(self):
		deadline = time.time() + 2
		while self.sent[-1:] != [0] and time.time() < deadline:
			time.sleep(0.02)

	def test_held_button_released_when_last_viewer_leaves(self):
		m = self.monitor([PPM_A])
		self.write_state(m.port)
		port = self.start()
		s = self.stream(port)
		s.event()
		s.event()
		self.assertEqual(self.post(port, "/push?b=up"), 204)
		self.assertEqual(self.sent, [2])
		s.close()
		self.wait_sent_zero()
		self.assertEqual(self.sent, [2, 0])

	def test_held_button_released_on_shutdown(self):
		self.write_state(1)
		port = self.start()
		self.assertEqual(self.post(port, "/push?b=down"), 204)
		self.httpd.shutdown()
		self.httpd.server_close()
		self.assertEqual(self.sent, [8, 0])

	def test_fade_frame_held_back_and_dim_frame_undims_to_the_shown_one(self):
		server.FADE_HOLD_S = 0.3
		m = self.monitor([PPM_A, PPM_FADE, PPM_A_DIM])
		self.write_state(m.port)
		s = self.stream(self.start())
		self.assertEqual(s.event(), ("status", "ok"))
		self.assertEqual(s.event(), ("frame", self.png_of(PPM_A)))
		s.resp.fp.raw._sock.settimeout(0.8)  # the HTTP/1.0 response owns the socket
		with self.assertRaises(TimeoutError):
			s.event()
		self.assertGreaterEqual(m._n, 3, "the monitor served the fade and the dim frame")

	def test_fade_frames_shown_after_hold(self):
		server.FADE_HOLD_S = 0.3
		m = self.monitor([PPM_FADE])
		self.write_state(m.port)
		s = self.stream(self.start())
		self.assertEqual(s.event(), ("status", "ok"))
		t0 = time.monotonic()
		self.assertEqual(s.event(), ("frame", self.png_of(PPM_FADE)))
		self.assertGreaterEqual(time.monotonic() - t0, 0.25)

	def test_dump_loop_has_a_floor_per_frame(self):
		m = self.monitor([PPM_A])  # answers at once, every time
		self.write_state(m.port)
		s = self.stream(self.start())
		s.event()
		start = m._n
		time.sleep(0.5)
		dumps = m._n - start
		self.assertGreater(dumps, 5)
		self.assertLessEqual(dumps, 0.5 / server.MIN_FRAME_S + 10)

	def test_stalled_client_loses_its_viewer_slot(self):
		server.SEND_TIMEOUT_S = 0.3
		m = self.monitor([big_lit_ppm(1), big_lit_ppm(2)], cycle=True)
		self.write_state(m.port)
		port = self.start()
		client = socket.socket()
		client.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
		client.connect(("127.0.0.1", port))
		self.cleanups.append(client.close)
		client.sendall(b"GET /frames HTTP/1.1\r\nHost: x\r\n\r\n")  # and never read
		deadline = time.time() + 2
		while self.httpd.hub.viewers == 0 and time.time() < deadline:
			time.sleep(0.02)
		self.assertEqual(self.httpd.hub.viewers, 1)
		deadline = time.time() + 10
		while self.httpd.hub.viewers and time.time() < deadline:
			time.sleep(0.05)
		self.assertEqual(self.httpd.hub.viewers, 0)
		self.assertTrue(m.disconnected.wait(2), "the monitor is released with the slot")


if __name__ == "__main__":
	unittest.main()
