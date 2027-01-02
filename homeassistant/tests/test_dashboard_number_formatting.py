"""Regression contract for locale-safe numeric presentation in dashboards."""

from __future__ import annotations

import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
DASHBOARDS = ROOT / "homeassistant" / "dashboards"
CODEX_PACKAGE = ROOT / "homeassistant" / "packages" / "codex_usage.yaml"
FORMATTER = ROOT / "homeassistant" / "custom_templates" / "formatting.jinja"
DIAGNOSTICS = (DASHBOARDS.parent / "custom_templates" / "diagnostics.jinja").read_text(encoding="utf-8")
AGENT_RULES = ROOT / "AGENTS.md"

NUMERIC_EXPRESSION_MARKERS = (
    "age_min",
    "odometer",
    "trips | length",
    "window_days",
    "efficiency.km_per_l",
    "efficiency.estimated_",
    "efficiency.trips_",
    "efficiency.search_window_days",
    "trip.distance",
    "trip.duration_min",
    "trip.avg_speed",
    "trip.estimated_km_per_l",
    "trip.estimated_liters",
    "remaining }}",
    "attempt }}",
    "codex_limite_disponivel",
    "codex_limite_usado",
    "remaining_percent",
    "codex_atualizacao_do_limite_em",
    "input_tokens_estimados",
    "economia_esperada_tokens",
    "economia_real_tokens",
    "codex_oportunidades_rtx_perdidas_hoje",
    "codex_tokens_de_oportunidades_rtx_perdidas_hoje",
    "codex_resultados_local_ai_descartados_hoje",
    "potential_tokens_avoidable",
    "expected_tokens_saved",
    "duracao_s",
    "tokens_por_segundo",
    "pico_gpu_percentual",
    "pico_vram_mib",
    "tokens_contexto_",
    "reducao_contexto_percentual",
    "tokens_openai_evitados_estimados",
    "startup.get('",
    "today.get('memory_tokens_",
    "latest.get('files_found')",
    "latest.get('memory_tokens_",
    "baseline_gpt_tokens",
    "routed_gpt_tokens",
    "avoided_gpt_tokens",
    "useful_rtx_rate",
    "weighted_token_savings",
    "latency_p50_seconds",
    "latency_p95_seconds",
    "quality_score",
    "total_cases",
    "eligible_cases",
    "non_eligible_cases",
    "rtx_attempted_cases",
    "local_inference_calls",
    "accepted_cases",
    "fallback_cases",
    "useful_cases",
    "useful_rtx_rate_among_attempts",
    "end_to_end_useful_coverage",
    "critical_error_occurrences",
    "cases_with_critical_error",
    "estimated_avoided_gpt_tokens",
    "estimated_weighted_gpt_context_reduction",
    "local_added_latency_total_seconds",
    "rtx_quality_score",
    "baseline_quality_score",
    "rtx_latency_p50_seconds",
    "baseline_latency_p50_seconds",
    "idade_benchmark_s",
)

DASHBOARD_COUNTERS = (
    "codex_tokens_totais",
    "codex_tokens_totais_hoje",
    "codex_tokens_em_cache",
    "codex_tokens_de_saida",
    "codex_sessoes_monitoradas",
    "codex_chamadas_local_ai",
    "codex_chamadas_local_ai_hoje",
    "codex_chamadas_local_ai_com_sucesso",
    "codex_chamadas_operacionais_local_ai",
    "codex_conclusoes_operacionais_local_ai",
    "codex_conclusoes_operacionais_local_ai_hoje",
    "codex_falhas_operacionais_local_ai",
    "codex_resultados_operacionais_sem_classificacao_de_qualidade",
    "codex_resultados_operacionais_sem_classificacao_de_qualidade_hoje",
    "codex_resultados_local_ai_rejeitados_no_gate",
    "codex_resultados_local_ai_com_gate_hoje",
    "codex_resultados_local_ai_aprovados_no_gate",
    "codex_resultados_local_ai_aprovados_no_gate_hoje",
    "codex_resultados_local_ai_aprovados_sem_custo_mensuravel",
    "codex_resultados_local_ai_aprovados_sem_custo_mensuravel_hoje",
    "codex_contexto_tentado_local_ai",
    "codex_resultados_local_ai_sem_ganho_liquido",
    "codex_resultados_local_ai_sem_ganho_liquido_hoje",
    "codex_falhas_operacionais_local_ai_hoje",
    "codex_falhas_local_ai",
    "codex_fallbacks_local_ai_informados",
    "codex_decisoes_de_roteamento_hoje",
    "codex_tarefas_local_ai_elegiveis_hoje",
    "codex_tarefas_local_ai_elegiveis_e_disponiveis_hoje",
    "codex_disponibilidade_nas_tarefas_elegiveis_hoje",
    "codex_rtx_usos_hoje",
    "codex_oportunidades_rtx_perdidas_hoje",
    "codex_local_ai_indisponivel_hoje",
    "codex_disponibilidade_rtx_desconhecida_hoje",
    "codex_chamadas_local_ai_desnecessarias_hoje",
    "codex_falhas_de_roteamento_local_ai_hoje",
    "codex_tokens_potenciais_evitaveis_estimados",
    "codex_tokens_potenciais_evitaveis_hoje_estimados",
    "codex_recuperacoes_de_memoria_hoje",
    "codex_skips_de_memoria_hoje",
    "codex_sobrecargas_de_memoria_hoje",
    "codex_tokens_openai_evitados_estimados",
    "codex_tokens_openai_evitados_hoje_estimados",
    "codex_tokens_openai_evitados_semana_estimados",
    "codex_tokens_openai_evitados_mes_estimados",
)


