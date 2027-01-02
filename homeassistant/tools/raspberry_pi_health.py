#!/usr/bin/env python3
"""Collect Raspberry Pi host health metrics for Home Assistant."""

from __future__ import annotations

import fcntl
import json
import math
import os
import re
import socket
import struct
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path


STATE_PATH = Path("/config/.storage/raspberry_pi_health_state.json")
PROC_ROOT = Path(os.environ.get("PI_HEALTH_PROC_ROOT", "/host/proc"))
SYS_ROOT = Path(os.environ.get("PI_HEALTH_SYS_ROOT", "/host/sys"))
OS_RELEASE_PATHS = (
    Path(os.environ.get("PI_HEALTH_OS_RELEASE", "/host/etc/os-release")),
    Path("/etc/os-release"),
)
CONFIG_PATH = Path(os.environ.get("PI_HEALTH_CONFIG_PATH", "/config"))
RECORDER_DB_PATH = CONFIG_PATH / "home-assistant_v2.db"
STORAGE_MAINTENANCE_STATUS_PATH = Path(
    os.environ.get("PI_STORAGE_MAINTENANCE_STATUS_PATH", str(CONFIG_PATH / "storage-maintenance-status.json"))
)
# The container has vcgencmd but not the firmware device /dev/vcio. The host timer
# raspberry-throttling-collect (scripts/host-throttling/) runs `vcgencmd get_throttled` without
# privileges beyond that device and writes the value here (03/12/2026).
THROTTLING_STATUS_PATH = Path(
    os.environ.get("PI_THROTTLING_STATUS_PATH", str(CONFIG_PATH / ".throttling-status" / "status.json"))
)
THROTTLING_STATUS_MAX_AGE_SECONDS = 300
THROTTLED_HEX = re.compile(r"0x[0-9a-fA-F]{1,8}")
# Since 10/12/2026 the same host file (schema 2) also carries "pmic" and "kernel_storage" sections.
HOST_STATUS_MAX_BYTES = 16384
# The FAN uses the existing minute timer, with room for scheduling jitter.
BOARD_FAN_MAX_AGE_SECONDS = 150
# Disk counters further apart than this (or across a boot or a disk change) give no rate.
SYSTEM_DISK_IO_MAX_GAP_SECONDS = 300

# Pilot pressure rule. The kernel reports avg60 to hundredths of a percent.
MEMORY_PRESSURE_SECONDS = 600
MEMORY_PRESSURE_INTERVALS = 10
MEMORY_PRESSURE_CORROBORATIONS = 8
MEMORY_PRESSURE_MIN_INTERVAL = 40
MEMORY_PRESSURE_MAX_INTERVAL = 90
MEMORY_PRESSURE_MAX_CLOCK_DRIFT = 5
MEMORY_PRESSURE_HISTORY_LIMIT = MEMORY_PRESSURE_SECONDS // MEMORY_PRESSURE_MIN_INTERVAL + 1
MEMORY_LOW_MIB = 1536
MEMORY_LOW_PERCENT = 20
MEMORY_PSI_PRECISION = 0.01
MEMORY_PRESSURE_COUNTERS = ("some_us", "full_us", "pswpin", "pswpout", "oom_kill")
MEMORY_PRESSURE_SEVERITIES = ("warning", "critical")
# 10/12/2026: the system moved from the SD card to a USB SSD (rollback boots the SD card again).
# /config lives on the root filesystem, so the disk behind its mount is the system disk.
MOUNTINFO_PATH = Path(os.environ.get("PI_HEALTH_MOUNTINFO", "/proc/self/mountinfo"))
# Firmware power negotiation: 5000 mA with the official 27 W supply; less limits the USB ports to 600 mA.
POWER_FULL_MA = 5000


def first_existing(path: Path) -> Path:
    if path.exists():
        return path
    if str(path).startswith("/host/"):
        fallback = Path(str(path).replace("/host", "", 1))
        if fallback.exists():
            return fallback
    return path


def read_text(path: Path, default: str | None = None) -> str | None:
    try:
        return first_existing(path).read_text(encoding="utf-8", errors="ignore").strip("\x00\n ")
    except OSError:
        return default


def read_int(path: Path) -> int | None:
    value = read_text(path)
    if value is None or value == "":
        return None
    try:
        return int(value)
    except ValueError:
        return None


def parse_os_release() -> str | None:
    for path in OS_RELEASE_PATHS:
        text = read_text(path)
        if not text:
            continue
        data: dict[str, str] = {}
        for line in text.splitlines():
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            data[key] = value.strip().strip('"')
        return data.get("PRETTY_NAME") or data.get("NAME")
    return None


def raspberry_pi_model() -> str | None:
    model = read_text(PROC_ROOT / "device-tree/model") or read_text(Path("/proc/device-tree/model"))
    if model:
        return model
    cpuinfo = read_text(PROC_ROOT / "cpuinfo") or read_text(Path("/proc/cpuinfo"), "")
    for line in cpuinfo.splitlines():
        if line.startswith("Model"):
            return line.split(":", 1)[1].strip()
    return None


def load_state() -> dict:
    try:
        state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state: dict) -> None:
    temporary = None
    try:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=STATE_PATH.parent, delete=False,
            prefix=f".{STATE_PATH.name}.",
        ) as stream:
            temporary = Path(stream.name)
            json.dump(state, stream)
        temporary.replace(STATE_PATH)
    except OSError:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass


def parse_cpu_stat() -> tuple[int, int] | None:
    text = read_text(PROC_ROOT / "stat")
    if not text:
        return None
    first = text.splitlines()[0].split()
    if not first or first[0] != "cpu":
        return None
    values = [int(part) for part in first[1:]]
    idle = values[3] + (values[4] if len(values) > 4 else 0)
    total = sum(values)
    return total, idle


def cpu_percent(previous: dict, now: float) -> float | None:
    current = parse_cpu_stat()
    if current is None:
        return None
    total, idle = current
    previous_total = previous.get("cpu_total")
    previous_idle = previous.get("cpu_idle")
    if previous_total is None or previous_idle is None:
        time.sleep(0.25)
        second = parse_cpu_stat()
        if second is None:
            return None
        total2, idle2 = second
        delta_total = total2 - total
        delta_idle = idle2 - idle
        previous["cpu_total"] = total2
        previous["cpu_idle"] = idle2
        previous["sample_time"] = now
    else:
        delta_total = total - int(previous_total)
        delta_idle = idle - int(previous_idle)
        previous["cpu_total"] = total
        previous["cpu_idle"] = idle
        previous["sample_time"] = now
    if delta_total <= 0:
        return None
    return round(max(0.0, min(100.0, (1.0 - (delta_idle / delta_total)) * 100.0)), 1)


def parse_meminfo() -> dict[str, int]:
    text = read_text(PROC_ROOT / "meminfo", "")
    data: dict[str, int] = {}
    for line in text.splitlines():
        key, value = line.split(":", 1)
        parts = value.strip().split()
        if parts:
            data[key] = int(parts[0])
    return data


def memory_metrics(mem: dict | None = None) -> dict:
    if mem is None:
        mem = parse_meminfo()
    total = mem.get("MemTotal")
    available = mem.get("MemAvailable")
    swap_total = mem.get("SwapTotal", 0)
    swap_free = mem.get("SwapFree", 0)
    result: dict[str, float | int | None] = {
        "memory_total_mb": round(total / 1024, 1) if total else None,
        "memory_available_mb": round(available / 1024, 1) if available is not None else None,
        "memory_used_mb": round((total - available) / 1024, 1) if total and available is not None else None,
        "memory_used_percent": round(((total - available) / total) * 100, 1) if total and available is not None else None,
        "swap_total_mb": round(swap_total / 1024, 1) if swap_total else 0,
        "swap_used_mb": round((swap_total - swap_free) / 1024, 1) if swap_total else 0,
        "swap_used_percent": round(((swap_total - swap_free) / swap_total) * 100, 1) if swap_total else 0,
    }
    return result


