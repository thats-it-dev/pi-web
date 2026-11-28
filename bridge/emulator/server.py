"""Live Pebble emulator for pi-web's Preview panel: serves the page, streams the screen
as PNG frames over SSE, and turns button posts into emulator button presses.

Run with the pebble tool's interpreter (it has Pillow and libpebble2):
	server.py --platform emery --port 10600
"""
import argparse
import base64
import os
import select
import signal
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import frames
import presses
import state

HERE = os.path.dirname(os.path.abspath(__file__))
PROMPT = b"(qemu) "

# Module-level so the tests can shorten them.
BANNER_TIMEOUT_S = 1.0  # the monitor serves one client; a second gets no banner
BUSY_RETRY_S = 2.0
NOT_RUNNING_RETRY_S = 1.0
DUMP_TIMEOUT_S = 3.0
KEEPALIVE_S = 10.0
POLL_S = 0.25  # how often a viewer thread checks that its client is still there
WATCHDOG_S = 1.0
FADE_HOLD_S = 0.5  # a backlight fade frame is held back; a "fade" screen that lasts longer is shown
SEND_TIMEOUT_S = 10.0  # a viewer that stops reading loses its slot after this
MIN_FRAME_S = 0.01  # floor per dump: an instantly-answering monitor must not spin the loop


class Busy(Exception):
	"""Another client holds the QEMU monitor."""


def _read_prompt(sock: socket.socket) -> None:
	buf = b""
	while not buf.endswith(PROMPT):
		data = sock.recv(4096)
		if not data:
			raise ConnectionError("monitor closed")
		buf += data


def connect_monitor(port: int) -> socket.socket:
	sock = socket.create_connection(("127.0.0.1", port), timeout=BANNER_TIMEOUT_S)
	try:
		_read_prompt(sock)
	except socket.timeout:
		sock.close()
		raise Busy()
	except BaseException:
		sock.close()
		raise
	sock.settimeout(DUMP_TIMEOUT_S)
	return sock


class Hub:
	"""Dumps the screen while somebody watches and fans status and frames out to viewers."""

	def __init__(self, platform: str, state_file: str):
		self.platform = platform
		self.state_file = state_file
		self.dump_path = "/dev/shm/pi-emulator-%d.ppm" % os.getpid()
		self.cond = threading.Condition()
		self.viewers = 0
		self.stopped = False
		self.status = None
		self.status_seq = 0
		self.frame = None  # base64 PNG
		self.frame_seq = 0
		threading.Thread(target=self._run, daemon=True).start()

	def stop(self) -> None:
		with self.cond:
			self.stopped = True
			self.cond.notify_all()
		self._remove_dump()

	def _remove_dump(self) -> None:
		try:
			os.unlink(self.dump_path)
		except OSError:
			pass

	def join(self) -> None:
		with self.cond:
			self.viewers += 1
			self.cond.notify_all()

	def leave(self) -> bool:
		"""Whether that was the last viewer."""
		with self.cond:
			self.viewers -= 1
			self.cond.notify_all()
			return self.viewers == 0

	def _set_status(self, status: str) -> None:
		with self.cond:
			if status != self.status:
				self.status = status
				self.status_seq += 1
				self.cond.notify_all()

	def _wait(self, seconds: float) -> None:
		with self.cond:
			self.cond.wait_for(lambda: self.stopped, timeout=seconds)

	def _run(self) -> None:
		mon = None
		last_raw = None
		kind = png = shown = None  # the latest dump's class and PNG; the PNG viewers have
		fade_since = None  # when the current run of fade frames began
		while not self.stopped:
			with self.cond:
				watched = self.viewers > 0
			if not watched:
				# Release the monitor: the pebble tool and other sessions need it too.
				if mon is not None:
					mon.close()
					mon = None
				with self.cond:
					self.cond.wait_for(lambda: self.viewers > 0 or self.stopped)
				continue
			began = time.monotonic()
			try:
				if mon is None:
					# Re-read the state file on every attempt: the emulator may have been restarted.
					found = state.emulator(self.platform, self.state_file)
					if found is None:
						self._set_status("not-running")
						self._wait(NOT_RUNNING_RETRY_S)
						continue
					mon = connect_monitor(found["monitor"])
				mon.sendall(b"screendump " + self.dump_path.encode() + b"\n")
				_read_prompt(mon)
				with open(self.dump_path, "rb") as f:
					raw = f.read()
				self._set_status("ok")
				if raw != last_raw:
					last_raw = raw
					kind, png = frames.convert(raw)
					if kind != "fade":
						fade_since = None
					elif fade_since is None:
						fade_since = time.monotonic()
				# A backlight fade frame would show as a grey dip before the un-dimmed one; it is held back, unless
				# "fade" frames go on so long that the screen is one (it must never freeze the picture).
				held = kind == "fade" and time.monotonic() - fade_since < FADE_HOLD_S
				# Compared as PNGs: a dim frame un-dims to the lit one already shown.
				if not held and png != shown:
					shown = png
					with self.cond:
						self.frame = base64.b64encode(png).decode()
						self.frame_seq += 1
						self.cond.notify_all()
				rest = MIN_FRAME_S - (time.monotonic() - began)
				if rest > 0:
					self._wait(rest)
			except Busy:
				mon = None
				self._set_status("busy")
				self._wait(BUSY_RETRY_S)
			except Exception:
				if mon is not None:
					mon.close()
					mon = None
				self._set_status("not-running")
				self._wait(NOT_RUNNING_RETRY_S)
		if mon is not None:
			mon.close()
		self._remove_dump()  # a dump in flight when stop() ran would leave the file behind


