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
                snapshot, source = HEALTH.host_status(NOW)
                self.assertEqual((snapshot["throttled_hex"], source), ("0x0", "host_collector"))


class StorageSnapshot(unittest.TestCase):
    """The Recorder share must not divide by the SD card's size after the move to the SSD."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.status = Path(self.tmp.name) / "status.json"
        total = 4096 * 250_000_000  # 1.024 TB filesystem behind /config now
        self.statvfs = type("V", (), {"f_frsize": 4096, "f_blocks": 250_000_000})()
        self.total = total
        self.database = Path(self.tmp.name) / "home-assistant_v2.db"
        self.patches = [patch.object(HEALTH, "STORAGE_MAINTENANCE_STATUS_PATH", self.status),
                        patch.object(HEALTH, "RECORDER_DB_PATH", self.database),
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
        self.assertEqual(out["storage_maintenance_recorder_percent_source"], "snapshot")

    def test_snapshot_from_the_sd_card_is_other_disk_and_its_numerator_is_not_used(self):
        self.write("1970-01-24T02:33:20Z")
        out = HEALTH.storage_snapshot_metrics(self.metrics(62_500_000_000), NOW)
        self.assertEqual(out["storage_maintenance_snapshot_status"], "other_disk")
        self.assertEqual(out["storage_maintenance_snapshot_reason"], "snapshot_filesystem_size_differs")
        self.assertIsNone(out["storage_maintenance_recorder_percent"])
        self.assertIsNone(out["storage_maintenance_recorder_percent_source"])

    def test_live_database_is_the_numerator_whatever_the_snapshot(self):
        with open(self.database, "wb") as handle:
            handle.truncate(2_048_000_000)  # sparse: 0.2 % of the filesystem
        for observed, total, status in (("1970-01-24T02:33:20Z", 62_500_000_000, "other_disk"),
                                        ("1970-01-23T10:00:00Z", self.total, "stale"),
                                        (None, self.total, "missing")):
            with self.subTest(status=status):
                if observed is None:
                    self.status.unlink(missing_ok=True)
                else:
                    self.write(observed)
                out = HEALTH.storage_snapshot_metrics(self.metrics(total), NOW)
                self.assertEqual(out["storage_maintenance_snapshot_status"], status)
                self.assertEqual(out["storage_maintenance_recorder_percent"], 0.2)
                self.assertEqual(out["storage_maintenance_recorder_percent_source"], "live_database")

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


class ThrottlingReading(unittest.TestCase):
    """An unread throttling source is uncertainty, never a recovery (10/12/2026)."""

    def run_with(self, payload):
        with tempfile.TemporaryDirectory() as directory:
            status = Path(directory) / "status.json"
            if payload is not None:
                status.write_text(json.dumps(payload))
            failed = {"ok": False, "stdout": "", "stderr": "no /dev/vcio"}
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", status), patch.object(HEALTH, "run_command", lambda _cmd: failed):
                return HEALTH.throttling_metrics(NOW)

    def test_fresh_reading_is_ok_with_booleans(self):
        out = self.run_with({"throttled_hex": "0x50005", "collected_at": NOW - 30})
        self.assertEqual(out["throttling_status"], "ok")
        self.assertIs(out["under_voltage_now"], True)
        self.assertIs(out["frequency_capped_now"], False)

    def test_stale_missing_and_invalid_readings_leave_every_bit_unknown(self):
        for payload, status in (({"throttled_hex": "0x0", "collected_at": NOW - 3600}, "host_status_stale"),
                                (None, "host_status_missing"),
                                ({"throttled_hex": "zz", "collected_at": NOW}, "host_status_invalid")):
            with self.subTest(status=status):
                out = self.run_with(payload)
                self.assertEqual(out["throttling_status"], status)
                bits = {k: v for k, v in out.items() if k.endswith(("_now", "_occurred"))}
                self.assertEqual(len(bits), 8)
                self.assertTrue(all(value is None for value in bits.values()), bits)


# Real sample of the system SSD (12/12/2026) as written by scripts/host-ssd-smart/collect.py.
SSD_SAMPLE = {"measured_at": NOW - 120, "smart_passed": True, "model": "KINGSTON SNV3S500G", "firmware": "ETFKIN.8",
              "bridge": "rtl9210", "temperature_c": 40, "temperature_warning_c": None, "temperature_critical_c": None,
              "critical_warning": 0, "available_spare": 100, "available_spare_threshold": 10, "percentage_used": 0,
              "data_units_read": 313229, "data_units_written": 223709, "power_cycles": 9, "power_on_hours": 6,
              "unsafe_shutdowns": 7, "media_errors": 0, "num_err_log_entries": 0, "warning_temp_time": 0,
              "critical_comp_time": 0}


class SsdSmart(unittest.TestCase):
    """SSD health: values only from a valid sample, with the time the disk answered (12/12/2026)."""

    def run_with(self, payload, now=NOW):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ssd_smart.json"
            if payload is not None:
                path.write_text(json.dumps(payload) if not isinstance(payload, str) else payload)
            with patch.object(HEALTH, "SSD_SMART_PATH", path):
                return HEALTH.ssd_smart_metrics(now)

    def document(self, **changes):
        document = {"schema": 1, "source": "smartctl_nvme_sntrealtek", "valid_for_seconds": 600,
                    "attempt": {"at": NOW - 120, "status": "ok", "reason": None}, "sample": dict(SSD_SAMPLE),
                    "media_errors_increased": False, "media_errors_last_increase_at": None,
                    "media_errors_baseline": "continuous"}
        document.update(changes)
        return document

    def test_real_sample(self):
        out = self.run_with(self.document())
        self.assertEqual((out["system_disk_smart_status"], out["system_disk_smart_available"]), ("ok", True))
        self.assertEqual(out["system_disk_temperature_c"], 40)
        self.assertIsNone(out["system_disk_temperature_warning_c"])
        self.assertEqual(out["system_disk_data_written_tb"], 0.115)
        self.assertEqual((out["system_disk_percentage_used"], out["system_disk_available_spare"],
                          out["system_disk_available_spare_threshold"]), (0, 100, 10))
        self.assertEqual((out["system_disk_media_errors"], out["system_disk_media_errors_increased"]), (0, False))
        self.assertEqual((out["system_disk_power_on_hours"], out["system_disk_unsafe_shutdowns"]), (6, 7))
        self.assertEqual(out["system_disk_smart_measured_at"], HEALTH._iso(NOW - 120))
        self.assertEqual(out["system_disk_smart_age_seconds"], 120)
        self.assertNotIn("system_disk_data_units_written", out)

    def test_missing_field_is_none_never_zero(self):
        sample = dict(SSD_SAMPLE)
        del sample["percentage_used"]
        sample["temperature_c"] = None
        out = self.run_with(self.document(sample=sample))
        self.assertEqual(out["system_disk_smart_status"], "ok")
        self.assertIsNone(out["system_disk_percentage_used"])
        self.assertIsNone(out["system_disk_temperature_c"])
        self.assertEqual(out["system_disk_available_spare"], 100)

    def test_stale_sample_publishes_no_value_and_keeps_its_time(self):
        out = self.run_with(self.document(), now=NOW + 600)
        self.assertEqual((out["system_disk_smart_status"], out["system_disk_smart_reason"]),
                         ("stale", "ssd_smart_sample_stale"))
        self.assertFalse(out["system_disk_smart_available"])
        self.assertIsNone(out["system_disk_temperature_c"])
        self.assertIsNone(out["system_disk_media_errors"])
        self.assertEqual(out["system_disk_smart_measured_at"], HEALTH._iso(NOW - 120))
        self.assertEqual(out["system_disk_smart_age_seconds"], 720)

    def test_failed_read_unsupported_and_missing_file(self):
        failed = self.run_with(self.document(attempt={"at": NOW - 10, "status": "failed", "reason": "smartctl_timeout"}))
        self.assertEqual((failed["system_disk_smart_status"], failed["system_disk_smart_reason"]), ("failed", "smartctl_timeout"))
        self.assertIsNone(failed["system_disk_temperature_c"])
        self.assertEqual(failed["system_disk_smart_measured_at"], HEALTH._iso(NOW - 120), "old sample time, not renewed")
        unsupported = self.run_with({"schema": 1, "source": "smartctl_nvme_sntrealtek", "valid_for_seconds": 600,
                                     "attempt": {"at": NOW, "status": "unsupported", "reason": "nvme_health_log_not_passed"}})
        self.assertEqual(unsupported["system_disk_smart_status"], "unsupported")
        self.assertIsNone(unsupported["system_disk_smart_measured_at"])
        self.assertEqual(self.run_with(None)["system_disk_smart_reason"], "ssd_smart_file_missing")
        self.assertEqual(self.run_with("{not json")["system_disk_smart_reason"], "ssd_smart_file_unreadable")
        self.assertEqual(self.run_with({"schema": 2})["system_disk_smart_reason"], "ssd_smart_file_invalid")
        keys = set(self.run_with(self.document()))
        for out in (failed, unsupported, self.run_with(None)):
            self.assertEqual(set(out), keys)
            self.assertFalse(out["system_disk_smart_available"])

    def test_media_error_increase_and_threshold_are_passed(self):
        sample = dict(SSD_SAMPLE, media_errors=3, temperature_warning_c=83)
        out = self.run_with(self.document(sample=sample, media_errors_increased=True,
                                          media_errors_last_increase_at=NOW - 120))
        self.assertTrue(out["system_disk_media_errors_increased"])
        self.assertEqual(out["system_disk_media_errors_last_increase_at"], HEALTH._iso(NOW - 120))
        self.assertEqual(out["system_disk_temperature_warning_c"], 83)

    def test_package_entities_follow_the_producer(self):
        for unique_id in ("raspberry_pi_system_disk_temperature", "raspberry_pi_system_disk_media_errors",
                          "raspberry_pi_system_disk_wear", "raspberry_pi_system_disk_spare",
                          "raspberry_pi_system_disk_data_written", "raspberry_pi_system_disk_power_on_hours",
                          "raspberry_pi_system_disk_unsafe_shutdowns", "raspberry_pi_system_disk_smart_critical"):
            with self.subTest(entity=unique_id):
                block = PACKAGE[PACKAGE.index("unique_id: " + unique_id + "\n"):]
                block = block[:block.find("\n      - name:")]
                self.assertIn("'system_disk_smart_available') == true", block)
                self.assertIn("measured_at:", block)
                self.assertNotIn("severity", block, "no alert for lifetime counters or SMART state")
        for name in ("sistema.yaml", "en/sistema.yaml"):
            text = (Path(__file__).parents[1] / "dashboards" / name).read_text(encoding="utf-8")
            for entity in ("sensor.raspberry_pi_system_disk_temperature", "sensor.raspberry_pi_system_disk_smart",
                           "binary_sensor.raspberry_pi_system_disk_smart_critical", "sensor.raspberry_pi_system_disk_wear"):
                self.assertIn("entity: " + entity + "\n", text)
            start = text.index("Saúde do SSD (SMART)" if name == "sistema.yaml" else "SSD health (SMART)")
            section = text[start:text.index("\n      - type: grid\n", start)]
            self.assertNotIn("age_seconds", section)
            self.assertNotIn("severity", section)
            # Temperature, alerts and wear in view; the collection state, spare and lifetime counters in details.
            details = section.index("- type: entities")
            for entity in ("temperature", "smart_critical", "media_errors", "wear"):
                self.assertLess(section.index("entity: " + ("binary_sensor" if entity == "smart_critical" else "sensor")
                                              + ".raspberry_pi_system_disk_" + entity + "\n"), details, entity)
            for entity in ("spare", "data_written", "power_on_hours", "unsafe_shutdowns"):
                self.assertGreater(section.index("entity: sensor.raspberry_pi_system_disk_" + entity + "\n"), details, entity)
            # Tiles never print a raw boolean, and the read reason shows only when the read is not ok.
            self.assertNotIn("- increased_since_last_valid\n", section)
            self.assertIn("- last_increase_at\n", section)
            reason = section.index("attribute: reason\n")
            self.assertIn("state_not: ok\n", section[section.rindex("- type: conditional", 0, reason):reason])

    def test_critical_warning_bits_use_the_libnvme_names(self):
        self.assertEqual(self.run_with(self.document())["system_disk_critical_warning_flags"], [])
        sample = dict(SSD_SAMPLE, critical_warning=0b1010)
        out = self.run_with(self.document(sample=sample))
        self.assertEqual(out["system_disk_critical_warning_flags"], ["temperature", "media_read_only"])
        sample = dict(SSD_SAMPLE, critical_warning=0b1000001)
        self.assertEqual(self.run_with(self.document(sample=sample))["system_disk_critical_warning_flags"],
                         ["spare", "reserved_bits"])
        stale = self.run_with(self.document(sample=sample), now=NOW + 600)
        self.assertIsNone(stale["system_disk_critical_warning_flags"])


PACKAGE = (Path(__file__).parents[1] / "packages" / "raspberry_pi_system_health.yaml").read_text(encoding="utf-8")
MACRO = (Path(__file__).parents[1] / "custom_templates" / "raspberry_health.jinja").read_text(encoding="utf-8")


def entity_block(unique_id):
    start = PACKAGE.index("unique_id: " + unique_id + "\n")
    end = PACKAGE.find("\n      - name:", start)
    return PACKAGE[start:end if end > 0 else len(PACKAGE)]


class AlertContract(unittest.TestCase):
    """Unread sources keep the last confirmed alert state; "normal" needs every source read."""

    def test_unread_source_keeps_last_confirmed_state(self):
        for unique_id in ("raspberry_pi_hardware_warning", "raspberry_pi_hardware_critical",
                          "raspberry_pi_power_supply_limited", "raspberry_pi_system_disk_errors",
                          "raspberry_pi_pmic_temperature_warning"):
            with self.subTest(entity=unique_id):
                block = entity_block(unique_id)
                self.assertIn("this.state == 'on'", block)
                self.assertIn("this.state in ['on', 'off']", block)

    def test_recovery_is_only_a_confirmed_on_to_off(self):
        recovery = PACKAGE[PACKAGE.index("id: raspberry_pi_health_recovery_notification"):]
        self.assertIn('from: "on"\n        to: "off"', recovery[:2500])

    def test_health_summary_is_incomplete_without_canonical_sources(self):
        block = entity_block("raspberry_pi_health")
        self.assertIn("import missing_sources", block)
        self.assertIn("incomplete", block)
        self.assertIn("partial_metrics", block)
        for source, good in (("system_disk_status", "identified"), ("system_disk_io_status", "ok"),
                             ("power_supply_status", "'full', 'limited'"), ("pmic_status", "ok"),
                             ("kernel_storage_status", "ok"), ("throttling_status", "ok")):
            self.assertIn(source, MACRO)
            self.assertIn(good, MACRO)

    def test_missing_sources_macro_renders(self):
        try:
            import jinja2
        except ImportError:
            self.skipTest("jinja2 unavailable")
        attributes = {"system_disk_status": "identified", "system_disk_io_status": "first_sample",
                      "power_supply_status": "full", "pmic_status": "ok", "kernel_storage_status": "ok",
                      "throttling_status": "host_status_stale"}
        env = jinja2.Environment(loader=jinja2.DictLoader({"raspberry_health.jinja": MACRO}),
                                 extensions=["jinja2.ext.do"])
        env.globals.update(state_attr=lambda _e, key: attributes.get(key),
                           states=lambda entity: "observed" if entity == "sensor.raspberry_pi_memory_pressure" else "ok")
        env.filters["to_json"] = lambda value: json.dumps(value)
        out = env.from_string("{% from 'raspberry_health.jinja' import missing_sources %}{{ missing_sources() }}").render()
        self.assertEqual(json.loads(out), ["system_disk_io:first_sample", "throttling:host_status_stale"])
        attributes.update(system_disk_io_status="ok", throttling_status="ok")
        self.assertEqual(json.loads(env.from_string("{% from 'raspberry_health.jinja' import missing_sources %}{{ missing_sources() }}").render()), [])


class SistemaDashboardContract(unittest.TestCase):
    """The Sistema dashboard shows canonical states; it never classifies Raspberry metrics itself."""

    def test_raspberry_gauges_have_no_local_thresholds(self):
        for name in ("sistema.yaml", "en/sistema.yaml"):
            text = (Path(__file__).parents[1] / "dashboards" / name).read_text(encoding="utf-8")
            for entity in ("raspberry_pi_cpu_temperature", "raspberry_pi_cpu_usage", "raspberry_pi_memory_usage",
                           "raspberry_pi_swap_usage", "raspberry_pi_storage_usage", "raspberry_pi_load_5m"):
                with self.subTest(dashboard=name, entity=entity):
                    start = text.index("entity: sensor." + entity + "\n                name:")
                    card = text[start:text.find("- type:", start)]
                    self.assertNotIn("severity", card)

    def test_canonical_reasons_are_shown(self):
        text = (Path(__file__).parents[1] / "custom_templates" / "diagnostics.jinja").read_text(encoding="utf-8")
        for attribute in ("classification_reason", "missing_sources", "throttling_status", "numerator_source",
                          "snapshot_status", "history_reason"):
            self.assertIn(f"'{attribute}')", text)


if __name__ == "__main__":
    unittest.main()