def memory_pressure_sample(now: float, memory: dict) -> tuple[dict | None, str | None]:
    boot = read_text(PROC_ROOT / "sys/kernel/random/boot_id")
    if not boot or not re.fullmatch(r"[0-9a-f-]{36}", boot):
        return None, "boot_identity_unavailable"
    available = memory.get("MemAvailable")
    total = memory.get("MemTotal")
    if type(available) is not int or type(total) is not int or not 0 <= available <= total or total <= 0:
        return None, "memory_available_unavailable"

    psi = {}
    for line in (read_text(PROC_ROOT / "pressure/memory") or "").splitlines():
        if not line.strip():
            continue
        type_, *values = line.split()
        if type_ not in ("some", "full"):
            continue
        try:
            fields = dict(value.split("=", 1) for value in values)
            avg60, micros = float(fields["avg60"]), int(fields["total"])
        except (KeyError, ValueError):
            return None, "psi_invalid"
        if type_ in psi or not 0 <= avg60 <= 100 or micros < 0:
            return None, "psi_invalid"
        psi[type_] = (avg60, micros)
    if set(psi) != {"some", "full"}:
        return None, "psi_unavailable"
    if psi["full"][0] > psi["some"][0]:
        return None, "psi_invalid"

    paging = {}
    for line in (read_text(PROC_ROOT / "vmstat") or "").splitlines():
        key, _, raw = line.partition(" ")
        if key in ("pswpin", "pswpout", "oom_kill"):
            try:
                count = int(raw)
            except ValueError:
                return None, "vmstat_counters_invalid"
            if key in paging or count < 0:
                return None, "vmstat_counters_invalid"
            paging[key] = count
    if len(paging) != 3:
        return None, "vmstat_counters_unavailable"
    return {
        "boot": boot,
        "wall": now,
        "monotonic": time.monotonic(),
        "low": available < MEMORY_LOW_MIB * 1024 and available * 100 < total * MEMORY_LOW_PERCENT,
        "some_hit": psi["some"][0] >= MEMORY_PSI_PRECISION,
        "full_hit": psi["full"][0] >= MEMORY_PSI_PRECISION,
        "counters": {"some_us": psi["some"][1], "full_us": psi["full"][1], **paging},
    }, None


def _memory_interval_valid(interval: object) -> bool:
    if not isinstance(interval, dict):
        return False
    elapsed = interval.get("elapsed")
    if type(elapsed) not in (int, float) or not MEMORY_PRESSURE_MIN_INTERVAL <= elapsed <= MEMORY_PRESSURE_MAX_INTERVAL:
        return False
    return (
        all(type(interval.get(key)) is int and interval[key] >= 0 for key in MEMORY_PRESSURE_COUNTERS)
        and all(type(interval.get(key)) is bool for key in ("low", "some_hit", "full_hit"))
    )


def _memory_history(previous: dict, interval: dict) -> list[dict]:
    history = previous.get("history")
    if not isinstance(history, list) or not all(_memory_interval_valid(row) for row in history):
        history = []
    history = [*history[-(MEMORY_PRESSURE_HISTORY_LIMIT - 1):], interval]
    seconds = 0.0
    for count, row in enumerate(reversed(history), start=1):
        seconds += row["elapsed"]
        if count >= MEMORY_PRESSURE_INTERVALS and seconds >= MEMORY_PRESSURE_SECONDS:
            return history[-count:]
    return history


def _memory_pressure_classification(intervals: list[dict], active: str | None, clear: dict) -> tuple[str, str]:
    recent = intervals[-MEMORY_PRESSURE_INTERVALS:]
    low_throughout = all(row["low"] for row in intervals)
    some = low_throughout and sum(row["some_hit"] for row in recent) >= MEMORY_PRESSURE_CORROBORATIONS
    full = low_throughout and sum(row["full_hit"] for row in recent) >= MEMORY_PRESSURE_CORROBORATIONS
    if full:
        return "critical", "low_memory_with_sustained_full_stalls"
    if active == "critical" and clear["full_hit"] < MEMORY_PRESSURE_SECONDS:
        return "critical", "awaiting_clear_confirmation"
    if some:
        return "warning", "low_memory_with_sustained_some_stalls"
    if active and clear["some_hit"] < MEMORY_PRESSURE_SECONDS:
        return "warning", "awaiting_clear_confirmation"
    return "normal", "pressure_not_corroborated"


def memory_pressure_metrics(previous: dict, now: float, memory: dict) -> dict:
    """Measure PSI time and paging over a consecutive, same-boot sample window."""
    old = previous.get("memory_pressure")
    if not isinstance(old, dict):
        old = {}
    active = old.get("severity")
    if active not in MEMORY_PRESSURE_SEVERITIES:
        active = None
    result = {
        "status": "partial",
        "reason": None,
        "collected_at": datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="seconds"),
        "sample_count": 0,
        "window_seconds": 0,
        "psi_some_percent": None,
        "psi_full_percent": None,
        "swap_in_kib_s": None,
        "swap_out_kib_s": None,
        "oom_kills_window": None,
        "severity": active,
        "transition": None,
        "low_memory_mib": MEMORY_LOW_MIB,
        "low_memory_percent": MEMORY_LOW_PERCENT,
        "minimum_window_seconds": MEMORY_PRESSURE_SECONDS,
        "required_stall_intervals": MEMORY_PRESSURE_CORROBORATIONS,
        "recent_intervals": MEMORY_PRESSURE_INTERVALS,
        "psi_avg60_min_percent": MEMORY_PSI_PRECISION,
        "stall_basis": "linux_psi_avg60_reporting_precision",
    }
    sample, reason = memory_pressure_sample(now, memory)
    state = {"severity": active}
    previous["memory_pressure"] = state
    if reason or sample is None:
        result["reason"] = reason
        return result

    state["sample"] = sample
    last = old.get("sample")
    if not isinstance(last, dict):
        result.update(status="measuring", reason="first_sample")
        return result
    if last.get("boot") != sample["boot"]:
        result.update(status="measuring", reason="boot_changed")
        return result
    if any(type(last.get(key)) not in (int, float) or not math.isfinite(last[key]) for key in ("wall", "monotonic")):
        result["reason"] = "prior_clock_unavailable"
        return result
    elapsed = sample["monotonic"] - last["monotonic"]
    wall_elapsed = sample["wall"] - last["wall"]
    if elapsed < 0 or wall_elapsed < 0 or abs(wall_elapsed - elapsed) > MEMORY_PRESSURE_MAX_CLOCK_DRIFT:
        result["reason"] = "clock_changed"
        return result
    if elapsed < MEMORY_PRESSURE_MIN_INTERVAL:
        # An extra poll cannot erase an otherwise comparable minute.
        previous["memory_pressure"] = old
        result.update(status="measuring", reason="sample_too_soon")
        return result
    if elapsed > MEMORY_PRESSURE_MAX_INTERVAL:
        result["reason"] = "sample_gap"
        return result
    prior_counters = last.get("counters")
    if not isinstance(prior_counters, dict) or any(
        type(prior_counters.get(key)) is not int or prior_counters[key] < 0
        for key in MEMORY_PRESSURE_COUNTERS
    ) or type(last.get("low")) is not bool:
        result["reason"] = "prior_sample_invalid"
        return result
    delta = {key: sample["counters"][key] - prior_counters[key] for key in MEMORY_PRESSURE_COUNTERS}
    if any(value < 0 for value in delta.values()):
        result["reason"] = "counter_reset"
        return result
    if max(delta["some_us"], delta["full_us"]) > elapsed * 1_050_000:
        result["reason"] = "psi_interval_invalid"
        return result

    interval = {
        **delta,
        "elapsed": elapsed,
        "low": sample["low"] and last["low"],
        "some_hit": sample["some_hit"],
        "full_hit": sample["full_hit"],
    }
    window = _memory_history(old, interval)
    seconds = sum(row["elapsed"] for row in window)
    page_kib = os.sysconf("SC_PAGE_SIZE") / 1024
    totals = {key: sum(row[key] for row in window) for key in MEMORY_PRESSURE_COUNTERS}
    state["history"] = window
    result.update(
        status="measuring", reason="window_warming_up",
        sample_count=len(window), window_seconds=round(seconds, 1),
        psi_some_percent=round(min(100.0, totals["some_us"] / seconds / 10_000), 4),
        psi_full_percent=round(min(100.0, totals["full_us"] / seconds / 10_000), 4),
        swap_in_kib_s=round(totals["pswpin"] * page_kib / seconds, 2),
        swap_out_kib_s=round(totals["pswpout"] * page_kib / seconds, 2),
        oom_kills_window=totals["oom_kill"],
    )

    previous_clear = old.get("clear")
    if not isinstance(previous_clear, dict):
        previous_clear = {}
    clear = {}
    for key in ("some_hit", "full_hit"):
        clean = previous_clear.get(key)
        if type(clean) not in (int, float) or not 0 <= clean <= MEMORY_PRESSURE_SECONDS:
            clean = 0
        corroborated = (sample["low"] or last["low"]) and sample[key]
        clear[key] = 0 if corroborated else min(MEMORY_PRESSURE_SECONDS, clean + elapsed)
    state["clear"] = clear
    if len(window) < MEMORY_PRESSURE_INTERVALS or seconds < MEMORY_PRESSURE_SECONDS:
        return result

    severity, reason = _memory_pressure_classification(window, active, clear)
    transition = None
    if severity in MEMORY_PRESSURE_SEVERITIES and active is None:
        transition = "pressure_started"
    elif active == "warning" and severity == "critical":
        transition = "pressure_aggravated"
    elif active and severity == "normal":
        transition = "pressure_recovered"
    state["severity"] = severity
    result.update(status="observed", reason=reason, severity=severity, transition=transition)
    return result


