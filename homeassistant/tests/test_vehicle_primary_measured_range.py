"""Independent trip computer range. No provider range or laboratory input."""

import math
import unittest
from pathlib import Path


class MeasuredRangeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import jinja2
        except ImportError as error:
            raise unittest.SkipTest("Jinja2 unavailable") from error
        source = Path(__file__).resolve().parents[1] / "tools/vehicle_primary_measured_range.jinja"
        cls.template = jinja2.Environment(undefined=jinja2.StrictUndefined).from_string(source.read_text())

    def render(self, record="after_refuel|12.5|75|100", level="60", fresh="healthy"):
        values = {
            "sensor.vehicle_primary_fuel_level": level,
            "sensor.vehicle_primary_trip_average": record,
        }

        def numeric(value):
            try:
                return math.isfinite(float(value))
            except ValueError:
                return False

        return self.template.render(
            states=values.__getitem__, now=lambda: 604899, as_timestamp=float,
            is_number=numeric, state_attr=lambda entity, key: fresh,
        ).strip()

    def test_tank_volume_and_expiry_boundary(self):
        self.assertEqual(self.render(), "375.0")
        self.assertEqual(self.render(level="0"), "0.0")
        self.assertEqual(self.render(level="100"), "625.0")
        self.assertEqual(self.render(fresh="critical"), "unavailable")
        for level in ("unknown", "unavailable", "-1", "101", "nan"):
            self.assertEqual(self.render(level=level), "unavailable")

    def test_missing_expired_future_or_unverified(self):
        for record in ("unknown", "unavailable", "after_refuel|12|75|99",
                       "after_refuel|12|75|604900", "bluelink|12|75|100",
                       "pbev|12|75|100", "after_refuel|12|0|100",
                       "after_refuel|0|75|100", "after_refuel|inf|75|100"):
            with self.subTest(record=record):
                self.assertEqual(self.render(record), "unavailable")
