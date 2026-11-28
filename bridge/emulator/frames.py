"""Turn the emulator's PPM screenshots into PNGs for the browser."""
import io

from PIL import Image

# A lit screen uses only the 64-colour palette's channel levels. The emulator dims the
# display (backlight off) by scaling them to the dim levels; in the short fade between
# the two the levels are neither.
LIT_VALUES = frozenset({0, 85, 170, 255})
DIM_VALUES = frozenset({0, 33, 34, 66, 67, 100})
UNDIM_FACTOR = 2.55


def classify(values: set[int]) -> str:
	"""The class of a frame from its set of channel values: "lit", "dim" or "fade"."""
	# {0} alone is a black screen: there is nothing to scale back up.
	if values <= {0}:
		return "lit"
	if values <= DIM_VALUES:
		return "dim"
	if values <= LIT_VALUES:
		return "lit"
	return "fade"


def is_dim(values: set[int]) -> bool:
	return classify(values) == "dim"


def convert(raw: bytes) -> tuple[str, bytes]:
	"""The frame's class and its PNG (un-dimmed when dim), from one decode."""
	image = Image.open(io.BytesIO(raw)).convert("RGB")
	values = {i for hist in (image.histogram()[b * 256:(b + 1) * 256] for b in range(3))
		for i, count in enumerate(hist) if count}
	kind = classify(values)
	if kind == "dim":
		image = image.point([min(255, round(i * UNDIM_FACTOR)) for i in range(256)] * 3)
	out = io.BytesIO()
	image.save(out, "PNG")
	return kind, out.getvalue()


def ppm_to_png(raw: bytes) -> bytes:
	return convert(raw)[1]
