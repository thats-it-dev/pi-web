#!/usr/bin/env bash
# The pebble tool's interpreter has Pillow; use it so the tests need no extra install.
cd "$(dirname "$0")/.." || exit 1
pebble=$(command -v pebble) || { echo "skipped: pebble tool not installed"; exit 0; }
python=$(head -n1 "$pebble" | sed 's/^#!//')
exec $python -m unittest discover -s emulator/test
