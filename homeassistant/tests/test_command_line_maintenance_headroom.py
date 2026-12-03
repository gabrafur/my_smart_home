"""Command line sensors must survive the SD card stalls of nightly maintenance.

On 03/12/2026 the Core image pull stalled interpreter start-up for one to two
minutes; ceilings of 3-15 s turned every helper into ``unknown`` with wiped
attributes. Helpers keep their own short network deadlines, so the process
ceiling only bounds a stalled start, and Home Assistant never overlaps runs of
one entity.
"""
import re
import unittest
from pathlib import Path

PACKAGES = Path(__file__).resolve().parents[1] / "packages"
MINIMUM_SECONDS = 8


def command_line_sensors():
    for path in sorted(PACKAGES.glob("*.yaml")):
        text = path.read_text(encoding="utf-8")
        section = re.search(r"^command_line:\n(.*?)(?=^\S|\Z)", text, re.M | re.S)
        if not section:
            continue
        for block in re.split(r"^  - \w+:\n", section.group(1), flags=re.M)[1:]:
            unique = re.search(r"unique_id: (\S+)", block)
            timeout = re.search(r"command_timeout: (\d+)", block)
            scan = re.search(r"scan_interval: (\d+)", block)
            yield path.name, unique and unique.group(1), timeout, scan


class CommandLineMaintenanceHeadroomTest(unittest.TestCase):
    def test_every_helper_declares_a_maintenance_ceiling(self):
        sensors = list(command_line_sensors())
        self.assertGreaterEqual(len(sensors), 12)
        for name, unique_id, timeout, scan in sensors:
            with self.subTest(package=name, unique_id=unique_id):
                self.assertIsNotNone(timeout, "command_timeout must be explicit")
                self.assertGreaterEqual(int(timeout.group(1)), MINIMUM_SECONDS)
                if scan and int(scan.group(1)) >= 30:
                    self.assertGreaterEqual(int(timeout.group(1)), 20)


if __name__ == "__main__":
    unittest.main()
