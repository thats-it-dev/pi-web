import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import state


def doc(pid):
	return {"emery": {"4.33.1": {
		"qemu": {"pid": pid, "port": 1, "serial": 2, "gdb": 3, "monitor": 33987, "vnc": False},
		"pypkjs": {"pid": 456, "port": 37867}, "version": "4.33.1"}}}


class StateTest(unittest.TestCase):
	def setUp(self):
		self.dir = tempfile.TemporaryDirectory()
		self.addCleanup(self.dir.cleanup)
		self.path = os.path.join(self.dir.name, "pb.json")

	def write(self, text):
		with open(self.path, "w") as f:
			f.write(text)

	def test_live(self):
		self.write(json.dumps(doc(os.getpid())))
		self.assertEqual(state.emulator("emery", self.path),
			{"monitor": 33987, "pypkjs": 37867, "pid": os.getpid()})

	def test_dead_pid(self):
		self.write(json.dumps(doc(2**22 + 1)))
		self.assertIsNone(state.emulator("emery", self.path))

	def test_missing_file(self):
		self.assertIsNone(state.emulator("emery", self.path))

	def test_empty_file(self):
		self.write("")
		self.assertIsNone(state.emulator("emery", self.path))

	def test_truncated_json(self):
		self.write('{"emery": {"4.33')
		self.assertIsNone(state.emulator("emery", self.path))

	def test_other_platform(self):
		self.write(json.dumps(doc(os.getpid())))
		self.assertIsNone(state.emulator("gabbro", self.path))


if __name__ == "__main__":
	unittest.main()
