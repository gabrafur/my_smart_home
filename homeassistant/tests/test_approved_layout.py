"""The layout approved by the owner on 2026-12-30 does not change by accident.

homeassistant/dashboards/layout.json lists every tab and section in order, plus the places
reserved for work in the backlog. Change it only when the owner asks for a layout change; to
build a reserved item, replace its "to be constructed" box, then move it from "reserved" to "pages".
"""
from pathlib import Path
import json
import re
import unittest

DASHBOARDS = Path(__file__).resolve().parents[1] / "dashboards"
LAYOUT = json.loads((DASHBOARDS / "layout.json").read_text(encoding="utf-8"))
MARK = re.compile(r"(?m)^ *# Espaço reservado: ([a-z0-9-]+)$")
HOW = "approved layout changed; see docs/DASHBOARDS.en.md, 'Protected layout'"


def views(text):
    return re.split(r"(?m)^  - title: ", text)[1:]


def path_of(view):
    return re.search(r"(?m)^    path: (.+)$", view).group(1)


def sections(view):
    return re.split(r"(?m)^      - type: grid$", view)[1:]


def heading(section):
    found = re.search(r"(?m)^            heading: (.+)$", section)
    return found.group(1).strip("'\"") if found else None


def outline(text):
    """Every heading of every tab, in order, subtitles included."""
    return {path_of(view): [found.strip("'\"") for found in re.findall(r"(?m)^ +heading: (.+)$", view)]
            for view in views(text)}