def disk_metrics() -> dict:
    try:
        stats = os.statvfs(CONFIG_PATH)
    except OSError:
        return {
            "disk_path": str(CONFIG_PATH),
            "disk_total_gb": None,
            "disk_used_gb": None,
            "disk_free_gb": None,
            "disk_used_percent": None,
            "disk_inodes_total": None,
            "disk_inodes_free": None,
            "disk_inodes_used_percent": None,
        }
    total = stats.f_frsize * stats.f_blocks
    free = stats.f_frsize * stats.f_bavail
    used = total - free
    inode_total = stats.f_files
    inode_free = stats.f_favail
    inode_used = inode_total - inode_free
    gib = 1024**3
    return {
        "disk_path": str(CONFIG_PATH),
        "disk_total_gb": round(total / gib, 2),
        "disk_used_gb": round(used / gib, 2),
        "disk_free_gb": round(free / gib, 2),
        "disk_used_percent": round((used / total) * 100, 1) if total else None,
        "disk_inodes_total": inode_total or None,
        "disk_inodes_free": inode_free if inode_total else None,
        "disk_inodes_used_percent": round((inode_used / inode_total) * 100, 1) if inode_total else None,
    }


def _disk_media(device: str, disk: Path) -> str:
    if re.fullmatch(r"mmcblk\d+", device):
        return "sd_card"
    if re.fullmatch(r"nvme\d+n\d+", device):
        return "nvme_ssd"
    if re.search(r"/usb\d+/", str(disk)):
        return "usb_ssd" if read_int(disk / "queue" / "rotational") == 0 else "usb_disk"
    return "other"


def system_disk_metrics() -> dict:
    """Name and media of the disk that holds /config (the running root filesystem)."""
    metrics = {"system_disk_status": "unidentified", "system_disk_reason": None, "system_disk_device": None,
               "system_disk_media": None, "system_disk_model": None}
    try:
        mountinfo = MOUNTINFO_PATH.read_text(encoding="utf-8", errors="replace")
    except OSError:
        metrics["system_disk_reason"] = "mountinfo_unreadable"
        return metrics
    major_minor = None
    for line in mountinfo.splitlines():
        fields = line.split(" ")
        if len(fields) >= 10 and fields[4] == str(CONFIG_PATH) and re.fullmatch(r"\d+:\d+", fields[2]):
            major_minor = fields[2]
    if major_minor is None:
        metrics["system_disk_reason"] = "config_mount_not_found"
        return metrics
    link = SYS_ROOT / "dev" / "block" / major_minor
    real = Path(os.path.realpath(link))
    if not real.exists() or real == link:
        metrics["system_disk_reason"] = "block_device_unresolved"
        return metrics
    disk = real.parent if (real / "partition").exists() else real
    device = disk.name
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", device):
        metrics["system_disk_reason"] = "block_device_unresolved"
        return metrics
    model = read_text(disk / "device" / "model") or read_text(disk / "device" / "name")
    model = re.sub(r"[^A-Za-z0-9 ._-]", "", model or "").strip()[:40] or None
    metrics.update(system_disk_status="identified", system_disk_device=device,
                   system_disk_media=_disk_media(device, disk), system_disk_model=model)
    return metrics


def _hex_counter(path: Path) -> int | None:
    text = read_text(path)
    try:
        return int(text, 16) if text else None
    except ValueError:
        return None


def system_disk_io_metrics(previous: dict, now: float, device: str | None) -> dict:
    """Throughput, IOPS, latency and busy time of the system disk from /proc/diskstats.

    The first interval, an interval after a boot or a disk change, a counter that went back and a
    gap above SYSTEM_DISK_IO_MAX_GAP_SECONDS give no rate (status warming_up with the reason).
    Also the negotiated USB link speed and the SCSI error and timeout command counters since the
    device appeared (the error count includes commands the USB bridge does not support).
    """
    rates = ("system_disk_read_bytes_per_s", "system_disk_write_bytes_per_s", "system_disk_read_iops",
             "system_disk_write_iops", "system_disk_read_latency_ms", "system_disk_write_latency_ms",
             "system_disk_busy_percent")
    metrics: dict = {key: None for key in rates}
    metrics.update(system_disk_io_status="unsupported", system_disk_io_reason="device_unidentified",
                   system_disk_sample_seconds=None, system_disk_usb_speed_mbps=None, system_disk_usb_version=None,
                   system_disk_scsi_error_commands=None, system_disk_scsi_timeouts=None)
    if not device:
        previous.pop("system_disk_io", None)
        return metrics
    disk = Path(os.path.realpath(first_existing(SYS_ROOT / "block" / device)))
    for part in reversed(disk.parts):
        if re.fullmatch(r"\d+-[\d.]+", part):
            usb = Path(*disk.parts[:disk.parts.index(part) + 1])
            speed = read_int(usb / "speed")
            metrics.update(system_disk_usb_speed_mbps=speed, system_disk_usb_version=read_text(usb / "version"))
            break
    metrics.update(system_disk_scsi_error_commands=_hex_counter(disk / "device" / "ioerr_cnt"),
                   system_disk_scsi_timeouts=_hex_counter(disk / "device" / "iotmo_cnt"))
    counters = None
    for line in (read_text(PROC_ROOT / "diskstats", "") or "").splitlines():
        fields = line.split()
        if len(fields) >= 14 and fields[2] == device:
            try:
                counters = [int(value) for value in fields[3:14]]
            except ValueError:
                counters = None
            break
    if counters is None:
        metrics.update(system_disk_io_status="failed", system_disk_io_reason="diskstats_device_missing")
        previous.pop("system_disk_io", None)
        return metrics
    boot_id = read_text(PROC_ROOT / "sys" / "kernel" / "random" / "boot_id")
    sample = {"device": device, "boot_id": boot_id, "time": now, "counters": counters}
    last = previous.get("system_disk_io")
    previous["system_disk_io"] = sample
    reason = None
    if not isinstance(last, dict) or not isinstance(last.get("counters"), list) or len(last["counters"]) != 11:
        reason = "first_sample"
    elif last.get("device") != device or last.get("boot_id") != boot_id:
        reason = "boot_or_disk_changed"
    elif any(new < old for new, old in zip(counters, last["counters"])):
        reason = "counter_reset"
    elif not 5 <= now - float(last.get("time", 0)) <= SYSTEM_DISK_IO_MAX_GAP_SECONDS:
        reason = "sample_gap"
    if reason:
        metrics.update(system_disk_io_status="warming_up", system_disk_io_reason=reason)
        return metrics
    elapsed = now - float(last["time"])
    delta = [new - old for new, old in zip(counters, last["counters"])]
    reads, read_sectors, read_ms, writes, write_sectors, write_ms, io_ms = (
        delta[0], delta[2], delta[3], delta[4], delta[6], delta[7], delta[9])
    metrics.update(
        system_disk_io_status="ok", system_disk_io_reason=None, system_disk_sample_seconds=round(elapsed, 1),
        system_disk_read_bytes_per_s=round(read_sectors * 512 / elapsed),
        system_disk_write_bytes_per_s=round(write_sectors * 512 / elapsed),
        system_disk_read_iops=round(reads / elapsed, 1), system_disk_write_iops=round(writes / elapsed, 1),
        system_disk_read_latency_ms=round(read_ms / reads, 2) if reads else None,
        system_disk_write_latency_ms=round(write_ms / writes, 2) if writes else None,
        system_disk_busy_percent=round(min(100.0, io_ms / (elapsed * 10)), 1))
    return metrics


def _device_tree_u32(name: str) -> int | None:
    try:
        raw = (SYS_ROOT / "firmware" / "devicetree" / "base" / "chosen" / "power" / name).read_bytes()
    except OSError:
        return None
    return int.from_bytes(raw[:4], "big") if len(raw) >= 4 else None


def power_supply_metrics() -> dict:
    """Current the firmware negotiated with the supply, and the over-current flags (device tree)."""
    current = _device_tree_u32("max_current")
    if current is None:
        status, reason = "unknown", "device_tree_power_unavailable"
    elif current >= POWER_FULL_MA:
        status, reason = "full", None
    else:
        status, reason = "limited", "supply_below_5a_usb_ports_limited_to_600ma"
    return {
        "power_supply_max_current_ma": current,
        "power_supply_status": status,
        "power_supply_reason": reason,
        "usb_over_current_detected": _device_tree_u32("usb_over_current_detected"),
        "sd_overcurrent_detected": _device_tree_u32("sd_overcurrent"),
    }


