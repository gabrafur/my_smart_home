"""The same passive view is shared by both audiences. No raw relay or local policy."""
from pathlib import Path
import json
import re
import unittest


HA = Path(__file__).resolve().parents[1]


class OverviewTest(unittest.TestCase):
    def render(self, language, available=True, role="", view="home", channels=None, extra=None):
        try:
            import jinja2
        except ImportError:
            self.skipTest("Requires the Home Assistant template dependencies")
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(HA / "custom_templates"),
                                 undefined=jinja2.StrictUndefined)
        data = {
            "garage": dict(position="closed", reading="closed", **(extra or {})),
            "pedestrian": dict(position="unknown", radio="online", quality="missing", alerts=["missing"]),
            "office": dict(position="not_closed", reading="not_closed"),
            "recorder": dict(ping="online", channels=channels or {"01": "online", "02": "unknown"})
        }
        env.globals.update(now=lambda: 0, as_timestamp=lambda value, fallback=None: fallback, has_value=lambda _: available, state_attr=lambda _, key: data[key],
                           is_number=lambda v: str(v).isdigit())
        macro = env.get_template("security.jinja").module.security
        return macro("detail" if role else view, language, role)

    def test_no_false_position_or_recording(self):
        pt = self.render("pt")
        self.assertIn("**Garagem** · Fechado", pt)
        self.assertIn("**Pedestres** · Sem confirmação · Sem leitura válida · Rádio online", pt)
        self.assertIn("**Porta do escritório** · Não fechada", pt)
        self.assertIn("1/2 respondendo", pt)
        self.assertIn("Isto não confirma que está gravando", pt)
        en = self.render("en")
        self.assertIn("**Pedestrian gate** · Unconfirmed", en)
        self.assertIn("**Office door** · Not closed", en)
        self.assertIn("This does not confirm that it is recording", en)
        self.assertNotIn("Closed", self.render("en", role="pedestrian"))

    def test_no_ping_data_is_distinct_from_all_offline(self):
        for lang, label in (("pt", "Câmeras ainda sem medição de rede"), ("en", "Cameras not measured on the network yet")):
            for view in ("notice", "video", "recorder"):
                def render(state):
                    return self.render(lang, view=view, channels={f"{i:02}": state for i in range(1, 9)})
                self.assertIn(label, render("unknown"))
                self.assertNotIn("0/8", render("unknown"))
                self.assertIn("0/8", render("offline"))
                self.assertIn("8/8", render("online"))

    def test_report_time_shows_only_when_it_differs_from_the_change(self):
        same = self.render("en", role="garage", extra=dict(changed="a", reported="a", quality="fresh"))
        self.assertNotIn("HA report", same)
        self.assertRegex(same, r"Change · [^\n]*\nRecent report")
        self.assertRegex(self.render("en", role="garage", extra=dict(changed="a", reported="b", quality="fresh")),
                         r"Change · [^\n]*\nHA report · [^\n]*\nRecent report")

    def test_recorder_lists_only_the_cameras_that_did_not_answer(self):
        text = self.render("pt", view="recorder", channels={"01": "online", "02": "offline", "03": "unknown"})
        self.assertNotIn("Câmera 01", text)
        self.assertIn("Câmera 02 · Offline", text)
        self.assertIn("Câmera 03 · Sem confirmação", text)
        quiet = self.render("en", view="recorder", channels={"01": "unknown", "02": "unknown"})
        self.assertNotIn("Camera 01", quiet)
        self.assertEqual(quiet.count("Cameras not measured on the network yet"), 1)

    def test_arrival_light_decision_is_plain_text_for_every_code_of_the_flow(self):
        try:
            import jinja2
        except ImportError:
            self.skipTest("Requires the Home Assistant template dependencies")
        flows = (HA.parent / "nodered" / "flows.json").read_text()
        nodes = [n.get("func", "") for n in json.loads(flows)
                 if "_security_light_decision_state" in n.get("func", "")]
        # Only what is assigned as the decision; the same functions also handle other codes.
        assigned = re.findall(r"(?:_security_light_decision_state\s*[=:]|\bdecision =)([^;}]*)", "\n".join(nodes))
        codes = {c for part in assigned for c in re.findall(r'"([a-z]+_[a-z_]+|evaluating)"', part)}
        self.assertIn("blocked_location_stale", codes)
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(HA / "custom_templates"),
                                 undefined=jinja2.StrictUndefined)
        state = {}
        env.globals.update(now=lambda: 0, as_timestamp=lambda value, fallback=None: fallback,
                           has_value=lambda _: state["value"] is not None, states=lambda _: state["value"],
                           state_attr=lambda *_: None, is_number=lambda v: str(v).isdigit())
        macro = env.get_template("security.jinja").module.light_decision
        source = (HA / "custom_templates" / "security.jinja").read_text().split("macro light_decision")[1]
        for code in ("blocked_home", "blocked_direction", "blocked_location_stale", "blocked_daylight",
                     "blocked_engine_off", "blocked_reflector_on", "waiting_context", "turned_on"):
            self.assertIn(code, codes)
            for lang in ("pt_security", "en"):
                state["value"] = code
                self.assertNotRegex(macro(lang), r"_|Unrecognized|não reconhecido")
                self.assertNotIn("\n", macro(lang))
        self.assertEqual({c for c in codes if f"'{c}':" not in source}, set())
        state["value"] = "new_code"
        self.assertIn("não reconhecido", macro("pt_security"))
        state["value"] = None
        self.assertIn("No reading", macro("en"))

    def test_expired_projection_ignores_surviving_attributes(self):
        text = self.render("en", False)
        self.assertIn("Monitoring unavailable", text)
        self.assertNotIn("Closed", text)
        self.assertNotIn("1/2", text)

    def test_home_footer_keeps_only_exceptions_and_camera_counts(self):
        text = self.render("en", view="notice")
        self.assertIn("**Pedestrian gate** · No valid report", text)
        self.assertEqual(text.count("No valid report"), 1)
        self.assertIn("1/2 responding", text)
        self.assertNotIn("Garage", text)
        self.assertNotIn("Office door", text)
        self.assertNotIn("🟢", text)
        self.assertEqual(self.render("pt", False, view="notice").strip(), "**Monitoramento indisponível**")

    def test_home_layout_shows_only_the_two_gates(self):
        for lang in ["", "en"]:
            text = (HA / "dashboards" / lang / "casa.yaml").read_text()
            block = text.split("\n      - type: grid\n")[1]
            # Two gate cards with their button; no office, recorder or shortcuts.
            self.assertEqual(block.count("- type: entities"), 2)
            self.assertNotIn("type: tile", block)
            self.assertNotRegex(block, r"security_access_office|cftv|markdown|action: toggle|camera_view")
            self.assertEqual(block.count("button.press"), block.count("confirmation:"))

    def test_the_panel_and_the_flow_agree_on_every_opening(self):
        source = (HA.parent / "nodered/tools/install-cctv-monitor-flow.mjs").read_text()
        blocks = re.findall(r"export const (?:FUTURE_)?CONTACTS = \{(.*?)\};", source, re.S)
        flow = dict(re.findall(r'(\w+): "(\w+)"', "".join(blocks)))
        panel = re.findall(r"- role: (\w+)\n                name: .*\n                sensor: (\w+)", (HA / "dashboards/casa.yaml").read_text())
        self.assertEqual(len(panel), 8)
        # The flow installed today knows part of the openings; each one it knows has the same sensor here.
        self.assertTrue(flow)
        self.assertLessEqual(flow.items(), dict(panel).items())
        card = (HA / "www/house-usage-cards.js").read_text().split("class OpeningsCard", 1)[1].split("customElements.define", 1)[0]
        self.assertNotRegex(card, r"callService|callWS|perform-action|rele_")

    def test_a_named_place_never_changes_who_is_home(self):
        card = (HA / "www/house-usage-cards.js").read_text()
        self.assertEqual(card.count("zone/create"), 1)
        self.assertRegex(card, r'type: "zone/create".*passive: true')

    def test_navigation(self):
        for lang, home, cameras in [("", "house-home-pt", "house-cameras-pt"), ("en", "house-home", "house-cameras")]:
            path = HA / "dashboards" / lang
            casa = (path / "casa.yaml").read_text()
            # Cameras appear only as the preview on Home, which the owner asked for on 30/12/2026.
            self.assertNotIn("camera.cftv", casa.split("    path: rooms\n")[1])
            # One drawing and one word per opening (owner, 31/12/2026); the markdown lists do not come back.
            self.assertNotIn("security('detail'", casa.split("    path: security\n")[1])
            self.assertIn(f"navigation_path: /{home}/security", casa)
            details = casa.split("    path: security\n")[1]
            for source in ["sensor_portao_garagem_carros", "sensor_portao_entrada_pedestres", "sensor_porta_escritorio"]:
                # Its own card once; the second is the exclusion that keeps it out of the automatic area.
                self.assertEqual(details.count("entity: binary_sensor." + source + "_contact"), 1)
                self.assertEqual(details.count("              - binary_sensor." + source + "_contact"), 1)
                self.assertEqual(details.count("                sensor: " + source + "\n"), 1)
            for source in ["sensor_porta_principal", "sensor_porta_lateral", "sensor_porta_quarto_principal", "sensor_porta_quarto_secundario"]:
                self.assertEqual(details.count("                sensor: " + source + "\n"), 1)
                self.assertIn("entity: binary_sensor." + source + "_contact\n", details)
                self.assertIn("              - binary_sensor." + source + "_contact\n", details)
            self.assertNotIn("button.press", details)
            # The camera dashboard holds cameras only (owner, 27/12/2026); the garage camera also opens its gate (31/12/2026).
            views = (path / "seguranca.yaml").read_text()
            self.assertIn("title: Cameras\n" if lang else "title: Câmeras\n", views)
            self.assertEqual(re.findall(r"(?m)^    path: (\S+)", views)[:4], ["cameras", "outside", "inside", "recordings"])
            self.assertNotRegex(views, r"security\.jinja|sensor_port(?!ao_garagem_carros_contact\n)|alarm_control_panel|button\.acionar(?!_portao_da_garagem\n)|path: (overview|access|recorder)")
            # Home links to the camera page from its preview (owner, 30/12/2026); nothing else does.
            self.assertNotRegex(casa, rf"/{cameras}/(overview|access|recorder)\b")
            self.assertEqual(casa.count(f"/{cameras}/cameras\n"), 1)
            self.assertNotRegex((path / "sistema.yaml").read_text(), rf"/{cameras}/(overview|access|recorder|cameras)\b")
