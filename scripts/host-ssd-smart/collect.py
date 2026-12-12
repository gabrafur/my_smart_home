#!/usr/bin/python3 -I
"""Read-only NVMe health of the system SSD for Home Assistant (12/12/2026).

The system runs from an NVMe SSD in a USB enclosure with a Realtek RTL9210 bridge (USB 0bda:9210).
That bridge passes NVMe admin commands through `smartctl -d sntrealtek`, which needs CAP_SYS_RAWIO.
The passive collector in scripts/host-throttling/ has no capability, so this separate oneshot unit
does the one read every 5 minutes and nothing else:

    smartctl -j -d sntrealtek -i -H -c -A -l error /dev/sda   (30 s timeout, low CPU and I/O priority)

Identify Controller, the SMART/Health log and the error log are read-only admin commands. Never a
self-test, firmware command, write or reset. Serial number, WWN, EUI-64 and NGUID are dropped before
anything is written.

Output: /mnt/data/docker/homeassistant/.throttling-status/ssd_smart.json (container:
/config/.throttling-status/ssd_smart.json), written atomically. It holds the last attempt
(`attempt`: time, status, reason) and the last valid sample (`sample`) with the time smartctl
actually answered (`measured_at`). A failed read never renews `sample.measured_at`; Home Assistant
(homeassistant/tools/raspberry_pi_health.py) marks the values unavailable when the attempt failed or
the sample is older than `valid_for_seconds`. The media error counter of the previous valid sample
stays in the file, so an increase is reported once and the time of the last increase is kept.
"""
import json
import os
import re
import subprocess
import sys
import time

TARGET_DIR = "/mnt/data/docker/homeassistant/.throttling-status"
TARGET = os.path.join(TARGET_DIR, "ssd_smart.json")
SYS = "/sys"
DEVICE = "sda"  # the unit only grants /dev/sda; any other system disk is reported, never read
BRIDGES = {("0bda", "9210"): ("rtl9210", "sntrealtek")}
SMARTCTL = "/usr/sbin/smartctl"
TIMEOUT_SECONDS = 30
VALID_FOR_SECONDS = 600  # two 5-minute cycles
MAX_OUTPUT_BYTES = 262144
MAX_PREVIOUS_BYTES = 16384
SOURCE = "smartctl_nvme_sntrealtek"
# NVMe SMART/Health log fields kept (smartctl JSON names). Everything else, identifiers included, is dropped.
HEALTH_FIELDS = ("critical_warning", "temperature", "available_spare", "available_spare_threshold",
                 "percentage_used", "data_units_read", "data_units_written", "power_cycles", "power_on_hours",
                 "unsafe_shutdowns", "media_errors", "num_err_log_entries", "warning_temp_time",
                 "critical_comp_time")
FIELD_MAX = 2 ** 63
TEXT = re.compile(r"[A-Za-z0-9 ._+-]{1,40}")


def system_disk():
    """(disk name, USB vendor, USB product) of the disk behind /, from mountinfo and sysfs."""
    with open("/proc/self/mountinfo", encoding="utf-8") as handle:
        for line in handle:
            fields = line.split(" ")
            if len(fields) >= 10 and fields[4] == "/" and re.fullmatch(r"\d+:\d+", fields[2]):
                real = os.path.realpath(os.path.join(SYS, "dev/block", fields[2]))
                break
        else:
            return None, None, None
    disk = os.path.dirname(real) if os.path.exists(os.path.join(real, "partition")) else real
    vendor = product = None
    path = disk
    while path.startswith(SYS + "/") and path != SYS:
        try:
            with open(os.path.join(path, "idVendor"), encoding="ascii") as handle:
                vendor = handle.read(8).strip().lower()
            with open(os.path.join(path, "idProduct"), encoding="ascii") as handle:
                product = handle.read(8).strip().lower()
            break
        except OSError:
            path = os.path.dirname(path)
    return os.path.basename(disk), vendor, product


def run_smartctl(dtype):
    """(parsed JSON or None, reason or None)."""
    command = ["/usr/bin/nice", "-n", "15", "/usr/bin/ionice", "-c3", SMARTCTL, "-j", "-d", dtype,
               "-i", "-H", "-c", "-A", "-l", "error", "/dev/" + DEVICE]
    try:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={"PATH": "/usr/bin:/bin:/usr/sbin", "LANG": "C"}, timeout=TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        return None, "smartctl_timeout"
    except OSError:
        return None, "smartctl_unavailable"
    if len(result.stdout) > MAX_OUTPUT_BYTES:
        return None, "smartctl_output_too_large"
    try:
        data = json.loads(result.stdout)
    except ValueError:
        return None, "smartctl_output_invalid"
    if not isinstance(data, dict):
        return None, "smartctl_output_invalid"
    # smartctl exit status bits 0-2 mean the command line, the open or the device command failed.
    status = (data.get("smartctl") or {}).get("exit_status") if isinstance(data.get("smartctl"), dict) else None
    if type(status) is not int:
        status = result.returncode
    if status & 0b111:
        return None, "smartctl_open_failed" if status & 0b10 else "smartctl_command_failed"
    return data, None


