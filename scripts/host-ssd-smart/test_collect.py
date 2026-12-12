"""Regression for the read-only system SSD health collector (scripts/host-ssd-smart/collect.py)."""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ssd_collect", HERE / "collect.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)

# Real read of the system SSD (12/12/2026) through the RTL9210 bridge, without identifiers.
REAL = {
    "smartctl": {"exit_status": 0},
    "device": {"name": "/dev/sda", "type": "sntrealtek", "protocol": "NVMe"},
    "model_name": "KINGSTON SNV3S500G", "firmware_version": "ETFKIN.8",
    "serial_number": "NOT-A-REAL-SERIAL",
    "nvme_namespaces": [{"id": 1, "eui64": {"oui": 1, "ext_id": 2}}],
    "smart_status": {"passed": True, "nvme": {"value": 0}},
    "temperature": {"current": 40},
    "nvme_smart_health_information_log": {
        "critical_warning": 0, "temperature": 40, "available_spare": 100, "available_spare_threshold": 10,
        "percentage_used": 0, "data_units_read": 313229, "data_units_written": 223709, "host_reads": 6554043,
        "host_writes": 3664133, "controller_busy_time": 19, "power_cycles": 9, "power_on_hours": 6,
        "unsafe_shutdowns": 7, "media_errors": 0, "num_err_log_entries": 0, "warning_temp_time": 0,
        "critical_comp_time": 0, "temperature_sensors": [40, 46]},
}


