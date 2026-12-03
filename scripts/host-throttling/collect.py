#!/usr/bin/python3 -I
"""Passive throttling source for Home Assistant (03/12/2026).

Runs `vcgencmd get_throttled` (read-only firmware query, fixed arguments) and writes
{"throttled_hex": "0x...", "collected_at": <epoch>, "source": "vcgencmd_get_throttled"} atomically to
/mnt/data/docker/homeassistant/.throttling-status/status.json, which the container reads as
/config/.throttling-status/status.json. The unit grants only the /dev/vcio device; nothing else changes.
A failed query removes nothing and writes nothing: Home Assistant then sees the old file go stale.
"""
import json
import os
import re
import subprocess
import sys
import time

TARGET_DIR = "/mnt/data/docker/homeassistant/.throttling-status"
TARGET = os.path.join(TARGET_DIR, "status.json")
VALUE = re.compile(r"^throttled=(0x[0-9a-fA-F]{1,8})$")


def main() -> int:
    try:
        out = subprocess.run(["/usr/bin/vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        print("throttling=failed reason=vcgencmd_unavailable")
        return 1
    match = VALUE.match(out.stdout.strip())
    if out.returncode != 0 or not match:
        print("throttling=failed reason=vcgencmd_output_invalid")
        return 1
    body = json.dumps({"throttled_hex": match.group(1).lower(), "collected_at": round(time.time(), 3),
                       "source": "vcgencmd_get_throttled"}).encode()
    tmp = os.path.join(TARGET_DIR, ".status.json.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
    try:
        os.fchmod(fd, 0o644)
        os.write(fd, body)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, TARGET)
    print(f"throttling=written value={match.group(1).lower()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
