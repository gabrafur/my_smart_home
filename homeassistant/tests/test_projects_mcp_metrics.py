import importlib.util
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1] / "tools" / "raspberry_pi_health.py"
SPEC = importlib.util.spec_from_file_location("raspberry_pi_health", SOURCE)
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)
NOW = 1_800_000_000


class ProjectsMcpMetricsTest(unittest.TestCase):
    def read(self, sample, *, source_age=12, unit_age=None):
        observed = datetime.fromtimestamp(NOW - (source_age if unit_age is None else unit_age), timezone.utc).isoformat()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "status.json"
            path.write_text(json.dumps({"throttled_hex": "0x0", "collected_at": NOW - source_age,
                                      "projects_mcp": {**sample, "collected_at": observed}}))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", path):
                return HEALTH.projects_mcp_metrics(NOW)

    def test_only_fixed_unit_fields_reach_home_assistant(self):
        sample = {"status": "units_active", "reason": "required_and_enabled_units_active",
                  "coverage": "systemd_units_only", "chatgpt": "active", "claude": "disabled",
                  "local": "active", "socket": "active", "unrelated": {"connection": "private"}}
        result = self.read(sample)
        self.assertEqual(result["status"], "units_active")
        self.assertEqual(result["claude"], "disabled")
        self.assertEqual(result["coverage"], "systemd_units_only")
        self.assertNotIn("unrelated", result)
        sample["claude"] = {"connection": "private"}
        result = self.read(sample)
        self.assertEqual(result["reason"], "mcp_unit_observation_invalid")
        self.assertIsNone(result["chatgpt"])

    def test_stale_or_future_observations_have_no_unit_states(self):
        for kwargs, reason in [({"source_age": 151}, "host_status_stale"),
                               ({"unit_age": -1}, "mcp_sample_clock_invalid")]:
            result = self.read({}, **kwargs)
            self.assertEqual((result["status"], result["reason"]), ("partial", reason))
            self.assertIsNone(result["socket"])


class HostPackagesMetricsTest(unittest.TestCase):
    def read(self, part, age=12):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "status.json"
            path.write_text(json.dumps({"throttled_hex": "0x0", "collected_at": NOW - age, **({"host_packages": part} if part else {})}))
            with patch.object(HEALTH, "THROTTLING_STATUS_PATH", path):
                return HEALTH.host_packages_metrics(NOW)

    def test_count_version_and_check_reach_home_assistant(self):
        checked = datetime.fromtimestamp(NOW - 3600, timezone.utc).isoformat()
        result = self.read({"status": "ok", "reason": None, "pending": 2, "checked_at": checked, "dietpi": "10.10.2",
                            "dietpi_available": "10.11", "reboot_required": True, "names": ["private"]})
        self.assertEqual((result["pending"], result["dietpi"], result["dietpi_available"], result["reboot_required"], result["checked_at"]),
                         (2, "10.10.2", "10.11", True, checked))
        self.assertNotIn("names", result)

    def test_missing_stale_partial_or_invalid_is_never_zero(self):
        for part, age in ((None, 12), ({"status": "ok", "pending": 0}, 151), ({"status": "partial", "reason": "package_check_stale", "pending": 0}, 12),
                          ({"status": "ok", "pending": "2"}, 12), ({"status": "ok", "pending": True}, 12)):
            self.assertIsNone(self.read(part, age)["pending"])


if __name__ == "__main__":
    unittest.main()
