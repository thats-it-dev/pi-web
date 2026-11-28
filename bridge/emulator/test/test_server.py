import base64
import http.client
import json
import os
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
# Bright colours: a dim-looking frame would be scaled up and change the bytes under test.
PPM_A = b"P6\n2 2\n255\n" + bytes([200, 10, 10]) * 4
PPM_B = b"P6\n2 2\n255\n" + bytes([10, 200, 10]) * 4


class FakeMonitor:
	"""A QEMU monitor stand-in: one client at a time, like the real one."""

	def __init__(self, frames, banner=True):
		self.frames = frames
		self.banner = banner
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
				frame = self.frames[min(self._n, len(self.frames) - 1)]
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
			("BANNER_TIMEOUT_S", "BUSY_RETRY_S", "NOT_RUNNING_RETRY_S", "POLL_S", "WATCHDOG_S")}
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

	def write_state(self, monitor_port, pid=None):
		state = {"emery": {"4.0": {"qemu": {"pid": pid or os.getpid(), "monitor": monitor_port},
			"pypkjs": {"port": 4242}}}}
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


if __name__ == "__main__":
	unittest.main()