UNUSED_GROUPS = ("work_folders", "install_leftovers", "download_cache", "trash")
UNUSED_MAX_AGE_SECONDS = 2 * 86400


def unused_files(value, now: float) -> dict:
    """Sizes of what no system uses, by fixed group. A missing or old report shows nothing."""
    empty = {"status": "unknown"}
    if not isinstance(value, dict) or type(value.get("complete")) is not bool:
        return empty
    try:
        observed = datetime.fromisoformat(value["observed_at"])
        age = now - observed.timestamp()
        groups = {
            name: {key: value["groups"][name][key] for key in ("count", "bytes")} for name in UNUSED_GROUPS
        }
    except (KeyError, TypeError, ValueError, OverflowError):
        return empty
    if observed.tzinfo is None or not 0 <= age <= UNUSED_MAX_AGE_SECONDS or any(
        type(number) is not int or not 0 <= number < 2**63 for group in groups.values() for number in group.values()
    ):
        return empty
    return {
        "status": "complete" if value["complete"] else "partial",
        "observed_at": observed.isoformat(),
        "total_bytes": sum(group["bytes"] for group in groups.values()),
        "groups": groups,
    }


def external_temporary_review(value, now: float) -> dict:
    """Expose the host's review decision and a bounded set of diagnostic facts."""
    missing = {"status": "unknown", "reason": "snapshot_missing"}
    invalid = {"status": "unknown", "reason": "snapshot_invalid"}
    if value is None:
        return missing
    if not isinstance(value, dict):
        return invalid
    status, reason = value.get("status"), value.get("reason")
    reasons = {
        "clear": ("no_threshold_hit", "insufficient_history"),
        "review_suggested": ("persistent_candidates",),
        "partial": ("incomplete_scan",),
    }
    if not isinstance(status, str) or reason not in reasons.get(status, ()):
        return invalid
    try:
        observed = datetime.fromisoformat(value["observed_at"])
        if observed.tzinfo is None:
            return invalid
        age = now - observed.timestamp()
    except (KeyError, TypeError, ValueError, OverflowError):
        return invalid
    if age < 0:
        return invalid
    if age > STORAGE_SNAPSHOT_MAX_AGE_SECONDS:
        return {
            "status": "stale",
            "reason": "snapshot_expired",
            "observed_at": observed.isoformat(),
        }
    counts = {
        name: value.get(name)
        for name in ("allocated_bytes", "candidate_count")
    }
    if any(type(number) is not int or not 0 <= number < 2**63 for number in counts.values()):
        return invalid
    return {
        "status": status,
        "reason": reason,
        "observed_at": observed.isoformat(),
        **counts,
    }


def storage_maintenance_metrics(now: float | None = None) -> dict:
    """Read the host-written, non-sensitive maintenance status if available."""
    keys = (
        "filesystem_total_bytes",
        "filesystem_used_bytes",
        "filesystem_free_bytes",
        "filesystem_used_percent",
        "inodes_total",
        "inodes_used",
        "docker_logical_bytes",
        "docker_images_logical_bytes",
        "docker_build_cache_logical_bytes",
        "docker_build_cache_reclaimable_bytes",
        "docker_unused_tagged_logical_bytes",
        "docker_unused_untagged_logical_bytes",
        "docker_reclaimable_untagged_logical_bytes",
        "docker_protected_untagged_logical_bytes",
        "docker_recent_untagged_logical_bytes",
        "known_logs_bytes",
        "repository_bytes",
        "vscode_server_logical_bytes",
        "cursor_server_logical_bytes",
        "npm_cache_logical_bytes",
        "allowlisted_user_caches_logical_bytes",
        "pm2_logs_logical_bytes",
        "home_assistant_recorder_logical_bytes",
        "home_assistant_recorder_reclaimable_bytes",
        "home_assistant_backups_logical_bytes",
        "home_assistant_backup_archives_logical_bytes",
        "home_assistant_manual_snapshots_logical_bytes",
        "home_assistant_expired_manual_snapshots_logical_bytes",
        "home_assistant_manual_snapshot_retention_days",
        "deleted_open_bytes",
        "deleted_open_count",
        "last_reclaimed_bytes",
        "last_filesystem_net_reclaimed_bytes",
    )
    metrics: dict = {f"storage_maintenance_{key}": None for key in keys}
    metrics.update(
        {
            "storage_maintenance_last_at": None,
            "storage_maintenance_phase2_last_at": None,
            "storage_maintenance_last_result": None,
            "storage_maintenance_deleted_open_scan_complete": None,
            "storage_maintenance_last_reclaimed_by_category": None,
            "external_temporary_review": external_temporary_review(None, 0),
            "unused_files": unused_files(None, 0),
        }
    )
    try:
        payload = json.loads(STORAGE_MAINTENANCE_STATUS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return metrics
    if not isinstance(payload, dict) or payload.get("schema_version") != 1:
        return metrics
    metrics["external_temporary_review"] = external_temporary_review(
        payload.get("external_temporary_review"), time.time() if now is None else now
    )
    metrics["unused_files"] = unused_files(payload.get("unused_files"), time.time() if now is None else now)
    for key in keys:
        value = payload.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0:
            metrics[f"storage_maintenance_{key}"] = value
    last_at = payload.get("last_maintenance_at")
    if isinstance(last_at, str) and last_at:
        metrics["storage_maintenance_last_at"] = last_at
    phase2_last_at = payload.get("phase2_last_maintenance_at")
    if isinstance(phase2_last_at, str) and phase2_last_at:
        metrics["storage_maintenance_phase2_last_at"] = phase2_last_at
    deleted_scan_complete = payload.get("deleted_open_scan_complete")
    if isinstance(deleted_scan_complete, bool):
        metrics["storage_maintenance_deleted_open_scan_complete"] = deleted_scan_complete
    allowed_categories = {
        "report",
        "logs",
        "pm2-logs",
        "journald",
        "apt-cache",
        "temporary-files",
        "docker-images",
        "docker-build-cache",
        "docker-tagged-images",
        "stopped-containers",
        "git",
        "project-artifacts",
        "developer-tools",
        "user-caches",
        "npm-cache",
        "python-cache",
        "vscode-versions",
        "vscode-cache",
        "deleted-open-files",
        "home-assistant-recorder",
        "home-assistant-backups",
    }
    reclaimed = payload.get("last_reclaimed_by_category")
    if isinstance(reclaimed, dict):
        filtered = {
            key: value
            for key, value in reclaimed.items()
            if key in allowed_categories
            and isinstance(value, (int, float))
            and not isinstance(value, bool)
            and value >= 0
        }
        metrics["storage_maintenance_last_reclaimed_by_category"] = filtered
    last_result = payload.get("last_result")
    if last_result in {"success", "partial", "failed"}:
        metrics["storage_maintenance_last_result"] = last_result
    return metrics


# The host storage maintenance writes its snapshot every 6 hours; one more hour of tolerance.
STORAGE_SNAPSHOT_MAX_AGE_SECONDS = 7 * 3600


def storage_snapshot_metrics(metrics: dict, now: float) -> dict:
    """Classify the maintenance snapshot against the filesystem behind /config now.

    10/12/2026: after the move to the USB SSD the snapshot kept the SD card's filesystem size until
    the next maintenance, and the Recorder share was divided by it. The share now uses the current
    filesystem size; the snapshot is "other_disk" while its size differs by more than 1 %, "stale"
    when older than STORAGE_SNAPSHOT_MAX_AGE_SECONDS, "missing" without a file. The Recorder share
    is published only from a fresh snapshot, with the reason otherwise.

    The snapshot's Recorder size was still the SD card's file until the next maintenance. The share
    now reads the live database file when it can ("live_database"); only without it does the
    numerator come from a current snapshot ("snapshot"). storage_maintenance_recorder_percent_source
    names the origin, and is null when no share is published.
    """
    result = {"storage_maintenance_snapshot_status": "missing", "storage_maintenance_snapshot_reason": "snapshot_missing",
              "storage_maintenance_snapshot_at": None, "storage_maintenance_recorder_percent": None,
              "storage_maintenance_recorder_percent_source": None}
    try:
        current = os.statvfs(CONFIG_PATH)
    except OSError:
        return result
    total_now = current.f_frsize * current.f_blocks
    try:
        live = RECORDER_DB_PATH.stat().st_size
    except OSError:
        live = None

    def share(numerator, source):
        if isinstance(numerator, (int, float)) and total_now:
            # Logical file size of the database: the same on any disk, so the share uses today's filesystem.
            result.update(storage_maintenance_recorder_percent=round(numerator / total_now * 100, 2),
                          storage_maintenance_recorder_percent_source=source)

    if live is not None:
        share(live, "live_database")
    try:
        stat = STORAGE_MAINTENANCE_STATUS_PATH.stat()
        payload = json.loads(STORAGE_MAINTENANCE_STATUS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return result
    observed = None
    measurement = payload.get("docker_measurement") if isinstance(payload, dict) else None
    if isinstance(measurement, dict) and isinstance(measurement.get("observed_at"), str):
        try:
            observed = datetime.fromisoformat(measurement["observed_at"].replace("Z", "+00:00")).timestamp()
        except ValueError:
            observed = None
    observed = observed if observed is not None else stat.st_mtime
    result["storage_maintenance_snapshot_at"] = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(observed))
    snapshot_total = metrics.get("storage_maintenance_filesystem_total_bytes")
    recorder = metrics.get("storage_maintenance_home_assistant_recorder_logical_bytes")
    if not 0 <= now - observed <= STORAGE_SNAPSHOT_MAX_AGE_SECONDS:
        result.update(storage_maintenance_snapshot_status="stale", storage_maintenance_snapshot_reason="snapshot_older_than_7h")
        return result
    if isinstance(snapshot_total, (int, float)) and total_now and abs(snapshot_total - total_now) > total_now * 0.01:
        result.update(storage_maintenance_snapshot_status="other_disk",
                      storage_maintenance_snapshot_reason="snapshot_filesystem_size_differs")
    else:
        result.update(storage_maintenance_snapshot_status="current", storage_maintenance_snapshot_reason=None)
        if live is None:
            share(recorder, "snapshot")
    return result


def load_metrics() -> dict:
    text = read_text(PROC_ROOT / "loadavg")
    if not text:
        return {"load_1m": None, "load_5m": None, "load_15m": None}
    parts = text.split()
    return {
        "load_1m": float(parts[0]),
        "load_5m": float(parts[1]),
        "load_15m": float(parts[2]),
    }


def temperature_c() -> float | None:
    thermal_root = first_existing(SYS_ROOT / "class/thermal")
    try:
        zones = sorted(thermal_root.glob("thermal_zone*/temp"))
    except OSError:
        zones = []
    for path in zones:
        value = read_int(path)
        if value is not None and value > 0:
            return round(value / 1000, 1)
    value = read_int(SYS_ROOT / "class/hwmon/hwmon0/temp1_input")
    return round(value / 1000, 1) if value is not None else None


def cpu_frequency_mhz() -> float | None:
    paths = (
        SYS_ROOT / "devices/system/cpu/cpu0/cpufreq/scaling_cur_freq",
        SYS_ROOT / "devices/system/cpu/cpu0/cpufreq/cpuinfo_cur_freq",
    )
    for path in paths:
        value = read_int(path)
        if value is not None and value > 0:
            return round(value / 1000, 0)

    clock = run_command(["vcgencmd", "measure_clock", "arm"])
    if clock.get("ok") and "=" in clock["stdout"]:
        try:
            return round(int(clock["stdout"].split("=", 1)[1]) / 1_000_000, 0)
        except ValueError:
            return None
    return None


def default_interface() -> str | None:
    text = read_text(PROC_ROOT / "net/route", "")
    for line in text.splitlines()[1:]:
        parts = line.split()
        if len(parts) > 2 and parts[1] == "00000000":
            return parts[0]
    for candidate in ("eth0", "wlan0", "enp0s3"):
        if first_existing(SYS_ROOT / "class/net" / candidate).exists():
            return candidate
    return None


def interface_ip(interface: str | None) -> str | None:
    if not interface:
        return None
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return None
    try:
        packed = struct.pack("256s", interface[:15].encode("utf-8"))
        result = fcntl.ioctl(sock.fileno(), 0x8915, packed)
        return socket.inet_ntoa(result[20:24])
    except OSError:
        return None
    finally:
        sock.close()


def network_metrics(previous: dict, now: float) -> dict:
    interface = default_interface()
    base = SYS_ROOT / "class/net" / interface / "statistics" if interface else None
    operstate = read_text(SYS_ROOT / "class/net" / interface / "operstate") if interface else None
    rx = read_int(base / "rx_bytes") if base else None
    tx = read_int(base / "tx_bytes") if base else None
    elapsed = max(1.0, now - float(previous.get("network_sample_time", now)))
    rx_rate = None
    tx_rate = None
    if rx is not None and previous.get("network_rx_bytes") is not None:
        rx_rate = round(max(0, rx - int(previous["network_rx_bytes"])) / elapsed, 1)
    if tx is not None and previous.get("network_tx_bytes") is not None:
        tx_rate = round(max(0, tx - int(previous["network_tx_bytes"])) / elapsed, 1)
    if rx is not None:
        previous["network_rx_bytes"] = rx
    if tx is not None:
        previous["network_tx_bytes"] = tx
    previous["network_sample_time"] = now
    return {
        "network_interface": interface,
        "network_operstate": operstate,
        "network_ip": interface_ip(interface),
        "network_rx_mb": round(rx / 1024**2, 1) if rx is not None else None,
        "network_tx_mb": round(tx / 1024**2, 1) if tx is not None else None,
        "network_rx_kbps": round((rx_rate * 8) / 1000, 1) if rx_rate is not None else None,
        "network_tx_kbps": round((tx_rate * 8) / 1000, 1) if tx_rate is not None else None,
    }


def run_command(command: list[str]) -> dict[str, str | bool | int | None]:
    try:
        completed = subprocess.run(
            command,
            check=False,
            capture_output=True,
            text=True,
            timeout=3,
        )
    except FileNotFoundError as exc:
        stderr = str(exc)
        if command and command[0] == "vcgencmd" and Path("/usr/bin/vcgencmd").exists():
            stderr = "vcgencmd is mounted, but its runtime or firmware device is not available in the container"
        return {"ok": False, "stdout": "", "stderr": stderr, "returncode": None}
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"ok": False, "stdout": "", "stderr": str(exc), "returncode": None}
    return {
        "ok": completed.returncode == 0,
        "stdout": completed.stdout.strip(),
        "stderr": completed.stderr.strip(),
        "returncode": completed.returncode,
    }


