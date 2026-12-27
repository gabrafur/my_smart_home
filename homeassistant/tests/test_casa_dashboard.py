"""Regression contract for the Casa (daily) and Sistema (admin) dashboards."""

from pathlib import Path
import re
import unittest


HOMEASSISTANT = Path(__file__).resolve().parents[1]
DASHBOARDS = HOMEASSISTANT / "dashboards"
CASA = DASHBOARDS / "casa.yaml"
SISTEMA = DASHBOARDS / "sistema.yaml"
CONFIGURATION = HOMEASSISTANT / "configuration.yaml"
THEME = HOMEASSISTANT / "themes" / "casa.yaml"

# Household controls that lived in the old Overview favorites.
HOUSEHOLD_CONTROLS = (
    "climate.ar_condicionado_escritorio",
    "media_player.samsung_qn90ba_50_qn50qn90bagxzd",
    "alarm_control_panel.alarme_moni_mobile",
    "button.acionar_portao_da_garagem",
    "button.acionar_portao_de_pedestres",
    "vacuum.sala_de_estar_robo_aspirador",
    "switch.lampadas_garagem",
    "switch.lampada_varanda",
    "switch.refletores_jardim",
    "switch.abajour_sala_de_estar",
    "switch.refletor_portao_carros",
    "number.area_de_servico_comedouro_cachorros_manual_feed",
)
SERVER_COMMANDS = (
    "script.pc_desligar",
    "script.pc_reiniciar",
    "script.raspberry_desligar",
    "script.raspberry_reiniciar",
)


def tile_blocks(text: str, entity: str) -> list[str]:
    """Return every card block (from its '- type:' line) that names the entity."""
    blocks = re.split(r"(?m)^(?=\s+- type: )", text)
    return [block for block in blocks if f"entity: {entity}\n" in block]


