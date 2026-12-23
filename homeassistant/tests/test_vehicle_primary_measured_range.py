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
        # A reload loses the record: the refill date comes back from the history.
        lost = f"v1|refilled|{t-600}"
        for state in ("unknown", "unavailable", "empty"):
            self.assertEqual(replay(state, t)[:3], (lost, "unavailable", "unavailable"))
        for start in (None, 0, t+60):
            row["start_time"] = start
            self.assertEqual(replay("unknown", t), ("empty", "unavailable", "unavailable", "Sem estimativa válida"))
        row["start_time"] = t-600
        values["sensor.vehicle_primary_last_updated_at"] = t
        self.assertEqual(replay("unavailable", t+7200)[0], lost)  # car parked
        self.assertEqual(replay(lost, t+12)[1], "280.77")
        values["sensor.vehicle_primary_last_updated_at"] = t
        first, km, inputs, status = replay("empty", t+12)
        self.assertEqual(km, "280.77")  # (30 L x 7.5 + 145.297 km) / 45.5 L x 34.5 L
        self.assertIn("145.297km/15.5L 8.14km/L", inputs)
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
        self.assertTrue(status.startswith("stale 280.77km 31min"))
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
        filled, number, audit, summary = replay(prior, t)
        # The new tank starts at once from the consumption of the previous one.
        self.assertEqual(filled.split("|")[5], str(t-240))
        self.assertAlmostEqual(float(number), 50 * 8.1384, delta=.01)
        self.assertTrue(summary.startswith("fresh "))
        self.assertIn("0.0km/0.0L 8.14km/L", audit)
        # A date-only record of an earlier version, or none, starts from 7.5 km/L.
        for empty in (f"v1|refilled|{t-250}", "empty"):
            self.assertAlmostEqual(float(replay(empty, t)[1]), 50 * 7.5, delta=.01)
        values["sensor.vehicle_primary_odometer_checked"] = "1405"
        self.assertEqual(replay(f"v1|refilled|{t-250}", t)[0], f"v1|refilled|{t-250}")
        values["sensor.vehicle_primary_odometer_checked"] = "1400.9"
        values[sql] = "unavailable"
        self.assertEqual(replay(filled, t+4000)[0].split("|")[2:], filled.split("|")[2:])
        # The gauge climbs from 91% to 100% while the car is parked: no liters appear.
        values[sql] = "insufficient"
        kept = dict(row)
        row.update(start_percent=91, drop_percent=-9, distance_km=0)
        # An older observation, so that each case below is computed again.
        aged = "|".join(filled.split("|")[:2] + [str(t-2000)] + filled.split("|")[3:])
        climbed, number, audit, _ = replay(aged, t)
        self.assertEqual(climbed.split("|")[2], str(int(row["end_time"])))
        self.assertAlmostEqual(float(number), 50 * 8.1384, delta=.01)
        self.assertIn("km/0.0L", audit)
        row.update(kept)
        # Refused: bounds with a 5 L tolerance, reset odometer, low first reading.
        base = {"start_percent": 100, "fuel_percent": 80, "drop_percent": 20}
        values["sensor.vehicle_primary_fuel_level_checked"] = "80"
        for km, change, accepted in ((15, {}, True), (14.9, {}, False), (300, {}, True), (300.1, {}, False),
                                     (100, {"drop_percent": 19}, False),
                                     (100, {"start_odometer": None}, False)):
            row.update(base, distance_km=km, **change)
            self.assertEqual(replay("empty", t)[0].startswith("v1|fresh|"), accepted, (km, change))
            row.update(kept)
        for drop, km, accepted in ((0, 0, True), (0, -1, False)):
            row.update(start_percent=80, fuel_percent=80, drop_percent=drop, distance_km=km)
            self.assertEqual(replay("empty", t)[0].startswith("v1|fresh|"), accepted, (drop, km))
        for level, accepted in ((10, True), (9, False)):
            row.update(start_percent=level, fuel_percent=level, drop_percent=0, distance_km=0)
            values["sensor.vehicle_primary_fuel_level_checked"] = str(level)
            self.assertEqual(replay("empty", t)[0].startswith("v1|fresh|"), accepted, level)
        row.update(kept)
        values["sensor.vehicle_primary_fuel_level_checked"] = "100"
        # An absurd stored consumption never leaves 3 to 20 km/L.
        for stored, used in ((500, 20), (0.1, 3)):
            odd = aged.split("|")
            odd[5], odd[11] = str(t-900), str(stored)
            self.assertAlmostEqual(float(replay("|".join(odd), t)[1]), 50 * used, delta=.01)
        # Below the usual refill level the forecast is now, never in the past.
        row.update(km_per_day=50, usage_days=10, refill_percent=110, refill_time=t)
        self.assertEqual(replay(aged, t)[0].split("|")[17], str(int(row["end_time"])))
        row.update(kept)
        # Every reading counts. The result does not depend on how many arrived.
        held, seen = filled, []
        for i, pct in enumerate([99, 97, 94, 90], 1):
            self.add(pct, 1400.898 + 10*i, 240-60*i)
            row.update(self.result())
            values[sql] = row["status"]
            values["sensor.vehicle_primary_last_updated_at"] = row["end_time"]
            values["sensor.vehicle_primary_fuel_level_checked"] = str(pct)
            values["sensor.vehicle_primary_odometer_checked"] = str(round(1400.898 + 10*i, 1))
            held, number, _, summary = replay(held, row["end_time"])
            self.assertTrue(summary.startswith("fresh "), summary)
            seen.append(float(number))
        self.assertEqual(values[sql], "ready")
        self.assertAlmostEqual(seen[-1], 45 * (30*8.1384 + 40) / 35, delta=.6)
        self.assertAlmostEqual(seen[-1], float(replay(filled, t)[1]), delta=.05)
        # The range falls with the fuel, without a jump when a tank starts or fills.
        for before, after in zip([50 * 8.1384] + seen, seen):
            self.assertLess(abs(after / before - 1), .1)
        # Forecast: 45% above a typical 20% at 50 km a day.
        row.update(km_per_day=50, usage_days=10, refill_percent=20, refill_time=t)
        record = replay(filled, t)[0].split("|")
        self.assertAlmostEqual(int(record[17]), t + 86400 * 35 * float(record[11]) / 50, delta=60)
        for change in ({"refill_time": None}, {"usage_days": 6}, {"km_per_day": 1700}, {"refill_percent": None}):
            kept = dict(row)
            row.update(change)
            self.assertEqual(replay(filled, t)[0].split("|")[17], "", change)
            row.update(kept)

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
        self.assertNotIn("12.5", card.decode())
        for text in ("Consumo habitual ajustado por", "Typical consumption adjusted by",
                     "Aguardando leitura recente do carro", "Waiting for a recent car reading"):
            self.assertIn(text, card.decode())
        for item in ("trip_average", "callService", "after_refuel"):
            self.assertNotIn(item, card.decode() + TEMPLATE)
        self.assertNotIn("DTE", QUERY)
        self.assertNotIn("range_km", QUERY)
