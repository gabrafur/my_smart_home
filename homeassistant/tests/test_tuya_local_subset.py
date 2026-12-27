"""Contract of the reduced Tuya Local copy: pinned files, three devices and guarded commands."""

import hashlib
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1] / "custom_components" / "tuya_local"
DEVICES = ROOT / "devices"


def entities(name):
    return (DEVICES / name).read_text().split("\n  - entity: ")[1:]


class TuyaLocalSubsetTests(unittest.TestCase):
    def test_every_file_is_pinned(self):
        pinned = json.loads((ROOT / "upstream.json").read_text())["files"]
        found = {
            str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in ROOT.rglob("*")
            if path.is_file() and "__pycache__" not in path.parts and path.name != "upstream.json"
        }
        self.assertEqual(found, pinned)

    def test_only_the_three_devices_and_every_platform_they_need(self):
        names = sorted(path.name for path in DEVICES.glob("*.yaml"))
        self.assertEqual(names, ["dewin_kws306wf_energymeter.yaml", "lds_robot_vacuum.yaml", "paf_a07_petfeeder.yaml"])
        for name in names:
            for entity in entities(name):
                self.assertTrue((ROOT / (entity.split("\n")[0] + ".py")).is_file(), entity)

    def test_meter_commands_stay_out_of_voice_assistants(self):
        # Home Assistant exposes new switches by default, except in the config category.
        for entity in entities("dewin_kws306wf_energymeter.yaml"):
            if entity.split("\n")[0] in ("switch", "button", "number", "time"):
                self.assertRegex(entity, r"\n    category: config\n", entity)

    def test_total_power_keeps_two_decimals(self):
        # The total has a fallback mapping without scale, so the display would round to whole kW.
        total = [e for e in entities("dewin_kws306wf_energymeter.yaml") if "- id: 9\n" in e]
        self.assertEqual(len(total), 1)
        self.assertIn("\n        precision: 2\n", total[0])

    def test_feeder_has_no_factory_reset(self):
        self.assertNotIn("entity: button", (DEVICES / "paf_a07_petfeeder.yaml").read_text())

    def test_feeder_accepts_the_whole_range_of_the_device(self):
        text = (DEVICES / "paf_a07_petfeeder.yaml").read_text()
        self.assertIn("          min: 1\n          max: 40\n", text)

    def test_robot_reports_paused_and_hides_what_erases_the_map(self):
        text = (DEVICES / "lds_robot_vacuum.yaml").read_text()
        # vacuum.py only knows "paused"; any other word would show the robot as cleaning.
        self.assertIn("- dps_val: paused\n            value: paused\n", text)
        for entity in entities("lds_robot_vacuum.yaml"):
            if entity.split("\n")[0] == "select":
                self.assertIn("\n    category: config\n", entity)
            if "name: Map reset" in entity or "name: Command\n" in entity:
                self.assertIn("\n    hidden: true\n", entity)

    def test_no_periodic_network_scan(self):
        text = re.sub(r"(?m)^\s*#.*$", "", (ROOT / "discovery.py").read_text())
        self.assertNotIn("= async_track_time_interval(", text)


if __name__ == "__main__":
    unittest.main()
