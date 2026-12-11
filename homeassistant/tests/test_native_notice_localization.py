"""Render native notices with synthetic Home Assistant facts and no service calls."""

from collections import Counter
from datetime import datetime
from pathlib import Path
import re
import unittest


HA = Path(__file__).resolve().parents[1]


class NativeNoticeRouting(unittest.TestCase):
    def test_all_native_notice_fields_choose_the_existing_recipient_language(self):
        expected = {
            "nodered_flow_health": {"persistent": 2, "resident_primary": 4},
            "portao_garagem": {"persistent": 4},
            "codex_prompt_inbox": {"persistent": 2},
            "raspberry_pi_system_health": {
                "persistent": 6, "resident_primary": 4, "resident_secondary": 4,
                "repeat.item.recipient": 2,
            },
        }
        for package, recipients in expected.items():
            with self.subTest(package=package):
                source = (HA / "packages" / f"{package}.yaml").read_text()
                calls = re.findall(r"notification_text\(([^,]+),", source)
                self.assertEqual(Counter(arg.strip("'") for arg in calls), recipients)


class NativeNoticeRendering(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import jinja2
            import yaml
        except ImportError as exc:
            raise unittest.SkipTest("requires Home Assistant's Jinja2 and PyYAML") from exc
        cls.jinja2, cls.yaml = jinja2, yaml

    def setup_rendering(self, english, states=None, attributes=None):
        templates = HA / "custom_templates"
        language = (templates / "notification_languages.jinja").read_text()
        language, changed = re.subn(rf'("{english}": )"pt-BR"', r'\1"en"', language)
        self.assertEqual(changed, 1)
        self.env = self.jinja2.Environment(loader=self.jinja2.ChoiceLoader([
            self.jinja2.DictLoader({"notification_languages.jinja": language}),
            self.jinja2.FileSystemLoader(templates),
        ]), undefined=self.jinja2.StrictUndefined)
        self.env.globals.update(
            states=lambda entity: (states or {}).get(entity, "unknown"),
            state_attr=lambda entity, attr: (attributes or {}).get((entity, attr)),
            now=lambda: datetime(2026, 12, 11, 17, 30),
        )

    def package(self, name):
        return self.yaml.safe_load((HA / "packages" / f"{name}.yaml").read_text())

    def render(self, template, variables=None):
        return self.env.from_string(template).render(variables or {}).strip()

    def pair(self, data, variables=None):
        return tuple(self.render(data[key], variables) for key in ("title", "message"))

    def test_watchdog_keeps_persistent_pt_and_uses_mobile_en(self):
        self.setup_rendering("resident_primary")
        branches = self.package("nodered_flow_health")["automation"][0]["actions"][0]["choose"]
        persistent, offline = branches[0]["sequence"][-2:]
        self.assertEqual(self.pair(persistent["data"]), (
            "Node-RED indisponível",
            "O Home Assistant não recebeu o status online do Node-RED por pelo menos 90 segundos.\n\n"
            "**O que fazer:** verifique o container, o broker MQTT e os logs do runtime.\n\n"
            "_Origem: Watchdog do Home Assistant_",
        ))
        self.assertEqual(self.pair(offline["data"]["data"])[0], "🔴 Node-RED: unavailable")
        self.assertIn("at least 90 seconds", self.pair(offline["data"]["data"])[1])
        online = branches[1]["sequence"][-1]
        self.assertEqual(self.pair(online["data"]["data"])[0], "🟢 Node-RED: back online")

    def test_garage_and_inbox_persistent_text_is_english(self):
        prompt = "Example input\n{{ a literal fragment }}"
        self.setup_rendering("persistent", {
            "input_select.codex_prompt_priority": "alta", "input_text.codex_prompt": prompt,
        })
        garage = self.package("portao_garagem")
        legacy = garage["script"]["portao_garagem_acionar"]["sequence"][0]["default"][0]["data"]
        safety = garage["automation"][0]["actions"][-1]["data"]
        self.assertEqual(self.pair(legacy)[0], "Garage gate: command failed")
        self.assertEqual(safety["notification_id"], "portao_garagem_rele_preso")
        self.assertIn("switched off automatically", self.pair(safety)[1])
        inbox = self.package("codex_prompt_inbox")["script"]["codex_enviar_prompt"]["sequence"][-1]["data"]
        self.assertEqual(self.pair(inbox), (
            "Codex: prompt ready", f"Priority: high\n{prompt}\nAsk Codex to review and carry out this request.",
        ))

    def test_raspberry_disk_alert_and_recovery_choose_each_recipient(self):
        entity = "binary_sensor.raspberry_pi_system_disk_errors"
        self.setup_rendering("resident_secondary", attributes={
            (entity, "metric"): "Erros do disco do sistema no kernel",
            (entity, "severity"): "critical",
            (entity, "current_value"): "I/O 1, timeouts 2, desconexões 3, resets USB 4 desde o boot",
            (entity, "threshold"): "Erro, timeout ou desconexão na última hora, ou 2+ resets USB com o último na última hora",
            (entity, "recommended_action"): "Evite carga pesada.",
        })
        automations = self.package("raspberry_pi_system_health")["automation"]
        for automation, suffix in ((automations[0], "critical"), (automations[1], "back to normal")):
            steps = automation["actions"]
            facts = {"trigger": {"entity_id": entity, "to_state": {"name": "Raspberry Pi System Disk Errors"}}}
            for key, template in steps[0]["variables"].items():
                facts[key] = self.render(template, facts)
            primary, secondary = [step["data"] for step in steps if step.get("action") == "public_bindings.call"]
            self.assertEqual((primary["role"], secondary["role"]), ("mobile_primary", "mobile_secondary"))
            self.assertIn("Erros do disco do sistema no kernel", self.pair(primary["data"], facts)[0])
            title, message = self.pair(secondary["data"], facts)
            self.assertIn(f"system disk errors {suffix}", title)
            self.assertIn("I/O errors 1, timeouts 2, disconnects 3, USB resets 4 since boot", message)
            self.assertNotIn("desconexões", message)
