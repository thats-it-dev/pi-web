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

	def test_classify(self):
		self.assertEqual(frames.classify(set()), "lit")
		self.assertEqual(frames.classify({0}), "lit")
		self.assertEqual(frames.classify({0, 255}), "lit")
		self.assertEqual(frames.classify({0, 85, 170}), "lit")
		self.assertEqual(frames.classify({0, 100, 33}), "dim")
		self.assertEqual(frames.classify({0, 100, 150}), "fade")
		self.assertEqual(frames.classify({0, 64}), "fade")

	def test_is_dim_agrees_with_classify(self):
		for values in (set(), {0}, {0, 255}, {0, 85, 170}, {0, 100, 33}, {67, 34}, {0, 100, 150}, {0, 64}):
			self.assertEqual(frames.is_dim(values), frames.classify(values) == "dim", values)

	def test_convert_returns_the_class_with_the_png(self):
		fade = b"P6\n1 1\n255\n" + bytes([150, 0, 0])
		dim = b"P6\n1 1\n255\n" + bytes([100, 0, 0])
		self.assertEqual(frames.convert(fade), ("fade", frames.ppm_to_png(fade)))
		kind, png = frames.convert(dim)
		self.assertEqual((kind, decode(png)), ("dim", [(255, 0, 0)]))

	def test_ppm_to_png_undims(self):
		raw = b"P6\n2 1\n255\n" + bytes([100, 0, 0, 67, 67, 33])
		self.assertEqual(decode(frames.ppm_to_png(raw)), [(255, 0, 0), (171, 171, 84)])

	def test_ppm_to_png_keeps_lit(self):
		raw = b"P6\n2 1\n255\n" + bytes([255, 0, 0, 170, 170, 85])
		self.assertEqual(decode(frames.ppm_to_png(raw)), [(255, 0, 0), (170, 170, 85)])


if __name__ == "__main__":
	unittest.main()