def sample_from(data, measured_at):
    """Sanitized sample, or (None, reason) when the bridge did not pass the health log."""
    log = data.get("nvme_smart_health_information_log")
    if not isinstance(log, dict) or (data.get("device") or {}).get("protocol") != "NVMe":
        return None, "nvme_health_log_not_passed"
    health = {}
    for key in HEALTH_FIELDS:
        value = log.get(key)
        health[key] = value if type(value) is int and 0 <= value < FIELD_MAX else None
    # Composite temperature; smartctl already gives it in Celsius. Other sensors (temperature_sensors) are not used.
    temperature = log.get("temperature")
    health["temperature"] = temperature if type(temperature) is int and -40 <= temperature <= 150 else None
    thresholds = data.get("nvme_composite_temperature_threshold")
    warning = critical = None
    if isinstance(thresholds, dict):
        warning = thresholds.get("warning") if type(thresholds.get("warning")) is int and 0 < thresholds["warning"] < 200 else None
        critical = thresholds.get("critical") if type(thresholds.get("critical")) is int and 0 < thresholds["critical"] < 200 else None
    passed = (data.get("smart_status") or {}).get("passed")
    model, firmware = data.get("model_name"), data.get("firmware_version")
    return {
        "measured_at": measured_at,
        "smart_passed": passed if type(passed) is bool else None,
        "model": model if isinstance(model, str) and TEXT.fullmatch(model) else None,
        "firmware": firmware if isinstance(firmware, str) and TEXT.fullmatch(firmware) else None,
        "temperature_c": health["temperature"],
        "temperature_warning_c": warning,
        "temperature_critical_c": critical,
        **{key: health[key] for key in HEALTH_FIELDS if key != "temperature"},
    }, None


def previous_file():
    try:
        with open(TARGET, "rb") as handle:
            raw = handle.read(MAX_PREVIOUS_BYTES + 1)
        data = json.loads(raw) if len(raw) <= MAX_PREVIOUS_BYTES else None
    except (OSError, ValueError, UnicodeError):
        return {}
    return data if isinstance(data, dict) else {}


def media_trend(sample, previous):
    """(increased since the previous valid sample, last increase time, baseline reason)."""
    old = previous.get("sample") if isinstance(previous.get("sample"), dict) else {}
    last_increase = previous.get("media_errors_last_increase_at")
    last_increase = last_increase if type(last_increase) in (int, float) and last_increase > 0 else None
    now, before = sample.get("media_errors"), old.get("media_errors")
    if now is None:
        return None, last_increase, "media_errors_not_reported"
    if not old:
        return None, None, "first_sample"
    if old.get("model") is None or old.get("model") != sample.get("model"):
        return None, None, "disk_changed"
    if type(before) is not int:
        return None, last_increase, "previous_missing"
    if now < before:
        return None, last_increase, "counter_reset"
    if now > before:
        return True, sample["measured_at"], "continuous"
    return False, last_increase, "continuous"


def collect(now=None):
    """The document to write."""
    started = round(time.time() if now is None else now, 3)
    previous = previous_file()
    document = {"schema": 1, "source": SOURCE, "valid_for_seconds": VALID_FOR_SECONDS,
                "attempt": {"at": started, "status": "failed", "reason": None}}
    # Carry the last valid sample and trend forward unchanged: a failed read never renews them.
    for key in ("sample", "media_errors_increased", "media_errors_last_increase_at", "media_errors_baseline"):
        if key in previous:
            document[key] = previous[key]
    try:
        disk, vendor, product = system_disk()
    except OSError:
        disk = vendor = product = None
    if disk is None:
        document["attempt"]["reason"] = "system_disk_unresolved"
        return document
    if disk != DEVICE:
        document["attempt"].update(status="unsupported", reason="system_disk_not_granted_device")
        return document
    bridge = BRIDGES.get((vendor, product))
    if bridge is None:
        document["attempt"].update(status="unsupported", reason="usb_bridge_not_supported")
        return document
    data, reason = run_smartctl(bridge[1])
    measured_at = round(time.time(), 3)
    if data is None:
        document["attempt"]["reason"] = reason
        return document
    sample, reason = sample_from(data, measured_at)
    if sample is None:
        document["attempt"].update(status="unsupported", reason=reason)
        return document
    sample["bridge"] = bridge[0]
    increased, last_increase, baseline = media_trend(sample, previous)
    document.update(sample=sample, media_errors_increased=increased, media_errors_last_increase_at=last_increase,
                    media_errors_baseline=baseline)
    document["attempt"].update(status="ok", reason=None)
    return document


def main() -> int:
    document = collect()
    body = json.dumps(document, sort_keys=True).encode()
    tmp = os.path.join(TARGET_DIR, ".ssd_smart.json.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
    try:
        os.fchmod(fd, 0o644)
        os.write(fd, body)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, TARGET)
    attempt = document["attempt"]
    print(f"ssd_smart={attempt['status']} reason={attempt['reason'] or 'none'} bytes={len(body)}")
    return 0 if attempt["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
