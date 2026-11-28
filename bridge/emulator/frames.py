"""Turn the emulator's PPM screenshots into PNGs for the browser."""
import io

from PIL import Image

# The emulator dims the display (backlight off, mid-fade) by scaling channel values
# to these levels; a lit screen never uses only these.
DIM_VALUES = frozenset({0, 33, 34, 66, 67, 100})
UNDIM_FACTOR = 2.55


def is_dim(values: set[int]) -> bool:
	# {0} alone is a black screen: there is nothing to scale back up.
	return bool(values - {0}) and values <= DIM_VALUES


def ppm_to_png(raw: bytes) -> bytes:
	image = Image.open(io.BytesIO(raw)).convert("RGB")
	values = {i for hist in (image.histogram()[b * 256:(b + 1) * 256] for b in range(3))
		for i, count in enumerate(hist) if count}
	if is_dim(values):
		image = image.point([min(255, round(i * UNDIM_FACTOR)) for i in range(256)] * 3)
	out = io.BytesIO()
	image.save(out, "PNG")
	return out.getvalue()