def qemu_button_sender(pypkjs_port: int):
	"""A function that sets the emulator's button mask over pypkjs's websocket."""
	# Imported here: only the pebble tool's interpreter has these, and the tests inject a sender.
	# Never ManagedEmulatorTransport: it starts or restarts emulators.
	from libpebble2.communication import PebbleConnection
	from libpebble2.communication.transports.qemu.protocol import QemuButton
	from libpebble2.communication.transports.websocket import WebsocketTransport
	from pebble_tool.commands.emucontrol import send_data_to_qemu

	conn = PebbleConnection(WebsocketTransport("ws://localhost:%d/" % pypkjs_port))
	conn.connect()
	conn.run_async()

	def send(mask: int) -> None:
		send_data_to_qemu(conn.transport, QemuButton(state=mask))

	return send


class Buttons:
	def __init__(self, platform: str, state_file: str, connect):
		self.platform = platform
		self.state_file = state_file
		self._connect = connect
		self._port = None
		self._sender = None
		self.scheduler = presses.PressScheduler(self._send)

	def running(self) -> bool:
		return state.emulator(self.platform, self.state_file) is not None

	def _send(self, mask: int) -> None:
		found = state.emulator(self.platform, self.state_file)
		if found is None:
			raise ConnectionError("emulator not running")
		port = found["pypkjs"]
		for attempt in (1, 2):
			try:
				if self._sender is None or self._port != port:
					self._sender = self._connect(port)
					self._port = port
				self._sender(mask)
				return
			except Exception:
				# The emulator may have restarted behind the same state file: reconnect once.
				self._sender = None
				if attempt == 2:
					raise

	def watchdog(self, stopped: threading.Event) -> None:
		while not stopped.wait(WATCHDOG_S):
			try:
				self.scheduler.expire()
			except Exception:
				pass  # the emulator is gone; the next expire tries again


def _event(name: str, data: str) -> bytes:
	return ("event: %s\ndata: %s\n\n" % (name, data)).encode()


def _client_gone(conn: socket.socket) -> bool:
	try:
		if not select.select([conn], [], [], 0)[0]:
			return False
		return conn.recv(1, socket.MSG_PEEK) == b""
	except OSError:
		return True


