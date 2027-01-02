"""The Zigbee tab only presents the coverage readings and the time of the map they came from."""
import datetime as dt
from pathlib import Path
import re
import textwrap
import unittest

HA = Path(__file__).parents[1]
SOURCE = "sensor.zigbee_coverage"


def view(lang):
    text = (HA / "dashboards" / lang / "sistema.yaml").read_text(encoding="utf-8")
    return text.split("    path: zigbee\n")[1].split("\n  - title: ")[0]


def note(lang):
    return textwrap.dedent(view(lang).split("content: |\n", 1)[1].split("\n      - type:", 1)[0])


def environment():
    import jinja2
    env = jinja2.Environment(loader=jinja2.FileSystemLoader(HA / "custom_templates"), extensions=["jinja2.ext.do"])
    env.filters["timestamp_custom"] = lambda value, pattern, local=True: "27/12 · 12:23"
    env.globals["as_timestamp"] = lambda value, fallback=None: value if isinstance(value, (int, float)) else fallback
    env.globals["now"] = lambda: 1_000_000
    return env


class ZigbeeTabTest(unittest.TestCase):
    def test_every_device_has_signal_now_and_by_hour_and_no_gate_relay(self):
        for lang in ("", "en"):
            text = view(lang)
            card = text.split("type: custom:signal-history-card\n", 1)[1].split("\n      - type: grid", 1)[0]
            devices = re.findall(r"entity: (sensor\.zigbee_coverage_\w+)\n", card)
            self.assertEqual((len(devices), len(set(devices))), (12, 12))
            self.assertIn("title: " + ("Signal by device" if lang else "Sinal por aparelho") + "\n", card)
            self.assertNotIn("rele_", text)
            self.assertNotIn("offline_threshold", text)

    def test_numbers_come_first_and_map_list_and_log_only_read(self):
        # Owner, 31/12/2026: the Zigbee2MQTT numbers, the map and the log, published in batches by Node-RED.
        for lang in ("", "en"):
            text = view(lang)
            views = re.findall(r"type: custom:zigbee-card\n +title: .*\n +view: (\w+)\n +entity: sensor\.(\w+)\n", text)
            self.assertEqual(views, [("summary", "zigbee_devices"), ("map", "zigbee_map"), ("list", "zigbee_devices"), ("log", "zigbee_log")])
            self.assertNotIn("permit_join", text)
        script = (HA / "www/house-usage-cards.js").read_text(encoding="utf-8")
        card = script.split("class ZigbeeCard", 1)[1].split("customElements.define", 1)[0]
        listed = re.search(r'return \[("Network in numbers".*?)\]\.includes', card).group(1)
        for title in re.findall(r"type: custom:zigbee-card\n +title: (.*)\n", view("en")):
            self.assertIn(f'"{title}"', listed, "the card would stay in Portuguese")

    def test_note_uses_the_map_time_and_names_gaps(self):
        producer = (HA.parent / "nodered/tools/functions/zigbee-path-coverage.js").read_text(encoding="utf-8")
        self.assertIn("scanned_at:", producer)
        try:
            env = environment()
        except ImportError:
            self.skipTest("Run with the Home Assistant template dependencies")
        for lang, missing, weakest, gap in (
            ("", "Mapa da rede indisponível", "Mais fraco: **Refletores do jardim**", "Sem medição no mapa: **Abajur da sala**"),
            ("en", "Network map unavailable", "Weakest: **Garden floodlights**", "No reading on the map: **Living room lamp**"),
        ):
            body = note(lang)
            for forbidden in ("last_updated", "last_changed", "last_reported"):
                self.assertNotIn(forbidden, body)

            def render(available=True, **attrs):
                data = {"scanned_at": 1000, "weakest_device": "refletores_jardim",
                        "devices_without_link": "abajour_sala_de_estar", **attrs}
                return env.from_string(body).render(has_value=lambda entity: available,
                                                    state_attr=lambda entity, name: data.get(name))

            self.assertIn(weakest, render())
            self.assertIn(gap, render())
            self.assertIn(missing, render(available=False))
            self.assertIn(missing, render(scanned_at=None))
            self.assertNotIn("rele_", render(weakest_device="rele_acionador_portao"), "a relay is never named")


class DiagnosticsTest(unittest.TestCase):
    """custom_templates/diagnostics.jinja: codes become words, and an unknown code is never hidden."""

    def render(self, which, lang="pt", states=None, attrs=None):
        try:
            env = environment()
        except ImportError:
            self.skipTest("Run with the Home Assistant template dependencies")
        states, attrs = states or {}, attrs or {}
        env.globals.update(states=lambda entity: states.get(entity, "unknown"),
                           has_value=lambda entity: states.get(entity, "unknown") not in ("unknown", "unavailable"),
                           state_attr=lambda entity, name: attrs.get(name),
                           is_number=lambda value: isinstance(value, (int, float)),
                           as_datetime=lambda value: value)
        return env.from_string("{% from 'diagnostics.jinja' import diagnostics %}"
                               f"{{{{ diagnostics('{which}', '{lang}') }}}}").render()

    def test_known_codes_become_words_and_unknown_ones_stay_visible(self):
        good = {"reason": "pressure_not_corroborated", "sample_count": 11, "window_seconds": 660}
        self.assertIn("Sem sinal de falta", self.render("memory", attrs=good))
        self.assertIn("No sign of shortage", self.render("memory", "en", attrs=good))
        self.assertIn("`brand_new_code`", self.render("memory", attrs={"reason": "brand_new_code"}))

    def test_boot_history_is_decoded_from_the_same_reading(self):
        attrs = {"under_voltage_now": False, "throttled_now": False, "soft_temperature_limit_now": False}
        text = self.render("power", states={"sensor.raspberry_pi_throttled_hex": "0x80000"}, attrs=attrs)
        self.assertRegex(text, r"Limite de calor \| ✅ Não \| ⚠️ Sim")
        self.assertRegex(text, r"Subtensão \| ✅ Não \| ✅ Não")
        self.assertRegex(text, r"\|:--\|:--\|:--\|\n(\|[^\n]*\|\n){4}", "a blank line would break the table")

    def test_age_reads_the_same_in_both_languages(self):
        for seconds, pt, en in ((31, "há 31 s", "31 s ago"), (840, "há 14 min", "14 min ago"),
                                (100_000, "há 27 h", "27 h ago"), (500_000, "há 5 dias", "5 days ago")):
            attrs = {"collected_at": 1_000_000 - seconds}
            self.assertIn(pt, self.render("server", attrs=attrs))
            self.assertIn(en, self.render("server", "en", attrs=attrs))

    def test_a_missing_reading_is_never_a_green_check(self):
        for which in ("server", "power", "fan", "memory", "storage", "routines"):
            for lang in ("pt", "en"):
                with self.subTest(view=which, lang=lang):
                    self.assertNotIn("✅", self.render(which, lang))


if __name__ == "__main__":
    unittest.main()
