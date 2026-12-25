import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
EXPECTED_NATIVE_AUTOMATIONS = {
    "1783799940000",
    "portao_garagem_rele_preso_em_on",
    "portao_pedestre_rele_preso_em_on",
    "raspberry_pi_health_problem_notification",
    "raspberry_pi_health_recovery_notification",
    "raspberry_pi_memory_pressure_notification",
    "raspberry_pi_home_assistant_started",
    "nodered_runtime_availability_notification",
}


def automation_ids(path: Path) -> set[str]:
    text = path.read_text(encoding="utf-8")
    if path.name != "automations.yaml":
        match = re.search(r"(?ms)^automation:\s*\n(?P<body>(?:^[ \t].*\n?)*)", text)
        if not match:
            return set()
        text = match.group("body")
    return set(re.findall(r'(?m)^\s*- id:\s*["\']?([^\s"\']+)', text))


class NativeAutomationBoundaryTests(unittest.TestCase):
    def test_only_reviewed_native_automations_exist(self):
        actual = automation_ids(ROOT / "homeassistant" / "automations.yaml")
        for package in (ROOT / "homeassistant" / "packages").glob("*.yaml"):
            actual.update(automation_ids(package))
        self.assertEqual(EXPECTED_NATIVE_AUTOMATIONS, actual)

    def test_garage_watchdog_can_only_open_the_contact(self):
        package = (ROOT / "homeassistant" / "packages" / "portao_garagem.yaml").read_text(
            encoding="utf-8"
        )
        watchdog = package.split("- id: portao_garagem_rele_preso_em_on", 1)[1]
        self.assertIn('for: "00:00:05"', watchdog)
        self.assertIn("action: switch.turn_off", watchdog)
        self.assertNotIn("action: switch.turn_on", watchdog)

    def test_pedestrian_package_only_requests_and_only_opens_the_contact(self):
        package = (ROOT / "homeassistant" / "packages" / "portao_pedestre.yaml").read_text(
            encoding="utf-8"
        )
        code = "\n".join(line for line in package.splitlines() if not line.lstrip().startswith("#"))
        # A flow without the pedestrian group ignores this action; "single" would move the garage gate.
        self.assertIn("action: pedestrian_single", code)
        self.assertNotIn("action: single", code)
        self.assertEqual(code.count("- event: portao_garagem_pulso_solicitado"), 1)
        watchdog = "is_state('automation.portao_de_pedestres_seguranca_rele_preso_em_on', 'on')"
        self.assertIn(watchdog, code.split("press:", 1)[0])
        self.assertIn('watchdog_active: "{{ ' + watchdog + ' }}"', code)
        self.assertIn('for: "00:00:02"', code)
        # The stuck relay and the retry are the only triggers, and OFF is the only relay action.
        self.assertEqual(re.findall(r"- trigger: (\w+)", code), ["state", "time_pattern"])
        self.assertIn('seconds: "/10"', code)
        conditions = code.split("    conditions:\n", 1)[1].split("    actions:\n", 1)[0]
        self.assertEqual(conditions, (
            "      - condition: state\n"
            "        entity_id: switch.rele_abertura_portao_pedestre\n"
            '        state: "on"\n'
            '        for: "00:00:02"\n'
        ))
        self.assertEqual(
            re.findall(r"- action: (\S+)", code),
            ["switch.turn_off", "logbook.log", "persistent_notification.create"],
        )
        actions = code.split("    actions:\n", 1)[1]
        # Retries send OFF again, but only the first run since the relay went on tells the owner.
        order = [actions.index(x) for x in (
            "primeiro_aviso: >-", "switch.turn_off", 'value_template: "{{ primeiro_aviso }}"',
            "logbook.log", "persistent_notification.create",
        )]
        self.assertEqual(order, sorted(order))
        self.assertIn("requested_at_ms:", code)
        # A failed OFF or logbook call must not suppress the notice.
        self.assertEqual(actions.count("        continue_on_error: true\n"), 2)
        self.assertNotIn("rele_acionador_portao", code)

    def test_tv_wake_uses_internal_event_and_secret(self):
        automation = (ROOT / "homeassistant" / "automations.yaml").read_text(
            encoding="utf-8"
        )
        self.assertIn("trigger: samsungtv.turn_on", automation)
        self.assertIn("action: wake_on_lan.send_magic_packet", automation)
        self.assertIn("mac: !secret tv_sala_mac", automation)

    def test_nodered_watchdog_is_independent_and_notifies_primary(self):
        package = (
            ROOT / "homeassistant" / "packages" / "nodered_flow_health.yaml"
        ).read_text(encoding="utf-8")
        self.assertIn("topic: nodered/status", package)
        self.assertIn('delay: "00:01:30"', package)
        self.assertIn("entity_id: input_boolean.nodered_runtime_incident", package)
        self.assertIn("role: mobile_primary", package)
        self.assertIn("action: notify_3", package)
        self.assertNotIn("mobile_secondary", package)

    def test_nodered_incident_status_projects_the_watchdog_without_control(self):
        package = (
            ROOT / "homeassistant" / "packages" / "nodered_flow_health.yaml"
        ).read_text(encoding="utf-8")
        projection, watchdog = package.split("\ntemplate:\n", 1)[1].split("\nautomation:\n", 1)
        self.assertIn("default_entity_id: binary_sensor.nodered_runtime_incident", projection)
        self.assertIn("device_class: problem", projection)
        self.assertIn("not is_state('input_boolean.nodered_runtime_incident', 'unavailable')", projection)
        self.assertIn("states('input_boolean.nodered_runtime_incident')", projection)
        self.assertIn("(incident == 'on') if incident in ['on', 'off'] else none", projection)
        self.assertNotIn("action:", projection)
        self.assertIn("action: input_boolean.turn_on", watchdog)
        self.assertIn("action: input_boolean.turn_off", watchdog)
        self.assertNotIn("binary_sensor.nodered_runtime_incident", watchdog)

    def test_memory_pressure_alerts_use_fresh_producer_transitions(self):
        package = (
            ROOT / "homeassistant" / "packages" / "raspberry_pi_system_health.yaml"
        ).read_text(encoding="utf-8")
        for suffix in ("warning", "critical"):
            status = package.split(f"unique_id: raspberry_pi_swap_{suffix}\n", 1)[1].split("\n      - name:", 1)[0]
            self.assertIn("state_attr('sensor.raspberry_pi_memory_pressure', 'severity')", status)
            self.assertIn("rule_id: low_ram_sustained_psi_v1", status)
            self.assertNotIn("sensor.raspberry_pi_swap_usage", status)
            self.assertNotIn(f"binary_sensor.raspberry_pi_swap_{suffix}", package.split("\nautomation:\n", 1)[1])
        alert = package.split("  - id: raspberry_pi_memory_pressure_notification\n", 1)[1].split("\n  - id: ", 1)[0]
        self.assertIn("entity_id: sensor.raspberry_pi_metrics_raw\n        attribute: memory_pressure", alert)
        self.assertIn("'pressure_started', 'pressure_aggravated', 'pressure_recovered'", alert)
        self.assertIn("sample.get('status') == 'observed'", alert)
        self.assertIn("sample.get('collected_at') != previous.get('collected_at')", alert)
        self.assertEqual(alert.count("notification_id: raspberry_pi_memory_pressure"), 2)


if __name__ == "__main__":
    unittest.main()
