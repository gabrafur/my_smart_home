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
            "portao_pedestre": {"persistent": 2},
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

    def test_pedestrian_watchdog_tells_the_owner_once_per_stuck_relay(self):
        self.setup_rendering("persistent")
        relay = "switch.rele_abertura_portao_pedestre"
        self.env.globals.update(
            as_timestamp=lambda value, default=None: value.timestamp() if isinstance(value, datetime) else default,
        )
        first = self.package("portao_pedestre")["automation"][0]["actions"][0]["variables"]["primeiro_aviso"]
        turned_on = datetime(2026, 12, 11, 17, 30)
        for last_triggered, expected in (
            (None, "True"),
            (datetime(2026, 12, 11, 17, 29), "True"),
            (datetime(2026, 12, 11, 17, 30, 5), "False"),
        ):
            with self.subTest(last_triggered=last_triggered):
                self.env.globals["states"] = {relay: {"last_changed": turned_on}}
                self.assertEqual(self.render(first, {"this": {"attributes": {"last_triggered": last_triggered}}}), expected)
        self.assertEqual(self.render(first, {"this": None}), "True")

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
        pedestrian = self.package("portao_pedestre")["automation"][0]["actions"][-1]["data"]
        self.assertEqual(pedestrian["notification_id"], "portao_pedestre_rele_preso")
        self.assertEqual(self.pair(pedestrian)[0], "Pedestrian gate: relay contact stayed closed")
        self.assertIn("without another notice", self.pair(pedestrian)[1])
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

    def test_phone_text_fits_in_both_languages_with_the_longest_facts(self):
        package = self.package("raspberry_pi_system_health")
        automations = {item["id"]: item for item in package["automation"]}
        sensors = {}
        for block in package["template"]:
            for sensor in block.get("binary_sensor", []):
                sensors["binary_sensor." + sensor["name"].lower().replace(" ", "_")] = sensor.get("attributes", {})
        longest_values = {
            "binary_sensor.raspberry_pi_system_disk_errors": "I/O 9999, timeouts 9999, desconexões 9999, resets USB 9999 desde o boot",
        }
        before = Counter()

        def phones(automation, facts):
            for step in automation["actions"][-2:]:
                if "repeat" in step:
                    for item in step["repeat"]["for_each"]:
                        call = step["repeat"]["sequence"][0]["data"]
                        yield self.pair(call["data"], {**facts, "repeat": {"item": item}})[1]
                elif step.get("action") == "public_bindings.call":
                    yield self.pair(step["data"]["data"], facts)[1]

        def check(name, automation, facts, action):
            facts = dict(facts)
            for key, template in automation["actions"][0]["variables"].items():
                facts[key] = self.render(template, facts) if isinstance(template, str) else template
            full = [facts.get("firmware_message_pt") or facts["message"], facts.get("firmware_message_en") or facts["message_en"]]
            for text, language in zip(phones(automation, facts), ("en", "pt")):
                with self.subTest(notice=name, language=language):
                    self.assertLessEqual(len(text), 240, text)
                    if action:
                        self.assertIn("What to do: " if language == "en" else "O que fazer: ", text)
            before[any(len(text) > 240 for text in full)] += 1
            return full

        for kind in ("problem", "recovery"):
            automation = automations[f"raspberry_pi_health_{kind}_notification"]
            for entity in automation["triggers"][0]["entity_id"]:
                declared = sensors[entity]
                attributes = {(entity, key): value for key, value in declared.items() if "{" not in str(value)}
                attributes[(entity, "current_value")] = longest_values.get(entity, "100.0%")
                attributes[("sensor.raspberry_pi_health", "hostname")] = "servidor-da-casa"
                self.setup_rendering("resident_primary", attributes=attributes)
                for cause in ("thermal", "undervoltage", "thermal_and_undervoltage", "undetermined"):
                    sample = {"cause": cause, "reading_status": "ok", "current_value": "0xf000f",
                              "collected_at": "2026-12-11T17:29:59+00:00", "first_seen_at": "2026-12-11T17:29:59+00:00"}
                    facts = {"trigger": {"entity_id": entity, "to_state": {"name": "Raspberry Pi", "state": "on", "attributes": sample}}}
                    check(f"{kind} {entity} {cause}", automation, facts, kind == "problem")
                    if "hardware" not in entity:
                        break
        automation = automations["raspberry_pi_memory_pressure_notification"]
        for transition in ("pressure_started", "pressure_aggravated", "pressure_recovered"):
            for severity in ("warning", "critical"):
                self.setup_rendering("resident_primary")
                self.env.globals.update(as_datetime=datetime.fromisoformat, as_local=lambda value: value,
                                        is_number=lambda value: isinstance(value, (int, float)))
                facts = {"transition": transition, "sample": {"collected_at": "2026-12-11T17:29:59", "severity": severity, "psi_some_percent": 99.9}}
                automation_facts = dict(facts, recovered=transition == "pressure_recovered")
                variables = {key: value for key, value in automation["actions"][0]["variables"].items() if key != "recovered"}
                full = check(f"memory {transition} {severity}", {"actions": [{"variables": variables}, automation["actions"][-1]]},
                             automation_facts, transition != "pressure_recovered")
                # Home Assistant keeps the measured facts that the phone leaves out.
                if transition != "pressure_recovered":
                    self.assertIn("Espera por memória na janela medida", full[0])
        self.assertGreater(before[True], 0, "the full texts no longer pass the limit; drop the phone variants")
        print(f"native phone notices: {sum(before.values())}; full text above 240: {before[True]}")

    def raspberry_hardware_notice(self, entity, snapshot, previous=None):
        self.setup_rendering("resident_secondary", attributes={
            (entity, "current_value"): "0x10",
            (entity, "cause"): "none",
            (entity, "reading_status"): "ok",
        })
        automations = self.package("raspberry_pi_system_health")["automation"]
        recovery = previous is not None
        suffix = "recovery" if recovery else "problem"
        automation = next(item for item in automations if item["id"] == f"raspberry_pi_health_{suffix}_notification")
        facts = {"trigger": {
            "entity_id": entity,
            "from_state": {"name": "Raspberry Pi hardware", "state": "on" if recovery else "off",
                           "attributes": previous or {}},
            "to_state": {"name": "Raspberry Pi hardware", "state": "off" if recovery else "on",
                         "attributes": snapshot},
        }}
        for key, template in automation["actions"][0]["variables"].items():
            facts[key] = self.render(template, facts) if isinstance(template, str) else template
        primary, secondary = [step["data"] for step in automation["actions"]
                              if step.get("action") == "public_bindings.call"]
        return tuple(self.pair(recipient["data"], facts) for recipient in (primary, secondary))

    def test_raspberry_hardware_critical_uses_trigger_snapshot_for_both_languages(self):
        cases = {
            "thermal": ("0x80008", ("térmic",), ("therm",)),
            "undervoltage": ("0x1", ("subtensão",), ("undervoltage",)),
            "thermal_and_undervoltage": ("0x90009", ("térmic", "subtensão"), ("therm", "undervoltage")),
            "undetermined": ("0x4", ("indetermin",), ("undetermin",)),
        }
        entity = "binary_sensor.raspberry_pi_hardware_critical"
        for cause, (hex_value, cause_pt, cause_en) in cases.items():
            with self.subTest(cause=cause):
                notices = self.raspberry_hardware_notice(entity, {
                    "cause": cause, "current_value": hex_value, "reading_status": "ok",
                    "collected_at": "2000-01-01T04:01:50+00:00", "severity": "critical",
                    "metric": "Raspberry Pi active throttling",
                    "threshold": "Any active throttling firmware bit for 1 min",
                })
                for (title, body), words in zip(notices, (cause_pt, cause_en)):
                    self.assertIn("Raspberry Pi:", title)
                    self.assertIn(hex_value, body)
                    self.assertNotIn("0x10", body)
                    for word in words:
                        self.assertIn(word, f"{title} {body}".casefold())
                self.assertIn("O que fazer:", notices[0][1])
                self.assertIn("What to do:", notices[1][1])

    def test_legacy_firmware_notice_uses_only_active_bits_from_trigger(self):
        entity = "binary_sensor.raspberry_pi_hardware_critical"
        for mask, expected in [("0x8", "thermal limit"), ("0x80008", "thermal limit"),
                               ("0x1", "undervoltage"), ("0x9", "thermal limit and undervoltage"),
                               ("0x80000", "undetermined"), ("0x10000", "undetermined")]:
            with self.subTest(mask=mask):
                _, (title, _) = self.raspberry_hardware_notice(entity, {
                    "current_value": mask, "reading_status": "ok", "severity": "critical",
                    "collected_at": "2000-01-01T04:01:50+00:00",
                })
                self.assertIn(expected, title)
                if mask in ("0x8", "0x80008"):
                    self.assertNotIn("undervoltage", title)

    def test_missing_or_stale_firmware_cannot_announce_recovery(self):
        self.setup_rendering("resident_secondary")
        rule = self.package("raspberry_pi_system_health")["automation"][1]
        guard = rule["conditions"][0]["value_template"]
        for status in [None, "host_status_stale", "ok"]:
            trigger = {"entity_id": "binary_sensor.raspberry_pi_hardware_critical",
                       "to_state": {"attributes": {"reading_status": status}}}
            self.assertEqual(self.render(guard, {"trigger": trigger}), str(status == "ok"))
            trigger["entity_id"] = "binary_sensor.raspberry_pi_cpu_critical"
            self.assertEqual(self.render(guard, {"trigger": trigger}), "True")

    def test_raspberry_hardware_warning_is_history_and_does_not_claim_current_recovery(self):
        entity = "binary_sensor.raspberry_pi_hardware_warning"
        historical = {
            "cause": "thermal", "current_value": "0x80000", "reading_status": "ok",
            "collected_at": "2000-01-01T04:01:50+00:00", "first_seen_at": "2000-01-01T03:30:00+00:00",
            "severity": "warning", "metric": "Raspberry Pi throttling event",
            "threshold": "Firmware bit first observed in the last 60 min",
        }
        notices = self.raspberry_hardware_notice(entity, historical)
        texts = tuple(f"{title} {body}".casefold() for title, body in notices)
        self.assertRegex(texts[0], r"históric|registr")
        self.assertRegex(texts[1], r"histor|record|observ")
        self.assertIn("térmic", texts[0])
        self.assertIn("therm", texts[1])
        for _, body in notices:
            self.assertIn("0x80000", body)
        recovered = self.raspberry_hardware_notice(entity, dict(historical, cause="none"), previous=historical)
        for title, body in recovered:
            self.assertNotIn("normal", f"{title} {body}".casefold())
