"""Regression contract for the Casa (daily) and Sistema (admin) dashboards."""

from pathlib import Path
import re
import unittest


HOMEASSISTANT = Path(__file__).resolve().parents[1]
DASHBOARDS = HOMEASSISTANT / "dashboards"
ROOT = Path(__file__).resolve().parents[1]
CASA = DASHBOARDS / "casa.yaml"
SISTEMA = DASHBOARDS / "sistema.yaml"
CONFIGURATION = HOMEASSISTANT / "configuration.yaml"
THEME = HOMEASSISTANT / "themes" / "casa.yaml"

# Household controls that lived in the old Overview favorites.
HOUSEHOLD_CONTROLS = (
    "climate.ar_condicionado_escritorio",
    "climate.ar_condicionado_quarto_principal",
    "media_player.todo_lugar",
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

        self.assertIn("filename: dashboards/casa.yaml", block("house-home-pt"))
        self.assertNotIn("require_admin", block("house-home-pt"))
        self.assertIn("filename: dashboards/en/sistema.yaml", block("house-system"))
        self.assertIn("title: Carro\n", block("house-car-pt"))
        self.assertIn("title: Car\n", block("house-car"))
        for key in ("house-system", "house-home", "house-car"):
            with self.subTest(dashboard=key):
                self.assertIn("require_admin: true", block(key))
        for retired in ("house-status:", "raspberry-pi-system-health:"):
            self.assertNotIn(retired, configuration)

    def test_addresses_are_english_and_every_internal_link_resolves(self) -> None:
        files = {"house-home-pt": "casa.yaml", "house-home": "en/casa.yaml", "house-car-pt": "vehicle_primary.yaml",
                 "house-car": "en/vehicle_primary.yaml", "house-cameras-pt": "seguranca.yaml",
                 "house-cameras": "en/seguranca.yaml", "house-energy-pt": "energia.yaml",
                 "house-energy": "en/energia.yaml", "house-system": "en/sistema.yaml"}
        views = {key: re.findall(r"^    path: (\S+)$", (DASHBOARDS / name).read_text(encoding="utf-8"), re.M)
                 for key, name in files.items()}
        for key in ("house-home", "house-car", "house-cameras", "house-energy"):
            self.assertEqual(views[key], views[key + "-pt"], "both languages share the same tab addresses")
        # Owner's rule (27/12/2026): addresses are English even on the Portuguese copy.
        self.assertEqual(views["house-home-pt"], ["home", "rooms", "garden", "security"])
        self.assertEqual(views["house-energy-pt"], ["energy", "protection", "history"])
        for name in files.values():
            text = (DASHBOARDS / name).read_text(encoding="utf-8")
            for link in set(re.findall(r"(?:navigation|back)_path: /(\S+)", text)):
                key, _, view = link.partition("/")
                with self.subTest(dashboard=name, link=link):
                    if key.startswith("house-"):
                        self.assertIn(key, views)
                        self.assertTrue(not view or view in views[key], link)
                    else:
                        self.assertIn(key, ("home", "map", "maintenance", "chat-assistants"))

    def test_household_controls_are_preserved(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        for entity in HOUSEHOLD_CONTROLS:
            with self.subTest(entity=entity):
                self.assertIn(f"entity: {entity}\n", casa)

    def test_feeder_serves_only_on_a_press_and_says_what_the_report_cannot_tell(self) -> None:
        card = (ROOT / "www/house-usage-cards.js").read_text(encoding="utf-8").split("class FeederCard", 1)[1].split("customElements.define", 1)[0]
        self.assertEqual(card.count("callService("), 1, "one command: the feeder's own number")
        self.assertIn('callService("number", "set_value", {value: this.portions}, {entity_id: c.feed})', card)
        self.assertIn("this.portions ??= 1;", card)
        # Feeding is a physical action: the first press only asks (rule at the top of casa.yaml).
        self.assertLess(card.index("if (!this.asked)"), card.index("callService("))
        self.assertNotIn("text\", \"set_value", card)
        for note in ("Porções iguais seguidas contam uma vez", "Equal servings in a row count once", "O plano ainda não é lido aqui"):
            self.assertIn(note, card)

    def test_vacuum_uses_only_native_commands(self) -> None:
        card = (ROOT / "www/house-usage-cards.js").read_text(encoding="utf-8").split("class VacuumCard", 1)[1].split("customElements.define", 1)[0]
        self.assertEqual(set(re.findall(r'action\("([a-z_]+)"', card)), {"pause", "start", "clean_spot", "stop", "return_to_base", "locate"})
        self.assertNotRegex(card, r"send_command|map_reset|text\.")

    def test_alexa_messages_are_six_and_only_fill_the_draft(self) -> None:
        for path in (CASA, DASHBOARDS / "en" / "casa.yaml"):
            home = path.read_text(encoding="utf-8").split("\n  - title:", 2)[1]
            buttons = re.findall(r"perform_action: input_text\.set_value\n\s+target:\n\s+entity_id: input_text\.alexa_mensagem\n\s+data:\n\s+value: (.+)\n", home)
            self.assertEqual(len(buttons), 6)
            self.assertEqual(len(set(buttons)), 6)

    def test_network_and_backups_uses_the_active_zigbee_radio_for_firmware_status(self) -> None:
        for path in (SISTEMA, DASHBOARDS / "en" / "sistema.yaml"):
            with self.subTest(path=path):
                dashboard = path.read_text(encoding="utf-8")
                details = dashboard.split("    path: network-backups\n", 1)[1].split("    path: claude\n", 1)[0]
                updates = details.split("    path: updates\n", 1)[1].split("\n  - title:", 1)[0]
                self.assertIn("entity: update.slzb_mrw10u_zigbee_firmware_2\n", updates)
                # Owner, 30/12/2026: everything that receives updates, the system packages included.
                for entity in ("sensor.raspberry_host_packages", "sensor.ap_eap650_firmware", "sensor.atualizacao_dietpi", "sensor.atualizacao_core",
                               "sensor.atualizacao_tailscale", "sensor.atualizacao_vault", "sensor.atualizacao_codex", "sensor.atualizacao_npm_scan"):
                    self.assertEqual(updates.count(f"entity: {entity}\n"), 1)
                self.assertEqual(len(re.findall(r"entity: update\.", updates)), 5)
                self.assertEqual(len(re.findall(r"entity: sensor\.atualizacao_image_", updates)), 6)
                self.assertNotIn("entity: update.slzb_mrw10u_zigbee_firmware\n", dashboard)

    def test_host_commands_live_only_in_the_admin_health_commands_and_confirm(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        sistema = SISTEMA.read_text(encoding="utf-8")
        health, _ = sistema.split("    path: server\n", 1)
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

    def test_home_has_six_sections_and_leaves_details_to_other_pages(self):
        # Owner, 27/12/2026: gates with the usual button, both ACs in one layout, a menu by room instead of the
        # lights list; no office door, recorder or Access/Cameras shortcuts on the home view.
        for lang in ("", "en"):
            text = (DASHBOARDS / lang / "casa.yaml").read_text()
            home = text.split("    path: home\n", 1)[1].split("\n  - title:", 1)[0]
            for marker in ("Acesso rápido", "Quick access", "type: vacuum-commands", "sensor_porta_escritorio_contact",
                           "cftv_nvr", "mdi:history"):
                # Badges may name the office door, but only while it has a problem.
                self.assertNotIn(marker, home.split("    sections:\n", 1)[1])
            sections = home.split("\n      - type: grid\n")[1:]
            headings = [re.search(r"heading: (.+)", section).group(1) for section in sections]
            self.assertEqual(headings, ["Security", "Car", "Cameras", "Air conditioner", "Rooms", "Speak on Alexa"] if lang
                             else ["Segurança", "Carro", "Câmeras", "Ar-condicionado", "Cômodos", "Falar na Alexa"])
            # One tab holds every room and the routine; nothing opens as a separate page.
            self.assertNotIn("subview: true", text)
            self.assertIn("/rooms\n", sections[4])
            # Owner, 30/12/2026: a camera preview that opens the page, on four secondary streams.
            pages = "/house-cameras" + ("" if lang else "-pt")
            cameras = next(part for part in sections if "camera_image:" in part)
            self.assertNotIn("column_span", cameras.split("cards:", 1)[0], "one normal column (owner, 30/12/2026)")
            shown = re.findall(r"camera_image: camera\.cftv_(\d\d)\n", cameras)
            self.assertEqual(cameras.count("type: custom:camera-still-card\n"), len(shown))
            # Owner, 30/12/2026: every camera shows its last picture (under 30 minutes) until the video opens.
            panel = (DASHBOARDS / lang / "seguranca.yaml").read_text(encoding="utf-8")
            self.assertNotRegex(panel, r"type: picture-\w+\n\s+(?:title: .*\n\s+)?(?:camera_image|entity): camera\.cftv_\d")
            self.assertGreaterEqual(panel.count("type: custom:camera-still-card\n"), 41)
            self.assertEqual(len(shown), 4)
            for number in shown:
                self.assertEqual(cameras.count(f"navigation_path: {pages}/camera-{number}\n"), 1)
            self.assertIn(f"navigation_path: {pages}/cameras\n", cameras)
            routine = text.split("    path: rooms\n", 1)[1].split("\n  - title:", 1)[0]
            for card, entity in (("vacuum-card", "vacuum.sala_de_estar_robo_aspirador"), ("feeder-card", None)):
                self.assertEqual(routine.count(f"- type: custom:{card}\n"), 1)
                self.assertTrue(entity is None or f"type: custom:{card}\n            entity: {entity}\n" in routine)
            for entity in ("sensor.sala_de_estar_robo_aspirador_battery", "select.sala_de_estar_robo_aspirador_mopping",
                           "number.area_de_servico_comedouro_cachorros_manual_feed", "sensor.area_de_servico_comedouro_cachorros_feed_report"):
                self.assertRegex(routine, rf"(?m)^            [a-z]+: {re.escape(entity)}$")
            security = text.split("    path: security\n", 1)[1].split("\n  - title:", 1)[0]
            for entity in ("alarm_control_panel.alarme_moni_mobile", "binary_sensor.cftv_nvr_online",
                           "binary_sensor.sensor_porta_escritorio_contact"):
                self.assertIn("entity: " + entity + "\n", security)

    def test_security_and_rooms_do_not_repeat_other_pages(self) -> None:
        # Owner, 27/12/2026: "muita coisa repetida". Gates act on Home only; presence is in the
        # badges and on the map, lights are in Rooms, and the car has its own dashboard.
        for lang in ("", "en"):
            text = (DASHBOARDS / lang / "casa.yaml").read_text(encoding="utf-8")
            rooms, security = (text.split(f"    path: {path}\n", 1)[1].split("\n  - title:", 1)[0]
                               for path in ("rooms", "security"))
            self.assertNotRegex(security, r"entity: (switch|button|lock|device_tracker|climate|light)\.|perform_action")
            self.assertNotRegex(rooms, r"entity: (button|lock|device_tracker|alarm_control_panel|binary_sensor)\.")
            garden = text.split("    path: garden\n", 1)[1].split("\n  - title:", 1)[0]
            # Owner, 31/12/2026: garden and gourmet area lights apart, and no light in two tabs.
            self.assertNotRegex(garden, r"entity: (button|lock|valve)\.|perform_action")
            self.assertEqual(re.findall(r"entity: (switch\.\S+)", garden), ["switch.refletores_jardim"])
            self.assertNotIn("switch.refletores_jardim", rooms)
            for page in (rooms, security):
                lights = re.findall(r"entity: (switch\.\S+)", page)
                self.assertEqual(len(lights), len(set(lights)))

    def test_home_badges_keep_the_usual_ones_and_add_exceptions(self) -> None:
        home = CASA.read_text(encoding="utf-8").split("    path: home\n", 1)[1].split("    sections:\n", 1)[0]
        self.assertIn("'Bom dia' if h < 12", home)
        badges = re.split(r"(?m)^      - type: entity\n", home.split("    badges:\n", 1)[1])[1:]
        names = [re.search(r"entity: (\S+)", badge).group(1) for badge in badges]
        self.assertEqual(names[:6], ["device_tracker.resident_primary_location", "device_tracker.resident_secondary_location",
                                     "alarm_control_panel.alarme_moni_mobile", "weather.forecast_home",
                                     "lock.vehicle_primary_door_lock", "sensor.kws_306wf_t1_power"])
        for badge in badges[:6]:
            self.assertNotIn("visibility:", badge)
        for badge in badges[6:]:  # only when there is something to see
            self.assertIn("visibility:", badge)
        # Owner, 30/12/2026: whatever is out of the ordinary, failing or waiting for an update shows up here.
        warnings = badges[8:]
        for entity in ("sensor.internet_connection_state", "binary_sensor.nodered_runtime_incident",
                       "sensor.zigbee_network_state", "sensor.vpn_primary_connection_state",
                       "sensor.vpn_backup_connection_state", "sensor.raspberry_pi_health",
                       "binary_sensor.raspberry_pi_system_disk_errors", "sensor.backup_result_git",
                       "sensor.backup_result_offsite", "sensor.backup_result_restore", "sensor.tuya_devices_state",
                       "sensor.security_access_garage", "sensor.vehicle_primary_car_battery_level"):
            self.assertIn(entity, names[8:])
        system = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")
        self.assertEqual(sorted(name for name in names if name.startswith("update.")),
                         sorted(set(re.findall(r"entity: (update\.\S+)", system))))
        for badge in warnings:
            # Residents who are not administrators cannot open System, so a tap never goes there.
            self.assertIn("tap_action:\n          action: more-info\n", badge)
            self.assertNotIn("perform_action", badge)
        low = re.search(r"LOW_PERCENT = (\d+)", (HOMEASSISTANT.parent / "nodered/tools/functions/battery-weekly-evaluate.js").read_text()).group(1)
        self.assertEqual(set(re.findall(r"below: (\d+)", home)), {str(int(low) + 1)})
        # The battery panel paints as low what the weekly notice calls low.
        self.assertEqual(re.findall(r"(?m)^            low: (\d+)$", system), [low])

    def test_each_gate_has_one_button_that_always_confirms(self) -> None:
        for path, car, pedestrian in (
            (CASA, "Acionar o portão dos carros?", "Abrir o portão de pedestres?"),
            (DASHBOARDS / "en" / "casa.yaml", "Operate the car gate?", "Open the pedestrian gate?"),
        ):
            text = path.read_text(encoding="utf-8")
            home = text.split("    path: home\n", 1)[1].split("\n  - title:", 1)[0]
            cards = re.split(r"(?m)^(?=          - type: )", home)
            for button, contact, role, question in (
                ("button.acionar_portao_da_garagem", "binary_sensor.sensor_portao_garagem_carros_contact", "garage", car),
                ("button.acionar_portao_de_pedestres", "binary_sensor.sensor_portao_entrada_pedestres_contact",
                 "pedestrian", pedestrian),
            ):
                with self.subTest(dashboard=path, button=button):
                    # The garage camera preview only carries the gate button to its full screen (owner, 31/12/2026).
                    found = [card for card in cards if f"entity: {button}\n" in card]
                    self.assertEqual(len(found), 1)
                    card = found[0]
                    self.assertTrue(card.startswith("          - type: entities\n"))
                    self.assertEqual(text.count(f"entity_id: {button}\n"), 1, "one place in the whole dashboard")
                    self.assertEqual(card.count("perform_action: button.press\n"), 1)
                    self.assertEqual(card.count("confirmation:\n                      text: " + question), 1)
                    self.assertIn(f"entity: {contact}\n", card)
                    # Closed only with the contact closed now and the evaluated position, never the last reading.
                    known = (f"is_state('{contact}', 'on') or (is_state('{contact}', 'off') and has_value('sensor.security_overview')"
                             f" and (state_attr('sensor.security_overview', '{role}') or {{}}).get('position') == 'closed')")
                    self.assertEqual(card.count(f'"{{{{ {known} }}}}"'), 1)
                    self.assertEqual(card.count(f'"{{{{ not ({known}) }}}}"'), 1)
                    self.assertEqual(text.count(f'"{{{{ not ({known}) }}}}"'), 2, "the badge asks the same")
                    self.assertNotIn("sensor.security_access_", card)
                    self.assertIn(f"entity: {button}\n                    state: unavailable\n", card)
                    self.assertNotIn("switch.", card)

    def test_alarm_and_car_lock_never_act_from_a_tap(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        for block in tile_blocks(casa, "alarm_control_panel.alarme_moni_mobile"):
            self.assertNotIn("perform_action", block)
        for block in tile_blocks(casa, "lock.vehicle_primary_door_lock"):
            self.assertNotIn("perform_action", block)
            self.assertIn("navigation_path: /house-car-pt", block)

    def test_home_car_commands_are_the_ones_of_the_car_page(self) -> None:
        # Owner, 30/12/2026: lock and start with the A/C on Home. Same action, same confirmation.
        for lang in ("", "en"):
            home = (DASHBOARDS / lang / "casa.yaml").read_text(encoding="utf-8").split("\n  - title:", 2)[1]
            car = (DASHBOARDS / lang / "vehicle_primary.yaml").read_text(encoding="utf-8")
            for entity, count in (("input_button.vehicle_primary_lock_now", 1), ("switch.vehicle_primary_climate", 2)):
                blocks = tile_blocks(home, entity)
                self.assertEqual(len(blocks), count)
                for block in blocks:
                    self.assertEqual(block.count("confirmation:"), 2)
                    for text in re.findall(r"text: (.+)", block):
                        self.assertIn(text, car)
            self.assertNotIn("vehicle_primary_unlock", home)

    def test_both_air_conditioners_share_one_layout_on_home(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        home = casa.split("    path: rooms\n", 1)[0]
        section = home.split("heading: Ar-condicionado\n", 1)[1].split("\n      - type: grid", 1)[0]
        ready, *cards = re.split(r"(?m)^(?=          - type: )", section)[1:]
        self.assertIn("type: custom:climate-doors-card", ready) # doors and windows, owner 31/12/2026
        # The main bedroom has a real sensor on each; the other one still speaks only for its door.
        self.assertRegex(ready, r"role: main_bedroom_window\n +name: janela do quarto\n +sensor: sensor_janela_quarto_principal\n +kind: window\n")
        self.assertEqual(ready.count("window: janela do quarto"), 1)
        script = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        self.assertEqual(script.count("extraOpenings(this._hass"), 3) # summary, air conditioning and alarm count later windows
        self.assertEqual([re.search(r"entity: (\S+)", c).group(1) for c in cards],
                         ["climate.ar_condicionado_escritorio", "climate.ar_condicionado_quarto_principal"])
        for card in cards:
            self.assertEqual(re.findall(r"- type: (climate\S+|target\S+)", card),
                             ["climate-hvac-modes", "target-temperature"])
            self.assertIn("columns: 12", card)
            self.assertIn('- "off"', card)

    def test_office_keeps_every_ac_control(self) -> None:
        # Owner (28-29/11/2026): power, mode, target, fan and swing without the default dialog.
        # Mode and target are on Home; the fine settings are in Rooms and routine. Nothing twice.
        casa = CASA.read_text(encoding="utf-8")
        office = casa.split("heading: Escritório\n", 1)[1].split("\n      - type: grid", 1)[0]
        for feature in ("climate-fan-modes", "climate-swing-modes"):
            self.assertEqual(casa.count(f"- type: {feature}\n"), 1)
            self.assertIn(f"- type: {feature}\n", office)
        self.assertNotIn("climate-hvac-modes", office)
        for entity in ("switch.ar_condicionado_escritorio_lighting", "number.ar_condicionado_escritorio_sleep_timer"):
            self.assertIn(f"entity: {entity}\n", office)
        self.assertIn("state_content: current_temperature", office)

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
                panel = dashboard.split("    path: server")[0]
                details = dashboard.split("    path: network-backups\n", 1)[1].split("    path: claude", 1)[0]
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
                                            r"\s+navigation_path: /house-system/network-backups")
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