class ApprovedLayoutTest(unittest.TestCase):
    maxDiff = None

    def text(self, name):
        return (DASHBOARDS / name).read_text(encoding="utf-8")

    def test_tabs_and_sections_keep_the_approved_order(self):
        for name, approved in LAYOUT["pages"].items():
            with self.subTest(dashboard=name):
                current = outline(self.text(name))
                self.assertEqual(list(current), list(approved), HOW)
                for path, headings in approved.items():
                    self.assertEqual(current[path], headings, HOW)

    def test_english_copies_have_the_same_tabs_and_sections(self):
        for name, approved in LAYOUT["pages"].items():
            copy = DASHBOARDS / "en" / name
            if not copy.exists():
                continue
            with self.subTest(dashboard=name):
                current = outline(copy.read_text(encoding="utf-8"))
                self.assertEqual([(path, len(found)) for path, found in current.items()],
                                 [(path, len(found)) for path, found in approved.items()], HOW)

    def test_addresses_and_grid_stay(self):
        config = (DASHBOARDS.parent / "configuration.yaml").read_text(encoding="utf-8")
        for address, filename in LAYOUT["addresses"].items():
            self.assertRegex(config, rf"(?m)^    {address}:\n(?:      .*\n)*?      filename: dashboards/{re.escape(filename)}$", HOW)
        for name in LAYOUT["pages"]:
            for columns in re.findall(r"(?m)^    max_columns: (\d+)$", self.text(name)):
                self.assertLessEqual(int(columns), 3, HOW)

    def test_every_reserved_place_is_marked_where_it_was_agreed(self):
        expected = {}
        for item in LAYOUT["reserved"]:
            expected.setdefault(item["dashboard"], []).append(item)
        for name in LAYOUT["pages"]:
            text = self.text(name)
            items = expected.get(name, [])
            self.assertCountEqual(MARK.findall(text), [item["id"] for item in items], HOW)
            found = {path_of(view): view for view in views(text)}
            for item in items:
                with self.subTest(place=item["id"]):
                    # The box the household sees says what will be there (owner, 30/12/2026).
                    title, what = (json.dumps(item[key], ensure_ascii=False) if ":" in item[key] else item[key] for key in ("title", "what"))
                    self.assertIn(f"# Espaço reservado: {item['id']}\n          - type: custom:{item.get('card', 'reserved-place-card')}\n"
                                  f"            title: {title}\n            text: {what}\n", text)
                    if item["kind"] == "tab":
                        self.assertEqual(path_of(views(text)[-1]), item["path"], "a reserved tab is the last one")
                        self.assertEqual(MARK.findall(found[item["path"]]), [item["id"]])
                        continue
                    last = owner = None
                    for section in sections(found[item["view"]]):
                        last = heading(section) or last
                        if item["id"] in MARK.findall(section):
                            owner = last
                            self.assertEqual(heading(section) is None, item["kind"] == "section")
                    self.assertEqual(owner, item["after"], HOW)

    def test_future_zigbee_sensors_have_a_place_and_never_bring_a_command(self):
        # Owner, 30/12/2026: a new sensor must not require another redesign.
        kinds = {path_of(view): " ".join(re.findall(r"(?m)^              - ([a-z0-9_]+)$", "".join(re.findall(
                     r"type: custom:new-sensors-card\n(?:            .*\n)+", view)))) for view in views(self.text("casa.yaml"))}
        for kind in ("occupancy", "presence", "motion", "window", "smoke", "moisture"):
            self.assertIn(kind, kinds["security"].split())
        for kind in ("temperature", "humidity", "illuminance"):
            self.assertIn(kind, kinds["rooms"].split())
        self.assertIn("battery", kinds["home"].split())
        card = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        body = card.split("class NewSensorsCard", 1)[1].split("customElements.define", 1)[0]
        self.assertIn("if (!/^(binary_)?sensor\\./.test(id)", body)
        self.assertIn("soil.has(entry.device_id)", body)  # soil moisture is not a leak (owner, 31/12/2026)
        self.assertNotRegex(body, r"callService|perform-action|switch\.|toggle")

    def test_only_the_approved_dashboards_exist(self):
        config = (DASHBOARDS.parent / "configuration.yaml").read_text(encoding="utf-8")
        block = config.split("\n  dashboards:\n", 1)[1].split("\n\n", 1)[0]
        self.assertCountEqual(re.findall(r"(?m)^    ([a-z0-9-]+):$", block), LAYOUT["addresses"], HOW)
        self.assertCountEqual([path.name for path in DASHBOARDS.glob("*.yaml")], [*LAYOUT["pages"], "chat.yaml"], HOW)

    def test_home_does_not_grow_by_itself(self):
        # The first redesign got untidy again because cards kept being added (owner, 30/12/2026).
        home = sections(views(self.text("casa.yaml"))[0])
        self.assertEqual({heading(section): len(re.findall(r"(?m)^          - ", section)) for section in home},
                         LAYOUT["home_cards"], HOW)

    def test_everything_new_has_a_place_that_exists(self):
        automatic = {}
        for name in LAYOUT["pages"]:
            for view in views(self.text(name)):
                for card in re.findall(r"type: custom:new-sensors-card\n(?:            .*\n)+", view):
                    classes = re.search(r"(?m)^            classes:\n((?:              - .*\n)+)", card).group(1)
                    automatic.setdefault((name, path_of(view)), set()).update(re.findall(r"- (\S+)", classes))
        documents = {key: (DASHBOARDS.parents[1] / "docs" / name).read_text(encoding="utf-8")
                     for key, name in (("", "DASHBOARDS.md"), ("_en", "DASHBOARDS.en.md"))}
        promised = {}
        for item in LAYOUT["placement"]:
            with self.subTest(what=item["what"]):
                headings = LAYOUT["pages"][item["dashboard"]][item["view"]]
                self.assertLessEqual(set(item["sections"]), set(headings), HOW)
                promised.setdefault((item["dashboard"], item["view"]), set()).update(item.get("automatic", []))
                self.assertLessEqual(set(item.get("automatic", [])), automatic.get((item["dashboard"], item["view"]), set()))
                for language, text in documents.items():
                    row = next((line for line in text.splitlines() if line.startswith(f"| {item['what' + language]} | ")), "")
                    self.assertTrue(row.endswith(f" | {item['how' + language]} |"), "the table in docs differs from placement")
                    for section in item["sections"]:
                        self.assertIn(f"“{section}”", row)
        # Home repeats some kinds, but only as a warning while there is a problem.
        for place, classes in automatic.items():
            if place != ("casa.yaml", "home"):
                self.assertEqual(classes, promised.get(place), "an automatic area without a row in placement")

    def test_new_devices_enter_their_room_by_area(self):
        text = self.text("casa.yaml")
        rooms = "".join(view for view in views(text) if path_of(view) in ("rooms", "garden"))
        cards = [{key: re.findall(r"- (\S+)", found) for key, found in re.findall(r"(?m)^            (areas|exclude):\n((?:              - .*\n)+)", card)}
                 | {"others": "            others: true\n" in card} for card in re.findall(r"type: custom:new-in-room-card\n(?:            .*\n)+", rooms)]
        named = [area for card in cards if not card["others"] for area in card["areas"]]
        self.assertEqual(len(named), len(set(named)), "an area belongs to one section")
        rest = [card for card in cards if card["others"]]
        self.assertEqual(len(rest), 1, "a room without a section still needs a place")
        self.assertCountEqual(rest[0]["areas"], named)
        # A device with its own card must not show up twice.
        excluded = {entity for card in cards for entity in card.get("exclude", [])}
        kinds = [kind for item in LAYOUT["placement"] for kind in item.get("by_area", [])]
        own = set(re.findall(rf"entity: ((?:{'|'.join(kinds)})\.\S+)", rooms))
        self.assertLessEqual({entity for entity in own if not entity.startswith("switch.ar_condicionado_")}, excluded)
        body = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        body = body.split("const ROOM_KINDS", 1)[1].split("customElements.define", 1)[0]
        self.assertEqual(json.loads(body.split(" = ", 1)[1].split(";", 1)[0]), [kind for kind in kinds if kind != "switch"])
        # A relay may open a gate: no label, no name and no command.
        self.assertIn("if (relay && !entry.labels?.includes(c.switch_label)) relays += 1;", body)
        self.assertIn("entry.hidden", body)
        self.assertNotRegex(body, r"callService|perform-action|rele_")

    def test_new_openings_feed_batteries_cooling_and_alarm(self):
        # Owner, 31/12/2026: the same sensors say if the air can be turned on and will be part of the alarm.
        casa, system = self.text("casa.yaml"), self.text("sistema.yaml")
        sensors = re.findall(r"(?m)^                sensor: (\S+)$", casa.split("type: custom:openings-card", 1)[1].split("type: custom:", 1)[0])
        self.assertEqual(len(sensors), 8)
        alarm = casa.split("type: custom:alarm-sources-card", 1)[1].split("grid_options", 1)[0]
        self.assertCountEqual(re.findall(r"- (sensor_\S+)", alarm), sensors)
        batteries = system.split("type: custom:batteries-card", 1)[1].split("type: custom:", 1)[0]
        self.assertCountEqual(re.findall(r"- sensor\.(sensor_\S+)_battery\n", batteries), sensors)
        cooling = casa.split("type: custom:climate-doors-card", 1)[1].split("- type: tile", 1)[0]
        self.assertLessEqual(set(re.findall(r" sensor: (\S+)", cooling)), set(sensors))
        script = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        for name in ("GardenSoilCard", "BatteriesCard", "UpsCard", "ClimateDoorsCard", "AlarmSourcesCard", "ZigbeeCard", "AlexaCard"):
            body = script.split(f"class {name}", 1)[1].split("customElements.define", 1)[0]
            self.assertNotRegex(body, r"callService|perform-action|switch\.|toggle", name)

    def test_alarm_actions_always_ask_and_wait_for_the_device(self):
        # Owner, 31/12/2026: siren, lights and smoke on Home and in Security, always with confirmation.
        text = self.text("casa.yaml")
        found = {path_of(view): re.findall(r"type: custom:alarm-actions-card\n((?:            .*\n)+)", view) for view in views(text)}
        self.assertEqual({path: len(cards) for path, cards in found.items() if cards}, {"home": 1, "security": 1})
        for cards in found.values():
            for card in cards:
                self.assertEqual(re.findall(r"(?m)^              (\w+): (button\.\S+)$", card),
                                 [(kind, f"button.alarme_externo_{name}") for kind, name in (("siren", "sirene"), ("lights", "luzes"), ("smoke", "fumaca"))])
        self.assertNotIn("            arm: ", found["home"][0])
        script = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        body = script.split("class AlarmActionsCard", 1)[1].split("customElements.define", 1)[0]
        self.assertEqual(body.count("callService"), 1)
        self.assertEqual(body.count("this.send("), 1)
        self.assertIn('querySelector(".yes")?.addEventListener("click", () => { if (this.ask && Date.now() - this.ask.at > 700) this.send(this.ask); })', body)
        self.assertIn("if (this.sent || !this.ready(id)) return;", body)

    def test_garage_camera_opens_the_gate_and_always_asks(self):
        # Owner, 31/12/2026: see and act together, on the camera's page and in full screen. The relay is never named.
        for name in ("casa.yaml", "seguranca.yaml"):
            text = self.text(name)
            gates = re.findall(r"(?m)^( +)(?:entity|camera_image): (camera\.cftv_\w+)\n\1gate:\n((?:\1  .*\n)+)", text)
            cards = len(re.findall(r"(?:entity|camera_image): camera\.cftv_07(?:_hd)?\n(?= +(?:gate|camera_view|tap_action):)", text))
            self.assertEqual(len(gates), cards, name)
            self.assertEqual(text.count(" gate:\n"), len(gates), name)
            for _, camera, body in gates:
                self.assertRegex(camera, r"^camera\.cftv_07(_hd)?$")
                self.assertEqual(dict(re.findall(r"(\w+): (.+)", body)), {
                    "button": "button.acionar_portao_da_garagem", "sensor": "sensor.security_access_garage",
                    "contact": "binary_sensor.sensor_portao_garagem_carros_contact",
                    "name": "Portão dos carros", "text": "Acionar o portão dos carros?"})
        script = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8")
        body = script.split("class CameraGate", 1)[1].split("class CameraStillCard", 1)[0]
        self.assertEqual(body.count("callService"), 1)
        self.assertEqual(body.count("this.send("), 1)
        self.assertIn('else if (action === "yes" && this.ask && performance.now() - this.ask > 700) this.send();', body)
        self.assertIn('state.state !== "unavailable" && !this.sent', body)
        # Only the full screen of each camera creates the button, so the tiles and the small picture stay without one.
        self.assertEqual(script.count("new CameraGate("), 1)
        self.assertIn("this.gateConfig ? new CameraGate(", script.split("class CameraStillCard", 1)[1].split("openFull() {", 1)[1])

    def test_every_service_of_the_system_panel_warns_on_home(self):
        # Owner, 31/12/2026: whatever System watches also shows beside the greeting when it leaves the normal.
        home = views(self.text("casa.yaml"))[0].split("    sections:\n", 1)[0]
        warned = set(re.findall(r"entity: (\S+)", home))
        system = self.text("sistema.yaml")
        health = next(view for view in views(system) if path_of(view) == "health")
        watched = {name for name in re.findall(r"(?m)^ +(?:- )?entity: (\S+)", health) if name.split(".")[0] in ("sensor", "binary_sensor", "switch")}
        elsewhere = {  # what already speaks for each of these on Home
            "sensor.security_overview": "alarm_control_panel.alarme_moni_mobile",
            "binary_sensor.nodered_runtime": "binary_sensor.nodered_runtime_incident",
            "sensor.backup_last_successful_automatic_backup": "event.backup_automatic_backup",
            **{name: "sensor.raspberry_pi_health" for name in watched if re.match(
                r"(binary_)?sensor\.raspberry_pi_(cpu|memory|storage|temperature|hardware|power_supply)_(?!health)", name)}}
        silent = {name for name in watched if name not in warned and elsewhere.get(name) not in warned}
        self.assertEqual(silent, set(), "a service of System has no warning on Home")
        for name in ("binary_sensor.cftv_nvr_online", "sensor.zigbee_devices", "sensor.roteador_clientes_conectados",
                     "sensor.revisao_semanal_da_documentacao"):
            self.assertIn(name, warned)
        batteries = next(view for view in views(system) if path_of(view) == "batteries")
        contacts = set(re.findall(r"sensor\.sensor_\w+_battery\b", batteries))
        self.assertTrue(contacts)
        self.assertEqual(contacts - warned, set(), "a battery of System has no warning on Home")

    def test_home_and_cameras_keep_only_what_the_owner_wanted_there(self):
        # Warnings in the badges may name them, but only while there is a problem (owner, 30/12/2026).
        home = views(self.text("casa.yaml"))[0].split("    sections:\n", 1)[1]
        for unwanted in ("nvr", "entity: binary_sensor.sensor_porta_escritorio", "porta_do_escritorio"):
            self.assertFalse(unwanted in home.lower(), f"{unwanted} came back to Home")
        # The owner does not use the Home Assistant lists (2026-12-30); the backlog has its own place.
        for path in DASHBOARDS.rglob("*.yaml"):
            self.assertNotRegex(path.read_text(encoding="utf-8"), r"\btodo\.|type: todo-list", f"a list came back to {path.name}")
        cameras = self.text("seguranca.yaml")
        for domain in ("switch.", "alarm_control_panel.", "climate.", "cover."):
            self.assertIsNone(re.search(rf"(?m)^ +(?:- )?entity: {re.escape(domain)}", cameras), f"{domain} on Cameras")


if __name__ == "__main__":
    unittest.main()