def host_status(now: float | None = None, *, max_age: float | None = THROTTLING_STATUS_MAX_AGE_SECONDS
                ) -> tuple[dict | None, str]:
    """Return the host sample and reason, requiring freshness unless max_age is None."""
    now = time.time() if now is None else now
    try:
        if THROTTLING_STATUS_PATH.stat().st_size > HOST_STATUS_MAX_BYTES:
            return None, "host_status_too_large"
        data = json.loads(THROTTLING_STATUS_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "host_status_missing"
    except (OSError, ValueError):
        return None, "host_status_unreadable"
    raw = data.get("throttled_hex") if isinstance(data, dict) else None
    collected = data.get("collected_at") if isinstance(data, dict) else None
    if not isinstance(raw, str) or not THROTTLED_HEX.fullmatch(raw):
        return None, "host_status_invalid"
    if (type(collected) not in (int, float) or not 0 < collected <= now
            or max_age is not None and now - collected > max_age):
        return None, "host_status_stale"
    return data, "host_collector"


def _host_section(name: str, now: float | None) -> tuple[dict | None, str, str | None]:
    """(section, status, reason). Status: ok, missing (no host source), stale, failed or unsupported."""
    data, reason = host_status(now)
    if data is None:
        return None, "stale" if reason == "host_status_stale" else "missing", reason
    part = data.get(name)
    if not isinstance(part, dict):
        return None, "missing", "host_section_absent"
    status = part.get("status")
    if status != "ok":
        detail = part.get("reason")
        return None, status if status in ("failed", "unsupported") else "failed", str(detail)[:60] if detail else None
    return part, "ok", None


def _number(value, low: float, high: float) -> float | None:
    return float(value) if isinstance(value, (int, float)) and low <= value <= high else None


PROJECTS_MCP_ROUTES = ("chatgpt", "claude", "local", "socket")
PROJECTS_MCP_UNIT_STATES = {"active", "inactive", "failed", "disabled", "unknown", "activating", "deactivating",
                           "reloading", "maintenance", "refreshing"}


def projects_mcp_metrics(now: float) -> dict:
    """Present the fixed unit observations with their original, fresh sample clock."""
    data, reason = host_status(now, max_age=150)
    fallback = dict.fromkeys((*PROJECTS_MCP_ROUTES, "collected_at", "coverage"))
    fallback.update(status="partial", reason=reason if data is None else "mcp_unit_observation_missing")
    part = data.get("projects_mcp") if data else None
    if not isinstance(part, dict):
        return fallback
    at = part.get("collected_at")
    try:
        at = datetime.fromisoformat(at)
        if at.tzinfo is None or not 0 <= now - at.timestamp() <= 150 or abs(data["collected_at"] - at.timestamp()) > 20:
            raise ValueError("sample_clock_invalid")
    except (TypeError, ValueError, OverflowError):
        return {**fallback, "reason": "mcp_sample_clock_invalid"}
    status, reason = part.get("status"), part.get("reason")
    if (status not in ("units_active", "attention", "partial") or part.get("coverage") != "systemd_units_only"
            or not isinstance(reason, str) or not re.fullmatch(r"[a-z_]{1,50}", reason)):
        return {**fallback, "reason": "mcp_unit_observation_invalid"}
    if any(not isinstance(part.get(key), str) or part[key] not in PROJECTS_MCP_UNIT_STATES for key in PROJECTS_MCP_ROUTES):
        return {**fallback, "reason": "mcp_unit_observation_invalid"}
    units = {key: part[key] for key in PROJECTS_MCP_ROUTES}
    return dict(units, status=status, reason=reason, collected_at=at.astimezone(timezone.utc).isoformat(timespec="seconds"),
                coverage="systemd_units_only")


def host_packages_metrics(now: float) -> dict:
    """System packages waiting for an update, as DietPi counted them; a count without a recent check is not shown."""
    data, reason = host_status(now, max_age=150)
    empty = dict.fromkeys(("pending", "checked_at", "dietpi", "dietpi_available", "reboot_required", "collected_at"))
    part = data.get("host_packages") if data else None
    if not isinstance(part, dict):
        return {**empty, "status": "partial", "reason": reason if data is None else "host_section_absent"}
    result = {**empty, "status": "ok" if part.get("status") == "ok" else "partial",
              "collected_at": datetime.fromtimestamp(data["collected_at"], timezone.utc).isoformat(timespec="seconds")}
    detail = part.get("reason")
    result["reason"] = detail if isinstance(detail, str) and re.fullmatch(r"[A-Za-z_]{1,50}", detail) else None
    if type(part.get("pending")) is int and 0 <= part["pending"] <= 10_000 and result["status"] == "ok":
        result["pending"] = part["pending"]
    for key in ("dietpi", "dietpi_available"):
        if isinstance(part.get(key), str) and re.fullmatch(r"\d{1,3}(\.\d{1,3}){1,2}", part[key]):
            result[key] = part[key]
    if type(part.get("reboot_required")) is bool:
        result["reboot_required"] = part["reboot_required"]
    try:
        checked = datetime.fromisoformat(part.get("checked_at"))
        result["checked_at"] = checked.isoformat() if checked.tzinfo and checked.timestamp() <= now else None
    except (TypeError, ValueError):
        pass
    return result


BOARD_FAN_NUMERIC_FIELDS = {
    "rpm": 100_000, "pwm_raw": 255, "pwm_enable": 3, "cooling_state": 255,
    "max_cooling_state": 255, "expected_pwm_raw": 255, "valid_samples": 1_000_000,
    "demand_without_rpm_seconds": 2_147_483_647,
}
BOARD_FAN_STATUS_REASONS = {
    "idle": {"zero_rpm_at_idle"},
    "spinning": {"fan_rotation_measured"},
    "no_rpm_with_demand": {"zero_rpm_with_demand", "zero_rpm_with_demand_boot_unconfirmed"},
    "sustained_no_rpm_with_demand": {"zero_rpm_with_sustained_demand"},
    "unknown": {"board_fan_source_unavailable", "demand_unconfirmed", "tachometer_unavailable"},
}


def board_fan_metrics(now: float | None = None) -> dict:
    """Expose the canonical FAN sample without republishing sysfs paths or boot identifiers."""
    now = time.time() if now is None else now
    data, reason = host_status(now, max_age=None)
    metrics = {key: None for key in BOARD_FAN_NUMERIC_FIELDS}
    metrics.update(status="unknown", coverage="unavailable", reason=reason, source=None, boot_at=None,
                   collected_at=None, max_age_seconds=BOARD_FAN_MAX_AGE_SECONDS, recovery_pending=None,
                   demand="unknown")
    part = data.get("board_fan") if data else None
    if isinstance(part, dict):
        observed = part.get("collected_at")
        boot = part.get("boot_at")
        if type(observed) in (int, float) and 0 < observed <= now and observed >= data["collected_at"] - 1:
            metrics["collected_at"] = datetime.fromtimestamp(observed, timezone.utc).isoformat(timespec="seconds")
            if type(boot) in (int, float) and 0 < boot <= observed:
                metrics["boot_at"] = datetime.fromtimestamp(boot, timezone.utc).isoformat(timespec="seconds")
            if part.get("source") == "linux_sysfs_pwm_fan":
                metrics["source"] = part["source"]
            if now - observed > BOARD_FAN_MAX_AGE_SECONDS:
                metrics["reason"] = "fan_sample_stale"
            elif not part.get("_boot_id") or not (boot_id := read_text(PROC_ROOT / "sys/kernel/random/boot_id")):
                metrics["reason"] = "fan_boot_unconfirmed"
            elif boot_id != part.get("_boot_id"):
                metrics["reason"] = "fan_boot_changed"
            else:
                status, detail, coverage = part.get("status"), part.get("reason"), part.get("coverage")
                if (isinstance(status, str) and isinstance(detail, str)
                        and detail in BOARD_FAN_STATUS_REASONS.get(status, ())
                        and coverage in ("complete", "partial", "unavailable")):
                    metrics.update(status=status, reason=detail, coverage=coverage)
                    if type(part.get("recovery_pending")) is bool:
                        metrics["recovery_pending"] = part["recovery_pending"]
                    if part.get("demand") in ("active", "idle"):
                        metrics["demand"] = part["demand"]
                    for key, maximum in BOARD_FAN_NUMERIC_FIELDS.items():
                        value = part.get(key)
                        if type(value) is int and 0 <= value <= maximum:
                            metrics[key] = value
                else:
                    metrics["reason"] = "fan_sample_invalid"
        else:
            metrics["reason"] = "fan_sample_invalid"
    elif data:
        metrics["reason"] = "fan_section_absent"
    return {f"board_fan_{key}": value for key, value in metrics.items()}


def pmic_metrics(now: float | None = None) -> dict:
    """PMIC readings: input voltage (EXT5V), PMIC temperature and per-rail current, voltage and power.

    The PMIC measures no input current, so there is no input power. A rail's power comes from that
    rail's own voltage and current; their sum covers the PMIC rails only (not USB devices or the fan).
    """
    part, status, reason = _host_section("pmic", now)
    metrics = {"pmic_status": status, "pmic_reason": reason, "input_voltage_v": None, "pmic_temperature_c": None,
               "pmic_temperature_reason": None, "pmic_rails": None, "pmic_rails_power_w": None}
    if part is None:
        return metrics
    rails: dict[str, dict] = {}
    complete = True
    for name, rail in (part.get("rails") or {}).items():
        if not re.fullmatch(r"[A-Z0-9_]{1,16}", str(name)) or not isinstance(rail, dict):
            continue
        current, voltage = _number(rail.get("current_a"), 0, 20), _number(rail.get("voltage_v"), 0, 6)
        rails[name] = {"a": current, "v": voltage,
                       "w": round(current * voltage, 3) if current is not None and voltage is not None else None}
        complete = complete and rails[name]["w"] is not None
    metrics.update(input_voltage_v=_number(part.get("ext5v_v"), 0, 6),
                   pmic_temperature_c=_number(part.get("temperature_c"), -40, 150),
                   pmic_temperature_reason=part.get("temperature_reason"), pmic_rails=rails or None,
                   pmic_rails_power_w=round(sum(r["w"] for r in rails.values()), 2) if rails and complete else None)
    return metrics


KERNEL_EVENTS = {"usb_reset": "system_disk_usb_resets", "usb_disconnect": "system_disk_usb_disconnects",
                 "timeout": "system_disk_timeouts", "io_error": "system_disk_io_errors",
                 "undervoltage": "undervoltage_kernel_events"}


def kernel_storage_metrics(now: float | None = None) -> dict:
    """Since-boot counts of system disk kernel events and seconds since the last one (host collector)."""
    now = time.time() if now is None else now
    part, status, reason = _host_section("kernel_storage", now)
    metrics: dict = {"kernel_storage_status": status, "kernel_storage_reason": reason,
                     "kernel_storage_complete": None}
    for key in KERNEL_EVENTS.values():
        metrics[key] = None
        metrics[key + "_last_seconds_ago"] = None
    if part is None:
        return metrics
    data, _ = host_status(now)
    file_age = max(0.0, now - float(data["collected_at"]))
    counts, last = part.get("counts") or {}, part.get("last_seconds_ago") or {}
    for source, key in KERNEL_EVENTS.items():
        count = counts.get(source)
        metrics[key] = count if isinstance(count, int) and count >= 0 else None
        ago = last.get(source)
        metrics[key + "_last_seconds_ago"] = round(ago + file_age) if isinstance(ago, (int, float)) and ago >= 0 else None
    metrics["kernel_storage_complete"] = part.get("complete") is True
    return metrics


# 12/12/2026: NVMe health of the system SSD, read every 5 minutes by the root unit raspberry-ssd-smart
# (scripts/host-ssd-smart/) with a read-only smartctl through the USB bridge. This tool never queries the disk.
SSD_SMART_PATH = Path(os.environ.get("PI_SSD_SMART_PATH", str(CONFIG_PATH / ".throttling-status" / "ssd_smart.json")))
SSD_SMART_MAX_BYTES = 16384
SSD_SMART_DEFAULT_VALID_FOR = 600
# NVMe data units are 1000 sectors of 512 bytes.
NVME_DATA_UNIT_BYTES = 512_000
SSD_SMART_COUNTERS = {"critical_warning": 255, "available_spare": 255, "available_spare_threshold": 255,
                      "percentage_used": 255, "data_units_written": 2 ** 63, "power_on_hours": 2 ** 63,
                      "unsafe_shutdowns": 2 ** 63, "power_cycles": 2 ** 63, "media_errors": 2 ** 63,
                      "num_err_log_entries": 2 ** 63, "warning_temp_time": 2 ** 63, "critical_comp_time": 2 ** 63}
SSD_SMART_REASON = re.compile(r"[a-z_]{1,50}")
# Critical Warning bits of the NVMe SMART/Health log (libnvme enum nvme_smart_crit, NVMe base spec).
SSD_CRITICAL_WARNING_BITS = (("spare", 0), ("temperature", 1), ("degraded", 2), ("media_read_only", 3),
                             ("volatile_memory_backup", 4), ("pmr_read_only", 5))


def _iso(epoch) -> str | None:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds") if epoch else None


def ssd_smart_metrics(now: float | None = None) -> dict:
    """Canonical SSD health attributes: values, sample time, validity and why a value is unavailable.

    `system_disk_smart_status`: ok, stale (sample older than its validity), failed (last read failed),
    unsupported (bridge or disk not readable) or missing (no file). Values are published only with `ok`;
    otherwise they are None and `system_disk_smart_available` is False. The sample time is the time the
    disk answered; a failed read never renews it.
    """
    now = time.time() if now is None else now
    metrics: dict = {"system_disk_smart_status": "missing", "system_disk_smart_reason": None,
                     "system_disk_smart_available": False, "system_disk_smart_source": None,
                     "system_disk_smart_measured_at": None, "system_disk_smart_age_seconds": None,
                     "system_disk_smart_attempt_at": None, "system_disk_smart_valid_for_seconds": None,
                     "system_disk_smart_passed": None, "system_disk_temperature_c": None,
                     "system_disk_temperature_warning_c": None, "system_disk_temperature_critical_c": None,
                     "system_disk_data_written_tb": None, "system_disk_media_errors_increased": None,
                     "system_disk_media_errors_last_increase_at": None, "system_disk_media_errors_baseline": None,
                     "system_disk_critical_warning_flags": None}
    metrics.update({f"system_disk_{key}": None for key in SSD_SMART_COUNTERS if key != "data_units_written"})
    try:
        if SSD_SMART_PATH.stat().st_size > SSD_SMART_MAX_BYTES:
            return dict(metrics, system_disk_smart_status="failed", system_disk_smart_reason="ssd_smart_file_too_large")
        data = json.loads(SSD_SMART_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return dict(metrics, system_disk_smart_reason="ssd_smart_file_missing")
    except (OSError, ValueError):
        return dict(metrics, system_disk_smart_status="failed", system_disk_smart_reason="ssd_smart_file_unreadable")
    attempt = data.get("attempt") if isinstance(data, dict) else None
    sample = data.get("sample") if isinstance(data, dict) and isinstance(data.get("sample"), dict) else {}
    if not isinstance(attempt, dict) or data.get("schema") != 1:
        return dict(metrics, system_disk_smart_status="failed", system_disk_smart_reason="ssd_smart_file_invalid")
    valid_for = data.get("valid_for_seconds")
    valid_for = valid_for if type(valid_for) is int and 60 <= valid_for <= 3600 else SSD_SMART_DEFAULT_VALID_FOR
    attempt_at, measured_at = attempt.get("at"), sample.get("measured_at")
    attempt_at = attempt_at if type(attempt_at) in (int, float) and 0 < attempt_at <= now + 5 else None
    measured_at = measured_at if type(measured_at) in (int, float) and 0 < measured_at <= now + 5 else None
    source = data.get("source") if data.get("source") == "smartctl_nvme_sntrealtek" else None
    metrics.update(system_disk_smart_source=source, system_disk_smart_valid_for_seconds=valid_for,
                   system_disk_smart_attempt_at=_iso(attempt_at), system_disk_smart_measured_at=_iso(measured_at),
                   system_disk_smart_age_seconds=max(0, round(now - measured_at)) if measured_at else None)
    status, reason = attempt.get("status"), attempt.get("reason")
    reason = reason if isinstance(reason, str) and SSD_SMART_REASON.fullmatch(reason) else None
    if status in ("failed", "unsupported"):
        return dict(metrics, system_disk_smart_status=status, system_disk_smart_reason=reason or "ssd_smart_read_failed")
    if status != "ok" or attempt_at is None or measured_at is None or source is None:
        return dict(metrics, system_disk_smart_status="failed", system_disk_smart_reason="ssd_smart_file_invalid")
    if now - measured_at > valid_for:
        return dict(metrics, system_disk_smart_status="stale", system_disk_smart_reason="ssd_smart_sample_stale")
    counters = {key: sample.get(key) if type(sample.get(key)) is int and 0 <= sample[key] < maximum else None
                for key, maximum in SSD_SMART_COUNTERS.items()}
    written = counters.pop("data_units_written")
    metrics.update({f"system_disk_{key}": value for key, value in counters.items()})
    passed = sample.get("smart_passed")
    increased = data.get("media_errors_increased")
    baseline = data.get("media_errors_baseline")
    warning = counters["critical_warning"]
    metrics["system_disk_critical_warning_flags"] = (
        [name for name, bit in SSD_CRITICAL_WARNING_BITS if warning >> bit & 1]
        + (["reserved_bits"] if warning >> 6 else []) if warning is not None else None)
    metrics.update(system_disk_smart_status="ok", system_disk_smart_available=True,
                   system_disk_smart_passed=passed if type(passed) is bool else None,
                   system_disk_temperature_c=_number(sample.get("temperature_c"), -40, 150),
                   system_disk_temperature_warning_c=_number(sample.get("temperature_warning_c"), 1, 199),
                   system_disk_temperature_critical_c=_number(sample.get("temperature_critical_c"), 1, 199),
                   system_disk_data_written_tb=round(written * NVME_DATA_UNIT_BYTES / 1e12, 3) if written is not None else None,
                   system_disk_media_errors_increased=increased if type(increased) is bool else None,
                   system_disk_media_errors_last_increase_at=_iso(data.get("media_errors_last_increase_at")
                                                                  if type(data.get("media_errors_last_increase_at")) in (int, float) else None),
                   system_disk_media_errors_baseline=baseline if isinstance(baseline, str) and SSD_SMART_REASON.fullmatch(baseline) else None)
    return metrics


def throttling_cause(undervoltage: bool, thermal: bool, other_limit: bool) -> str:
    if undervoltage and thermal:
        return "thermal_and_undervoltage"
    if thermal:
        return "thermal"
    if undervoltage:
        return "undervoltage"
    return "undetermined" if other_limit else "none"


def throttling_metrics(now: float | None = None) -> dict:
    result = run_command(["vcgencmd", "get_throttled"])
    now = time.time() if now is None else now
    metrics: dict[str, bool | str | int | None] = {
        "vcgencmd_available": bool(result["ok"]),
        "vcgencmd_error": None if result["ok"] else str(result["stderr"] or result["stdout"] or "unavailable"),
        "throttling_source": None,
        # 10/12/2026: ok (fresh reading) or the host reader's reason (host_status_stale, _missing,
        # _invalid...). Without a fresh reading every bit is null, never false: an unread condition
        # is not a recovery, and the HA alerts keep their last confirmed state.
        "throttling_status": None,
        "throttling_collected_at": None,
        "throttling_last_observed_hex": None,
        "throttling_active_cause": None,
        "throttled_hex": None,
        "throttled_value": None,
        "under_voltage_now": None,
        "frequency_capped_now": None,
        "throttled_now": None,
        "soft_temperature_limit_now": None,
        "under_voltage_occurred": None,
        "frequency_capped_occurred": None,
        "throttling_occurred": None,
        "soft_temperature_limit_occurred": None,
    }
    raw = str(result["stdout"]).removeprefix("throttled=").strip() if result["ok"] else ""
    if THROTTLED_HEX.fullmatch(raw):
        source, collected = "vcgencmd", now
    else:
        snapshot, source = host_status(now, max_age=None)
        if snapshot is None:
            metrics.update(throttling_source=source, throttling_status=source)
            return metrics
        raw, collected = snapshot["throttled_hex"], snapshot["collected_at"]
    raw = raw.lower()
    metrics.update(throttling_collected_at=_iso(collected), throttling_last_observed_hex=raw)
    if now - collected > THROTTLING_STATUS_MAX_AGE_SECONDS:
        metrics.update(throttling_source="host_status_stale", throttling_status="host_status_stale")
        return metrics
    value = int(raw, 16)
    metrics.update(throttling_source=source, throttling_status="ok")

    metrics.update(
        {
            "throttled_hex": raw,
            "throttled_value": value,
            "under_voltage_now": bool(value & (1 << 0)),
            "frequency_capped_now": bool(value & (1 << 1)),
            "throttled_now": bool(value & (1 << 2)),
            "soft_temperature_limit_now": bool(value & (1 << 3)),
            "under_voltage_occurred": bool(value & (1 << 16)),
            "frequency_capped_occurred": bool(value & (1 << 17)),
            "throttling_occurred": bool(value & (1 << 18)),
            "soft_temperature_limit_occurred": bool(value & (1 << 19)),
        }
    )
    metrics["throttling_active_cause"] = throttling_cause(
        metrics["under_voltage_now"], metrics["soft_temperature_limit_now"],
        metrics["frequency_capped_now"] or metrics["throttled_now"],
    )
    return metrics


# 11/12/2026: the "occurred" bits are sticky until reboot, so a one-minute soft temperature peak
# kept the Raspberry in warning (and the Hardware Warning "Problem") for the rest of the boot. The
# first sighting of each sticky bit in this boot is kept in the state file and only a bit first
# seen in the last hour is a warning; the active ("now") bits stay critical. A bit already set when
# this boot has no record is dated only while the boot is younger than the window; otherwise its
# time is unknown and it stays history (the *_occurred attributes), never a warning.
THROTTLING_EVENT_WINDOW_SECONDS = 3600
STICKY_THROTTLING_BITS = ("under_voltage", "frequency_capped", "throttling", "soft_temperature_limit")


def throttling_event_metrics(previous: dict, now: float, metrics: dict, boot_id: str | None) -> dict:
    unread = {"throttling_event_first_seen_at": None, "throttling_event_recent": None, "throttling_event_cause": None}
    if metrics.get("throttling_status") != "ok" or not boot_id:
        return unread
    record = previous.get("throttling_events")
    fresh = not isinstance(record, dict) or record.get("boot_id") != boot_id \
        or not isinstance(record.get("first_seen"), dict)
    if fresh:
        record = {"boot_id": boot_id, "first_seen": {}}
    uptime = metrics.get("uptime_seconds")
    young_boot = isinstance(uptime, (int, float)) and 0 <= uptime < THROTTLING_EVENT_WINDOW_SECONDS
    sample_at = metrics.get("throttling_collected_at")
    observed_at = datetime.fromisoformat(sample_at).timestamp() if sample_at else now
    first_seen: dict = {}
    for name in STICKY_THROTTLING_BITS:
        if metrics.get(f"{name}_occurred") is not True:
            continue
        if name in record["first_seen"]:
            first_seen[name] = record["first_seen"][name]
        else:
            first_seen[name] = observed_at if not fresh or young_boot else None
    previous["throttling_events"] = {"boot_id": boot_id, "first_seen": first_seen}
    dated = [at for at in first_seen.values() if isinstance(at, (int, float)) and at <= now]
    recent = {name for name, at in first_seen.items()
              if isinstance(at, (int, float)) and 0 <= now - at < THROTTLING_EVENT_WINDOW_SECONDS}
    return {
        "throttling_event_first_seen_at": _iso(max(dated)) if dated else None,
        "throttling_event_recent": bool(recent),
        "throttling_event_cause": throttling_cause(
            "under_voltage" in recent, "soft_temperature_limit" in recent,
            "frequency_capped" in recent or "throttling" in recent),
    }


def uptime_metrics() -> dict:
    uptime_text = read_text(PROC_ROOT / "uptime")
    if not uptime_text:
        return {"uptime_seconds": None, "last_boot": None}
    uptime_seconds = float(uptime_text.split()[0])
    last_boot = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - uptime_seconds))
    return {"uptime_seconds": round(uptime_seconds), "last_boot": last_boot}


