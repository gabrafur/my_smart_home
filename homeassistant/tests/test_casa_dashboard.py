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
    "vacuum.lds_robot",
    "switch.lampadas_garagem",
    "switch.lampada_varanda",
    "switch.refletores_jardim",
    "switch.abajour_sala_de_estar",
    "switch.refletor_portao_carros",
    "number.paf_a07_feed",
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

    def test_server_commands_live_only_in_the_admin_dashboard_and_confirm(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        sistema = SISTEMA.read_text(encoding="utf-8")
        for entity in SERVER_COMMANDS:
            with self.subTest(entity=entity):
                self.assertNotIn(entity, casa)
                blocks = tile_blocks(sistema, entity)
                self.assertEqual(len(blocks), 1)
                self.assertIn("confirmation:", blocks[0])

    def test_gate_always_confirms(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        blocks = tile_blocks(casa, "button.acionar_portao_da_garagem")
        self.assertGreaterEqual(len(blocks), 3)
        for block in blocks:
            self.assertIn("text: Acionar o portão da garagem?", block)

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
                self.assertNotIn("entity: switch.rele_acionador_portao", path.read_text(encoding="utf-8"))

    def test_technical_alerts_stay_out_of_the_household_dashboard(self) -> None:
        casa = CASA.read_text(encoding="utf-8")
        sistema = SISTEMA.read_text(encoding="utf-8")
        self.assertNotIn("heading: Atenção", casa)
        self.assertIn("heading: Pede atenção", sistema)
        self.assertIn("binary_sensor.tuya_devices", sistema)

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
