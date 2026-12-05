"""Regression contract for locale-safe numeric presentation in dashboards."""

from __future__ import annotations

import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
DASHBOARDS = ROOT / "homeassistant" / "dashboards"
CODEX_PACKAGE = ROOT / "homeassistant" / "packages" / "codex_usage.yaml"
FORMATTER = ROOT / "homeassistant" / "custom_templates" / "formatting.jinja"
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


class DashboardNumberFormattingTest(unittest.TestCase):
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
            ("sistema.yaml", ("name: Serviço Node-RED", "name: Resultado da última execução", "name: Última tentativa")),
            ("en/sistema.yaml", ("name: Node-RED service", "name: Latest run result", "name: Latest attempt")),
        ):
            dashboard = (DASHBOARDS / name).read_text(encoding="utf-8")
            self.assertNotIn("name: Status Node-RED", dashboard)
            for label in labels:
                self.assertIn(label, dashboard)
            self.assertIn("entity: binary_sensor.nodered_runtime", dashboard)
            self.assertIn("attribute: last_attempt_at", dashboard)
            # Staleness comes from HA expire_after on the canonical run entity,
            # never from a dashboard-side age threshold.
            self.assertNotIn("health_last_run') | as_datetime", dashboard)
            self.assertRegex(dashboard, r"entity: sensor\.raspberry_pi_storage_health_run\n\s+state:\n\s+- failed\n\s+- unavailable")

    def test_storage_health_last_run_is_visible_in_storage_section(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        heading = dashboard.index("heading: Armazenamento e infraestrutura")
        next_heading = dashboard.index("heading:", heading + 1)
        section = dashboard[heading:next_heading]
        self.assertIn("entity: sensor.raspberry_pi_storage_health_last_run", section)
        self.assertIn("name: Última verificação bem-sucedida", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_history_coverage", section)
        self.assertIn("name: Histórico disponível para tendências", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_backup_archives", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_manual_snapshots", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_recorder_reclaimable", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_docker_reclaimable_untagged", section)
        self.assertIn("entity: sensor.raspberry_pi_storage_maintenance_docker_protected_untagged", section)
        self.assertIn("label: Docker — total agregado, não somar com os subconjuntos", section)
        self.assertNotIn("entity: sensor.raspberry_pi_storage_maintenance_home_assistant_backups", section)
        self.assertNotIn("name: Imagens Docker descartáveis", section)

    def test_manual_action_buttons_expose_running_state(self):
        dashboard = (DASHBOARDS / "sistema.yaml").read_text(encoding="utf-8")

        self.assertIn("entity: binary_sensor.raspberry_pi_storage_manual_running", dashboard)
        self.assertIn("entity: binary_sensor.revisao_documental_em_execucao", dashboard)
        self.assertGreaterEqual(dashboard.count("show_state: true"), 2)
        self.assertGreaterEqual(dashboard.count("state_color: true"), 2)

    def test_repository_rules_make_number_formatting_permanent(self):
        # AGENTS.md is the index; the rule lives in the dashboards module it links to.
        index = AGENT_RULES.read_text(encoding="utf-8")
        module = AGENT_RULES.with_name(".codex") / "instructions" / "dashboards.md"
        rules = module.read_text(encoding="utf-8")

        self.assertIn("](.codex/instructions/dashboards.md): leia", index)
        self.assertIn("## Formatação numérica dos dashboards", rules)
        self.assertIn("format_number_ptbr", rules)


if __name__ == "__main__":
    unittest.main()
