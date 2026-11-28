"""Find the running emulator from the pebble tool's state file."""
import json
import os

STATE_FILE = "/tmp/pb-emulator.json"


def _alive(pid) -> bool:
	try:
		os.kill(int(pid), 0)
	except PermissionError:
		return True
	except (OSError, ValueError, TypeError):
		return False
	return True


def emulator(platform: str, path: str = STATE_FILE) -> dict | None:
	try:
		with open(path) as f:
			versions = json.load(f)[platform]
		for entry in versions.values():
			try:
				pid = entry["qemu"]["pid"]
				if _alive(pid):
					return {"monitor": int(entry["qemu"]["monitor"]),
						"pypkjs": int(entry["pypkjs"]["port"]), "pid": int(pid)}
			except (KeyError, TypeError, ValueError):
				continue
	except (OSError, ValueError, KeyError, TypeError, AttributeError):
		pass
	return None