class Handler(BaseHTTPRequestHandler):
	def log_message(self, *args):
		pass

	def _file(self, name: str, content_type: str, head: bool = False) -> None:
		try:
			with open(os.path.join(HERE, name), "rb") as f:
				body = f.read()
		except OSError:
			self.send_error(404)
			return
		self.send_response(200)
		self.send_header("Content-Type", content_type)
		self.send_header("Content-Length", str(len(body)))
		self.send_header("Cache-Control", "no-cache")
		self.end_headers()
		if not head:
			self.wfile.write(body)

	def do_HEAD(self):
		self._route(head=True)

	def do_GET(self):
		self._route()

	def _route(self, head: bool = False) -> None:
		path = urlparse(self.path).path
		if path == "/":
			self._file("page.html", "text/html; charset=utf-8", head)
		elif path == "/gesture.js":
			self._file("gesture.js", "text/javascript; charset=utf-8", head)
		elif path == "/layout.js":
			self._file("layout.js", "text/javascript; charset=utf-8", head)
		elif path == "/frames" and not head:
			self._stream()
		else:
			self.send_error(404)

	def _stream(self) -> None:
		hub = self.server.hub
		self.send_response(200)
		self.send_header("Content-Type", "text/event-stream")
		self.send_header("Cache-Control", "no-cache")
		self.send_header("X-Accel-Buffering", "no")
		self.end_headers()
		# A client that stops reading must not keep its viewer slot (and the monitor) forever: a stalled write times out.
		self.connection.settimeout(SEND_TIMEOUT_S)
		hub.join()
		seen_status = seen_frame = 0
		last_write = time.monotonic()
		try:
			while True:
				with hub.cond:
					hub.cond.wait_for(lambda: hub.stopped or hub.status_seq != seen_status
						or hub.frame_seq != seen_frame, timeout=POLL_S)
					if hub.stopped:
						return
					status, status_seq = hub.status, hub.status_seq
					frame, frame_seq = hub.frame, hub.frame_seq
				out = b""
				if status_seq != seen_status:
					seen_status = status_seq
					out += _event("status", status)
				if frame_seq != seen_frame:
					seen_frame = frame_seq
					out += _event("frame", frame)
				if not out and time.monotonic() - last_write >= KEEPALIVE_S:
					out = b": keepalive\n\n"
				if out:
					self.wfile.write(out)
					self.wfile.flush()
					last_write = time.monotonic()
				elif _client_gone(self.connection):
					return
		except OSError:
			pass
		finally:
			if hub.leave():
				# Nobody sees the screen any more: a button held from a closed page must not stay down.
				try:
					self.server.buttons.scheduler.release_all()
				except Exception:
					pass

	def do_POST(self):
		url = urlparse(self.path)
		action = url.path.lstrip("/")
		name = parse_qs(url.query).get("b", [""])[0]
		if action not in ("click", "push", "release") or name not in presses.BUTTONS:
			self.send_error(400)
			return
		buttons = self.server.buttons
		if buttons.running():
			try:
				getattr(buttons.scheduler, action)(name)
			except Exception as e:
				print("button %s %s failed: %s" % (action, name, e), file=sys.stderr, flush=True)
		self.send_response(204)
		self.end_headers()


class EmulatorServer(ThreadingHTTPServer):
	daemon_threads = True

	def server_close(self):
		self.stopped.set()
		# Best effort: the helper must not exit (SIGTERM, preview stopped) with a button down on the emulator.
		try:
			self.buttons.scheduler.release_all()
		except Exception:
			pass
		self.hub.stop()
		super().server_close()


def make_server(platform: str, port: int, state_file: str, connect_buttons=None) -> ThreadingHTTPServer:
	httpd = EmulatorServer(("127.0.0.1", port), Handler)
	httpd.stopped = threading.Event()
	httpd.hub = Hub(platform, state_file)
	httpd.buttons = Buttons(platform, state_file, connect_buttons or qemu_button_sender)
	threading.Thread(target=httpd.buttons.watchdog, args=(httpd.stopped,), daemon=True).start()
	return httpd


def main() -> None:
	parser = argparse.ArgumentParser()
	parser.add_argument("--platform", required=True)
	parser.add_argument("--port", type=int, required=True)
	parser.add_argument("--state-file", default=state.STATE_FILE)
	args = parser.parse_args()
	httpd = make_server(args.platform, args.port, args.state_file)
	signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
	try:
		httpd.serve_forever()
	except KeyboardInterrupt:
		pass
	finally:
		httpd.server_close()


if __name__ == "__main__":
	main()
