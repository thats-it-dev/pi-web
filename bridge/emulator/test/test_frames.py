import io
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from PIL import Image

import frames


def decode(png):
	data = Image.open(io.BytesIO(png)).convert("RGB").tobytes()
	return [tuple(data[i:i + 3]) for i in range(0, len(data), 3)]


class FramesTest(unittest.TestCase):
	def test_is_dim(self):
		self.assertTrue(frames.is_dim({0, 100, 33}))
		self.assertTrue(frames.is_dim({67, 34}))
		self.assertFalse(frames.is_dim({0}))
		self.assertFalse(frames.is_dim({0, 85}))
		self.assertFalse(frames.is_dim({0, 100, 150}))

	def test_ppm_to_png_undims(self):
		raw = b"P6\n2 1\n255\n" + bytes([100, 0, 0, 67, 67, 33])
		self.assertEqual(decode(frames.ppm_to_png(raw)), [(255, 0, 0), (171, 171, 84)])

	def test_ppm_to_png_keeps_lit(self):
		raw = b"P6\n2 1\n255\n" + bytes([255, 0, 0, 170, 170, 85])
		self.assertEqual(decode(frames.ppm_to_png(raw)), [(255, 0, 0), (170, 170, 85)])


if __name__ == "__main__":
	unittest.main()
