"""Exercise the published PBEV reference template with synthetic fuel levels."""

import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "homeassistant" / "tools" / "vehicle_primary_pbev_range.jinja"
BROKER = ROOT / "scripts" / "raspberry-mcp" / "ha-states" / "broker.py"


class VehiclePrimaryPbevRangeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import jinja2
        except ImportError as err:
            raise unittest.SkipTest("Jinja2 unavailable") from err
        cls.template = jinja2.Environment(undefined=jinja2.StrictUndefined).from_string(
            SOURCE.read_text()
        )

    def render(self, fuel_percent):
        def state(entity_id):
            self.assertEqual(entity_id, "sensor.vehicle_primary_fuel_level_checked")
            return fuel_percent

        return self.template.render(states=state).strip()

    def test_each_fuel_uses_its_own_reference_bounds(self):
        self.assertEqual(
            self.render("50"),
            "Etanol 178-228 km / Gasolina 252-315 km",
        )

    def test_mcp_preserves_rendered_range(self):
        scalar = runpy.run_path(str(BROKER))["scalar"]
        value = self.render("68")
        self.assertEqual(scalar(value), value)

    def test_empty_tank_is_an_observation(self):
        self.assertEqual(self.render("0"), "Etanol 0-0 km / Gasolina 0-0 km")

    def test_missing_and_out_of_domain_values_are_unavailable(self):
        for fuel in ("unknown", "unavailable", "", "NaN", "inf", "-1", "101"):
            with self.subTest(fuel=fuel):
                self.assertEqual(self.render(fuel), "unavailable")