class Collector(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        target = os.path.join(self.tmp.name, "ssd_smart.json")
        for name, value in (("TARGET_DIR", self.tmp.name), ("TARGET", target)):
            patcher = mock.patch.object(collect, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.disk = mock.patch.object(collect, "system_disk", return_value=("sda", "0bda", "9210"))
        self.disk.start()
        self.addCleanup(self.disk.stop)

    def run_with(self, data, reason=None):
        with mock.patch.object(collect, "run_smartctl", return_value=(data, reason)) as smart:
            document = collect.collect(now=1797092316.0)
        body = json.dumps(document, sort_keys=True)
        with open(collect.TARGET, "w", encoding="utf-8") as handle:
            handle.write(body)
        return document, smart, body

    def test_real_sample_is_sanitized_and_complete(self):
        document, smart, body = self.run_with(REAL)
        smart.assert_called_once_with("sntrealtek")
        self.assertEqual(document["attempt"]["status"], "ok")
        sample = document["sample"]
        self.assertEqual(sample["temperature_c"], 40, "composite temperature, not sensor 2 (46)")
        self.assertIsNone(sample["temperature_warning_c"], "the SSD reports no thermal threshold")
        self.assertEqual((sample["percentage_used"], sample["available_spare"], sample["available_spare_threshold"]),
                         (0, 100, 10))
        self.assertEqual((sample["media_errors"], sample["unsafe_shutdowns"], sample["power_on_hours"]), (0, 7, 6))
        self.assertEqual(sample["data_units_written"], 223709)
        self.assertTrue(sample["smart_passed"])
        self.assertEqual(sample["bridge"], "rtl9210")
        self.assertEqual(document["valid_for_seconds"], 600)
        for secret in ("serial", "NOT-A-REAL-SERIAL", "eui64", "wwn", "nguid", "temperature_sensors"):
            self.assertNotIn(secret, body)
        self.assertEqual(document["media_errors_baseline"], "first_sample")
        self.assertIsNone(document["media_errors_increased"])

    def test_thermal_threshold_is_kept_when_reported(self):
        data = dict(REAL, nvme_composite_temperature_threshold={"warning": 83, "critical": 85})
        sample = self.run_with(data)[0]["sample"]
        self.assertEqual((sample["temperature_warning_c"], sample["temperature_critical_c"]), (83, 85))

    def test_missing_field_is_none_never_zero(self):
        log = dict(REAL["nvme_smart_health_information_log"])
        del log["percentage_used"]
        log["temperature"] = "hot"
        sample = self.run_with(dict(REAL, nvme_smart_health_information_log=log))[0]["sample"]
        self.assertIsNone(sample["percentage_used"])
        self.assertIsNone(sample["temperature_c"])
        self.assertEqual(sample["available_spare"], 100)

    def test_failed_read_keeps_the_old_sample_time(self):
        first = self.run_with(REAL)[0]
        measured = first["sample"]["measured_at"]
        second = self.run_with(None, "smartctl_timeout")[0]
        self.assertEqual(second["attempt"], {"at": 1797092316.0, "status": "failed", "reason": "smartctl_timeout"})
        self.assertEqual(second["sample"]["measured_at"], measured, "a failed read never renews the sample")

    def test_bridge_without_health_log_is_unsupported(self):
        document = self.run_with({"smartctl": {"exit_status": 0}, "device": {"protocol": "SCSI"}})[0]
        self.assertEqual(document["attempt"], {"at": 1797092316.0, "status": "unsupported",
                                               "reason": "nvme_health_log_not_passed"})
        self.assertNotIn("sample", document)

    def test_other_disk_or_bridge_is_never_read(self):
        with mock.patch.object(collect, "system_disk", return_value=("sdb", "0bda", "9210")), \
                mock.patch.object(collect, "run_smartctl") as smart:
            self.assertEqual(collect.collect()["attempt"]["reason"], "system_disk_not_granted_device")
        smart.assert_not_called()
        with mock.patch.object(collect, "system_disk", return_value=("sda", "152d", "0583")), \
                mock.patch.object(collect, "run_smartctl") as smart:
            self.assertEqual(collect.collect()["attempt"]["reason"], "usb_bridge_not_supported")
        smart.assert_not_called()

    def test_media_error_increase_is_reported_and_remembered(self):
        self.run_with(REAL)
        self.assertFalse(self.run_with(REAL)[0]["media_errors_increased"])
        log = dict(REAL["nvme_smart_health_information_log"], media_errors=2)
        grown = self.run_with(dict(REAL, nvme_smart_health_information_log=log))[0]
        self.assertTrue(grown["media_errors_increased"])
        at = grown["media_errors_last_increase_at"]
        self.assertIsNotNone(at)
        steady = self.run_with(dict(REAL, nvme_smart_health_information_log=log))[0]
        self.assertFalse(steady["media_errors_increased"])
        self.assertEqual(steady["media_errors_last_increase_at"], at)
        other = dict(REAL, model_name="OTHER SSD", nvme_smart_health_information_log=log)
        self.assertEqual(self.run_with(other)[0]["media_errors_baseline"], "disk_changed")

    def test_smartctl_command_and_errors(self):
        class Result:
            returncode, stdout = 0, json.dumps(REAL).encode()
        with mock.patch.object(collect.subprocess, "run", return_value=Result()) as run:
            data, reason = collect.run_smartctl("sntrealtek")
        command = run.call_args.args[0]
        self.assertEqual(command[5:], [collect.SMARTCTL, "-j", "-d", "sntrealtek", "-i", "-H", "-c", "-A",
                                       "-l", "error", "/dev/sda"])
        self.assertEqual(run.call_args.kwargs["timeout"], 30)
        for forbidden in ("-t", "-s", "-X", "--test", "-o", "-S"):
            self.assertNotIn(forbidden, command)
        self.assertIsNone(reason)
        Result.stdout = json.dumps({"smartctl": {"exit_status": 2}}).encode()
        with mock.patch.object(collect.subprocess, "run", return_value=Result()):
            self.assertEqual(collect.run_smartctl("sntrealtek"), (None, "smartctl_open_failed"))
        with mock.patch.object(collect.subprocess, "run", side_effect=collect.subprocess.TimeoutExpired("x", 30)):
            self.assertEqual(collect.run_smartctl("sntrealtek"), (None, "smartctl_timeout"))

    def test_unit_is_confined_to_the_raw_io_capability(self):
        unit = (HERE / "raspberry-ssd-smart.service").read_text()
        self.assertIn("CapabilityBoundingSet=CAP_SYS_RAWIO\n", unit)
        self.assertIn("DeviceAllow=/dev/sda rw\n", unit)
        self.assertIn("PrivateNetwork=yes\n", unit)
        self.assertIn("ReadWritePaths=/mnt/data/docker/homeassistant/.throttling-status\n", unit)
        self.assertIn("OnUnitActiveSec=5min", (HERE / "raspberry-ssd-smart.timer").read_text())


if __name__ == "__main__":
    unittest.main()
