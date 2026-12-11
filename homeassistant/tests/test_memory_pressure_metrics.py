import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "tools" / "raspberry_pi_health.py"
SPEC = importlib.util.spec_from_file_location("raspberry_pi_health", SOURCE)
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)

TOTAL_KIB = 8_000_000
LOW_KIB = 1_200_000
HIGH_KIB = 3_500_000
WALL = 1_800_000_000
BOOT = "00000000-0000-4000-8000-000000000001"


class MemoryPressureTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "pressure").mkdir()
        (self.root / "sys/kernel/random").mkdir(parents=True)
        self.boot = self.root / "sys/kernel/random/boot_id"
        self.boot.write_text(BOOT)
        proc = patch.object(HEALTH, "PROC_ROOT", self.root)
        proc.start()
        self.addCleanup(proc.stop)
        self.previous = {}
        self.some = 0
        self.full = 0
        self.in_pages = 0
        self.out_pages = 0

    def poll(self, at, *, ram=LOW_KIB, some=0.00, full=0.00, oom=0, wall_shift=0, missing=False):
        self.some += 90_000 if some else 0
        self.full += 15_000 if full else 0
        self.in_pages += 16
        self.out_pages += 32
        p = self.root / "pressure/memory"
        if missing:
            p.unlink(missing_ok=True)
        else:
            p.write_text(f"some avg10=0.00 avg60={some} avg300=0.00 total={self.some}\n"
                         f"full avg10=0.00 avg60={full} avg300=0.00 total={self.full}\n")
        (self.root / "vmstat").write_text(f"pgfree 200\npswpin {self.in_pages}\n"
                                        f"pswpout {self.out_pages}\noom_kill {oom}\n")
        with patch.object(HEALTH.time, "monotonic", return_value=at), patch.object(HEALTH.os, "sysconf", return_value=16384):
            return HEALTH.memory_pressure_metrics(
                self.previous, WALL + at + wall_shift, {"MemTotal": TOTAL_KIB, "MemAvailable": ram}
            )

    def test_high_swap_oom_and_stalls_without_low_ram_do_not_raise_pressure(self):
        warm = self.poll(0, ram=HIGH_KIB)
        self.assertEqual((warm["status"], warm["severity"], warm["transition"]), ("measuring", None, None))
        rate = self.poll(60, ram=HIGH_KIB, some=9.0, full=8.0, oom=2)
        self.assertEqual(rate["status"], "measuring")
        self.assertEqual(rate["psi_some_percent"], 0.15)
        self.assertEqual(rate["psi_full_percent"], 0.025)
        self.assertEqual(rate["swap_in_kib_s"], 4.27)
        self.assertEqual(rate["swap_out_kib_s"], 8.53)
        self.assertEqual(rate["oom_kills_window"], 2)
        for i in range(2, 11):
            sample = self.poll(i * 60, ram=HIGH_KIB, some=9.0, full=8.0, oom=2)
        self.assertEqual((sample["status"], sample["severity"], sample["transition"]), ("observed", "normal", None))
        self.assertEqual(HEALTH.health_from({"swap_used_percent": 90, "memory_pressure": sample}), ("normal", []))

    def test_eight_some_intervals_confirm_warning_and_full_stalls_aggravate_once(self):
        self.poll(0)
        for i in range(1, 10):
            sample = self.poll(i * 60, some=.01 if i < 8 else 0)
            self.assertIsNone(sample["severity"])
        raised = self.poll(600, some=.01)
        self.assertEqual((raised["sample_count"], raised["window_seconds"]), (10, 600))
        self.assertEqual((raised["severity"], raised["transition"]), ("warning", "pressure_started"))
        self.assertEqual(HEALTH.health_from({"memory_pressure": raised})[0], "warning")
        for i in range(11, 18):
            sample = self.poll(i * 60, some=.01, full=.01)
            self.assertEqual((sample["severity"], sample["transition"]), ("warning", None))
        raised = self.poll(1080, some=.01, full=.01)
        self.assertEqual((raised["severity"], raised["transition"]), ("critical", "pressure_aggravated"))
        steady = self.poll(1140, some=.01, full=.01)
        self.assertEqual((steady["severity"], steady["transition"]), ("critical", None))

    def test_recovery_requires_ten_consecutive_fresh_minutes(self):
        for i in range(11):
            self.poll(i * 60, some=.05)
        for i in range(11, 15):
            self.assertEqual(self.poll(i * 60, ram=HIGH_KIB)["severity"], "warning")
        gap = self.poll(990, ram=HIGH_KIB)
        self.assertEqual((gap["status"], gap["reason"], gap["severity"], gap["transition"]),
                         ("partial", "sample_gap", "warning", None))
        self.assertIsNone(gap["swap_in_kib_s"])
        for i in range(1, 10):
            pending = self.poll(990 + i * 60, ram=HIGH_KIB)
            self.assertEqual((pending["severity"], pending["transition"]), ("warning", None))
        recovered = self.poll(1590, ram=HIGH_KIB)
        self.assertEqual((recovered["severity"], recovered["transition"]), ("normal", "pressure_recovered"))
        self.assertIsNone(self.poll(1650, ram=HIGH_KIB)["transition"])

    def test_missing_reboot_and_invalid_clocks_preserve_existing_incident(self):
        for i in range(11):
            self.poll(i * 60, some=.05, full=.01)
        missing = self.poll(660, missing=True)
        self.assertEqual((missing["status"], missing["reason"], missing["severity"], missing["transition"]),
                         ("partial", "psi_unavailable", "critical", None))
        self.assertIsNone(missing["psi_some_percent"])
        self.poll(720, ram=HIGH_KIB)
        self.boot.write_text("00000000-0000-4000-8000-000000000002")
        reboot = self.poll(30, ram=HIGH_KIB, wall_shift=750)
        self.assertEqual((reboot["status"], reboot["reason"], reboot["severity"]),
                         ("measuring", "boot_changed", "critical"))
        clock = self.poll(90, ram=HIGH_KIB, wall_shift=900)
        self.assertEqual((clock["reason"], clock["severity"]), ("clock_changed", "critical"))
        self.in_pages = 0
        reset = self.poll(150, ram=HIGH_KIB, wall_shift=900)
        self.assertEqual((reset["reason"], reset["severity"]), ("counter_reset", "critical"))

    def test_critical_can_ease_to_warning_without_new_alert(self):
        for i in range(11):
            self.poll(i * 60, some=.01, full=.01)
        for i in range(11, 20):
            still = self.poll(i * 60, some=.01)
            self.assertEqual((still["severity"], still["transition"]), ("critical", None))
        eased = self.poll(1200, some=.01)
        self.assertEqual((eased["severity"], eased["transition"]), ("warning", None))


if __name__ == "__main__":
    unittest.main()
