"""The same passive view is shared by both audiences. No raw relay or local policy."""
from pathlib import Path
import unittest


HA = Path(__file__).resolve().parents[1]


class OverviewTest(unittest.TestCase):
    def render(self, language, available=True, role="", view="home", channels=None):
        try:
            import jinja2
        except ImportError:
            self.skipTest("Requires the Home Assistant template dependencies")
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(HA / "custom_templates"),
                                 undefined=jinja2.StrictUndefined)
        data = {
            "garage": dict(position="closed", reading="closed"),
            "pedestrian": dict(position="unknown", radio="online", quality="missing", alerts=["missing"]),
            "office": dict(position="not_closed", reading="not_closed"),
            "recorder": dict(ping="online", channels=channels or {"01": "online", "02": "unknown"})
        }
        env.globals.update(has_value=lambda _: available, state_attr=lambda _, key: data[key],
                           is_number=lambda v: str(v).isdigit())
        macro = env.get_template("security.jinja").module.security
        return macro("detail" if role else view, language, role)

    def test_no_false_position_or_recording(self):
        pt = self.render("pt")
        self.assertIn("**Garagem** · Fechado", pt)
        self.assertIn("**Pedestres** · Sem confirmação · Sem leitura válida · Rádio online", pt)
        self.assertIn("**Porta do escritório** · Não fechada", pt)
        self.assertIn("1/2 respondendo", pt)
        self.assertIn("Vídeo e gravação sem verificação", pt)
        en = self.render("en")
        self.assertIn("**Pedestrian gate** · Unconfirmed", en)
        self.assertIn("**Office door** · Not closed", en)
        self.assertIn("Video and recording unverified", en)
        self.assertNotIn("Closed", self.render("en", role="pedestrian"))

    def test_no_ping_data_is_distinct_from_all_offline(self):
        for lang, label in (("pt", "Sem dados de ping por câmera"), ("en", "No individual camera ping data")):
            for view in ("notice", "video", "recorder"):
                def render(state):
                    return self.render(lang, view=view, channels={f"{i:02}": state for i in range(1, 9)})
                self.assertIn(label, render("unknown"))
                self.assertNotIn("0/8", render("unknown"))
                self.assertIn("0/8", render("offline"))
                self.assertIn("8/8", render("online"))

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

    def test_home_layout_uses_compact_native_tiles_and_safe_taps(self):
        for lang in ["", "en"]:
            text = (HA / "dashboards" / lang / "casa.yaml").read_text()
            block = text.split("\n      - type: grid\n")[1]
            self.assertEqual(block.count("type: tile"), 1)
            self.assertEqual(block.count("- type: entities"), 2)
            self.assertEqual(block.count("heading_style: subtitle"), 5)
            self.assertEqual(block.count("color: amber"), 1)
            self.assertEqual(block.count("columns: 6"), 2)
            self.assertIn("binary_sensor.cftv_nvr_online", block)
            self.assertIn("security('notice'", block)
            for role in ["garage", "pedestrian", "office"]:
                key = "entity: sensor.security_access_" + role
                self.assertIn(key + "\n", block)
            self.assertIn("entity: sensor.security_access_office\n                state: closed", block)
            self.assertIn("entity: sensor.security_access_office\n                state: not_closed", block)
            # Only the two gate cards act, once each and always after a confirmation.
            self.assertEqual(block.count("button.press"), 2)
            self.assertEqual(block.count("confirmation:"), 2)
            self.assertNotRegex(block, r"action: toggle|camera_view|🟢")

    def test_navigation(self):
        for lang, home, security in [("", "painel-casa", "painel-seguranca"), ("en", "casa-en", "seguranca-en")]:
            path = HA / "dashboards" / lang
            daily = (path / "casa.yaml").read_text().split("    path: ambientes")[0]
            self.assertNotIn("camera_view:", daily)
            self.assertNotIn("camera.cftv", daily)
            views = (path / "seguranca.yaml").read_text()
            for route in ["resumo", "acessos", "cameras"]:
                self.assertIn(f"navigation_path: /{security}/{route}", daily)
                self.assertIn(f"    path: {route}\n", views)
            self.assertIn(f"navigation_path: /{home}/inicio", views)
            self.assertNotIn("navigation_path: /" + security + "/gravacoes", views)
            self.assertNotIn("button.acionar", views)
            for source in ["sensor_portao_garagem_carros", "sensor_portao_entrada_pedestres", "sensor_porta_escritorio"]:
                self.assertEqual(views.count("binary_sensor." + source + "_contact"), 1)
                self.assertIn("binary_sensor." + source + "_radio", views)
