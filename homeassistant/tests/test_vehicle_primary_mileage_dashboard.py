#!/usr/bin/env python3
"""Mileage section of the vehicle overview: layout, canonical producer and wording."""

from datetime import datetime, timezone, timedelta
from pathlib import Path
import re
import unittest

HA = Path(__file__).resolve().parents[1]
REPO = HA.parent
SOURCES = {
    "pt": HA / "dashboards" / "vehicle_primary.yaml",
    "en": HA / "dashboards" / "en" / "vehicle_primary.yaml",
}
STATUS = "sensor.vehicle_primary_mileage_status"
BRT = timezone(timedelta(hours=-3))


def overview(text):
    return text.split("    path: detalhes")[0].rsplit("  - title:", 1)[0]


class MileageLayout(unittest.TestCase):
    def test_section_order_and_entities(self):
        headings = {"pt": ["Estado", "Quilometragem", "Último estacionamento e viagens", "Ações e alertas"],
                    "en": ["Status", "Mileage", "Last parking and trips", "Actions and alerts"]}
        for language, path in SOURCES.items():
            with self.subTest(language=language):
                view = overview(path.read_text(encoding="utf-8"))
                found = re.findall(r"- type: heading\n\s+heading: (.+)", view)
                self.assertEqual(found[:4], headings[language])
                self.assertEqual(view.count("\n      - type: grid\n"), 4)
                # Measured in the browser on 17/12/2026 at 1366, 1440 and 1920 px: Estado and
                # parking span two rows, so Mileage and Actions stack in the middle column
                # with no hole (gap 24 px). The phone order stays the YAML order.
                spans = dict((heading, int(span or 1)) for span, heading in re.findall(
                    r"\n      - type: grid\n(?:        row_span: (\d)\n)?        cards:\n          - type: heading\n            heading: (.+)\n", view))
                self.assertEqual([spans[h] for h in headings[language]], [2, 1, 2, 1])
                section = view.split("heading: " + headings[language][1], 1)[1].split("heading: " + headings[language][2], 1)[0]
                self.assertIn("entity: sensor.vehicle_primary_mileage_month", section)
                self.assertIn("entity: sensor.vehicle_primary_mileage_year", section)
                self.assertIn(STATUS, section)
                self.assertIn("import format_number_ptbr", section)
                # The producer computes and classifies; the card only formats.
                for raw in ("garagem_vehicle_primary_odometer", "sensor.vehicle_primary_odometer"):
                    self.assertNotIn(raw, section)
                self.assertNotRegex(section, r"(month_km|year_km|previous_km)\s*[-+*/]")
                for number in re.findall(r"\{\{\s*([^}]*_km[^}]*)\}\}", section):
                    self.assertIn("format_number_ptbr", number)

    @unittest.skipUnless((REPO / "nodered").is_dir(), "needs the repository checkout")
    def test_producer_owns_the_numbers(self):
        flow = (REPO / "nodered" / "tools" / "install-vehicle-mileage-flow.mjs").read_text(encoding="utf-8")
        publish = (REPO / "nodered" / "tools" / "functions" / "vehicle-mileage-publish.js").read_text(encoding="utf-8")
        self.assertIn("sensor.garagem_vehicle_primary_odometer", flow)
        for field in ("month_km", "previous_month_km", "same_period_km", "comparison_pct", "year_km", "data_start",
                      "status", "reason"):
            self.assertIn(f'"{field}"', publish)
        self.assertIn('state_class: "measurement"', publish)
        self.assertIn('unit_of_measurement: "km"', publish)