class CasaDashboardTest(unittest.TestCase):
    def test_dashboards_are_registered_with_the_right_audience(self) -> None:
        configuration = CONFIGURATION.read_text(encoding="utf-8")

        def block(key: str) -> str:
            start = configuration.index(f"\n    {key}:\n")
            match = re.compile(r"\n    [a-z-]+:\n").search(configuration, start + 1)
            end = configuration.index("\n\n", start) if match is None else match.start()
            lines = configuration[start:end].splitlines()
            return "\n".join(line for line in lines if not line.lstrip().startswith("#"))

        self.assertIn("filename: dashboards/casa.yaml", block("painel-casa"))
        self.assertNotIn("require_admin", block("painel-casa"))
        self.assertIn("filename: dashboards/en/sistema.yaml", block("painel-sistema"))
        self.assertIn("title: Carro\n", block("creta-viagens"))
        self.assertIn("title: Car\n", block("creta-en"))
        for key in ("painel-sistema", "casa-en", "creta-en"):
            with self.subTest(dashboard=key):
                self.assertIn("require_admin: true", block(key))
        for retired in ("house-status:", "raspberry-pi-system-health:"):
            self.assertNotIn(retired, configuration)

    def test_household_controls_are_preserved(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        for entity in HOUSEHOLD_CONTROLS:
            with self.subTest(entity=entity):
                self.assertIn(f"entity: {entity}\n", casa)

    def test_feeder_tile_shows_the_reported_value_without_confirming_a_new_portion(self) -> None:
        for path, heading, label, note in (
            (CASA, "Comedouro dos cachorros", "Última porção reportada", "sem confirmação de novo registro"),
            (DASHBOARDS / "en" / "casa.yaml", "Dog feeder", "Last reported portion", "with no confirmed new report"),
        ):
            with self.subTest(path=path):
                dashboard = path.read_text(encoding="utf-8")
                section = dashboard.split(f"heading: {heading}\n", 1)[1].split("\n      - type: grid", 1)[0]
                blocks = tile_blocks(section, "sensor.area_de_servico_comedouro_cachorros_feed_report")
                self.assertEqual(len(blocks), 1)
                self.assertIn(f"name: {label}\n", blocks[0])
                self.assertNotIn("state_content:", blocks[0])
                self.assertNotIn("hide_state:", blocks[0])
                self.assertIn(note, section)

    def test_network_and_backups_uses_the_active_zigbee_radio_for_firmware_status(self) -> None:
        for path in (SISTEMA, DASHBOARDS / "en" / "sistema.yaml"):
            with self.subTest(path=path):
                dashboard = path.read_text(encoding="utf-8")
                details = dashboard.split("    path: rede-backups\n", 1)[1].split("    path: uso-codex\n", 1)[0]
                tile = re.search(r"type: tile\n\s+entity: update\.slzb_mrw10u_zigbee_firmware_2\n[\s\S]*?\n {10}- ", details)
                self.assertIsNotNone(tile)
                self.assertIn("state_content: installed_version\n", tile.group(0))
                self.assertNotIn("entity: update.slzb_mrw10u_zigbee_firmware\n", dashboard)

    def test_host_commands_live_only_in_the_admin_health_commands_and_confirm(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        sistema = SISTEMA.read_text(encoding="utf-8")
        health, _ = sistema.split("    path: servidor\n", 1)
        commands = health.split("heading: Comandos\n", 1)[1]
        self.assertCountEqual(re.findall(r"(?m)^\s+perform_action: (\S+)$", health), SERVER_COMMANDS)
        for entity in SERVER_COMMANDS:
            with self.subTest(entity=entity):
                self.assertNotIn(entity, casa)
                blocks = tile_blocks(sistema, entity)
                self.assertEqual(len(blocks), 1)
                self.assertIn("confirmation:", blocks[0])
                self.assertIn("hide_state: true", blocks[0])
                self.assertIn("columns: 6", blocks[0])
                self.assertIn(f"entity: {entity}\n", commands)

    def test_home_keeps_dedicated_controls_and_vacuum_stays_in_routine(self):
        for lang in ("", "en"):
            text = (DASHBOARDS / lang / "casa.yaml").read_text()
            home = text.split("    path: inicio\n", 1)[1].split("\n  - title:", 1)[0]
            for marker in ("Acesso rápido", "Quick access", "mdi:gesture-tap-button", "vacuum.sala_de_estar_robo_aspirador"):
                self.assertNotIn(marker, home)
            self.assertIn("entity: climate.ar_condicionado_escritorio", home)
            self.assertIn("entity: input_text.alexa_mensagem", home)
            sections = home.split("\n      - type: grid\n")[1:]
            car, alexa = ("Car", "Speak on Alexa") if lang else ("Carro", "Falar na Alexa")
            headings = [re.search(r"heading: (.+)", section).group(1) for section in sections]
            self.assertEqual(headings.index(car) + 1, headings.index(alexa))
            self.assertIn("entity: device_tracker.vehicle_primary_location_nodered", sections[headings.index(car)])
            self.assertIn("entity: input_text.alexa_mensagem", sections[headings.index(alexa)])
            self.assertIn("entity: binary_sensor.cftv_nvr_online", home)
            self.assertEqual(home.count("column_span: 2"), 1)
            routine = text.split("    path: rotina\n", 1)[1].split("\n  - title:", 1)[0]
            vacuum = routine.split("entity: vacuum.sala_de_estar_robo_aspirador\n", 1)[1].split("\n          - type:", 1)[0]
            self.assertIn("type: vacuum-commands", vacuum)
            for command in ("start_pause", "return_home", "locate"):
                self.assertIn(f"- {command}", vacuum)
            for entity in ("sensor.sala_de_estar_robo_aspirador_battery", "select.sala_de_estar_robo_aspirador_mode", "number.area_de_servico_comedouro_cachorros_manual_feed"):
                self.assertIn(f"entity: {entity}\n", routine)
            security = text.split("    path: seguranca\n", 1)[1].split("\n  - title:", 1)[0]
            for entity in ("button.acionar_portao_da_garagem", "button.acionar_portao_de_pedestres",
                           "alarm_control_panel.alarme_moni_mobile"):
                self.assertIn("entity: " + entity + "\n", security)

    def test_each_gate_has_one_card_with_status_and_confirmed_button(self) -> None:
        for path, car, pedestrian in (
            (CASA, "Acionar o portão dos carros?", "Abrir o portão de pedestres?"),
            (DASHBOARDS / "en" / "casa.yaml", "Operate the car gate?", "Open the pedestrian gate?"),
        ):
            cards = re.split(r"(?m)^(?=          - type: )", path.read_text(encoding="utf-8"))
            for button, contact, role, question, places in (
                ("button.acionar_portao_da_garagem", "binary_sensor.sensor_portao_garagem_carros_contact",
                 "garage", car, 3),
                ("button.acionar_portao_de_pedestres", "binary_sensor.sensor_portao_entrada_pedestres_contact",
                 "pedestrian", pedestrian, 2),
            ):
                blocks = [card for card in cards if button in card]
                self.assertEqual(len(blocks), places)
                for block in blocks:
                    with self.subTest(dashboard=path, button=button):
                        self.assertTrue(block.startswith("          - type: entities\n"))
                        self.assertIn(f"entity: {contact}\n", block)
                        # Without a confirmed reading the status row gives way to a notice.
                        self.assertEqual(block.count(f"entity: sensor.security_access_{role}\n"), 2)
                        # One press, always confirmed; holding opens nothing that could press.
                        self.assertEqual(block.count("perform_action: button.press\n"), 1)
                        self.assertEqual(block.count(f"confirmation:\n                      text: {question}\n"), 1)
                        self.assertEqual(block.count("hold_action:\n                    action: none\n"), 3)
                        self.assertIn(f"entity: {button}\n                    state: unavailable\n", block)
                        self.assertIn(f"entity: {button}\n                    state_not: unavailable\n", block)
                        self.assertNotIn("entity: switch.", block)

    def test_alarm_and_car_lock_never_act_from_a_tap(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        for block in tile_blocks(casa, "alarm_control_panel.alarme_moni_mobile"):
            self.assertNotIn("perform_action", block)
        for block in tile_blocks(casa, "lock.vehicle_primary_door_lock"):
            self.assertNotIn("perform_action", block)
            self.assertIn("navigation_path: /creta-viagens", block)

    def test_office_ac_is_fully_controlled_without_the_default_dialog(self) -> None:
        # Owner asked (28-29/11/2026) for power, mode, target, fan and swing on the dashboard itself,
        # on Início and in the room: one main card plus a 2x2 grid of half-width cards.
        casa = CASA.read_text(encoding="utf-8")
        # Whole cards: split only at card-level items (10 spaces), keeping their features.
        cards = re.split(r"(?m)^(?=          - type: )", casa)
        climate = [b for b in cards if b.startswith("          - type: tile\n")
                   and "entity: climate.ar_condicionado_escritorio\n" in b]
        main = [b for b in climate if "name: Ar-condicionado\n" in b]
        self.assertEqual(len(main), 2)
        for block in main:
            with self.subTest(card="main"):
                self.assertIn("action: toggle", block)
                self.assertIn("- current_temperature", block)
                self.assertIn("columns: 12", block)
                self.assertIn('- "off"', block)
                for feature in ("climate-hvac-modes", "target-temperature"):
                    self.assertIn(f"- type: {feature}\n", block)
        for name, feature in (("Ventilador", "climate-fan-modes"), ("Swing", "climate-swing-modes")):
            blocks = [b for b in climate if f"name: {name}\n" in b]
            with self.subTest(card=name):
                self.assertEqual(len(blocks), 2)
                for block in blocks:
                    self.assertIn(f"- type: {feature}\n", block)
                    self.assertIn("style: dropdown", block)
                    self.assertIn("hide_state: true", block)  # the dropdown already shows the value
                    self.assertNotIn("action: toggle", block)
                    self.assertNotIn("columns: 12", block)
        self.assertEqual(casa.count("state_content: current_temperature"), 2)
        # On a computer the Início section spans two columns so it is not much taller than its
        # neighbours (owner, 29/11/2026); phones collapse it to one column.
        inicio = casa.split("  - title: Ambientes", 1)[0]
        self.assertIn("        column_span: 2\n        cards:\n          - type: heading\n            heading: Ar do escritório", inicio)

    def test_gate_relay_is_never_shown_on_a_dashboard(self) -> None:
        # Only the Node-RED gate flow pulses the relay; no user may toggle it.
        for path in sorted(DASHBOARDS.rglob("*.yaml")):
            with self.subTest(dashboard=path.name):
                text = path.read_text(encoding="utf-8")
                self.assertNotIn("entity: switch.rele_acionador_portao", text)
                self.assertNotIn("switch.rele_abertura_portao_pedestre", text)

    def test_technical_alerts_stay_out_of_the_household_dashboard(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        sistema = SISTEMA.read_text(encoding="utf-8")
        self.assertNotIn("heading: Atenção", casa)
        self.assertIn("heading: Pede atenção", sistema)
        self.assertIn("sensor.tuya_devices_state", sistema)

    def test_health_dashboard_scopes_tuya_to_monitor_coverage_in_both_languages(self) -> None:
        # 11/12/2026: a tile like the other services, never a loose text line; it never says the
        # whole Tuya is offline, only how many confirmed devices are, and never names them.
        for path, services, offline_name in [
            (SISTEMA, "Serviços", "Aparelhos Tuya fora do ar"),
            (DASHBOARDS / "en" / "sistema.yaml", "Services", "Tuya devices offline"),
        ]:
            with self.subTest(path=path):
                dashboard = path.read_text(encoding="utf-8")
                panel = dashboard.split("    path: servidor")[0]
                details = dashboard.split("    path: rede-backups\n", 1)[1].split("    path: uso-codex", 1)[0]
                self.assertNotIn("binary_sensor.tuya_devices", panel)
                priority, service_section = panel.split(f"heading: {services}\n", 1)
                self.assertNotIn("sensor.tuya_devices_state", priority)
                service_section = service_section.split("      - type: grid", 1)[0]
                self.assertNotIn("entity_id: sensor.tuya_devices_state", service_section)
                self.assertNotIn("offline_devices", service_section)
                blocks = re.findall(r"- type: tile\n\s+entity: sensor\.tuya_devices_state\n[\s\S]*?(?=\n {10}- |\Z)",
                                    service_section)
                self.assertEqual(len(blocks), 2)
                offline, other = blocks
                self.assertIn(f"name: {offline_name}\n", offline)
                self.assertIn("color: amber", offline)
                self.assertRegex(offline, r"state_content:\n\s+- confirmed_offline_device_count\n\s+- last_changed")
                self.assertRegex(offline, r"entity: sensor\.tuya_devices_state\n\s+state: offline")
                self.assertRegex(other, r"state_not:\n\s+- online\n\s+- offline")
                for block in blocks:
                    self.assertIn("columns: 12", block)
                    self.assertRegex(block, r"tap_action:\n\s+action: navigate\n"
                                            r"\s+navigation_path: /painel-sistema/rede-backups")
                    self.assertNotRegex(block, r"state:\n\s+- online|state: online")
                for attribute in ("checked_at", "last_outage", "last_recovery", "failure_confirmation_s", "recovery_confirmation_s"):
                    self.assertRegex(details, rf"entity: sensor\.tuya_devices_state\n\s+attribute: {attribute}")
                self.assertNotIn("confirmed_offline_device_count", details)

    def test_public_dashboards_use_role_entities_for_people(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        self.assertNotRegex(casa, r"\bperson\.")
        self.assertIn("device_tracker.resident_primary_location", casa)
        self.assertIn("device_tracker.resident_secondary_location", casa)
        self.assertNotIn("vehicle_primary_door_lock", casa.replace("lock.vehicle_primary_door_lock", ""))

    def test_theme_has_light_and_dark_modes(self) -> None:
        theme = THEME.read_text(encoding="utf-8")
        self.assertRegex(theme, r"(?m)^casa:$")
        self.assertIn("    light:", theme)
        self.assertIn("    dark:", theme)
        self.assertIn('primary-color: "#2b5f8a"', theme)


if __name__ == "__main__":
    unittest.main()