def tile_variants(text: str, entity: str) -> list[str]:
    """Tile cards of one entity; colour variants repeat the card and differ only by visibility."""
    blocks = []
    for match in re.finditer(rf"(?m)^( *)- type: tile\n\1  entity: {re.escape(entity)}\n", text):
        end = re.compile(rf"(?m)^ {{0,{len(match.group(1))}}}\S").search(text, match.end())
        blocks.append(text[match.start(): end.start() if end else len(text)])
    return blocks


def own_state_condition(block: str, entity: str) -> tuple[str, frozenset[str]] | None:
    """The variant's state/state_not condition on the entity's own state (attribute conditions excluded)."""
    match = re.search(rf"(?m)^( +)- condition: state\n\1  entity: {re.escape(entity)}\n"
                      rf"\1  (state|state_not):(.*)\n((?:\1    - .+\n)*)", block)
    if not match:
        return None
    inline = match.group(3).strip()
    values = [inline] if inline else re.findall(r"- (.+)", match.group(4))
    return match.group(2), frozenset(value.strip("\"'") for value in values)


def section_after_heading(text: str, heading: str) -> str:
    """Cards from a section heading up to the next section of the view."""
    start = text.index(f"heading: {heading}\n")
    end = text.find("\n      - type: grid", start)
    return text[start:] if end < 0 else text[start:end]


