#!/usr/bin/python3 -I
"""Passive host source for Home Assistant: throttling bits, PMIC and system disk kernel events.

03/12/2026: `vcgencmd get_throttled`. 10/12/2026 (after the move to the USB SSD) the same run adds,
each part optional and reported separately so one failing read never hides the others:

- "pmic": `vcgencmd pmic_read_adc` (per-rail current in A and voltage in V, plus EXT5V_V, the 5 V
  input voltage) and `vcgencmd measure_temp pmic`. The PMIC measures no input current, so no input
  power is derived here; a rail's power is only meaningful from that rail's own voltage and current.
- "kernel_storage": counts in the kernel ring buffer (/dev/kmsg, read-only, non-blocking) of USB
  resets and disconnects of the system disk's own USB port, SCSI/UAS timeouts and I/O errors of the
  system disk, and under-voltage reports, each with the seconds since its last occurrence. The
  counts are since boot only while the ring buffer still holds the first record ("complete").

Everything is written atomically to /mnt/data/docker/homeassistant/.throttling-status/status.json,
read by the container as /config/.throttling-status/status.json. Fixed commands and arguments only;
the unit grants /dev/vcio and read access to /dev/kmsg. A failed throttling query writes nothing,
so Home Assistant sees the old file go stale.
"""
import errno
import json
import os
import re
import subprocess
import sys
import time

TARGET_DIR = "/mnt/data/docker/homeassistant/.throttling-status"
TARGET = os.path.join(TARGET_DIR, "status.json")
VALUE = re.compile(r"^throttled=(0x[0-9a-fA-F]{1,8})$")
ADC = re.compile(r"^\s*([A-Z0-9_]+)_([AV]) (?:current|volt)\(\d+\)=(-?\d+(?:\.\d+)?)[AV]$")
TEMP = re.compile(r"^temp=(-?\d+(?:\.\d+)?)'C$")
KMSG_LIMIT = 4096  # records; the default ring buffer holds far fewer
SYS = "/sys"


def vcgencmd(*args):
    try:
        out = subprocess.run(["/usr/bin/vcgencmd", *args], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out.stdout if out.returncode == 0 else None


def pmic():
    text = vcgencmd("pmic_read_adc")
    if text is None:
        return {"status": "failed", "reason": "pmic_read_adc_unavailable"}
    rails = {}
    for line in text.splitlines():
        match = ADC.match(line)
        if match:
            name, kind, value = match.group(1), match.group(2), float(match.group(3))
            rails.setdefault(name, {})["current_a" if kind == "A" else "voltage_v"] = round(value, 5)
    if not rails:
        return {"status": "unsupported", "reason": "pmic_read_adc_output_unrecognized"}
    ext5v = rails.pop("EXT5V", {}).get("voltage_v")
    rails.pop("BATT", None)
    result = {"status": "ok", "reason": None, "ext5v_v": ext5v, "rails": rails, "temperature_c": None,
              "temperature_reason": None}
    temp = vcgencmd("measure_temp", "pmic")
    match = TEMP.match(temp.strip()) if temp else None
    if match:
        result["temperature_c"] = float(match.group(1))
    else:
        result["temperature_reason"] = "measure_temp_pmic_unavailable"
    return result


def system_disk():
    """(disk name, USB port name or None) of the disk behind /, from mountinfo and sysfs."""
    with open("/proc/self/mountinfo", encoding="utf-8") as handle:
        for line in handle:
            fields = line.split(" ")
            if len(fields) >= 10 and fields[4] == "/" and re.fullmatch(r"\d+:\d+", fields[2]):
                real = os.path.realpath(os.path.join(SYS, "dev/block", fields[2]))
                break
        else:
            return None, None
    disk = os.path.dirname(real) if os.path.exists(os.path.join(real, "partition")) else real
    port = None
    for part in disk.split("/"):
        if re.fullmatch(r"\d+-[\d.]+", part):
            port = part  # the deepest USB device on the path, e.g. "2-1"
    return os.path.basename(disk), port


def kernel_storage():
    try:
        disk, port = system_disk()
    except OSError:
        return {"status": "failed", "reason": "system_disk_unresolved"}
    if not disk or not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", disk):
        return {"status": "failed", "reason": "system_disk_unresolved"}
    dev = re.escape(disk)
    patterns = {"io_error": re.compile(rf"I/O error, dev {dev}\b|Buffer I/O error on dev(ice)? {dev}\d*|"
                                       rf"critical medium error, dev {dev}\b|EXT4-fs error \(device {dev}\d*\)"),
                "timeout": re.compile(rf"\[{dev}\].*(timing out command|tag#\d+ (uas_eh_abort_handler|timed out))|"
                                      r"uas_eh_(abort|device_reset)_handler"),
                "undervoltage": re.compile(r"[Uu]nder-?voltage detected")}
    if port:
        usb = re.escape(port)
        patterns["usb_reset"] = re.compile(rf"usb {usb}: reset ")
        patterns["usb_disconnect"] = re.compile(rf"usb {usb}: USB disconnect")
    counts = {name: 0 for name in patterns}
    last = {name: None for name in patterns}
    first_seq, records = None, 0
    try:
        fd = os.open("/dev/kmsg", os.O_RDONLY | os.O_NONBLOCK)
    except OSError:
        return {"status": "unsupported", "reason": "kmsg_unreadable", "device": disk, "usb_port": port}
    try:
        while records < KMSG_LIMIT:
            try:
                raw = os.read(fd, 8192)
            except BlockingIOError:
                break
            except OSError as error:
                if error.errno == errno.EPIPE:  # overwritten while reading: skip ahead
                    continue
                raise
            records += 1
            header, _, message = raw.decode("utf-8", "replace").partition(";")
            parts = header.split(",")
            if len(parts) < 3:
                continue
            if first_seq is None:
                first_seq = int(parts[1])
            message = message.split("\n", 1)[0]
            for name, pattern in patterns.items():
                if pattern.search(message):
                    counts[name] += 1
                    last[name] = int(parts[2]) / 1_000_000  # monotonic seconds since boot
    finally:
        os.close(fd)
    with open("/proc/uptime", encoding="utf-8") as handle:
        uptime = float(handle.read().split()[0])
    return {"status": "ok", "reason": None, "device": disk, "usb_port": port,
            "complete": first_seq == 0, "counts": counts,
            "last_seconds_ago": {name: (round(uptime - at) if at is not None else None) for name, at in last.items()}}


def section(producer):
    try:
        return producer()
    except Exception as error:  # a broken optional part must never stop the throttling file
        return {"status": "failed", "reason": type(error).__name__}


def main() -> int:
    text = vcgencmd("get_throttled")
    if text is None:
        print("throttling=failed reason=vcgencmd_unavailable")
        return 1
    match = VALUE.match(text.strip())
    if not match:
        print("throttling=failed reason=vcgencmd_output_invalid")
        return 1
    body = json.dumps({"throttled_hex": match.group(1).lower(), "collected_at": round(time.time(), 3),
                       "source": "vcgencmd_get_throttled", "schema": 2,
                       "pmic": section(pmic), "kernel_storage": section(kernel_storage)}).encode()
    tmp = os.path.join(TARGET_DIR, ".status.json.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
    try:
        os.fchmod(fd, 0o644)
        os.write(fd, body)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, TARGET)
    print(f"throttling=written value={match.group(1).lower()} bytes={len(body)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
