"""Validate the Home Assistant bridge for the native FAN observations."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location(
    "raspberry_pi_health_fan", Path(__file__).parents[1] / "tools/raspberry_pi_health.py")
assert SPEC and SPEC.loader
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)

NOW = 2_000_000
BOOT = "a4ed31df-b808-4738-95e7-6c93bb758784"
BASE = {"throttled_hex": "0x0", "collected_at": NOW - 30, "schema": 2}
READING = {"status": "spinning", "coverage": "complete", "reason": "fan_rotation_measured",
           "source": "linux_sysfs_pwm_fan", "rpm": 3600, "collected_at": NOW - 29,
           "boot_at": NOW - 5000, "pwm_raw": 125, "pwm_enable": 1, "expected_pwm_raw": 125,
           "cooling_state": 2, "max_cooling_state": 4, "valid_samples": 1, "_boot_id": BOOT,
           "_continuity": {"boot_id": BOOT}, "unexpected": "/private/path", "demand": "active",
           "recovery_pending": False}


class FanMetrics(unittest.TestCase):
    def sample(self, payload, now=NOW, boot=BOOT):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            proc = root / "sys/kernel/random"
            proc.mkdir(parents=True)
            if boot:
                (proc / "boot_id").write_text(boot)
            status = root / "status.json"
            if payload is not None:
                status.write_text(json.dumps(payload))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", status), patch.object(HEALTH, "PROC_ROOT", root):
                return HEALTH.board_fan_metrics(now)

    def test_current_measurement_keeps_source_and_hides_private_evidence(self):
        result = self.sample({**BASE, "board_fan": READING})
        self.assertEqual(result["board_fan_status"], "spinning")
        self.assertEqual(result["board_fan_coverage"], "complete")
        self.assertEqual(result["board_fan_rpm"], 3600)
        self.assertEqual(result["board_fan_pwm_raw"], 125)
        self.assertEqual(result["board_fan_expected_pwm_raw"], 125)
        self.assertEqual(result["board_fan_source"], "linux_sysfs_pwm_fan")
        self.assertEqual(result["board_fan_demand"], "active")
        self.assertFalse(result["board_fan_recovery_pending"])
        self.assertTrue(result["board_fan_collected_at"].endswith("+00:00"))
        self.assertTrue(result["board_fan_boot_at"].endswith("+00:00"))
        self.assertIsNone(result["board_fan_demand_without_rpm_seconds"])
        self.assertNotIn(BOOT, json.dumps(result))
        self.assertNotIn("/private/path", json.dumps(result))

    def test_expected_idle_and_sustained_zero_keep_measured_zero(self):
        for state, reason, pwm, duration, count in [
            ("idle", "zero_rpm_at_idle", 0, None, 1),
            ("sustained_no_rpm_with_demand", "zero_rpm_with_sustained_demand", 125, 121, 3),
        ]:
            payload = {**BASE, "board_fan": {**READING, "status": state, "reason": reason,
                       "rpm": 0, "pwm_raw": pwm, "demand_without_rpm_seconds": duration, "valid_samples": count,
                       "demand": "active" if pwm else "idle", "recovery_pending": True}}
            result = self.sample(payload)
            self.assertEqual((result["board_fan_status"], result["board_fan_rpm"]), (state, 0))
            self.assertEqual(result["board_fan_demand_without_rpm_seconds"], duration)
            self.assertEqual(result["board_fan_valid_samples"], count)
            self.assertTrue(result["board_fan_recovery_pending"])

    def test_missing_stale_and_prior_boot_do_not_echo_measurement(self):
        payload = {**BASE, "board_fan": READING}
        for value, now, boot, reason in [
            (None, NOW, BOOT, "host_status_missing"),
            (BASE, NOW, BOOT, "fan_section_absent"),
            (payload, NOW + 130, BOOT, "fan_sample_stale"),
            (payload, NOW, "d9ed31df-b808-4738-95e7-6c93bb758784", "fan_boot_changed"),
            (payload, NOW, None, "fan_boot_unconfirmed"),
        ]:
            with self.subTest(reason=reason):
                result = self.sample(value, now, boot)
                self.assertEqual((result["board_fan_status"], result["board_fan_reason"]), ("unknown", reason))
                self.assertIsNone(result["board_fan_rpm"])
                self.assertIsNone(result["board_fan_demand_without_rpm_seconds"])
                self.assertIsNone(result["board_fan_recovery_pending"])
        self.assertIsNotNone(self.sample(payload, NOW + 3600)["board_fan_collected_at"])

    def test_stable_partial_and_bad_payloads(self):
        part = {**READING, "status": "unknown", "reason": "tachometer_unavailable", "coverage": "partial",
                "rpm": False}
        result = self.sample({**BASE, "board_fan": part})
        self.assertEqual((result["board_fan_status"], result["board_fan_coverage"]), ("unknown", "partial"))
        self.assertIsNone(result["board_fan_rpm"])
        self.assertEqual(result["board_fan_pwm_raw"], 125)
        part["reason"] = "/private/path"
        result = self.sample({**BASE, "board_fan": part})
        self.assertEqual(result["board_fan_reason"], "fan_sample_invalid")
        self.assertIsNone(result["board_fan_pwm_raw"])


if __name__ == "__main__":
    unittest.main()