class MileageRendering(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import jinja2
            import yaml
        except ImportError as exc:
            raise unittest.SkipTest("requires Home Assistant's Jinja2 and PyYAML") from exc
        cls.jinja2, cls.yaml = jinja2, yaml

    def content(self, language):
        dashboard = self.yaml.safe_load(SOURCES[language].read_text(encoding="utf-8"))
        section = dashboard["views"][0]["sections"][1]
        return next(card["content"] for card in section["cards"] if card["type"] == "markdown")

    def render(self, language, state, **attributes):
        env = self.jinja2.Environment(loader=self.jinja2.FileSystemLoader(HA / "custom_templates"),
                                      undefined=self.jinja2.StrictUndefined)

        def as_timestamp(value, default=None):
            try:
                return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
            except ValueError:
                return default

        env.globals.update(states=lambda entity: state if entity == STATUS else "unknown",
                           state_attr=lambda entity, name: attributes.get(name) if entity == STATUS else None,
                           as_timestamp=as_timestamp, dict=dict,
                           is_number=lambda value: isinstance(value, (int, float)) and not isinstance(value, bool))
        env.filters["timestamp_custom"] = lambda value, fmt, local=True: datetime.fromtimestamp(value, BRT).strftime(fmt)
        env.tests["number"] = lambda value: isinstance(value, (int, float)) and not isinstance(value, bool)
        return " ".join(env.from_string(self.content(language)).render().split())

    BASE = dict(previous_month_start="2026-11-01T03:00:00.000Z", previous_month_km=735.7,
                previous_month_coverage="complete", same_period_km=410.2, comparison_km=131.8,
                comparison_pct=32.1, month_coverage="complete", year_coverage="partial",
                year_since="2026-07-20T03:00:00.000Z", year_source="statistics", reason="history_partial")

    def test_partial_year_and_comparison(self):
        pt = self.render("pt", "partial", **self.BASE)
        self.assertIn("**Mês anterior (novembro)** · 735,7 km", pt)
        self.assertIn("🔺 **32% a mais** que no mesmo período de novembro (410,2 km)", pt)
        self.assertIn("🟡 **Ano parcial** · histórico do hodômetro desde 20/07/2026", pt)
        en = self.render("en", "partial", **self.BASE)
        self.assertIn("**Previous month (November)** · 735,7 km", en)
        self.assertIn("🔺 **32% more** than in the same period of November (410,2 km)", en)
        self.assertIn("🟡 **Partial year** · odometer history since 20/07/2026", en)

    def test_less_same_and_missing_comparison(self):
        less = self.render("pt", "ok", **{**self.BASE, "comparison_km": -50.5, "comparison_pct": -12.3,
                                          "year_coverage": "complete", "reason": "ok"})
        self.assertIn("🔻 **12% a menos**", less)
        self.assertIn("🟢 **Histórico completo**", less)
        zero = self.render("pt", "ok", **{**self.BASE, "same_period_km": 0, "comparison_km": 25.0,
                                          "comparison_pct": None})
        self.assertIn("🔺 **25,0 km a mais**", zero)
        same = self.render("en", "ok", **{**self.BASE, "comparison_km": 0, "comparison_pct": 0})
        self.assertIn("**Same distance**", same)
        missing = self.render("pt", "partial", **{**self.BASE, "comparison_km": None, "comparison_pct": None,
                                                  "previous_month_km": None, "previous_month_coverage": "unavailable"})
        self.assertIn("**Comparação indisponível**", missing)
        self.assertIn("**Mês anterior** · sem histórico", missing)

    def test_error_and_unpublished(self):
        stale = self.render("pt", "error", **{**self.BASE, "reason": "odometer_stale",
                                              "odometer_reported_at": "2026-12-16T13:00:00.000Z"})
        self.assertIn("🔴 **Erro na quilometragem** · o carro não envia uma leitura válida do hodômetro desde 16/12 às 10:00", stale)
        stale_en = self.render("en", "error", **{**self.BASE, "reason": "odometer_stale",
                                                 "odometer_reported_at": "2026-12-16T13:00:00.000Z"})
        self.assertIn("**Mileage error** · the car is not sending a valid odometer reading since 16/12 at 10:00", stale_en)
        self.assertIn("**Quilometragem indisponível**", self.render("pt", "unavailable"))
        self.assertIn("**Mileage unavailable**", self.render("en", "unknown"))


if __name__ == "__main__":
    unittest.main()
