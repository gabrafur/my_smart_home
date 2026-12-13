import importlib.util
import json
import tempfile
import time
import unittest
from datetime import datetime, timezone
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

    def test_active_cause_uses_only_current_firmware_bits(self):
        cases = {
            "0x80008": ("thermal", "critical"),
            "0x8": ("thermal", "critical"),
            "0x1": ("undervoltage", "critical"),
            "0x90009": ("thermal_and_undervoltage", "critical"),
            "0x4": ("undetermined", "critical"),
            "0x2": ("undetermined", "critical"),
            "0x80000": ("none", "normal"),
            "0x10000": ("none", "normal"),
            "0x0": ("none", "normal"),
        }
        for value, (cause, health) in cases.items():
            with self.subTest(value=value):
                metrics = self.run_with_file({"throttled_hex": value, "collected_at": 1_000_000.0 - 60})
                self.assertEqual(metrics["throttling_active_cause"], cause)
                self.assertEqual(HEALTH.health_from(metrics)[0], health)

    def test_old_hex_and_current_temperature_have_independent_evidence_clocks(self):
        flags_time = datetime(2000, 1, 1, 4, 1, 50, tzinfo=timezone.utc)
        cpu_time = datetime(2000, 1, 1, 15, 2, 51, tzinfo=timezone.utc)
        metrics = self.run_with_file(
            {"throttled_hex": "0x80000", "collected_at": flags_time.timestamp()}, now=cpu_time.timestamp()
        )
        metrics.update(cpu_temperature_c=60.6, collected_at=cpu_time.isoformat())
        self.assertEqual(metrics["throttling_status"], "host_status_stale")
        self.assertEqual(metrics["throttling_collected_at"], flags_time.isoformat())
        self.assertEqual(metrics["throttling_last_observed_hex"], "0x80000")
        self.assertEqual(metrics["cpu_temperature_c"], 60.6)
        self.assertIsNone(metrics["throttled_hex"])
        self.assertIsNone(metrics["throttling_active_cause"])
        for flag in ("under_voltage", "frequency_capped", "throttled", "soft_temperature_limit"):
            self.assertIsNone(metrics[f"{flag}_now"])
        event = HEALTH.throttling_event_metrics({}, cpu_time.timestamp(), metrics, "boot-a")
        self.assertIsNone(event["throttling_event_recent"])
        self.assertIsNone(event["throttling_event_cause"])
        health, _ = HEALTH.health_from(metrics | event)
        self.assertEqual(health, "incomplete")
        self.assertEqual(HEALTH.health_from(metrics | event | {"cpu_temperature_c": 83})[0], "critical")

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
                self.assertIsNone(metrics["throttling_occurred"])

    def test_future_timestamp_is_not_fresh(self):
        metrics = self.run_with_file({"throttled_hex": "0x0", "collected_at": time.time() + 3600}, now=time.time())
        self.assertEqual(metrics["throttling_source"], "host_status_stale")



def sticky(value, status="ok", uptime=86_400, collected_at=None):
    """Throttling metrics as throttling_metrics() returns them for a fresh reading of value."""
    names = HEALTH.STICKY_THROTTLING_BITS
    metrics = {f"{name}_occurred": bool(value & (1 << bit)) for name, bit in zip(names, range(16, 20))}
    if status != "ok":
        metrics = {key: None for key in metrics}
    return dict(metrics, throttling_status=status, uptime_seconds=uptime, throttling_collected_at=collected_at)


