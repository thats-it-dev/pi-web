"""Button press timing for the emulator: the firmware drops or merges presses that come too fast."""
import threading
import time
from typing import Callable

BUTTONS = {"back": 1, "up": 2, "select": 4, "down": 8}
CLICK_S = 0.05
GAP_S = 0.10  # minimum spacing between any two state changes
MIN_HOLD_S = 0.10  # a release comes at least this long after its push
MAX_HOLD_S = 10.0  # a stuck button (browser closed mid-press) is let go after this


class PressScheduler:
	def __init__(self, send: Callable[[int], None], clock=time.monotonic, sleep=time.sleep):
		self._send = send
		self._clock = clock
		self._sleep = sleep
		self._lock = threading.Lock()
		self._mask = 0
		self._last_change = None  # clock time of the last send
		self._pushed_at: dict[str, float] = {}

	def _change(self, mask: int, spaced: bool = True) -> None:
		if spaced and self._last_change is not None:
			wait = self._last_change + GAP_S - self._clock()
			if wait > 0:
				self._sleep(wait)
		# Send first: if it raises (emulator restarting) nothing is recorded as delivered.
		self._send(mask)
		self._mask = mask
		self._last_change = self._clock()

	def _push(self, name: str) -> None:
		bit = BUTTONS[name]
		if self._mask & bit:
			return
		self._change(self._mask | bit)
		self._pushed_at[name] = self._last_change

	def _release(self, name: str, spaced: bool = True) -> None:
		bit = BUTTONS[name]
		if not self._mask & bit:
			return
		wait = self._pushed_at[name] + MIN_HOLD_S - self._clock()
		if spaced and wait > 0:
			self._sleep(wait)
		self._change(self._mask & ~bit, spaced)
		del self._pushed_at[name]

	def click(self, name: str) -> None:
		with self._lock:
			BUTTONS[name]
			self._push(name)
			self._sleep(CLICK_S)
			# A click is the one press shorter than MIN_HOLD_S: the firmware takes 50 ms,
			# and the gap before the next change is counted from this release.
			self._release(name, spaced=False)

	def push(self, name: str) -> None:
		with self._lock:
			self._push(name)

	def release(self, name: str) -> None:
		with self._lock:
			BUTTONS[name]
			self._release(name)

	def expire(self) -> None:
		with self._lock:
			now = self._clock()
			for name, at in list(self._pushed_at.items()):
				if now - at >= MAX_HOLD_S:
					self._release(name)

	def release_all(self) -> None:
		"""Let go of every held button at once (the last viewer left, or the helper is exiting)."""
		with self._lock:
			if not self._mask:
				return
			wait = max((at + MIN_HOLD_S for at in self._pushed_at.values()), default=0) - self._clock()
			if wait > 0:
				self._sleep(wait)
			try:
				self._change(0)
			finally:
				# Cleared even when the send fails: the emulator is gone, and a later push must reach the new one.
				self._mask = 0
				self._pushed_at.clear()
