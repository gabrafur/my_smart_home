"""The energy meter section shows only what the meter really reports."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1] / "dashboards"
SECTION_START = re.compile(r"(?m)^(?= {2}- title: | {6}- type: )")
CARD_ENTITY = re.compile(r"(?m)^ {12}entity: (\S+)[ \t]*$")


class EnergyMeterDashboardTest(unittest.TestCase):
    def section(self, path):
        dashboard = (ROOT / path).read_text(encoding="utf-8")
        sections = SECTION_START.split(dashboard)
        found = [section for section in sections
                 if "sensor.house_energy_meter_average_power" in CARD_ENTITY.findall(section)]
        self.assertEqual(len(found), 1)
        return found[0]

    def test_no_raw_zero_power_and_missing_phases_are_stated(self):
        for path, text in (("sistema.yaml", "por fase não chegam"), ("en/sistema.yaml", "per phase do not reach")):
            with self.subTest(path=path):
                section = self.section(path)
                entities = CARD_ENTITY.findall(section)
                self.assertNotIn("sensor.kws_306wf_t1_total_power", entities)
                self.assertIn("sensor.house_energy_meter_last_report", entities)
                self.assertIn(text, section)


if __name__ == "__main__":
    unittest.main()
