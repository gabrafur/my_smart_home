"""The energy meter section shows only what the meter really reports."""
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1] / "dashboards"


class EnergyMeterDashboardTest(unittest.TestCase):
    def section(self, path):
        class Loader(yaml.SafeLoader):
            pass
        Loader.add_multi_constructor("!", lambda loader, suffix, node: None)
        views = yaml.load((ROOT / path).read_text(encoding="utf-8"), Loader)["views"]
        found = [s for v in views for s in v.get("sections", [])
                 if "sensor.house_energy_meter_average_power" in str(s)]
        self.assertEqual(len(found), 1)
        return found[0]

    def test_no_raw_zero_power_and_missing_phases_are_stated(self):
        for path, text in (("sistema.yaml", "por fase não chegam"), ("en/sistema.yaml", "per phase do not reach")):
            section = self.section(path)
            entities = [c.get("entity") for c in section["cards"]]
            self.assertNotIn("sensor.kws_306wf_t1_total_power", entities)
            self.assertIn("sensor.house_energy_meter_last_report", entities)
            self.assertIn(text, str(section))


if __name__ == "__main__":
    unittest.main()
