"""System disk I/O, PMIC and kernel event telemetry of raspberry_pi_health.py (10/12/2026, USB SSD)."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).parents[1] / "tools" / "raspberry_pi_health.py"
SPEC = importlib.util.spec_from_file_location("raspberry_pi_health_telemetry", MODULE_PATH)
assert SPEC and SPEC.loader
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)

NOW = 2_000_000.0


def diskstats(reads=1000, read_sectors=8000, read_ms=500, writes=2000, write_sectors=40000, write_ms=1000, io_ms=900):
    return (f"   8       0 sda {reads} 0 {read_sectors} {read_ms} {writes} 0 {write_sectors} {write_ms} 0 {io_ms} 0 0 0 0 0\n"
            "   8       2 sda2 1 0 8 1 1 0 8 1 0 1 2 0 0 0 0\n")


class DiskIo(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.proc, self.sys = root / "proc", root / "sys"
        (self.proc / "sys/kernel/random").mkdir(parents=True)
        (self.proc / "sys/kernel/random/boot_id").write_text("boot-a\n")
        usb = self.sys / "devices/platform/xhci/usb2/2-1"
        disk = usb / "2-1:1.0/host0/target0:0:0/0:0:0:0/block/sda"
        (disk / "device").mkdir(parents=True)
        (usb / "speed").write_text("5000\n")
        (usb / "version").write_text(" 3.20\n")
        (disk / "device/ioerr_cnt").write_text("0x5\n")
        (disk / "device/iotmo_cnt").write_text("0x0\n")
        (self.sys / "block").mkdir()
        (self.sys / "block/sda").symlink_to(disk)
        self.patches = [patch.object(HEALTH, "PROC_ROOT", self.proc), patch.object(HEALTH, "SYS_ROOT", self.sys)]
        for item in self.patches:
            item.start()
        self.state = {}

    def tearDown(self):
        for item in self.patches:
            item.stop()
        self.tmp.cleanup()

    def sample(self, now, **counters):
        (self.proc / "diskstats").write_text(diskstats(**counters))
        return HEALTH.system_disk_io_metrics(self.state, now, "sda")

    def test_first_interval_is_discarded_then_rates_are_measured(self):
        first = self.sample(NOW)
        self.assertEqual((first["system_disk_io_status"], first["system_disk_io_reason"]), ("warming_up", "first_sample"))
        self.assertIsNone(first["system_disk_write_bytes_per_s"])
        self.assertEqual(first["system_disk_usb_speed_mbps"], 5000)
        self.assertEqual(first["system_disk_usb_version"], "3.20")
        self.assertEqual(first["system_disk_scsi_error_commands"], 5)
        self.assertEqual(first["system_disk_scsi_timeouts"], 0)
        second = self.sample(NOW + 60, reads=1060, read_sectors=8000 + 60 * 8, read_ms=500 + 120,
                             writes=2600, write_sectors=40000 + 60 * 1024, write_ms=1000 + 1200, io_ms=900 + 3000)
        self.assertEqual(second["system_disk_io_status"], "ok")
        self.assertEqual(second["system_disk_read_iops"], 1.0)
        self.assertEqual(second["system_disk_write_iops"], 10.0)
        self.assertEqual(second["system_disk_read_bytes_per_s"], 4096)
        self.assertEqual(second["system_disk_write_bytes_per_s"], 524288)
        self.assertEqual(second["system_disk_read_latency_ms"], 2.0)
        self.assertEqual(second["system_disk_write_latency_ms"], 2.0)
        self.assertEqual(second["system_disk_busy_percent"], 5.0)

    def test_idle_interval_has_no_latency_but_zero_rates(self):
        self.sample(NOW)
        idle = self.sample(NOW + 60)
        self.assertEqual(idle["system_disk_io_status"], "ok")
        self.assertEqual(idle["system_disk_write_iops"], 0.0)
        self.assertIsNone(idle["system_disk_write_latency_ms"])

    def test_boot_disk_change_counter_reset_and_gap_give_no_rate(self):
        self.sample(NOW)
        (self.proc / "sys/kernel/random/boot_id").write_text("boot-b\n")
        self.assertEqual(self.sample(NOW + 60)["system_disk_io_reason"], "boot_or_disk_changed")
        self.state["system_disk_io"]["device"] = "mmcblk0"
        self.assertEqual(self.sample(NOW + 120)["system_disk_io_reason"], "boot_or_disk_changed")
        self.assertEqual(self.sample(NOW + 180, writes=10)["system_disk_io_reason"], "counter_reset")
        self.assertEqual(self.sample(NOW + 900, writes=20)["system_disk_io_reason"], "sample_gap")
        self.assertEqual(self.sample(NOW + 960, writes=30)["system_disk_io_status"], "ok")

    def test_missing_device_and_unidentified_disk(self):
        (self.proc / "diskstats").write_text("   8       0 sdb 1 0 1 1 1 0 1 1 0 1 1\n")
        missing = HEALTH.system_disk_io_metrics(self.state, NOW, "sda")
        self.assertEqual((missing["system_disk_io_status"], missing["system_disk_io_reason"]),
                         ("failed", "diskstats_device_missing"))
        none = HEALTH.system_disk_io_metrics(self.state, NOW, None)
        self.assertEqual((none["system_disk_io_status"], none["system_disk_io_reason"]),
                         ("unsupported", "device_unidentified"))


class HostSections(unittest.TestCase):
    def run_with(self, payload, now=NOW):
        with tempfile.TemporaryDirectory() as directory:
            status = Path(directory) / "status.json"
            if payload is not None:
                status.write_text(json.dumps(payload))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", status):
                return HEALTH.pmic_metrics(now), HEALTH.kernel_storage_metrics(now)

    BASE = {"throttled_hex": "0x0", "collected_at": NOW - 30, "schema": 2}
    PMIC = {"status": "ok", "ext5v_v": 5.11, "temperature_c": 55.1, "temperature_reason": None,
            "rails": {"VDD_CORE": {"current_a": 2.0, "voltage_v": 0.88}, "3V3_SYS": {"current_a": 0.1, "voltage_v": 3.3}}}
    KERNEL = {"status": "ok", "complete": True,
              "counts": {"usb_reset": 2, "usb_disconnect": 0, "timeout": 1, "io_error": 0, "undervoltage": 0},
              "last_seconds_ago": {"usb_reset": 100, "usb_disconnect": None, "timeout": 50, "io_error": None,
                                   "undervoltage": None}}

    def test_fresh_sections(self):
        pmic, kernel = self.run_with({**self.BASE, "pmic": self.PMIC, "kernel_storage": self.KERNEL})
        self.assertEqual(pmic["pmic_status"], "ok")
        self.assertEqual(pmic["input_voltage_v"], 5.11)
        self.assertEqual(pmic["pmic_temperature_c"], 55.1)
        self.assertEqual(pmic["pmic_rails"]["VDD_CORE"], {"a": 2.0, "v": 0.88, "w": 1.76})
        self.assertEqual(pmic["pmic_rails_power_w"], 2.09)
        self.assertNotIn("input_power_w", pmic)
        self.assertEqual(kernel["kernel_storage_status"], "ok")
        self.assertTrue(kernel["kernel_storage_complete"])
        self.assertEqual(kernel["system_disk_usb_resets"], 2)
        self.assertEqual(kernel["system_disk_usb_resets_last_seconds_ago"], 130, "includes the age of the file")
        self.assertIsNone(kernel["system_disk_io_errors_last_seconds_ago"])

    def test_rail_without_both_readings_has_no_power_and_no_sum(self):
        pmic, _ = self.run_with({**self.BASE, "pmic": {**self.PMIC, "rails": {
            "VDD_CORE": {"current_a": 2.0}, "3V3_SYS": {"current_a": 0.1, "voltage_v": 3.3}}}})
        self.assertIsNone(pmic["pmic_rails"]["VDD_CORE"]["w"])
        self.assertIsNone(pmic["pmic_rails_power_w"])

    def test_missing_stale_failed_and_unsupported_are_distinct(self):
        cases = [
            (None, "missing", "host_status_missing"),
            ({**self.BASE, "collected_at": NOW - 301, "pmic": self.PMIC}, "stale", "host_status_stale"),
            (self.BASE, "missing", "host_section_absent"),
            ({**self.BASE, "pmic": {"status": "failed", "reason": "pmic_read_adc_unavailable"},
              "kernel_storage": {"status": "failed", "reason": "pmic_read_adc_unavailable"}},
             "failed", "pmic_read_adc_unavailable"),
            ({**self.BASE, "pmic": {"status": "unsupported", "reason": "pmic_read_adc_output_unrecognized"},
              "kernel_storage": {"status": "unsupported", "reason": "pmic_read_adc_output_unrecognized"}},
             "unsupported", "pmic_read_adc_output_unrecognized"),
        ]
        for payload, status, reason in cases:
            with self.subTest(status=status, reason=reason):
                pmic, kernel = self.run_with(payload)
                self.assertEqual((pmic["pmic_status"], pmic["pmic_reason"]), (status, reason))
                self.assertIsNone(pmic["input_voltage_v"])
                if payload is None or payload.get("collected_at") != self.BASE["collected_at"] or "kernel_storage" in payload:
                    self.assertEqual(kernel["kernel_storage_status"], status)
                self.assertIsNone(kernel["system_disk_usb_resets"])

    def test_throttling_reader_keeps_its_contract(self):
        with tempfile.TemporaryDirectory() as directory:
            status = Path(directory) / "status.json"
            status.write_text(json.dumps({**self.BASE, "pmic": self.PMIC, "kernel_storage": self.KERNEL}))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", status):
                self.assertEqual(HEALTH.host_throttling_status(NOW), ("0x0", "host_collector"))


class StorageSnapshot(unittest.TestCase):
    """The Recorder share must not divide by the SD card's size after the move to the SSD."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.status = Path(self.tmp.name) / "status.json"
        total = 4096 * 250_000_000  # 1.024 TB filesystem behind /config now
        self.statvfs = type("V", (), {"f_frsize": 4096, "f_blocks": 250_000_000})()
        self.total = total
        self.patches = [patch.object(HEALTH, "STORAGE_MAINTENANCE_STATUS_PATH", self.status),
                        patch.object(HEALTH.os, "statvfs", lambda _path: self.statvfs)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.tmp.cleanup()

    def write(self, observed_at):
        self.status.write_text(json.dumps({"docker_measurement": {"observed_at": observed_at}}))

    def metrics(self, snapshot_total):
        return {"storage_maintenance_filesystem_total_bytes": snapshot_total,
                "storage_maintenance_home_assistant_recorder_logical_bytes": 10_240_000_000}

    def test_current_snapshot_uses_current_filesystem(self):
        self.write("1970-01-24T02:33:20Z")  # NOW - 3600 s
        out = HEALTH.storage_snapshot_metrics(self.metrics(self.total), NOW)
        self.assertEqual(out["storage_maintenance_snapshot_status"], "current")
        self.assertIsNone(out["storage_maintenance_snapshot_reason"])
        self.assertEqual(out["storage_maintenance_recorder_percent"], 1.0)

    def test_snapshot_from_the_sd_card_is_other_disk_and_share_uses_ssd(self):
        self.write("1970-01-24T02:33:20Z")
        out = HEALTH.storage_snapshot_metrics(self.metrics(62_500_000_000), NOW)
        self.assertEqual(out["storage_maintenance_snapshot_status"], "other_disk")
        self.assertEqual(out["storage_maintenance_snapshot_reason"], "snapshot_filesystem_size_differs")
        self.assertEqual(out["storage_maintenance_recorder_percent"], 1.0)

    def test_stale_snapshot_publishes_no_share(self):
        self.write("1970-01-23T10:00:00Z")  # more than 7 h before NOW
        out = HEALTH.storage_snapshot_metrics(self.metrics(self.total), NOW)
        self.assertEqual(out["storage_maintenance_snapshot_status"], "stale")
        self.assertIsNone(out["storage_maintenance_recorder_percent"])

    def test_missing_snapshot(self):
        out = HEALTH.storage_snapshot_metrics(self.metrics(self.total), NOW)
        self.assertEqual(out["storage_maintenance_snapshot_status"], "missing")
        self.assertIsNone(out["storage_maintenance_recorder_percent"])
        self.assertIsNone(out["storage_maintenance_snapshot_at"])


if __name__ == "__main__":
    unittest.main()
