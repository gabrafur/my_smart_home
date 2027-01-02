"""The Sistema dashboard shows whether the Node-RED emergency AC plan is ready, acting or failed."""

from __future__ import annotations

from pathlib import Path
import re
import unittest

ROOT = Path(__file__).parents[1]
PACKAGE = (ROOT / "packages" / "raspberry_pi_system_health.yaml").read_text(encoding="utf-8")
MACROS = (ROOT / "custom_templates" / "raspberry_health.jinja").read_text(encoding="utf-8")
DASHBOARD = (ROOT / "dashboards" / "sistema.yaml").read_text(encoding="utf-8")
ENGLISH = (ROOT / "dashboards" / "en" / "sistema.yaml").read_text(encoding="utf-8")
STATUSES = {
    "ready": ("pronto", "green"),
    "hot": ("CPU quente", "amber"),
    "engaged": ("ar ligado", "blue"),
    "not_engaged": ("ar não ligou", "red"),
    "not_released": ("ar não restaurado", "red"),
    "blocked": ("bloqueado", "red"),
}


def entity_block(unique_id: str) -> str:
    match = re.search(rf"\n      - name: [^\n]+\n        unique_id: {unique_id}\n[\s\S]*?(?=\n      - name: |\n  - |\nautomation:)", PACKAGE)
    assert match, unique_id
    return match.group(0)


def section() -> str:
    server = DASHBOARD.split("    path: server\n", 1)[1].split("    path: network-backups\n", 1)[0]
    return server.split("            heading: Ar de emergência\n", 1)[1].split("      # ", 1)[0].split("      - type: grid", 1)[0]


class EmergencyCoolingWatchTest(unittest.TestCase):
    def test_watch_uses_one_rule_that_the_node_red_test_compares(self) -> None:
        self.assertRegex(MACROS, r"macro emergency_cooling_policy\(\) -%}\n\{\{ \{'start_above': \d+, 'start_for_min': \d+, 'stop_below': \d+, 'stop_for_min': \d+, 'grace_min': \d+\} \| to_json \}\}")
        for unique_id in ("status", "late_start", "late_release", "last_peak"):
            with self.subTest(unique_id=unique_id):
                block = entity_block(f"raspberry_pi_emergency_cooling_{unique_id}")
                self.assertIn("import emergency_cooling_policy", block)
                # Limits come from the macro; a literal threshold here would be a second definition.
                self.assertNotRegex(block, r"[<>] ?(?:67|62)\b|minutes: \d")

    def test_status_names_every_outcome_and_only_reads_the_air_conditioner(self) -> None:
        status = entity_block("raspberry_pi_emergency_cooling_status")
        state = status.split("attributes:", 1)[0]
        produced = set(re.findall(r"^\s+(\w+)$", state, re.M)) | set(re.findall(r"'(\w+)'", state))
        self.assertEqual(produced & set(STATUSES), set(STATUSES))
        self.assertIn("is_state('binary_sensor.raspberry_pi_emergency_cooling_late_start', 'on')", status)
        self.assertIn("is_state('binary_sensor.nodered_runtime', 'off')", status)
        self.assertNotRegex(PACKAGE, r"(?:action|service): climate\.")

    def test_records_are_trigger_based_and_never_use_last_changed(self) -> None:
        for unique_id, entity in (("last_peak", "sensor.raspberry_pi_cpu_temperature"),
                                  ("last_engaged", "input_boolean.raspberry_pi_emergency_cooling")):
            with self.subTest(unique_id=unique_id):
                trigger = PACKAGE.split(f"unique_id: raspberry_pi_emergency_cooling_{unique_id}\n", 1)[0].rsplit("\n  - triggers:\n", 1)[1]
                self.assertIn(f"entity_id: {entity}", trigger)
                self.assertNotIn("\n  - ", trigger)
                block = entity_block(f"raspberry_pi_emergency_cooling_{unique_id}")
                self.assertIn("device_class: timestamp", block)
                self.assertIn("duration:", block)
                self.assertNotIn("last_changed", block)

    def test_server_tab_shows_the_plan_next_to_the_fan(self) -> None:
        server = DASHBOARD.split("    path: server\n", 1)[1]
        self.assertLess(server.index("heading: Energia e refrigeração"), server.index("heading: Ar de emergência"))
        self.assertLess(server.index("heading: Ar de emergência"), server.index("heading: Rotinas"))
        block = section()
        for state, (label, color) in STATUSES.items():
            with self.subTest(state=state):
                self.assertRegex(block, rf"name: Plano de emergência · {label}\n\s+icon: [\w:-]+\n\s+color: {color}\n[\s\S]*?entity: sensor\.raspberry_pi_emergency_cooling_status\n\s+state: {state}\n")
        self.assertIn("name: Plano de emergência · sem leitura", block)
        self.assertEqual(block.count("state_content: rule"), 6)
        self.assertEqual(block.count("state_content: reason"), 1)
        for entity, name in (("last_peak", "Último pico acima do gatilho"), ("last_engaged", "Último acionamento")):
            with self.subTest(entity=entity):
                self.assertRegex(block, rf"entity: sensor\.raspberry_pi_emergency_cooling_{entity}\n\s+name: {name}\n[\s\S]*?- state\n\s+- duration\n")
                self.assertIn(f"name: {name} · nenhum registrado", block)
        # Read-only, and the rule is published by the producer, never repeated in the cards.
        self.assertNotIn("perform_action", block)
        self.assertNotIn("last_changed", block)
        self.assertNotRegex(block, r"\b(?:67|62) ?°C")
        self.assertIn("heading: Emergency AC", ENGLISH)
        self.assertIn("name: Emergency plan · ready", ENGLISH)


if __name__ == "__main__":
    unittest.main()
