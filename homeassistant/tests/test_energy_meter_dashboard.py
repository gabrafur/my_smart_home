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
# Drawn by the opening card, which names the entity under its own key.
OPENING = {"energy"} | {f"{name}_{phase}" for name in ("power",) for phase in "abc"}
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
                self.assertIn(entity.replace("entity: ", ": ") if name in OPENING else entity, now)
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
            self.assertEqual(re.findall(r"(?m)^    path: (.+)$", page), ["energy", "protection", "history"])

    def test_switch_and_resets_always_confirm(self):
        for page in self.pages:
            found = [card for card in cards(page) if re.search(rf"^tile\n            entity: (switch|button)\.{METER}", card)]
            self.assertEqual(len(found), 4)
            for card in found:
                self.assertIn("confirmation:\n                text: ", card)
                for gesture in ("icon_tap_action", "hold_action"):
                    self.assertIn(f"{gesture}:\n              action: none", card)
            self.assertNotIn("switch.toggle", page)

    def test_month_comparison_only_shows_what_node_red_decided(self):
        for page in self.pages:
            main = page.split("    path: energy\n")[1].split("\n  - title: ")[0]
            for name in ("daily_average", "previous_daily_average", "month_difference", "month_forecast", "month_curve"):
                self.assertRegex(main, rf"(?:entity|forecast): sensor\.house_energy_{name}\n")
            self.assertIn("entity: sensor.house_energy_month_comparison\n", main)
            self.assertNotRegex(main, r"measured_days'\) *(<|>|/|\|)")

    def test_hour_comparison_puts_today_beside_the_same_hours(self):
        for page in self.pages:
            main = page.split("    path: energy\n")[1].split("\n  - title: ")[0]
            for name in ("typical_same_point", "today_difference", "today_forecast",
                         "typical_hour", "hour_comparison"):
                self.assertIn(f"entity: sensor.house_energy_{name}\n", main)
            graph = main.split("sensor.house_energy_hour_comparison\n")[1].split("\n      - type: grid")[0]
            self.assertIn("period: hour", graph)
            for entity in (f"sensor.{METER}_power", "sensor.house_energy_typical_hour"):
                self.assertIn(f"- entity: {entity}\n", graph)

    def test_own_cards_only_draw_what_was_published(self):
        asset = (ROOT.parent / "www" / "house-usage-cards.js").read_bytes()
        version = hashlib.sha256(asset).hexdigest()[:12]
        self.assertIn(f"/local/house-usage-cards.js?v={version}\n",
                      (ROOT.parent / "configuration.yaml").read_text(encoding="utf-8"))
        script = asset.decode()
        # Only the feeder, vacuum, alarm and work computer cards and the garage camera's gate button send a command (owner, 30 and 31/12/2026); the titles choose the language.
        drawing = re.sub(r"class (?:(?:Feeder|Vacuum|AlarmActions|WorkComputers|GuestNetwork)Card|CameraGate) [\s\S]*?(?:customElements\.define|class CameraStillCard)", "", script)
        self.assertNotIn("callService", drawing)
        for forbidden in ("call_service", "innerHTML +="):
            self.assertNotIn(forbidden, script)
        # The only download is the camera still, through Home Assistant's signed media address.
        self.assertEqual(script.count("fetch("), 1)
        self.assertIn('media_source/local/cameras/cftv_${number}.jpg', script)
        self.assertIn("const STILL_MAX = 30 * 60000", script)
        for name in ("house-power-card", "month-comparison-card", "reading-checks-card", "fuel-overview-card", "daily-distance-card",
                     "camera-ping-card", "unused-files-card", "weekly-review-card", "router-card"):
            self.assertEqual(script.count(f'customElements.define("{name}"'), 1)
        self.assertIn('c.title === "Now"', script)
        self.assertIn('c.title === "Month by month"', script)
        self.assertIn("            title: Now\n", self.pages[1])
        self.assertIn("            title: Month by month\n", self.pages[1])
        car = (ROOT / "en" / "vehicle_primary.yaml").read_text(encoding="utf-8")
        self.assertIn("            title: Month by month\n            name: Kilometres driven\n            entity: sensor.vehicle_primary_mileage_curve\n", car)
        for curve in ("efficiency", "range", "tank"):
            self.assertIn(f"entity: sensor.vehicle_primary_mileage_{curve}_curve\n", car)
        self.assertIn("            title: Tank now\n", car)

    def test_commands_and_limits_stay_off_the_main_tab(self):
        for page in self.pages:
            main = page.split("    path: energy\n")[1].split("\n  - title: ")[0]
            for entity in (f"switch.{METER}", f"button.{METER}", f"number.{METER}", f"time.{METER}"):
                self.assertNotIn(f"entity: {entity}", main)
            self.assertIn("/protection\n", main)

    def test_the_page_does_not_judge_the_readings(self):
        for page in self.pages:
            self.assertNotRegex(page, r"(?:states|state_attr)\([^)]*\)\s*\|\s*float")
            self.assertIn("sensor.house_energy_meter_status", page)


if __name__ == "__main__":
    unittest.main()
