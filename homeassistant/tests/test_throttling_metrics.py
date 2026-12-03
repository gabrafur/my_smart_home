import importlib.util
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).parents[1] / "tools" / "raspberry_pi_health.py"
SPEC = importlib.util.spec_from_file_location("raspberry_pi_health_throttling", MODULE_PATH)
assert SPEC and SPEC.loader
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)

NO_DEVICE = {"ok": False, "stdout": "", "stderr": "no firmware device", "returncode": None}


class ThrottlingMetricsTests(unittest.TestCase):
    def run_with_file(self, payload, now=1_000_000.0, command=NO_DEVICE):
        with tempfile.TemporaryDirectory() as directory:
            status = Path(directory) / "status.json"
            if payload is not None:
                status.write_text(payload if isinstance(payload, str) else json.dumps(payload))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", status), \
                 patch.object(HEALTH, "run_command", return_value=command):
                return HEALTH.throttling_metrics(now)

    def test_container_vcgencmd_wins_when_it_works(self):
        metrics = self.run_with_file(None, command={"ok": True, "stdout": "throttled=0x50005", "stderr": "", "returncode": 0})
        self.assertEqual(metrics["throttling_source"], "vcgencmd")
        self.assertTrue(metrics["under_voltage_now"])
        self.assertTrue(metrics["under_voltage_occurred"])

    def test_fresh_host_collector_value_supplies_the_bits(self):
        metrics = self.run_with_file({"throttled_hex": "0x80000", "collected_at": 1_000_000.0 - 60})
        self.assertEqual(metrics["throttling_source"], "host_collector")
        self.assertEqual(metrics["throttled_hex"], "0x80000")
        self.assertTrue(metrics["soft_temperature_limit_occurred"])
        self.assertFalse(metrics["under_voltage_now"])
        self.assertFalse(metrics["vcgencmd_available"])

    def test_stale_missing_or_invalid_host_value_stays_unknown(self):
        cases = {
            "host_status_stale": {"throttled_hex": "0x0", "collected_at": 1_000_000.0 - 301},
            "host_status_invalid": {"throttled_hex": "80000", "collected_at": 1_000_000.0},
            "host_status_unreadable": "{not json",
            "host_status_missing": None,
        }
        for reason, payload in cases.items():
            with self.subTest(reason=reason):
                metrics = self.run_with_file(payload)
                self.assertEqual(metrics["throttling_source"], reason)
                self.assertIsNone(metrics["throttled_hex"])
                self.assertFalse(metrics["throttling_occurred"])

    def test_future_timestamp_is_not_fresh(self):
        metrics = self.run_with_file({"throttled_hex": "0x0", "collected_at": time.time() + 3600}, now=time.time())
        self.assertEqual(metrics["throttling_source"], "host_status_stale")


if __name__ == "__main__":
    unittest.main()
