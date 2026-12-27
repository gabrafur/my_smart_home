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

    def test_meter_is_read_on_the_home_network(self):
        for path, text in (("sistema.yaml", "sem internet"), ("en/sistema.yaml", "without internet")):
            with self.subTest(path=path):
                section = self.section(path)
                entities = CARD_ENTITY.findall(section)
                self.assertIn("sensor.kws_306wf_t1_power", entities)
                self.assertIn("sensor.kws_306wf_t1_energy", entities)
                self.assertIn("sensor.house_energy_meter_last_report", entities)
                self.assertIn(text, section)

    def test_every_phase_shows_voltage_current_and_power_and_no_command(self):
        for path in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(path=path):
                dashboard = (ROOT / path).read_text(encoding="utf-8")
                for phase in "abc":
                    for quantity in ("voltage", "current", "power"):
                        self.assertIn(f"entity: sensor.kws_306wf_t1_{quantity}_{phase}\n", dashboard)
                self.assertNotRegex(dashboard, r"entity: (?:switch|button|number|time)\.kws_306wf_t1")
                self.assertNotRegex(dashboard, r"kws_306wf_t1_(?:total_energy|total_power|supply_frequency)")


if __name__ == "__main__":
    unittest.main()