def health_from(metrics: dict) -> tuple[str, list[str]]:
    issues: list[str] = []
    critical = False
    warning = False

    def above(key: str, warn: float, crit: float, label: str) -> None:
        nonlocal critical, warning
        value = metrics.get(key)
        if not isinstance(value, (int, float)):
            return
        if value >= crit:
            critical = True
            issues.append(f"{label} critical ({value})")
        elif value >= warn:
            warning = True
            issues.append(f"{label} warning ({value})")

    above("cpu_temperature_c", 75, 82, "temperature")
    above("cpu_usage_percent", 85, 95, "cpu")
    above("memory_used_percent", 80, 90, "memory")
    pressure = metrics.get("memory_pressure") or {}
    if pressure.get("severity") == "critical":
        critical = True
        issues.append(f"memory pressure critical ({pressure.get('reason')})")
    elif pressure.get("severity") == "warning":
        warning = True
        issues.append(f"memory pressure warning ({pressure.get('reason')})")
    above("disk_used_percent", 70, 90, "storage")

    cores = metrics.get("cpu_cores") or 4
    load_5m = metrics.get("load_5m")
    if isinstance(load_5m, (int, float)):
        if load_5m >= cores * 2:
            critical = True
            issues.append(f"load critical ({load_5m})")
        elif load_5m >= cores * 1.2:
            warning = True
            issues.append(f"load warning ({load_5m})")

    throttling_unread = metrics.get("throttling_status") not in (None, "ok")
    if throttling_unread:
        issues.append(f"throttling reading unavailable ({metrics['throttling_status']})")
    active_cause = metrics.get("throttling_active_cause")
    if active_cause not in (None, "none"):
        critical = True
        issues.append(f"active Raspberry Pi firmware limitation ({active_cause})")
    elif metrics.get("throttling_event_recent"):
        warning = True
        issues.append("Raspberry Pi firmware limitation recorded in the last hour")

    if metrics.get("power_supply_status") == "limited":
        warning = True
        issues.append(f"power supply negotiated {metrics.get('power_supply_max_current_ma')} mA (below 5000)")
    if metrics.get("usb_over_current_detected") or metrics.get("sd_overcurrent_detected"):
        warning = True
        issues.append("over-current detected on USB or SD card since boot")

    if metrics.get("network_operstate") not in (None, "up", "unknown"):
        warning = True
        issues.append(f"network {metrics.get('network_interface')} is {metrics.get('network_operstate')}")

    if critical:
        return "critical", issues
    if warning:
        return "warning", issues
    return ("incomplete" if throttling_unread else "normal"), issues


