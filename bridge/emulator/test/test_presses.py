import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import presses


class Fixture:
	def __init__(self):
		self.now = 0.0
		self.sent = []
		self.sched = presses.PressScheduler(
			lambda mask: self.sent.append((round(self.now, 3), mask)),
			clock=lambda: self.now, sleep=self.sleep)

	def sleep(self, d):
		self.now += d


class PressSchedulerTest(unittest.TestCase):
	def setUp(self):
		self.f = Fixture()

	def test_click_is_50ms(self):
		self.f.sched.click("up")
		self.assertEqual(self.f.sent, [(0, 2), (0.05, 0)])

	def test_changes_are_100ms_apart(self):
		self.f.sched.click("up")
		self.f.sched.click("up")
		self.assertEqual(self.f.sent[0], (0, 2))
		self.assertEqual(self.f.sent[1], (0.05, 0))
		self.assertGreaterEqual(self.f.sent[2][0], 0.15 - 1e-9)

	def test_release_waits_min_hold(self):
		self.f.sched.push("down")
		self.f.now = 0.02
		self.f.sched.release("down")
		self.assertEqual(self.f.sent, [(0, 8), (0.1, 0)])

	def test_two_buttons_mask(self):
		self.f.sched.push("up")
		self.f.sched.push("down")
		self.assertEqual([m for _, m in self.f.sent], [2, 10])
		self.f.sched.release("up")
		self.assertEqual(self.f.sent[-1][1], 8)

	def test_push_twice_is_one_press(self):
		self.f.sched.push("up")
		self.f.sched.push("up")
		self.assertEqual(len(self.f.sent), 1)

	def test_release_unheld_is_noop(self):
		self.f.sched.release("up")
		self.assertEqual(self.f.sent, [])

	def test_expire_releases_after_10s(self):
		self.f.sched.push("select")
		self.f.now = 9.9
		self.f.sched.expire()
		self.assertEqual(self.f.sent, [(0, 4)])
		self.f.now = 10.1
		self.f.sched.expire()
		self.assertEqual(self.f.sent[-1][1], 0)

	def test_release_all(self):
		self.f.sched.push("up")
		self.f.sched.push("down")
		self.f.sched.release_all()
		self.assertEqual([m for _, m in self.f.sent], [2, 10, 0])
		self.assertGreaterEqual(self.f.sent[2][0], self.f.sent[1][0] + presses.GAP_S - 1e-9)
		self.f.sched.release_all()
		self.assertEqual(len(self.f.sent), 3)
		self.f.sched.push("up")  # state was cleared: up is pushed again, not ignored
		self.assertEqual(self.f.sent[-1][1], 2)

	def test_release_all_with_nothing_held_sends_nothing(self):
		self.f.sched.release_all()
		self.assertEqual(self.f.sent, [])

	def test_failed_send_leaves_state_untouched(self):
		fail = [True]
		sent = []

		def send(mask):
			if fail[0]:
				raise OSError("emulator gone")
			sent.append(mask)

		sched = presses.PressScheduler(send, clock=lambda: self.f.now, sleep=self.f.sleep)
		with self.assertRaises(OSError):
			sched.push("up")
		sched.release("up")
		self.assertEqual(sent, [])
		fail[0] = False
		sched.push("up")
		self.assertEqual(sent, [2])

	def test_unknown_button(self):
		for call in (self.f.sched.click, self.f.sched.push, self.f.sched.release):
			with self.assertRaises(KeyError):
				call("menu")


if __name__ == "__main__":
	unittest.main()
