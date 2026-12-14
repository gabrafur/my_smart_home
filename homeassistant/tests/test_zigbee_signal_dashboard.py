"""The dashboard only presents matching coverage and scan timestamps."""
import datetime as dt
from pathlib import Path
import textwrap
import unittest

HA = Path(__file__).parents[1]
SOURCE = "sensor.zigbee_coverage"


def card(lang):
    view = (HA / "dashboards" / lang / "sistema.yaml").read_text().split("    path: zigbee\n")[1]
    return textwrap.dedent(view.split("content: |\n", 1)[1].split("\n          - type:", 1)[0])


class SignalCardTest(unittest.TestCase):
    def test_uses_scan_not_home_assistant_republication(self):
        producer = (HA.parent / "nodered/tools/functions/zigbee-path-coverage.js").read_text()
        self.assertIn("scanned_at:", producer)
        for lang in ("", "en"):
            body = card(lang)
            self.assertIn("state_attr(source, 'scanned_at')", body)
            self.assertIn("format_number_ptbr(link)", body)
            for forbidden in ("last_updated", "last_changed", "last_reported", "float(0)", "offline_threshold"):
                self.assertNotIn(forbidden, body)

    def test_render_readings_gaps_and_asynchronous_updates(self):
        try:
            import jinja2
        except ImportError:
            self.skipTest("Run with the Home Assistant template dependencies")
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(HA / "custom_templates"),
                                 undefined=jinja2.StrictUndefined)
        env.filters["timestamp_custom"] = lambda value, pattern, local: "12:00:00"
        env.globals.update(is_number=lambda x: str(x).isdigit(),
                           now=lambda: dt.datetime.fromtimestamp(6400, dt.timezone.utc),
                           as_timestamp=lambda x, fallback: x)
        for lang, gap, missing, mismatch, age in [
            ("", "Lacuna de coleta", "Sem medição no mapa", "Aguardando o mesmo mapa", "idade desconhecida"),
            ("en", "Collection gap", "No map reading", "Waiting for matching map data", "age unknown"),
        ]:
            template = env.from_string(card(lang))

            def render(reading="81", available=True, measured=1000):
                attrs = dict(scanned_at=measured, refletores_jardim=81, controlador_ir=123)
                return template.render(
                    state_attr=lambda entity, name: attrs[name] if entity == SOURCE else None,
                    states=lambda entity: reading if entity.endswith("_jardim") else "123",
                    has_value=lambda entity: available,
                )

            self.assertEqual(render().count("90 min"), 2)
            self.assertIn("81 LQI", render())
            self.assertIn("123 LQI", render("unavailable"))
            self.assertIn(gap, render("unavailable"))
            self.assertEqual(render(available=False).count(gap), 2)
            self.assertNotIn(" LQI", render(available=False))
            self.assertIn(missing, render("unknown"))
            self.assertIn(mismatch, render("82"))
            for stamp in (None, 6500):
                self.assertEqual(render(measured=stamp).count(age), 2)