class ThrottlingEventWindowTests(unittest.TestCase):
    """A sticky "occurred" bit is a warning only in the hour after it is first seen in a boot."""

    NOW = 2_000_000.0

    def test_new_bit_is_recent_for_one_hour_then_history(self):
        state = {}
        self.assertFalse(HEALTH.throttling_event_metrics(state, self.NOW, sticky(0), "boot-a")["throttling_event_recent"])
        first = HEALTH.throttling_event_metrics(state, self.NOW + 60, sticky(0x80000), "boot-a")
        self.assertTrue(first["throttling_event_recent"])
        self.assertEqual(first["throttling_event_cause"], "thermal")
        self.assertEqual(first["throttling_event_first_seen_at"], "1970-01-24T03:34:20+00:00")
        later = HEALTH.throttling_event_metrics(state, self.NOW + 60 + 3599, sticky(0x80000), "boot-a")
        self.assertTrue(later["throttling_event_recent"])
        aged = HEALTH.throttling_event_metrics(state, self.NOW + 60 + 3600, sticky(0x80000), "boot-a")
        self.assertFalse(aged["throttling_event_recent"])
        self.assertEqual(aged["throttling_event_cause"], "none")
        self.assertEqual(aged["throttling_event_first_seen_at"], first["throttling_event_first_seen_at"])

    def test_another_bit_after_an_aged_one_is_a_new_event(self):
        state = {}
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0), "boot-a")
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0x80000), "boot-a")
        result = HEALTH.throttling_event_metrics(state, self.NOW + 7200, sticky(0x90000), "boot-a")
        self.assertTrue(result["throttling_event_recent"])
        self.assertEqual(result["throttling_event_cause"], "undervoltage")

    def test_recent_sticky_bits_can_prove_both_causes_using_producer_time(self):
        state = {}
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0), "boot-a")
        collected_at = datetime.fromtimestamp(self.NOW + 30, timezone.utc).isoformat()
        result = HEALTH.throttling_event_metrics(
            state, self.NOW + 60, sticky(0x90000, collected_at=collected_at), "boot-a"
        )
        self.assertTrue(result["throttling_event_recent"])
        self.assertEqual(result["throttling_event_cause"], "thermal_and_undervoltage")
        self.assertEqual(result["throttling_event_first_seen_at"], collected_at)

    def test_bit_already_set_without_record_in_an_old_boot_is_history(self):
        state = {}
        result = HEALTH.throttling_event_metrics(state, self.NOW, sticky(0x80000, uptime=7200), "boot-a")
        self.assertFalse(result["throttling_event_recent"])
        self.assertIsNone(result["throttling_event_first_seen_at"])
        again = HEALTH.throttling_event_metrics(state, self.NOW + 60, sticky(0x80000, uptime=7260), "boot-a")
        self.assertFalse(again["throttling_event_recent"])

    def test_bit_already_set_in_a_young_boot_is_recent(self):
        result = HEALTH.throttling_event_metrics({}, self.NOW, sticky(0x10000, uptime=300), "boot-a")
        self.assertTrue(result["throttling_event_recent"])

    def test_new_boot_discards_the_previous_record(self):
        state = {}
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0x80000, uptime=7200), "boot-a")
        result = HEALTH.throttling_event_metrics(state, self.NOW + 60, sticky(0x80000, uptime=60), "boot-b")
        self.assertTrue(result["throttling_event_recent"])
        self.assertEqual(state["throttling_events"]["boot_id"], "boot-b")

    def test_unread_reading_or_boot_identity_is_null_and_keeps_the_record(self):
        state = {}
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0), "boot-a")
        HEALTH.throttling_event_metrics(state, self.NOW, sticky(0x80000), "boot-a")
        kept = json.dumps(state)
        for metrics, boot_id in ((sticky(0, status="host_status_stale"), "boot-a"), (sticky(0x80000), None)):
            with self.subTest(status=metrics["throttling_status"], boot_id=boot_id):
                result = HEALTH.throttling_event_metrics(state, self.NOW + 60, metrics, boot_id)
                self.assertIsNone(result["throttling_event_recent"])
                self.assertEqual(json.dumps(state), kept)

    def test_health_warns_only_for_a_recent_event_and_stays_critical_while_active(self):
        base = {"throttling_status": "ok", "soft_temperature_limit_occurred": True}
        self.assertEqual(HEALTH.health_from(dict(base, throttling_event_recent=False))[0], "normal")
        self.assertEqual(HEALTH.health_from(dict(base, throttling_event_recent=True))[0], "warning")
        active = dict(base, throttling_event_recent=False, throttling_active_cause="thermal")
        self.assertEqual(HEALTH.health_from(active)[0], "critical")

if __name__ == "__main__":
    unittest.main()
