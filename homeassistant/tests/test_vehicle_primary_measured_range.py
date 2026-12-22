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


SNAPSHOT = (HA / "tools/vehicle_primary_range_snapshot.jinja").read_text()
INPUTS = (HA / "tools/vehicle_primary_range_inputs.jinja").read_text()
STATUS = (HA / "tools/vehicle_primary_range_status.jinja").read_text()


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
        self.assertEqual(row["start_time"], self.now - 260)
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

    def test_parked_gauge_dip_does_not_open_a_window(self):
        # 17/12/2026: Bluelink reported 37% -> 0% -> 37% parked. Not a refill.
        self.populate(3600)
        self.add(80, 1125, 3000)
        self.add(0, 1125, 2400)
        self.add(0, 1125, 1800)
        self.add(80, 1125, 1200)
        self.add(79, 1128, 600)
        row = self.result()
        self.assertEqual(row["status"], "ready")
        self.assertEqual((row["start_percent"], row["fuel_percent"], row["start_odometer"]), (100, 79, 1025))
        # A real low reading before a refill stays: it was driven down to it.
        self.add(15, 1300, 300)
        self.add(95, 1301, 60)
        row = self.result()
        self.assertEqual((row["start_percent"], row["status"]), (95, "insufficient"))

    def test_parked_gauge_spike_and_unconfirmed_newest_reading(self):
        self.populate(3600)
        self.add(100, 1125, 3000)  # a refill that never happened: parked, then back
        self.add(80, 1125, 2400)
        self.add(79, 1128, 1800)
        row = self.result()
        self.assertEqual((row["status"], row["start_percent"], row["start_odometer"]), ("ready", 100, 1025))
        self.add(0, 1128, 60)  # newest reading drops 79 points without driving
        self.assertEqual(self.result()["status"], "unconfirmed")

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
        for attr in ("start_odometer", "end_odometer", "used_liters", "remaining_liters"):
            self.assertIn("a." + attr, card)
        for projection in (TEMPLATE, INPUTS, STATUS):
            self.assertIn("sensor.vehicle_primary_range_snapshot", projection)
            self.assertNotIn("bluelink_window", projection)
        self.assertNotIn("data_freshness", card.split("class VehicleDetailsCard")[0])
        self.assertNotIn("1800", card)

    def test_retention_replay_and_mcp_projections(self):
        try:
            import jinja2
        except ImportError as error:
            raise unittest.SkipTest("Jinja2 unavailable") from error
        env = jinja2.Environment(undefined=jinja2.StrictUndefined)
        env.filters["timestamp_custom"] = lambda t, fmt: time.strftime(fmt, time.gmtime(t))
        templates = [env.from_string(t) for t in (SNAPSHOT, TEMPLATE, INPUTS, STATUS)]
        self.populate()
        row = self.result()
        t = self.now
        row.update(start_percent=100, fuel_percent=69, drop_percent=31, distance_km=145.297,
                   end_odometer=row["start_odometer"]+145.297, start_time=t-600)
        values = {"sensor.vehicle_primary_bluelink_window": "ready",
                  "sensor.vehicle_primary_last_updated_at": t, "sensor.vehicle_primary_fuel_level_checked": "69"}
        coordinator = {"data_freshness": "healthy", "data_fresh_within_seconds": 1800}

        def replay(old, clock):
            def render(template):
                return template.render(
                    this={"state": old}, states=values.__getitem__, now=lambda: clock,
                    as_timestamp=lambda x, default=None: x, is_number=lambda x: str(x).replace(".", "", 1).isdigit(),
                    state_attr=lambda e, k: (row if e.endswith("_window") else coordinator).get(k),
                ).strip()
            record = values["sensor.vehicle_primary_range_snapshot"] = render(templates[0])
            self.assertLessEqual(len(record), 255)
            number, inputs, status = [render(x) for x in templates[1:]]
            for text in [inputs, status]:
                self.assertRegex(text, r"^[\w ._:+%/°µ,()-]{1,64}$")
            return record, number, inputs, status

        values["sensor.vehicle_primary_last_updated_at"] = None
        self.assertEqual(replay("unknown", t), ("empty", "unavailable", "unavailable", "Sem estimativa válida"))
        values["sensor.vehicle_primary_last_updated_at"] = t
        first, km, inputs, status = replay("empty", t+12)
        self.assertEqual(km, "323.4")
        self.assertIn("145.297km/15.5L x 34.5L", inputs)
        self.assertTrue(status.startswith("fresh "))
        self.assertIn(" 12s ", status)
        self.assertEqual(replay(first, t+400)[0], first)
        # A restart can restore the same observation before the coordinator.
        # A later HA report alone must never replace the original timestamps.
        sql = "sensor.vehicle_primary_bluelink_window"
        for health in ("critical", "attention", None):
            coordinator["data_freshness"] = health
            saved, value, audit, summary = replay(first, t+160)
            self.assertTrue(summary.startswith("pending "))
            self.assertEqual((value, audit), (km, inputs))
            self.assertEqual(saved.split("|")[2:], first.split("|")[2:])
            coordinator["data_freshness"] = "healthy"
            self.assertEqual(replay(saved, t+170)[0], first)
        values[sql] = "stale"
        saved = replay(first, t+160)[0]
        self.assertEqual(saved.split("|")[1], "pending")
        values[sql] = "ready"
        row["end_reported"] = t+165
        self.assertEqual(replay(saved, t+170)[0], first)
        legacy = first.replace("|fresh|", "|stale|")
        self.assertEqual(replay(legacy, t+170)[0], first)
        self.assertEqual(replay(first, t+1800)[0], first)
        expired = replay(first, t+1801)[0]
        self.assertEqual(expired, legacy)
        coordinator["data_fresh_within_seconds"] = 3600
        self.assertEqual(replay(expired, t+1900)[0], expired)
        coordinator["data_fresh_within_seconds"] = 1800
        row["distance_km"] += 1
        self.assertEqual(replay(saved, t+171)[0], saved)
        row["distance_km"] -= 1
        # A provider event precedes the next SQL poll by 27.916 seconds.
        # A new observation can yield exactly the same distance estimate.
        values["sensor.vehicle_primary_last_updated_at"] = t+806
        held = first
        for offset, age in [(816.918, "13min"), (844.832, "14min")]:
            held, number, audit, summary = replay(held, t+offset)
            self.assertEqual((number, audit), (km, inputs))
            self.assertEqual(held.split("|")[2:], first.split("|")[2:])
            self.assertIn("pending " + km + "km " + age, summary)
        row["end_time"] = t+806
        row["end_reported"] = t+816.918
        accepted, number, _, summary = replay(held, t+844.834)
        self.assertEqual(number, km)
        self.assertIn(" 38s ", summary)
        self.assertEqual(replay(accepted, t+904.834)[0], accepted)
        self.assertIn(" 1min ", replay(accepted, t+904.834)[3])
        row["end_time"] = t
        values["sensor.vehicle_primary_last_updated_at"] = t+500
        row["distance_km"] = 160
        pending, *rest = replay(first, t+501)
        self.assertEqual(rest[:2], [km, inputs])
        self.assertTrue(rest[2].startswith("pending "))
        row["end_time"] = t-10
        values["sensor.vehicle_primary_last_updated_at"] = t-10
        self.assertEqual(replay(pending, t+510)[0], pending)
        row["end_time"] = None
        self.assertTrue(replay(pending, t+600)[3].startswith("no_time "))
        row["end_time"] = values["sensor.vehicle_primary_last_updated_at"] = t
        stale, same, audit, status = replay(pending, t+1860)
        self.assertTrue(status.startswith("stale 323.4km 31min"))
        self.assertEqual((same, audit), (km, inputs))
        self.assertEqual(stale.split("|")[2:], first.split("|")[2:])
        # A restored state must survive startup without SQL and repeated reports.
        values["sensor.vehicle_primary_bluelink_window"] = "unavailable"
        self.assertEqual(replay(stale, t+2000)[0], stale)
        values["sensor.vehicle_primary_bluelink_window"] = "ready"
        row["end_time"] = values["sensor.vehicle_primary_last_updated_at"] = t+2100
        coordinator["data_freshness"] = "critical"
        self.assertEqual(replay(stale, t+2101)[0], stale)
        coordinator["data_freshness"] = "healthy"
        values["sensor.vehicle_primary_fuel_level_checked"] = "70"
        self.assertEqual(replay(stale, t+2102)[0], stale)
        values["sensor.vehicle_primary_fuel_level_checked"] = "69"
        # Fuel and distance must agree: 31 points (15.5 L) over 20 km is 1.3 km/L.
        distance = row["distance_km"]
        row["distance_km"] = 20
        self.assertEqual(replay(stale, t+2105)[0], stale)
        row["distance_km"] = distance
        new, value, audit, status = replay(stale, t+2110)
        self.assertEqual(new.split("|")[1:4], ["fresh", str(t+2100), str(t+2110)])
        self.assertNotEqual(value, km)
        self.assertNotEqual(audit, inputs)

        # The tank went from 8% to full before a new efficiency could be measured.
        self.db.execute("DELETE FROM states")
        self.add(8, 1400, 300)
        self.add(100, 1400.898, 240)
        row.update(self.result())
        self.assertEqual(row["status"], "insufficient")
        values[sql] = row["status"]
        values["sensor.vehicle_primary_last_updated_at"] = t-240
        values["sensor.vehicle_primary_odometer_checked"] = "1400.9"
        prior = first.split("|")
        prior[2], prior[7], prior[17] = str(t-300), "8", str(t)
        prior = "|".join(prior)
        self.assertEqual(replay(prior, t)[1], km)  # fuel still held
        values["sensor.vehicle_primary_fuel_level_checked"] = "100"
        waiting, number, audit, summary = replay(prior, t)
        self.assertEqual(waiting, f"v1|refilled|{t-240}")
        self.assertEqual((number, audit), ("unavailable", "unavailable"))
        self.assertTrue(summary.startswith("refilled "))
        self.assertEqual(replay("empty", t)[0], waiting)
        values[sql] = "unavailable"
        self.assertEqual(replay(waiting, t+4000)[0], waiting)
        for i, pct in enumerate([99, 97, 94, 90], 1):
            self.add(pct, 1400.898 + 10*i, 240-60*i)
        row.update(self.result())
        values[sql] = row["status"]
        values["sensor.vehicle_primary_last_updated_at"] = t
        values["sensor.vehicle_primary_fuel_level_checked"] = "90"
        values["sensor.vehicle_primary_odometer_checked"] = "1440.9"
        resumed, number, _, _ = replay(waiting, t)
        self.assertEqual(float(number), 360)
        self.assertEqual(resumed.split("|")[5], str(t-240))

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

    def test_card_uses_published_results_only(self):
        card = (HA / "www/vehicle-range-card.js").read_bytes()
        pin = hashlib.sha256(card).hexdigest()[:12]
        self.assertIn("vehicle-range-card.js?v=" + pin, (HA / "configuration.yaml").read_text())
        self.assertNotIn("50 *", card.decode())
        self.assertIn("refilled ? refillDate(parts[2]) : valid(estimate.state) ? refillDate(a.start_time)", card.decode())
        self.assertIn("const forecast = valid(estimate.state) ? refillDate(a.refill_time) : null", card.decode())
        self.assertIn("r.observed AS start_time", QUERY)
        self.assertIn("timeZone:hass.config.time_zone", card.decode())
        summary = card.decode().split('<div class="summary">')[1].split("<details")[0]
        self.assertIn("a.km_per_l", summary)
        self.assertIn("a.distance_km", summary)
        self.assertNotIn("start_time", summary)
        self.assertNotIn("Bluelink", summary)
        panel = card.decode().split('<div class="forecast">')[1].split("<section>")[0]
        self.assertNotIn("unavailable", panel)
        self.assertEqual(panel.count('class="refill"'), 2)
        self.assertLess(panel.index('lastRefill || "—"'), panel.index('forecast || "—"'))
        for label in ("Último abastecimento", "Last refill", "Próximo previsto", "Estimated next refill"):
            self.assertIn(label, panel)
        self.assertNotIn("/ a.km_per_day", card.decode())
        self.assertIn("AS refill_time", QUERY)
        for item in ("trip_average", "callService", "after_refuel"):
            self.assertNotIn(item, card.decode() + TEMPLATE)
        self.assertNotIn("DTE", QUERY)
        self.assertNotIn("range_km", QUERY)