def main() -> int:
    now = time.time()
    previous = load_state()
    metrics: dict = {
        "hostname": socket.gethostname(),
        "model": raspberry_pi_model(),
        "os": parse_os_release(),
        "installation": "Home Assistant Core em Docker",
        "collected_at": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(now)),
        "cpu_cores": os.cpu_count(),
        "cpu_temperature_c": temperature_c(),
        "cpu_frequency_mhz": cpu_frequency_mhz(),
    }
    metrics.update(load_metrics())
    memory = parse_meminfo()
    metrics.update(memory_metrics(memory))
    metrics["memory_pressure"] = memory_pressure_metrics(previous, now, memory)
    metrics.update(disk_metrics())
    metrics.update(system_disk_metrics())
    metrics.update(power_supply_metrics())
    metrics.update(storage_maintenance_metrics(now))
    metrics.update(storage_snapshot_metrics(metrics, now))
    metrics.update(network_metrics(previous, now))
    metrics.update(throttling_metrics())
    metrics.update(pmic_metrics(now))
    metrics.update(kernel_storage_metrics(now))
    metrics.update(ssd_smart_metrics(now))
    metrics.update(board_fan_metrics())
    metrics["projects_mcp"] = projects_mcp_metrics(now)
    metrics["host_packages"] = host_packages_metrics(now)
    metrics.update(system_disk_io_metrics(previous, now, metrics.get("system_disk_device")))
    metrics.update(uptime_metrics())
    metrics.update(throttling_event_metrics(
        previous, time.time(), metrics, read_text(PROC_ROOT / "sys/kernel/random/boot_id")))
    metrics["cpu_usage_percent"] = cpu_percent(previous, now)
    health, issues = health_from(metrics)
    metrics["health"] = health
    metrics["issues"] = "; ".join(issues) if issues else "none"
    save_state(previous)
    print(json.dumps(metrics, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
