"""Static contract for the helper that remembers each thermostat's last set temperature."""

from pathlib import Path
import unittest


PACKAGE = Path(__file__).resolve().parents[1] / "packages" / "termostatos.yaml"


class ThermostatLastSetTest(unittest.TestCase):
    def setUp(self) -> None:
        self.text = PACKAGE.read_text(encoding="utf-8")

    def test_one_generic_sensor_covers_every_climate_entity(self) -> None:
        self.assertIn("default_entity_id: sensor.termostatos_ultima_temperatura_ajustada", self.text)
        self.assertIn("{% for s in states.climate %}", self.text)
        self.assertNotIn("entity_id: climate.", self.text)  # no hard-coded thermostat

    def test_turning_off_right_after_a_change_is_captured_from_the_event(self) -> None:
        # Owner asked (29/11/2026) that a set-then-off within a minute is not lost.
        self.assertIn("event_type: state_changed", self.text)
        self.assertIn("id: climate_change", self.text)
        self.assertIn("ev.old_state.attributes.temperature is number", self.text)
        self.assertIn("ev.old_state.last_updated.isoformat()", self.text)

    def test_the_event_trigger_is_filtered_to_climate_before_any_work(self) -> None:
        conditions = self.text.split("    conditions:", 1)[1].split("    sensor:", 1)[0]
        self.assertIn("trigger.id != 'climate_change'", conditions)
        self.assertIn("startswith('climate.')", conditions)

    def test_minute_and_start_triggers_remain_as_a_safety_net(self) -> None:
        self.assertIn('minutes: "/1"', self.text)
        self.assertIn("event: start", self.text)

    def test_it_is_not_a_native_automation(self) -> None:
        self.assertNotIn("automation:", self.text)


if __name__ == "__main__":
    unittest.main()
