"""The house meter stays off the technical dashboard; the owner reads it in the Energy panel."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "dashboards"


class EnergyMeterDashboardTest(unittest.TestCase):
    def test_system_dashboard_has_no_meter_section(self):
        for path in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(path=path):
                dashboard = (ROOT / path).read_text(encoding="utf-8")
                self.assertNotIn("kws_306wf_t1", dashboard)
                self.assertNotIn("house_energy_meter", dashboard)


if __name__ == "__main__":
    unittest.main()
