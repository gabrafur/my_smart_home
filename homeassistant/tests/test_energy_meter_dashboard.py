"""The house meter lives on its own Energy dashboard, with history and confirmed commands."""
from pathlib import Path
import hashlib
import re
import unittest

ROOT = Path(__file__).resolve().parents[1] / "dashboards"
METER = "kws_306wf_t1"
READINGS = ["power", "energy", "frequency", "power_factor", "temperature"] + [
    f"{name}_{phase}" for name in ("power", "current", "voltage", "power_factor", "energy_consumed") for phase in "abc"
]
LIMITS = ("over_voltage_threshold", "under_voltage_threshold", "over_current_threshold", "over_power",
          "over_temperature_threshold", "energy_limit", "voltage_balance", "current_balance", "reset_delay",
          "display_timeout")


def cards(text):
    return re.split(r"\n          - type: ", text)


class EnergyMeterDashboardTest(unittest.TestCase):
    def setUp(self):
        # Sources: homeassistant/dashboards/energia.yaml and its generated English copy.
        self.pages = [(ROOT / path).read_text(encoding="utf-8") for path in ("energia.yaml", "en/energia.yaml")]

    def test_system_dashboard_has_no_meter_section(self):
        for path in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(path=path):
                dashboard = (ROOT / path).read_text(encoding="utf-8")
                self.assertNotIn(METER, dashboard)
                self.assertNotIn("house_energy_meter", dashboard)

    def test_every_reading_is_on_the_page_and_in_the_history(self):
        for page in self.pages:
            now, history = page.split("    path: history\n")
            for name in READINGS:
                entity = f"entity: sensor.{METER}_{name}\n"
                self.assertIn(entity, now)
                if name != "energy":
                    self.assertIn(entity, history)
            for name in LIMITS:
                self.assertIn(f"entity: number.{METER}_{name}\n", now)
                self.assertIn(f"- number.{METER}_{name}\n", history)
            for entity in (f"switch.{METER}", f"time.{METER}_timer", f"button.{METER}_clear_energy",
                           f"button.{METER}_clear_runtime", f"event.{METER}_alarm"):
                self.assertIn(f"- {entity}\n", history)

    def test_native_energy_address_opens_the_page_for_everyone(self):
        home = ROOT.parent
        asset = (home / "www" / "energy-page-redirect.js").read_bytes()
        config = (home / "configuration.yaml").read_text(encoding="utf-8")
        version = hashlib.sha256(asset).hexdigest()[:12]
        self.assertIn(f"    - /local/energy-page-redirect.js?v={version}\n", config)
        for key, filename in (("house-energy", "en/energia.yaml"), ("house-energy-pt", "energia.yaml")):
            block = re.search(rf"(?m)^    {key}:\n((?:      .*\n)+)", config).group(1)
            self.assertIn("show_in_sidebar: false\n", block)
            self.assertNotIn("require_admin", block)
            self.assertIn(f"filename: dashboards/{filename}\n", block)
            self.assertIn(f'"{key}"'.encode(), asset)
        for page in self.pages:
            self.assertEqual(re.findall(r"(?m)^    path: (.+)$", page), ["energy", "history"])

    def test_switch_and_resets_always_confirm(self):
        for page in self.pages:
            found = [card for card in cards(page) if re.search(rf"^tile\n            entity: (switch|button)\.{METER}", card)]
            self.assertEqual(len(found), 4)
            for card in found:
                self.assertIn("confirmation:\n                text: ", card)
                for gesture in ("icon_tap_action", "hold_action"):
                    self.assertIn(f"{gesture}:\n              action: none", card)
            self.assertNotIn("switch.toggle", page)

    def test_the_page_does_not_judge_the_readings(self):
        for page in self.pages:
            self.assertNotRegex(page, r"(?:states|state_attr)\([^)]*\)\s*\|\s*float")
            self.assertIn("sensor.house_energy_meter_status", page)


if __name__ == "__main__":
    unittest.main()