class DashboardNumberFormattingTest(unittest.TestCase):
    def assert_partitioned_variants(self, text: str, entity: str) -> list[str]:
        """Exactly one colour variant is visible for any canonical state: no frontend classification."""
        blocks = tile_variants(text, entity)
        self.assertGreaterEqual(len(blocks), 1, entity)
        if len(blocks) == 1:
            return blocks
        names = {re.search(r"(?m)^\s+name: (.+)$", block).group(1) for block in blocks}
        if entity in {"sensor.vpn_primary_connection_state", "sensor.vpn_backup_connection_state"}:
            brand = "Tailscale" if "primary" in entity else "ZeroTier"
            self.assertEqual({name.split(" · ")[0] for name in names}, {brand})
            self.assertEqual(len(names), len(blocks))
            self.assertTrue(all("state_content: last_changed" in block for block in blocks))
        else:
            self.assertEqual(len(names), 1, entity)
        conditions = [own_state_condition(block, entity) for block in blocks]
        self.assertNotIn(None, conditions, entity)
        positives = [values for kind, values in conditions if kind == "state"]
        fallbacks = [values for kind, values in conditions if kind == "state_not"]
        union = frozenset().union(*positives)
        self.assertEqual(len(fallbacks), 1, entity)
        self.assertEqual(sum(len(values) for values in positives), len(union), entity)
        self.assertEqual(fallbacks[0], union, entity)
        for block in blocks:
            for derived in ("numeric_state", "above:", "below:", "{{", "{%"):
                self.assertNotIn(derived, block, entity)
        return blocks

    def test_bedroom_ac_thermostat_speaks_only_the_accepted_intents(self):
        package = (DASHBOARDS.parent / "packages" / "ar_quarto_principal.yaml").read_text()
        # Same topic both ways: the card shows the last command, never a claimed device state.
        self.assertEqual(package.count("topic: home/bedroom/ac/intent\n"), 4)
        for line in ("min_temp: 17", "max_temp: 30", "temp_step: 1", "retain: false", 'modes: ["off", "cool"]'):
            self.assertIn(line + "\n", package)
        try:
            import jinja2
        except ImportError:
            self.skipTest("Requires the Home Assistant template dependencies")

        def is_number(value):
            try:
                float(value)
            except ValueError:
                return False
            return True

        env = jinja2.Environment()
        env.tests["is_number"] = is_number
        env.filters["is_number"] = is_number

        def render(key, value, mode="cool", temperature=None):
            block = re.search(rf"      {key}: (?:>-\n((?:        .*\n)+)|\"(.*)\"\n)", package)
            env.globals.update(states=lambda _: mode, state_attr=lambda *_: temperature)
            env.filters["int"] = lambda v, default=0: default if v is None else int(float(v))
            return env.from_string(block.group(1) or block.group(2)).render(value=value).strip()

        self.assertEqual(render("mode_command_template", "off"), "off")
        self.assertEqual(render("mode_command_template", "cool", temperature=19.0), "19")
        self.assertEqual(render("mode_command_template", "cool"), "22")
        self.assertEqual(render("temperature_command_template", 23.0), "23")
        self.assertEqual([render("mode_state_template", v) for v in ("off", "17", "30")], ["off", "cool", "cool"])
        self.assertEqual(render("mode_state_template", "light", mode="off"), "off")
        self.assertEqual(render("mode_state_template", "light", mode="unknown"), "None")
        self.assertEqual([render("temperature_state_template", v) for v in ("24", "off", "light")], ["24", "", ""])

    def test_home_security_uses_native_times_and_formatted_probe_counts(self):
        for lang in ("", "en"):
            home = (DASHBOARDS / lang / "casa.yaml").read_text().split("\n      - type: grid\n")[1]
            self.assertEqual(home.count("secondary_info: last-changed\n"), 2)
            self.assertNotIn("as_timestamp", home)
        template = (DASHBOARDS.parent / "custom_templates" / "security.jinja").read_text()
        counts = next(line for line in template.splitlines() if "'Cameras' if en" in line)
        self.assertEqual(counts.count("format_number_ptbr("), 3)

    def test_shared_formatter_implements_ptbr_separators(self):
        formatter = FORMATTER.read_text(encoding="utf-8")

        self.assertIn('"{:,.0f}".format', formatter)
        self.assertIn('replace(",", ".")', formatter)
        self.assertIn('replace("#", ",")', formatter)

    def test_numeric_markdown_expressions_use_shared_formatter(self):
        violations = []
        for path in sorted(DASHBOARDS.glob("*.yaml")):
            for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                for expression in re.findall(r"\{\{(.*?)\}\}", line):
                    if any(marker in expression for marker in NUMERIC_EXPRESSION_MARKERS):
                        if "format_number_ptbr(" not in expression:
                            violations.append(f"{path.name}:{line_number}: {expression.strip()}")

        self.assertEqual(violations, [])

    def test_every_formatted_markdown_block_imports_shared_formatter(self):
        for path in sorted(DASHBOARDS.glob("*.yaml")):
            lines = path.read_text(encoding="utf-8").splitlines()
            for line_number, line in enumerate(lines):
                match = re.match(r"^(\s*)content:\s*[|>]", line)
                if not match:
                    continue

                indent = len(match.group(1))
                block = []
                for candidate in lines[line_number + 1 :]:
                    if candidate.strip() and len(candidate) - len(candidate.lstrip()) <= indent:
                        break
                    block.append(candidate)

                rendered_block = "\n".join(block)
                if "format_number_ptbr(" in rendered_block:
                    self.assertIn(
                        "{% from 'formatting.jinja' import format_number_ptbr %}",
                        rendered_block,
                        f"{path.name}:{line_number + 1}",
                    )

    def test_codex_local_activity_is_rendered_in_portuguese_without_frontend_locale(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        self.assertIn("## Última atividade local", dashboard)
        self.assertIn("agora mesmo.", dashboard)
        self.assertIn("há {{ format_number_ptbr(idade_minutos) }} minuto", dashboard)
        self.assertIn("há {{ format_number_ptbr(idade_horas) }} hora", dashboard)
        self.assertIn("timestamp_custom('%d/%m/%Y às %H:%M', true)", dashboard)
        self.assertNotIn(
            "entity: sensor.codex_ultima_metrica\n                name: Última conversa registrada nesta máquina",
            dashboard,
        )

    def test_rtx_activity_uses_explicit_local_dates_and_ptbr_numbers(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")
        self.assertIn("heading: Execuções recentes", dashboard)
        self.assertIn("timestamp_custom('%d/%m %H:%M', true)", dashboard)
        self.assertIn("format_number_ptbr(job.get('duration'), 1)", dashboard)
        self.assertIn("format_number_ptbr(job.get('net'))", dashboard)
        self.assertIn("state_attr('sensor.rtx_painel', 'jobs')", dashboard)

    def test_native_dashboard_counters_keep_numeric_display_metadata(self):
        config = CODEX_PACKAGE.read_text(encoding="utf-8")

        for unique_id in DASHBOARD_COUNTERS:
            with self.subTest(unique_id=unique_id):
                start = config.index(f"unique_id: {unique_id}")
                end = config.find("\n      - name:", start)
                block = config[start : end if end >= 0 else None]
                self.assertIn("unit_of_measurement:", block)
                self.assertIn("state_class:", block)

    def test_storage_health_confirmation_documents_bounded_cache(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        self.assertIn("preserva 2 GB de cache recente", dashboard)
        self.assertIn("entity_id: input_button.storage_health_manual_run", dashboard)

    def test_storage_health_separates_service_from_latest_run(self):
        # A running Node-RED must never stand in for a recent successful run:
        # the service fact and the expiring run outcome are distinct entities.
        package = (ROOT / "homeassistant" / "packages" / "nodered_flow_health.yaml").read_text(encoding="utf-8")
        self.assertIn("default_entity_id: binary_sensor.nodered_runtime", package)
        self.assertIn("state_topic: nodered/status", package)
        for name, labels in (
            ("sistema.yaml", ("name: Storage Health · falhou", "entity: sensor.revisao_semanal_da_documentacao")),
            ("en/sistema.yaml", ("name: Storage Health · failed", "entity: sensor.revisao_semanal_da_documentacao")),
        ):
            dashboard = (DASHBOARDS / name).read_text(encoding="utf-8")
            self.assertNotIn("name: Status Node-RED", dashboard)
            for label in labels:
                self.assertIn(label, dashboard)
            self.assertIn("entity: binary_sensor.nodered_runtime", dashboard)
            self.assertIn("state_attr(run, 'last_attempt_at')", DIAGNOSTICS)
            # Staleness comes from HA expire_after on the canonical run entity,
            # never from a dashboard-side age threshold.
            self.assertNotIn("health_last_run') | as_datetime", dashboard)
            self.assertRegex(dashboard, r"entity: sensor\.raspberry_pi_storage_health_run\n\s+state:\n\s+- failed\n\s+- unavailable")

    def test_storage_health_last_run_is_visible_in_storage_section(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        server = dashboard.split("    path: server\n", 1)[1].split("    path: network-backups\n", 1)[0]
        routines = section_after_heading(server, "Rotinas")
        self.assertIn("entity: sensor.raspberry_pi_storage_health_last_attempt", routines)
        storage = section_after_heading(server, "Armazenamento")
        self.assertIn("entity: sensor.raspberry_pi_storage_history_coverage", storage)
        self.assertIn("name: Histórico disponível para tendências", storage)
        # Disk usage by category: Docker is an aggregate total shown apart from host and backup items.
        docker = section_after_heading(server, "Docker no disco")
        # The aggregate comes first and is named as the total, so the parts read as parts of it.
        self.assertRegex(docker, r"\A[\s\S]*?- type: tile\n\s+entity: sensor\.raspberry_pi_storage_maintenance_docker\n\s+name: Total do Docker")
        for suffix in ("docker", "docker_reclaimable_untagged", "docker_protected_untagged"):
            self.assertIn(f"entity: sensor.raspberry_pi_storage_maintenance_{suffix}\n", docker)
        host = section_after_heading(server, "Host e Home Assistant")
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_recorder_reclaimable", host)
        backups = section_after_heading(server, "Backups no disco")
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_backup_archives", backups)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_manual_snapshots", backups)
        self.assertNotIn("entity: sensor.raspberry_pi_storage_maintenance_home_assistant_backups", dashboard)
        self.assertNotIn("name: Imagens Docker descartáveis", dashboard)

    def test_manual_action_buttons_expose_running_state(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        # 27/12/2026: "Rodar" takes a full line under its routine (3 of 12 columns broke the row) and only asks (with confirmation) for the
        # canonical input_button; while the run is on the same slot shows "Rodando" and does nothing.
        for entity, button in (("binary_sensor.raspberry_pi_storage_manual_running", "input_button.storage_health_manual_run"),
                               ("binary_sensor.revisao_documental_em_execucao", "input_button.weekly_documentation_review_run")):
            blocks = tile_variants(dashboard, entity)
            self.assertEqual(len(blocks), 2, entity)
            idle, busy = blocks
            self.assertRegex(idle, r"name: Rodar (manutenção|revisão)\n")
            self.assertIn("perform_action: input_button.press", idle)
            self.assertIn(f"entity_id: {button}", idle)
            self.assertIn("confirmation:", idle)
            self.assertRegex(idle, r"icon_tap_action:\n\s+action: none")
            self.assertRegex(idle, rf"entity: {entity}\n\s+state_not: \"on\"")
            self.assertIn("name: Rodando\n", busy)
            self.assertNotIn("perform_action", busy)
            self.assertRegex(busy, rf"entity: {entity}\n\s+state: \"on\"")
            for block in blocks:
                self.assertIn("columns: 12", block)

    def test_routines_are_coloured_by_the_last_result_and_dated_by_the_run(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")
        server = dashboard.split("    path: server\n", 1)[1].split("    path: network-backups\n", 1)[0]
        routines = section_after_heading(server, "Rotinas")
        # A reload resets last_changed, so the time always comes from the run's own timestamp sensor.
        self.assertNotIn("last_changed", routines)
        for entity, colours in (
            ("sensor.raspberry_pi_storage_health_last_attempt", {"green", "amber", "red"}),
            ("sensor.raspberry_pi_storage_maintenance_last_run", {"green", "amber", "red", "grey"}),
        ):
            with self.subTest(entity=entity):
                blocks = tile_variants(routines, entity)
                self.assertEqual({re.search(r"color: (\w+)", b).group(1) for b in blocks}, colours)
                for block in blocks:
                    self.assertIn("columns: 12", block)
                    self.assertIn("visibility:", block)
                    self.assertRegex(block, r"name: [^\n]+ · ")
        # Late is the producer's snapshot classification, not a dashboard age threshold.
        self.assertIn("attribute: storage_maintenance_snapshot_status", routines)
        self.assertNotIn("as_datetime", routines)
        # The weekly review has its own section (owner, 30/12/2026): ran or not, what it found, what it changed.
        review = section_after_heading(server, "Revisão semanal")
        self.assertIn("type: custom:weekly-review-card", review)
        self.assertIn("entity: sensor.revisao_semanal_da_documentacao", review)
        self.assertNotIn("revisao_", routines)
        card = (DASHBOARDS.parent / "www/house-usage-cards.js").read_text(encoding="utf-8").split("class WeeklyReviewCard", 1)[1]
        for result in ("success", "no_changes", "deferred", "skipped", "stopped", "failed"):
            self.assertIn(result + ": [", card)
        # What the last run changed: the freed amount.
        self.assertRegex(routines, r"state_content:\n\s+- state\n\s+- reclaimed")
        self.assertNotIn("rows: 2", routines)

    def test_board_fan_uses_producer_state_and_native_measurements(self):
        package = (ROOT / "homeassistant" / "packages" / "raspberry_pi_system_health.yaml").read_text(encoding="utf-8")
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")
        for suffix, unit in (("rpm", "RPM"), ("pwm", "%"), ("cooling_state", "")):
            entity_id = f"raspberry_pi_board_fan_{suffix}"
            start = package.index(f"unique_id: {entity_id}\n")
            block = package[start : package.index("\n      - name:", start)]
            self.assertIn(f'unit_of_measurement: "{unit}"', block)
            self.assertIn("state_class: measurement", block)
            self.assertIn("'freshness', 'fresh'", block)
            self.assertIn(f"entity: sensor.{entity_id}", dashboard)
        self.assertIn("diagnostics('fan', 'pt_diagnostics')", dashboard)
        card = DIAGNOSTICS.split("view == 'fan'", 1)[1].split("{% elif view ==", 1)[0]
        for field in ("coverage", "freshness", "reason", "recovery_pending"):
            self.assertIn(f"state_attr(id, '{field}')", card)
        for expression in ("condition: numeric_state", "threshold:", "perform_action:"):
            self.assertNotIn(expression, card)
        # The fan state is one indicator (tile); the diagnostics card keeps only its evidence.
        self.assertEqual(len(tile_variants(dashboard, "sensor.raspberry_pi_board_fan_status")), 1)
        self.assertNotIn("name: Estado da ventoinha", dashboard)
        self.assertIn("is_state('sensor.raspberry_pi_board_fan_status', 'sustained_no_rpm_with_demand')", package)
        self.assertIn("is_state_attr('sensor.raspberry_pi_board_fan_status', 'recovery_pending', true)", package)

    def test_health_shows_connectivity_phases_once_and_details_hold_event_clocks(self):
        for filename in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(filename=filename):
                dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
                health = dashboard.split("    path: server\n", 1)[0]
                details = dashboard.split("    path: network-backups\n", 1)[1].split("    path: claude\n", 1)[0]
                for entity in ("internet_connection_state", "vpn_primary_connection_state",
                               "vpn_backup_connection_state", "zigbee_network_state"):
                    source = f"entity: sensor.{entity}\n"
                    # One indicator per connection: its colour variants partition the monitor phases,
                    # and nothing else in the lobby or in the details repeats the current phase.
                    blocks = self.assert_partitioned_variants(health, f"sensor.{entity}")
                    self.assertGreater(len(blocks), 1)
                    self.assertEqual(health.count(source), sum(block.count(source) for block in blocks))
                    self.assertEqual(tile_variants(details, f"sensor.{entity}"), [])
                    self.assertNotIn("- " + source, details)
                    for event in ("last_outage", "last_recovery"):
                        self.assertRegex(details, re.escape(source) + rf"\s+attribute: {event}")
                self.assertRegex(health, r"entity: sensor\.raspberry_pi_storage_health_run\n\s+state:\n\s+- failed")

    def test_row_conditions_use_only_the_syntax_the_row_accepts(self):
        # "entity_id" is the core syntax, which has no "state_not": mixing both hides the row for good.
        for path in DASHBOARDS.rglob("*.yaml"):
            with self.subTest(dashboard=path.name):
                self.assertNotRegex(path.read_text(encoding="utf-8"), r"entity_id: \S+\n\s+(?:attribute: \S+\n\s+)?state_not:")

    def test_network_badges_do_not_depend_on_outages(self):
        for filename in ("sistema.yaml", "en/sistema.yaml"):
            dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
            network = dashboard.split("    path: network-backups\n", 1)[1].split("\n  - title:", 1)[0]
            header = network.split("    sections:", 1)[0]
            badges = header.split("    badges:\n", 1)[1].split("      - type: entity\n")[1:]
            for role, name, icon in (("primary", "Tailscale", "vpn"), ("backup", "ZeroTier", "shield-link-variant")):
                entity = f"sensor.vpn_{role}_connection_state"
                with self.subTest(filename=filename, entity=entity):
                    badge, = [block for block in badges if f"entity: {entity}\n" in block]
                    for field in (f"name: {name}", f"icon: mdi:{icon}", "show_icon: true", "show_name: true",
                                  "show_state: false", "action: more-info"):
                        self.assertIn(field + "\n", badge)
                    self.assertNotIn("visibility:", badge)
                    for event in ("last_outage", "last_recovery"):
                        self.assertRegex(dashboard, rf"entity: {re.escape(entity)}\n\s+attribute: {event}\n\s+icon: mdi:{icon}\n")

    def test_health_front_page_links_to_host_and_household_details(self):
        # Saúde is the lobby: current status of server, services, backups and AI, each heading leading to
        # its detail tab. The four vital signs are the only host measurements shown here; their colour is
        # the producer's warning/critical binary sensors, never a dashboard threshold.
        vitals = {"cpu_usage": "cpu", "cpu_temperature": "temperature", "memory_usage": "memory",
                  "storage_usage": "storage"}
        host = ("board_fan_rpm", "load_5m", "input_voltage", "power_supply_current", "system_disk_busy", "uptime")
        batteries = ("botao_portao_garagem_battery", "controlador_ir_battery", "sala_de_estar_robo_aspirador_battery")
        backups = ("backup_result_git", "backup_result_offsite", "backup_result_restore")
        for name, headings in (
            ("sistema.yaml", ["Pede atenção", "Serviços", "Servidor", "Backups e restauração", "Diagnóstico de segurança", "Claude, Codex e RTX", "Comandos"]),
            ("en/sistema.yaml", ["Needs attention", "Services", "Server", "Backups and restore",
                                 "Security diagnostics", "Claude, Codex and RTX", "Commands"]),
        ):
            with self.subTest(dashboard=name):
                dashboard = (DASHBOARDS / name).read_text(encoding="utf-8")
                health, rest = dashboard.split("    path: server\n", 1)
                server, details = rest.split("    path: network-backups\n", 1)
                details, battery_view = details.split("    path: batteries\n", 1)
                battery_view = battery_view.split("    path: claude\n", 1)[0]
                self.assertIn("dense_section_placement: false", health)
                self.assertNotIn("          - type: grid\n", health)
                self.assertEqual(re.findall(r"(?m)^ {12}heading: (.+)$", health), headings)
                header, content = health.split("    sections:\n", 1)
                self.assertIn("header:\n      layout: start\n      badges_position: bottom", header)
                self.assertRegex(content, rf"column_span: \d\n\s+visibility:\n\s+- condition: or\n[\s\S]*?cards:\n"
                                          rf"\s+- type: heading\n\s+heading: {headings[0]}")
                badges = header.split("    badges:\n", 1)[1]
                self.assertIn("entity: sensor.security_overview", badges)
                for heading, path in ((headings[1], "network-backups"), (headings[2], "server"), (headings[3], "network-backups"),
                                      (headings[5], "codex")):
                    self.assertRegex(health, rf"heading: {re.escape(heading)}\n\s+icon: .*\n"
                                             r"\s+tap_action:\n\s+action: navigate\n"
                                             rf"\s+navigation_path: /house-system/{path}")
                lobby_server = section_after_heading(health, headings[2])
                self.assert_partitioned_variants(lobby_server, "sensor.raspberry_pi_health")
                self.assertNotIn("subview: true", details.split("    sections:\n", 1)[0])
                for entity, signal in vitals.items():
                    blocks = tile_variants(lobby_server, f"sensor.raspberry_pi_{entity}")
                    self.assertEqual(len(blocks), 3, entity)
                    canonical = {f"binary_sensor.raspberry_pi_{signal}_warning", f"binary_sensor.raspberry_pi_{signal}_critical"}
                    for block in blocks:
                        conditions = set(re.findall(r"- condition: state\n\s+entity: (\S+)", block))
                        self.assertTrue(conditions and conditions <= canonical, (entity, conditions))
                        self.assertNotIn("numeric_state", block)
                    self.assertIn(f"entity: sensor.raspberry_pi_{entity}\n", server)
                for entity in host:
                    self.assertIn(f"entity: sensor.raspberry_pi_{entity}", server)
                    self.assertNotIn(f"entity: sensor.raspberry_pi_{entity}", health)
                # Batteries have their own view; phones stay in the native Maintenance panel (public repository).
                for entity in batteries:
                    self.assertEqual(battery_view.count(f"- entity: sensor.{entity}\n"), 1, entity)
                    self.assertNotIn(f"entity: sensor.{entity}", health)
                    self.assertNotIn(f"entity: sensor.{entity}", details)
                self.assertIn("path: /maintenance\n", battery_view)
                self.assertNotRegex(dashboard, r"sensor\.iphone_\w*battery")
                self.assertEqual(len(tile_variants(health, "sensor.backup_last_successful_automatic_backup")), 1)
                self.assertNotIn("entity: sensor.backup_last_successful_automatic_backup\n", details)
                self.assertNotIn("alarme_moni_mobile", health, "the alarm is shown on Home and in Security")
                for entity in backups:
                    source = f"entity: sensor.{entity}\n"
                    blocks = tile_variants(health, f"sensor.{entity}")
                    self.assertEqual(health.count(source), sum(block.count(source) for block in blocks))
                    self.assertEqual({re.search(r"(?m)^\s+color: (\S+)$", block).group(1) for block in blocks},
                                     {"green", "amber", "red", "grey"})
                    for block in blocks:
                        self.assertIn("hide_state: true", block)
                        self.assertNotIn("state_content:", block)
                        self.assertRegex(block, r"name: .+ · .+")
                        # Colour reads the canonical result and its published freshness, nothing else.
                        self.assertEqual(set(re.findall(r"(?m)^\s+entity: (\S+)$", block)), {f"sensor.{entity}"})
                        self.assertEqual(set(re.findall(r"(?m)^\s+attribute: (\S+)$", block)) - {"freshness"}, set())
                    self.assertEqual(tile_variants(details, f"sensor.{entity}"), [])
                    self.assertNotIn("- " + source, details)
                    for attribute in ("freshness", "last_confirmed_at"):
                        self.assertRegex(details, re.escape(source) + rf"\s+attribute: {attribute}")
                    # 11/12/2026: the attempt time is its own timestamp sensor (relative in the tile).
                    kind = entity.rsplit("_", 1)[1]
                    self.assertTrue(tile_variants(details, f"sensor.backup_{kind}_last_attempt"))
                self.assertCountEqual(re.findall(r"(?m)^\s+perform_action: (\S+)$", health), (
                    "script.raspberry_reiniciar", "script.raspberry_desligar",
                    "script.pc_reiniciar", "script.pc_desligar",
                ))

    def test_server_shows_history_of_lobby_vitals_and_other_measurements_once(self):
        vitals = ("cpu_usage", "cpu_temperature", "memory_usage", "storage_usage")
        for filename, history in (("sistema.yaml", "Histórico"), ("en/sistema.yaml", "History")):
            with self.subTest(filename=filename):
                dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
                health = dashboard.split("    path: server\n", 1)[0]
                server = dashboard.split("    path: server\n", 1)[1].split("    path: network-backups\n", 1)[0]
                network = dashboard.split("    path: network-backups\n", 1)[1].split("    path: batteries\n", 1)[0]
                current, graphs = server.split(f"heading: {history}\n", 1)
                # The lobby shows the current vital signs; the Server tab opens each section with their history.
                for suffix in vitals:
                    self.assertEqual(len(tile_variants(health, f"sensor.raspberry_pi_{suffix}")), 3, suffix)
                    self.assertEqual(tile_variants(server, f"sensor.raspberry_pi_{suffix}"), [], suffix)
                    self.assertIn(f"- entity: sensor.raspberry_pi_{suffix}\n", current)
                for suffix in ("swap_usage", "load_5m", "power_supply_current", "board_fan_status"):
                    # One indicator per measurement; colour variants of the same card are alternatives.
                    blocks = tile_variants(current, f"sensor.raspberry_pi_{suffix}")
                    self.assertGreaterEqual(len(blocks), 1, suffix)
                    self.assertEqual(len({re.search(r"(?m)^\s+name: (.+)$", block).group(1) for block in blocks}), 1, suffix)
                    if len(blocks) > 1:
                        self.assertTrue(all("visibility:" in block for block in blocks), suffix)
                self.assertIn("- entity: sensor.raspberry_pi_load_5m\n", graphs)
                self.assertEqual(len(tile_variants(network, "binary_sensor.raspberry_pi_network_link")), 1)
                for entity in ("sensor.raspberry_pi_ip_address", "sensor.external_ip_address"):
                    self.assertEqual(len(tile_variants(network, entity)), 1, entity)
                    self.assertNotIn(entity, server)
                    self.assertNotIn(entity, health)
                # One unit per history graph: no dual axis.
                for graph in re.split(r"\n {10}- type: history-graph\n", server)[1:]:
                    graph = re.split(r"\n {10}- type: |\n {6}- type: grid", graph, maxsplit=1)[0]
                    self.assertLessEqual(len(re.findall(r"- entity: ", graph)), 3)

    def test_time_indicators_follow_one_rule_and_hide_null_clocks(self):
        for filename in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(filename=filename):
                dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
                # Legacy row format is gone; every row clock names its format.
                self.assertNotIn("format: relative", dashboard.replace("time_format: relative", ""))
                # Event clocks the producer may publish as null are hidden instead of rendered as the epoch.
                for entity, attribute in (("sensor.vpn_primary_connection_state", "last_outage"),
                                          ("sensor.internet_connection_state", "last_recovery"),
                                          ("sensor.backup_result_offsite", "last_confirmed_at")):
                    self.assertRegex(dashboard, r"- condition: not\n\s+conditions:\n\s+- condition: state\n"
                                                rf"\s+entity_id: {re.escape(entity)}\n\s+attribute: {attribute}\n"
                                                r"\s+state:\n\s+- null\n\s+row:\n\s+type: attribute\n"
                                                rf"\s+entity: {re.escape(entity)}\n\s+attribute: {attribute}\n")
                # Durations are totals, weekly schedules show date and time.
                self.assertRegex(dashboard, r"entity: sensor\.raspberry_pi_uptime\n")
                self.assertRegex(dashboard, r"entity: sensor\.codex_proximo_reset\n(?:\s+\w+: .+\n)*?"
                                            r"\s+time_format:\n\s+type: datetime")
                self.assertRegex(dashboard, r"entity: sensor\.backup_next_scheduled_automatic_backup\n(?:\s+\w+: .+\n)*?"
                                            r"\s+time_format:\n\s+type: datetime")

    def test_mcp_summary_and_route_details_show_distinct_read_only_evidence(self):
        for filename in ("sistema.yaml", "en/sistema.yaml"):
            with self.subTest(filename=filename):
                dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
                health = dashboard.split("    path: server\n", 1)[0]
                details = dashboard.split("    path: network-backups\n", 1)[1].split("    path: claude\n", 1)[0]
                for summary, entity, units, repeated, evidence in (
                    ("ai_connections_state", "raspberry_projects_mcp_state", ("local", "socket"), ("chatgpt", "claude"),
                     ("collected_at", "coverage", "reason")),
                    ("raspberry_vault_state", "raspberry_vault_state", ("broker",), ("tunnel", "claude_edge"), ("last_checked_at",)),
                ):
                    source = f"entity: sensor.{entity}\n"
                    # The summary state appears once, in the lobby. The real connection test speaks for the MCP units.
                    shown = f"entity: sensor.{summary}\n"
                    blocks = self.assert_partitioned_variants(health, f"sensor.{summary}")
                    self.assertEqual(health.count(shown), sum(block.count(shown) for block in blocks))
                    self.assertNotIn("- " + source, details)
                    # Details only show attribute evidence: each systemd unit coloured by its own attribute.
                    for block in tile_variants(details, f"sensor.{entity}"):
                        self.assertRegex(block, r"(?m)^\s+state_content: \w+$")
                    for unit in units:
                        self.assertEqual(details.count(f"state_content: {unit}\n"), 2, unit)
                        self.assertRegex(details, re.escape(source) + rf"\s+attribute: {unit}\n\s+state: active\n")
                        self.assertRegex(details, re.escape(source) + rf"\s+attribute: {unit}\n\s+state_not: active\n")
                    # The tunnels and edges are told once, by the connectors table: each connector in each application.
                    for unit in repeated:
                        self.assertNotIn(f"state_content: {unit}\n", details, unit)
                    for field in evidence:
                        self.assertRegex(details, r"type: attribute\n\s+" + re.escape(source) + rf"\s+attribute: {field}\b")
                self.assertRegex(details, r"entity: sensor\.ai_connections_state\n\s+connectors: sensor\.ai_connections_connectors\n\s+view: connectors\n")
                self.assertNotIn("perform_action:", details)
                self.assertNotIn("button.raspberry_vault_", dashboard)

    def test_memory_pressure_and_swap_capacity_use_distinct_canonical_rows(self):
        pressure_fields = ("reason", "collected_at", "sample_count", "window_seconds")
        metrics = (
            ("psi_some", "%", "psi_some_percent"),
            ("psi_full", "%", "psi_full_percent"),
            ("swap_in_rate", "KiB/s", "swap_in_kib_s"),
            ("swap_out_rate", "KiB/s", "swap_out_kib_s"),
        )
        package = (ROOT / "homeassistant" / "packages" / "raspberry_pi_system_health.yaml").read_text(encoding="utf-8")
        for metric, unit, attribute in metrics:
            block = package.split(f"unique_id: raspberry_pi_{metric}\n", 1)[1].split("\n      - name:", 1)[0]
            self.assertIn(f'unit_of_measurement: "{unit}"', block)
            self.assertIn("state_class: measurement", block)
            self.assertIn(f"state_attr('sensor.raspberry_pi_memory_pressure', '{attribute}')", block)
        for filename, memory_title, pressure_title in (
            ("sistema.yaml", "Memória", "Pressão de memória"),
            ("en/sistema.yaml", "Memory", "Hourly memory pressure"),
        ):
            with self.subTest(filename=filename):
                dashboard = (DASHBOARDS / filename).read_text(encoding="utf-8")
                health, server = dashboard.split("    path: server\n", 1)
                server = server.split("    path: network-backups\n", 1)[0]
                memory = section_after_heading(server, memory_title)
                pressure_card = server.split("    path: readings\n", 1)[1].split(f"title: {pressure_title} ", 1)[1].split("\n          - type:", 1)[0]

                self.assertNotIn(f"title: {pressure_title}\n", health)
                self.assertNotIn("raspberry_pi_swap_", health)
                self.assertNotIn("sensor.raspberry_pi_memory_pressure", health)
                # Swap occupancy (zram) is capacity: informative, never coloured by an alert.
                swap = tile_variants(memory, "sensor.raspberry_pi_swap_usage")
                self.assertEqual(len(swap), 1)
                self.assertNotIn("visibility:", swap[0])
                self.assertEqual(len(tile_variants(memory, "sensor.raspberry_pi_swap_used")), 1)
                # Pressure is the alert, coloured by the producer's swap warning/critical sensors.
                pressure = [block for block in tile_variants(memory, "sensor.raspberry_pi_memory_pressure")
                            if "state_content:" not in block]
                self.assertEqual(len(pressure), 3)
                for block in pressure:
                    self.assertTrue(set(re.findall(r"- condition: state\n\s+entity: (\S+)", block))
                                    <= {"binary_sensor.raspberry_pi_swap_warning", "binary_sensor.raspberry_pi_swap_critical"})
                for suffix in ("warning", "critical"):
                    self.assertIn(f"entity: binary_sensor.raspberry_pi_swap_{suffix}", memory)
                self.assertEqual(sum("state_content: oom_kills_window\n" in block
                                     for block in tile_variants(memory, "sensor.raspberry_pi_memory_pressure")), 1)
                for field in pressure_fields:
                    self.assertIn(f"state_attr(id, '{field}')", DIAGNOSTICS.split("view == 'memory'", 1)[1].split("{% elif view ==", 1)[0])
                for metric, _, _ in metrics:
                    self.assertIn(f"entity: sensor.raspberry_pi_{metric}", memory)
                for disallowed in ("numeric_state", "state_attr(", "attribute: threshold"):
                    self.assertNotIn(disallowed, memory)
                    self.assertNotIn(disallowed, pressure_card)
                self.assertNotIn("raspberry_pi_swap_usage", pressure_card)

    def test_system_incident_opens_read_only_node_red_status(self):
        for name in ("sistema.yaml", "en/sistema.yaml"):
            dashboard = (DASHBOARDS / name).read_text(encoding="utf-8")
            self.assertNotIn("input_boolean.nodered_runtime_incident", dashboard)
            source = "entity: binary_sensor.nodered_runtime_incident\n"
            blocks = self.assert_partitioned_variants(dashboard, "binary_sensor.nodered_runtime_incident")
            # Green is the running runtime itself (an "on" running sensor is active, so the colour shows);
            # the incident tile only appears, red, while the watchdog keeps it open.
            runtime = tile_variants(dashboard, "binary_sensor.nodered_runtime")
            self.assertEqual(len(runtime), 1, name)
            self.assertIn("color: green", runtime[0])
            self.assertRegex(runtime[0], r"entity: binary_sensor\.nodered_runtime_incident\n\s+state: \"off\"")
            self.assertEqual(len(blocks), 1, name)
            self.assertIn("color: red", blocks[0])
            self.assertRegex(blocks[0], r"entity: binary_sensor\.nodered_runtime_incident\n\s+state_not: \"off\"")
            self.assertEqual(dashboard.count(source), sum(block.count(source) for block in (*blocks, *runtime)), name)
            for block in (*blocks, *runtime):
                self.assertRegex(block, r"grid_options:\n\s+columns: 6\n\s+tap_action:\n\s+action: more-info\n")
                self.assertNotIn("perform_action:", block)

    def test_repository_rules_make_number_formatting_permanent(self):
        # AGENTS.md is the index; the rule lives in the dashboards module it links to.
        index = AGENT_RULES.read_text(encoding="utf-8")
        module = AGENT_RULES.with_name(".codex") / "instructions" / "dashboards.md"
        rules = module.read_text(encoding="utf-8")

        self.assertIn("](.codex/instructions/dashboards.md): read", index)
        self.assertIn("## Number formatting in dashboards", rules)
        self.assertIn("## Formatação numérica dos dashboards", rules)
        self.assertIn("format_number_ptbr", rules)


if __name__ == "__main__":
    unittest.main()
