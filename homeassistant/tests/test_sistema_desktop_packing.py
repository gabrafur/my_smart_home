"""On a computer, short Sistema sections fill the space beside long ones instead of leaving holes."""

from __future__ import annotations

from pathlib import Path
import re
import unittest

# Source: homeassistant/dashboards/sistema.yaml (named by path so scripts/affected-tests.mjs runs this test).
DASHBOARD = (Path(__file__).parents[1] / "dashboards" / "sistema.yaml").read_text(encoding="utf-8")
# Measured in the browser on 11/12/2026 at 1366, 1440 and 1920 px: Server 4420 -> 3502 px,
# Codex 1045 -> 821 px, RTX 2433 -> 1825 px at 1920 px, with the phone layout unchanged.
# 12/12/2026, SSD SMART section: own section beside "Disco do sistema" (kept at 3) with row_span 4.
# Servidor gaps per column 186/157/242 px at 1920 (before: 435/99/120), 215/220/209 at 1366 and
# 186/191/208 at 1440; spans 2 and 3 left more holes, 5 is the same as 4.
EXPECTED = {
    "servidor": {"Processamento": 3, "Memória": 2, "Armazenamento": 4, "Energia e refrigeração": 2,
                 "Disco do sistema": 3, "Saúde do SSD (SMART)": 4, "Docker no disco": 2, "Host e Home Assistant": 2},
    "uso-codex": {"Limite oficial do plano": 2, "Tendência da janela semanal": 2, "Uso registrado neste computador": 3},
    "uso-rtx": {"Resultado de hoje · UTC": 3, "Total acumulado": 3},
}


def view(path: str) -> str:
    return DASHBOARD.split(f"    path: {path}\n", 1)[1].split("\n  - title: ", 1)[0]


class SistemaDesktopPackingTest(unittest.TestCase):
    def test_zigbee_has_one_column_and_keeps_mobile_reading_order(self) -> None:
        text = view("zigbee")
        self.assertIn("max_columns: 1", text)
        self.assertEqual(text.count("      - type: grid"), 1)
        self.assertNotIn("row_span:", text)
        self.assertLess(text.index("Cobertura Zigbee"), text.index("Sinal no mapa"))
        self.assertLess(text.index("Sinal no mapa"), text.index("Estado da rede"))

    def test_tall_sections_span_rows_so_short_ones_pack_beside_them(self) -> None:
        for path, expected in EXPECTED.items():
            with self.subTest(view=path):
                text = view(path)
                self.assertIn("    dense_section_placement: true\n", text)
                found = dict((heading, int(span)) for span, heading in re.findall(
                    r"\n      - type: grid\n        row_span: (\d)\n        cards:\n          - type: heading\n            heading: (.+)\n", text))
                self.assertEqual(found, expected)

    def test_row_span_never_sits_on_a_full_width_section(self) -> None:
        # A full-width section has nothing beside it; spanning rows would only add empty gaps.
        self.assertNotRegex(DASHBOARD, r"column_span: 3\n\s+row_span|row_span: \d\n\s+column_span: 3")

    def test_external_temporary_review_has_its_own_section_after_disk_backups(self) -> None:
        text = view("servidor")
        heading = "            heading: Temporários fora do repositório\n"
        self.assertIn("\n      - type: grid\n        cards:\n          - type: heading\n" + heading, text)
        self.assertLess(text.index("heading: Backups no disco"), text.index(heading))
        self.assertLess(text.index(heading), text.index("heading: Histórico"))
        block = text.split(heading, 1)[1].split("\n      - type: grid", 1)[0]
        self.assertIn("states('sensor.raspberry_pi_external_temporary_review')", block)
        self.assertIn("entity: sensor.raspberry_pi_external_temporary_allocated", block)
        self.assertIn("entity: sensor.raspberry_pi_external_temporary_observed_at", block)
        self.assertNotIn("allocated_bytes", block)
        self.assertNotIn("as_timestamp", block)


if __name__ == "__main__":
    unittest.main()
