"""Automatic estimates use raw Bluelink observations, never provider range."""

import hashlib
import json
from pathlib import Path
import sqlite3
import time
import unittest

HA = Path(__file__).resolve().parents[1]
QUERY = (HA / "tools/vehicle_primary_bluelink_window.sql").read_text()
TEMPLATE = (HA / "tools/vehicle_primary_measured_range.jinja").read_text()


class BluelinkWindow(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE states_meta(metadata_id INTEGER, entity_id TEXT);
            CREATE TABLE states(state_id INTEGER PRIMARY KEY, metadata_id INTEGER,
                                attributes_id INTEGER, last_updated_ts REAL, state TEXT);
            CREATE TABLE state_attributes(attributes_id INTEGER, shared_attrs TEXT);
            INSERT INTO states_meta VALUES (1, 'sensor.vehicle_primary_fuel_level'),
                                           (2, '__BLUELINK_DATA__');
        """)
        self.now = int(time.time())
        self.offset = 0

    def add(self, pct, odo, age=0, *, clock_shift=0, repeat=False):
        self.offset += 1
        t = self.now - age
        stamp = time.strftime("%Y%m%d%H%M%S", time.gmtime(t + clock_shift)) + ".000"
        vehicle = {"Date": stamp, "Drivetrain": {"Odometer": odo,
                   "FuelSystem": {"FuelLevel": pct, "DTE": {"Total": 999}}}}
        self.db.execute("INSERT INTO state_attributes VALUES (?,?)",
                        (self.offset, json.dumps({"vehicle_data": vehicle})))
        # Time proximity locates a row but this alias is never used for liters.
        self.db.execute("INSERT INTO states VALUES (NULL,1,NULL,?,?)", (t + .2, "88"))
        self.db.execute("INSERT INTO states VALUES (NULL,2,?,?,'on')", (self.offset, t))
        if repeat:
            self.db.execute("INSERT INTO states VALUES (NULL,2,?,?,'on')", (self.offset, t + 2))

    def result(self):
        return dict(self.db.execute(QUERY).fetchone())

    def populate(self, age=0):
        for i, pct in enumerate([25, 100, 96, 91, 88, 80]):
            self.add(pct, 1000 + 25 * i, age + 60 * (5 - i), clock_shift=10800 if i == 5 else 0)

    def test_independent_window_and_next_refill(self):
        self.populate(20)
        row = self.result()
        self.assertEqual(row["status"], "ready")
        self.assertEqual((row["distance_km"], row["drop_percent"], row["km_per_l"]), (100, 20, 10))
        self.assertEqual(row["end_time"], self.now - 20)
        self.add(100, 1130)
        self.assertEqual(self.result()["status"], "insufficient")

    def test_refill_forecast_includes_parked_days_and_ignores_zero_bounces(self):
        day = 86400
        self.add(15, 625, 10 * day)
        self.add(100, 625, 9 * day)
        self.add(0, 700, 8 * day)
        self.add(80, 700, 7 * day)
        self.populate()
        row = self.result()
        # 500 km over ten calendar days. Median refill level (15, 25) = 20%.
        self.assertEqual((row["km_per_day"], row["refill_percent"]), (50, 20))
        self.assertEqual(row["refill_time"], self.now + 6 * day)

    def test_no_projection_on_short_stale_or_reset_history(self):
        self.populate()
        self.assertIsNone(self.result()["refill_time"])
        self.add(15, 1200, 10 * 86400)
        self.add(100, 1200, 9 * 86400)
        self.assertIsNone(self.result()["refill_time"])
        self.db.execute("DELETE FROM states")
        self.add(15, 600, 10 * 86400)
        self.add(100, 600, 9 * 86400)
        self.populate(4000)
        self.assertIsNone(self.result()["refill_time"])

    def test_audit_reports_raw_endpoints_and_nominal_liters(self):
        self.populate(10)
        row = self.result()
        self.assertEqual((row["start_odometer"], row["end_odometer"]), (1025, 1125))
        self.assertEqual((row["start_percent"], row["fuel_percent"]), (100, 80))
        self.assertEqual((row["used_liters"], row["remaining_liters"]), (10, 40))
        self.assertEqual((row["start_reported"], row["end_reported"]), (self.now-250, self.now-10))
        self.assertEqual(row["observations"], 5)
        card = (HA / "www/vehicle-range-card.js").read_text()
        summary = (HA / "tools/vehicle_primary_range_inputs.jinja").read_text()
        for attr in ("start_odometer", "end_odometer", "used_liters", "remaining_liters"):
            self.assertIn("a." + attr, card)
            self.assertIn(attr, summary)

    def test_inputs_fit_the_mcp_scalar_contract(self):
        try:
            import jinja2
        except ImportError as error:
            raise unittest.SkipTest("Jinja2 unavailable") from error
        self.populate()
        row = self.result()
        env = jinja2.Environment(undefined=jinja2.StrictUndefined)
        env.filters["timestamp_custom"] = lambda t, fmt: time.strftime(fmt, time.gmtime(t))
        summary = env.from_string((HA / "tools/vehicle_primary_range_inputs.jinja").read_text())

        def render(value):
            return summary.render(states=lambda e: row["status"] if e.endswith("window") else value,
                                  is_number=lambda x: isinstance(x, float),
                                  state_attr=lambda e, k: row[k]).strip()

        self.assertEqual(render(None), "unavailable")
        text = render(400.0)
        self.assertRegex(text, r"^[0-9 .%/:xkmL-]{1,64}$")
        self.assertRegex(text, r"100(?:\.0)?km/10\.0L x 40\.0L")

    def test_missing_and_stale(self):
        self.assertEqual(self.result()["status"], "missing")
        self.populate(4000)
        self.assertEqual(self.result()["status"], "stale")
        self.add(79, None)
        self.assertEqual(self.result()["status"], "missing")

    def test_no_join_of_partial_responses_or_repeated_cache(self):
        self.add(20, 10, 200)
        self.add(98, 10, 170, repeat=True)
        self.add(87, 70, 120, repeat=True)
        self.add(78, 114, 60, repeat=True)
        self.assertEqual(self.result()["status"], "insufficient")
        self.add(None, 119, 2)
        self.add(65, None)
        self.assertEqual(self.result()["status"], "missing")

    def test_odometer_reset_and_no_refill(self):
        self.add(33, 100, 900)
        self.assertEqual(self.result()["status"], "no_refill")
        self.populate(10)
        self.add(78, 100)
        self.assertEqual(self.result()["status"], "insufficient")

    def test_template_requires_fresh_matching_sources(self):
        try:
            import jinja2
        except ImportError as error:
            raise unittest.SkipTest("Jinja2 unavailable") from error
        self.populate()
        row = self.result()
        window = "sensor.vehicle_primary_bluelink_window"
        values = {window: "ready", "sensor.vehicle_primary_fuel_level": "80",
                  "sensor.vehicle_primary_last_updated_at": self.now}
        template = jinja2.Environment(undefined=jinja2.StrictUndefined).from_string(TEMPLATE)

        def render(fresh="healthy"):
            return template.render(
                states=values.__getitem__, now=lambda: self.now,
                as_timestamp=lambda x, default=None: x,
                state_attr=lambda entity, key: row[key] if entity == window else fresh,
            ).strip()

        self.assertEqual(render(), "400.0")
        self.assertEqual(render("critical"), "unavailable")
        values["sensor.vehicle_primary_fuel_level"] = "79"
        self.assertEqual(render(), "unavailable")
        values["sensor.vehicle_primary_fuel_level"] = "80"
        values["sensor.vehicle_primary_last_updated_at"] -= 2
        self.assertEqual(render(), "unavailable")

    def test_card_uses_published_results_only(self):
        card = (HA / "www/vehicle-range-card.js").read_bytes()
        pin = hashlib.sha256(card).hexdigest()[:12]
        self.assertIn("vehicle-range-card.js?v=" + pin, (HA / "configuration.yaml").read_text())
        self.assertNotIn("50 *", card.decode())
        self.assertIn("a.refill_time", card.decode())
        self.assertNotIn("/ a.km_per_day", card.decode())
        self.assertIn("AS refill_time", QUERY)
        for item in ("trip_average", "callService", "after_refuel"):
            self.assertNotIn(item, card.decode() + TEMPLATE)
        self.assertNotIn("DTE", QUERY)
        self.assertNotIn("range_km", QUERY)
