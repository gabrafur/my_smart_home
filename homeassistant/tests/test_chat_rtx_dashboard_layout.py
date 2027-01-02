"""Regression contract for the RTX dashboard's compact priority layout."""

from __future__ import annotations

import re
import unittest
from pathlib import Path


DASHBOARD = Path(__file__).resolve().parents[1] / "dashboards" / "sistema.yaml"
CODEX_PACKAGE = Path(__file__).resolve().parents[1] / "packages" / "codex_usage.yaml"


def rtx_view() -> str:
    """Return only the RTX view so other dashboard layouts do not affect the test."""
    content = DASHBOARD.read_text(encoding="utf-8")
    start = content.index("  - title: RTX 4070\n")
    match = re.compile(r"^  - title: ", re.M).search(content, start + 1)
    return content[start : match.start() if match else len(content)]


class RtxDashboardLayoutTest(unittest.TestCase):
    def test_restricted_pivot_sensor_exposes_only_bounded_sections(self):
        package = CODEX_PACKAGE.read_text(encoding="utf-8")
        start = package.index("      - name: Codex Pivot RTX Restrito\n")
        end = package.index("      - name: Codex Canario Extracao Estruturada\n", start)
        sensor = package[start:end]
        for attribute in (
            "schema_version", "benchmark_run_id", "ultima_execucao", "idade_benchmark_s",
            "base_de_medicao", "decisoes", "feature_flags", "extracao_estruturada",
            "resumo_de_logs", "retrieval_reranking", "similaridade_de_erros",
        ):
            self.assertIn(f"          {attribute}:", sensor)
        self.assertNotIn("artifact_hashes", sensor)
        self.assertNotIn("results", sensor)
        self.assertNotIn("operational_calls", sensor)

    def test_structured_canary_sensor_and_card_keep_operational_data_separate(self):
        package = CODEX_PACKAGE.read_text(encoding="utf-8")
        start = package.index("      - name: Codex Canario Extracao Estruturada\n")
        end = package.index("      - name: Codex Chamadas Local AI\n", start)
        sensor = package[start:end]
        for attribute in (
            "schema_version", "decisao", "configuracao", "circuit_breaker", "metricas",
            "ultima_execucao", "idade_ultima_execucao_s", "idade_telemetria_s",
            "amostra_minima", "amostra_atual",
        ):
            self.assertIn(f"          {attribute}:", sensor)
        self.assertNotIn("raw_events", sensor)
        self.assertNotIn("validation_trace", sensor)

        view = rtx_view()
        self.assertIn("title: Fora da contagem operacional", view)
        self.assertIn("Diagnósticos e benchmarks", view)
        self.assertIn("format_number_ptbr", view)

    def test_quality_bakeoff_sensor_exposes_v3_evidence_without_operational_mix(self):
        package = CODEX_PACKAGE.read_text(encoding="utf-8")
        start = package.index("      - name: Codex Benchmark RTX Alto Potencial\n")
        end = package.index("      - name: Codex Chamadas Local AI\n", start)
        sensor = package[start:end]
        for attribute in (
            "schema_version", "compatibility_status", "benchmark_run_id",
            "ultima_execucao", "artefato_recalculado_em", "idade_benchmark_s",
            "total_eventos_benchmark",
            "independencia_ground_truth", "decisao_operacional", "resultados_recalculados",
            "base_de_medicao", "cenarios_adversariais", "totais", "atividades", "modelos",
            "resultados_primary", "resultados_verifier", "decisoes_promocao", "dataset",
            "hashes_artefatos", "hash_configuracao", "feature_flag_pipeline",
            "politica_summarize_log",
        ):
            self.assertIn(f"          {attribute}:", sensor)
        self.assertNotIn("operational_calls", sensor)
        self.assertNotIn("useful_context_tokens_avoided", sensor)

    def test_sections_prioritize_current_results_quality_and_history(self):
        view = rtx_view()
        self.assertIn("    max_columns: 3", view)
        headings = re.findall(r"^            heading: (.+)$", view, re.MULTILINE)
        self.assertEqual(headings, ["Agora", "Evolução do contexto", "Resultado de hoje · UTC", "Execuções recentes", "Total acumulado", "Amostras da GPU"])
        # 11/12/2026: the running total, GPU samples and the explanations are separate sections so the
        # desktop packs them under "Agora"; the order (and so the phone layout) is unchanged.
        # 27/12/2026: the explanations moved to the "Como ler estes números" page to cut text here.
        self.assertEqual(len(re.findall(r"^      - type: grid$", view, re.MULTILINE)), 4)
        self.assertIn("      - type: grid\n        row_span: 3\n        cards:\n          - type: heading\n            heading: Resultado de hoje · UTC\n", view)
        self.assertIn("      - type: grid\n        row_span: 3\n        cards:\n          - type: heading\n            heading: Total acumulado\n", view)
        self.assertIn("title: Waterfall — hoje · UTC", view)
        self.assertIn("title: Waterfall — total preservado", view)
        expected = ["calls", "completed", "failed", "without_gate", "gated", "rejected", "accepted", "no_gain", "without_cost", "measured", "unconfirmed", "used", "codex_tokens", "attempted", "gross", "gate", "net", "overall_reduction"]
        for period in ["today", "total"]:
            fields = re.findall(rf"entity: sensor\.rtx_waterfall_{period}_(\w+)", view)
            self.assertEqual(fields, expected)
        self.assertNotIn("title: Caminho dos resultados", view)
        help_page = DASHBOARD.read_text(encoding="utf-8").split("    path: help\n", 1)[1].split("\n  - title: ", 1)[0]
        self.assertIn("não uma medição da cobrança OpenAI", help_page)
        self.assertIn("CPU", help_page)
        self.assertIn("navigation_path: /house-system/help", view)

    def test_dashboard_only_consumes_canonical_metrics(self):
        view = rtx_view()
        self.assertNotIn("sensor.codex_usage_raw", view)
        self.assertNotIn("sensor.codex_rtx_live_raw", view)
        self.assertNotIn("sensor.codex_rtx_historico_48h_raw", view)
        self.assertNotRegex(view, r"\|\s*(?:float|int)\(0\)|now\(\)|timedelta|namespace\(|\|\s*sum")
        self.assertNotRegex(view, r"\{%[^%]*(?:\s[+*/<>]\s|\s-\s)[^%]*%\}")
        self.assertIn("state_attr('sensor.rtx_painel', 'periods')", view)
        self.assertIn("state_attr('sensor.rtx_painel', 'routing')", view)
        self.assertIn("job.get('result')", view)
        self.assertNotIn("job.get('status')", view)

    def test_numbers_keep_pt_br_and_unknown_is_not_zero(self):
        view = rtx_view()
        self.assertIn("from 'formatting.jinja' import format_number_ptbr", view)
        self.assertIn("else '—'", view)
        self.assertIn("ausência de dados ou de base para a taxa", DASHBOARD.read_text(encoding="utf-8"))
        package = CODEX_PACKAGE.read_text()
        self.assertIn("      - sensor.rtx_painel\n", package)
        publisher = (CODEX_PACKAGE.parents[2] / "nodered/tools/functions/rtx-metrics-publish.js").read_text()
        self.assertIn('state_class: "measurement"', publisher)
        self.assertIn("unit_of_measurement: unit", publisher)
        self.assertNotIn("toLocaleString", publisher)

    def test_live_graphs_use_numeric_canonical_sensors(self):
        view = rtx_view()
        for sensor in ["gpu", "vram", "potencia"]:
            self.assertIn(f"entity: sensor.rtx_metricas_{sensor}", view)
        self.assertEqual(view.count("stat_types: [max]"), 3)
        self.assertIn("period: 5minute", view)
        self.assertIn("title: Últimas 48 horas", view)


if __name__ == "__main__":
    unittest.main()
