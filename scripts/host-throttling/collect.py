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
- "board_fan": the Raspberry Pi FAN header's kernel tachometer, PWM reading and thermal stage.
  The observed PWM is compared with the local device-tree levels. Three consecutive samples
  spanning at least two minutes on the same boot are needed to confirm sustained zero RPM
  while cooling is requested.
- "projects_mcp": service manager states for the Projects and Services transports and socket.
  The collector does not connect to the transports or check remote sessions.
- "host_packages": how many system packages wait for an update, the DietPi version and whether a
  restart is pending. DietPi counts the packages in its own daily check; nothing here runs apt.

Everything is written atomically to /mnt/data/docker/homeassistant/.throttling-status/status.json,
read by the container as /config/.throttling-status/status.json. Fixed commands and arguments only;
the unit grants /dev/vcio and read access to /dev/kmsg. A failed throttling query writes nothing,
so Home Assistant sees the old file go stale.
"""
import errno
from datetime import datetime, timezone
import json
import os
import re
import struct
import subprocess
import sys
import time
from pathlib import Path

TARGET_DIR = "/mnt/data/docker/homeassistant/.throttling-status"
TARGET = os.path.join(TARGET_DIR, "status.json")
VALUE = re.compile(r"^throttled=(0x[0-9a-fA-F]{1,8})$")
ADC = re.compile(r"^\s*([A-Z0-9_]+)_([AV]) (?:current|volt)\(\d+\)=(-?\d+(?:\.\d+)?)[AV]$")
TEMP = re.compile(r"^temp=(-?\d+(?:\.\d+)?)'C$")
KMSG_LIMIT = 4096  # records; the default ring buffer holds far fewer
SYS = "/sys"
BOOT_ID_PATH = Path("/proc/sys/kernel/random/boot_id")
FAN_MAX_STATUS_BYTES = 16384
FAN_MIN_SAMPLE_GAP_SECONDS = 45
FAN_MAX_SAMPLE_GAP_SECONDS = 90
FAN_SUSTAINED_SECONDS = 120
FAN_SUSTAINED_SAMPLES = 3
BOOT_ID = re.compile(rb"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
PROJECTS_MCP_UNITS = {
    "chatgpt": "raspberry-mcp-tunnel.service",
    "claude": "raspberry-mcp-edge.service",
    "local": "raspberry-mcp-http.service",
    "socket": "raspberry-mcp.socket",
}
PROJECTS_MCP_OPTIONAL = {"claude", "local"}
UNIT_PROPERTIES = ("Id", "LoadState", "ActiveState", "UnitFileState")
UNIT_ACTIVE_STATES = {"active", "inactive", "failed", "activating", "deactivating",
                      "reloading", "maintenance", "refreshing"}
PROJECTS_MCP_OUTPUT_BYTES = 4096
DIETPI_RUN = "/run/dietpi"
DIETPI_VERSION = "/boot/dietpi/.version"
REBOOT_REQUIRED = "/run/reboot-required"
PACKAGE_CHECK_MAX_AGE_SECONDS = 48 * 3600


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


def read_bounded(path, limit):
    try:
        with path.open("rb") as handle:
            raw = handle.read(limit + 1)
    except OSError:
        return b""
    return raw if len(raw) <= limit else b""


def fan_integer(path, maximum):
    raw = read_bounded(path, 16).strip()
    if not re.fullmatch(rb"[0-9]{1,8}", raw):
        return None
    value = int(raw)
    return value if value <= maximum else None


def observe_board_fan():
    root = Path(SYS)
    board = root / "devices/platform/cooling_fan"
    if b"pwm-fan" not in read_bounded(board / "of_node/compatible", 64).split(b"\0"):
        return {"status": "unknown", "reason": "board_fan_source_unavailable", "coverage": "unavailable"}
    hwmons = [path for path in (board / "hwmon").glob("hwmon*")
              if read_bounded(path / "name", 32).strip() == b"pwmfan"]
    if len(hwmons) != 1:
        return {"status": "unknown", "reason": "board_fan_source_unavailable", "coverage": "unavailable"}
    fan = hwmons[0]
    thermals = [path for path in (root / "class/thermal").glob("cooling_device*")
                if read_bounded(path / "type", 32).strip() == b"pwm-fan"]
    thermal = thermals[0] if len(thermals) == 1 else None
    pwm = fan_integer(fan / "pwm1", 255)
    enable = fan_integer(fan / "pwm1_enable", 3)
    rpm = fan_integer(fan / "fan1_input", 100000)
    state = fan_integer(thermal / "cur_state", 255) if thermal else None
    maximum = fan_integer(thermal / "max_state", 255) if thermal else None
    if state is not None and maximum is not None and state > maximum:
        state = None

    layout = read_bounded(board / "of_node/cooling-levels", 1024)
    expected = None
    if maximum is not None and state is not None and len(layout) == (maximum + 1) * 4:
        levels = struct.unpack(f">{maximum + 1}I", layout)
        if all(level <= 255 for level in levels):
            expected = levels[state]
    # Thermal stage and PWM may change between sysfs reads. A changing or
    # inconsistent sample cannot prove that an idle fan was asked to spin.
    demand_known = (thermal is not None and pwm is not None and pwm == expected and enable in (1, 2, 3) and
                    fan_integer(fan / "pwm1", 255) == pwm and
                    fan_integer(thermal / "cur_state", 255) == state)
    result = {"source": "linux_sysfs_pwm_fan", "rpm": rpm, "pwm_raw": pwm, "pwm_enable": enable,
              "cooling_state": state, "max_cooling_state": maximum, "expected_pwm_raw": expected,
              "demand": ("active" if pwm else "idle") if demand_known else "unknown",
              "coverage": "complete" if demand_known and rpm is not None else "partial"}
    if rpm is None:
        return {**result, "status": "unknown", "reason": "tachometer_unavailable"}
    if rpm > 0:
        return {**result, "status": "spinning", "reason": "fan_rotation_measured"}
    if not demand_known:
        return {**result, "status": "unknown", "reason": "demand_unconfirmed"}
    if pwm == 0:
        return {**result, "status": "idle", "reason": "zero_rpm_at_idle"}
    return {**result, "status": "no_rpm_with_demand", "reason": "zero_rpm_with_demand"}


def previous_board_fan():
    try:
        data = json.loads(read_bounded(Path(TARGET), FAN_MAX_STATUS_BYTES))
    except (UnicodeError, ValueError):
        return {}
    part = data.get("board_fan") if isinstance(data, dict) else None
    return part if isinstance(part, dict) else {}


def board_fan():
    result = observe_board_fan()
    observed = time.time()
    uptime = time.clock_gettime(time.CLOCK_BOOTTIME)
    boot = read_bounded(BOOT_ID_PATH, 40).strip()
    boot_id = boot.decode("ascii") if BOOT_ID.fullmatch(boot) else None
    previous = previous_board_fan() if boot_id else {}
    recovery_pending = None
    if boot_id is not None:
        recovery_pending = previous.get("_boot_id") == boot_id and previous.get("recovery_pending") is True
        if result["status"] == "spinning" and result.get("demand") == "active":
            recovery_pending = False
    result.update(collected_at=round(observed, 3), boot_at=round(observed - uptime, 3) if boot_id else None,
                  valid_samples=1 if result["status"] != "unknown" else None, _boot_id=boot_id,
                  recovery_pending=recovery_pending)
    if result["status"] != "no_rpm_with_demand":
        return result

    if boot_id is None:
        result.update(coverage="partial", reason="zero_rpm_with_demand_boot_unconfirmed")
        return result
    run = previous.get("_continuity", {})
    started, last, count = (run.get(key) for key in ("started", "last", "count")) if isinstance(run, dict) else (None,) * 3
    if (not isinstance(run, dict) or run.get("boot_id") != boot_id or
            type(started) not in (int, float) or type(last) not in (int, float) or
            type(count) is not int or not 0 < count <= 1_000_000 or not 0 <= started <= last or
            not FAN_MIN_SAMPLE_GAP_SECONDS <= uptime - last <= FAN_MAX_SAMPLE_GAP_SECONDS):
        started, count = uptime, 0
    # This run counts only observations with measured zero RPM and a verified
    # positive request. A missed sample, read failure or new boot starts again.
    count = min(count + 1, 1_000_000)
    duration = int(uptime - started)
    result.update(valid_samples=count, demand_without_rpm_seconds=duration,
                  _continuity={"boot_id": boot_id, "started": started, "last": uptime, "count": count})
    if count >= FAN_SUSTAINED_SAMPLES and duration >= FAN_SUSTAINED_SECONDS:
        result.update(status="sustained_no_rpm_with_demand", reason="zero_rpm_with_sustained_demand",
                      recovery_pending=True)
    return result


def projects_mcp_unit_states(output):
    statuses = dict.fromkeys(PROJECTS_MCP_UNITS, "unknown")
    role_by_unit = {unit: role for role, unit in PROJECTS_MCP_UNITS.items()}
    seen = set()
    if len(output) > PROJECTS_MCP_OUTPUT_BYTES:
        return statuses
    for block in output.split(b"\n\n"):
        pairs = [line.partition(b"=") for line in block.splitlines()]
        if len(pairs) != len(UNIT_PROPERTIES) or not all(separator for _, separator, _ in pairs):
            continue
        fields = {key: value for key, _, value in pairs}
        if fields.keys() != {item.encode("ascii") for item in UNIT_PROPERTIES}:
            continue
        role = role_by_unit.get(fields[b"Id"].decode("ascii", "replace"))
        if not role:
            continue
        if role in seen:
            statuses[role] = "unknown"
            continue
        seen.add(role)
        active = fields[b"ActiveState"].decode("ascii", "replace")
        if fields[b"LoadState"] not in (b"loaded", b"masked") or active not in UNIT_ACTIVE_STATES:
            continue
        disabled = fields[b"UnitFileState"] in (b"disabled", b"masked", b"masked-runtime")
        statuses[role] = "disabled" if role in PROJECTS_MCP_OPTIONAL and disabled and active == "inactive" else active
    return statuses


def projects_mcp():
    command = ["/usr/bin/systemctl", "--system", "--no-ask-password", "--no-pager", "show",
               *(f"--property={name}" for name in UNIT_PROPERTIES), *PROJECTS_MCP_UNITS.values()]
    try:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={"PATH": "/usr/bin:/bin", "LANG": "C"}, timeout=2)
        output = result.stdout
    except (OSError, subprocess.TimeoutExpired):
        output = b""
    # systemctl can exit nonzero when one unit is missing and still report the other units.
    units = projects_mcp_unit_states(output)
    if any(state in {"inactive", "failed", "maintenance"} for state in units.values()):
        status, reason = "attention", "one_or_more_units_not_active"
    elif all(state in {"active", "disabled"} for state in units.values()):
        status, reason = "units_active", "required_and_enabled_units_active"
    else:
        status, reason = "partial", "unit_state_unconfirmed"
    return {"status": status, "reason": reason, **units, "coverage": "systemd_units_only",
            "collected_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds")}


def host_packages():
    """Only what DietPi's own daily check left behind: the marker exists while something waits."""
    run, now, offered_at = Path(DIETPI_RUN), time.time(), None
    result = {"status": "ok", "reason": None, "pending": None, "checked_at": None, "dietpi": None,
              "dietpi_available": None, "reboot_required": Path(REBOOT_REQUIRED).exists(), "collected_at": iso(now)}
    version = dict(re.findall(r"^G_DIETPI_VERSION_(CORE|SUB|RC)=(\d{1,3})$",
                              read_bounded(Path(DIETPI_VERSION), 1024).decode("ascii", "replace"), re.M))
    if len(version) == 3:
        result["dietpi"] = f"{version['CORE']}.{version['SUB']}.{version['RC']}"
    offered = read_bounded(run / ".update_available", 32).decode("ascii", "replace").strip()
    if re.fullmatch(r"\d{1,3}(\.\d{1,3}){1,2}", offered):
        result["dietpi_available"] = offered
        try:
            offered_at = os.stat(run / ".update_available", follow_symlinks=False).st_mtime
        except OSError:
            pass
    marker = run / ".apt_updates"
    try:
        # DietPi writes the marker at each count, so its own age is the age of the number.
        checked = os.stat(marker, follow_symlinks=False).st_mtime
    except FileNotFoundError:
        # DietPi skips the count while a new version of itself waits. Otherwise it deletes the marker when nothing
        # waits, but leaves no proof that it counted: this says "nothing marked", never zero.
        waiting = result["dietpi_available"] is not None
        return {**result, "status": "partial", "reason": "package_count_deferred" if waiting else "package_marker_absent"}
    count = read_bounded(marker, 16).strip()
    if not count.isdigit() or int(count) > 10_000:
        return {**result, "status": "partial", "reason": "package_count_unread"}
    if not 0 <= now - checked <= PACKAGE_CHECK_MAX_AGE_SECONDS:
        # A version offered after the last count explains why DietPi left the old marker behind.
        deferred = offered_at is not None and checked < offered_at <= now
        return {**result, "status": "partial", "reason": "package_count_deferred" if deferred else "package_check_stale"}
    result["pending"] = int(count)
    return {**result, "checked_at": iso(checked)}


def iso(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec="seconds")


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
                       "pmic": section(pmic), "kernel_storage": section(kernel_storage),
                       "board_fan": section(board_fan), "projects_mcp": section(projects_mcp),
                       "host_packages": section(host_packages)}).encode()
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
