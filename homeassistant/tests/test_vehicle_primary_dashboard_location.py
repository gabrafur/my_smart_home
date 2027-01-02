#!/usr/bin/env python3
"""Regression checks for the parked-location wording in the vehicle dashboard."""

from pathlib import Path
import unittest


DASHBOARD = (
    Path(__file__).resolve().parents[1] / "dashboards" / "vehicle_primary.yaml"
)
CONTROLS = (
    Path(__file__).resolve().parents[1] / "packages" / "vehicle_primary_controls.yaml"
)


def main() -> None:
    dashboard = DASHBOARD.read_text(encoding="utf-8")
    controls = CONTROLS.read_text(encoding="utf-8")

    assert dashboard.startswith("title: Carro\n")
    assert "heading: Último estacionamento e viagens" in dashboard
    assert "o mapa mostra o último estacionamento confirmado" in dashboard
    assert "não fornece a posição enquanto o veículo está em movimento" in dashboard
    assert "entity: device_tracker.vehicle_primary_location_nodered" in dashboard
    assert "entity: device_tracker.vehicle_primary_location_nodered\n                name: Carro" in dashboard
    assert "states.device_tracker.vehicle_primary_location_nodered" in dashboard
    assert "states.device_tracker.vehicle_primary %}" not in dashboard
    assert "name: Posição confirmada em" not in dashboard
    assert "sensor.vehicle_primary_location_since_nodered" in dashboard
    assert "sensor.vehicle_primary_location_last_updated" not in dashboard
    assert "tracker.last_changed" not in dashboard
    assert "tracker_since_ts" not in dashboard
    assert "as_timestamp(persistent_since, none)" in dashboard
    assert "nesta localização desde" in dashboard
    assert "O horário permanece fixo enquanto a localização não mudar" not in dashboard
    assert "última posição estacionada recebida há" not in dashboard
    assert "binary_sensor.vehicle_primary_engine" in dashboard
    assert "**Atualização dos dados**" in dashboard
    card = (DASHBOARD.parents[1] / "www/vehicle-range-card.js").read_text()
    status = card.split("class VehicleStatusCard", 1)[1]
    for field in ("data_freshness", "data_freshness_reason", "data_age_seconds"):
        assert field in status and field not in dashboard
    assert 'motor === "off"' in status and "Engine unknown" in status
    assert "hass-more-info" in status
    for source in (dashboard, (DASHBOARD.parent / "en/vehicle_primary.yaml").read_text()):
        main_view = source.split("    path: fuel")[0].rsplit("  - title:", 1)[0]
        assert main_view.count("custom:vehicle-status-card") == 1
        assert "engine: binary_sensor.vehicle_primary_engine" in main_view
        assert "entity: binary_sensor.vehicle_primary_engine" not in main_view
        assert "coordinator: sensor.vehicle_primary_refresh_coordinator" in main_view
        assert "data_age_min" not in main_view
        assert main_view.count("\n      - type: grid\n") == 4
        assert main_view.index("vehicle-status-card") < main_view.index("vehicle-range-card")
        # The analyses have their own page, drawn like Energy (owner, 30/12/2026).
        fuel_view = source.split("    path: fuel\n", 1)[1].split("\n  - title: ", 1)[0]
        assert "month-comparison-card" not in main_view and fuel_view.count("custom:month-comparison-card") == 4
        assert fuel_view.index("fuel-overview-card") < fuel_view.index("month-comparison-card")
        grid = main_view.split("vehicle-range-card")[1].split("square: false")[0]
        assert "columns: 2" in grid
        bypass = main_view.split("visibility:")[1].split("content:")[0]
        assert "bypass_do_motor_para_iluminacao_de_chegada" in bypass
        assert 'state_not: "off"' in bypass or "state_not: off" in bypass
    assert "cache_freshness" in dashboard
    assert "cache_freshness_reason" in dashboard
    assert "cache_age_seconds" in dashboard
    assert "refresh_health" in dashboard
    assert "refresh_health_reason" in dashboard
    assert "data_age_min <=" not in dashboard
    assert "{% set cache_age_s =" not in dashboard
    assert "updated_future" not in dashboard
    assert "data_timestamp_future" not in dashboard
    assert "Horário inválido recebido do carro" in status
    assert '["future_timestamp","missing"].includes(reason)' in status
    assert "nova verificação em cerca de" in dashboard
    assert "o atraso excedeu duas janelas de consulta" in dashboard
    assert "Atualização do veículo ainda não concluída" in dashboard
    assert "Integração Bluelink ainda indisponível" in dashboard
    assert "A última atualização do veículo falhou" in dashboard
    assert "refresh_failure_endpoint" in dashboard
    assert "failure_labels" in dashboard
    assert "entity: switch.garagem_vehicle_primary_bypass_do_motor_para_iluminacao_de_chegada" in dashboard
    assert "estado conhecido e confiável de `motor = OFF` continua bloqueando" in dashboard
    assert "durante uma falha real de comunicação ou revalidação do Bluelink" in dashboard
    assert "motor OFF recente e confiável" not in dashboard
    assert "leitura recente e válida de `motor = ON`" not in dashboard
    assert "refresh_awaiting" not in dashboard
    assert "engine_communication_failed" in dashboard
    assert "engine_revalidation_failed" in dashboard
    assert "fresh_telemetry_engine_unreliable" not in dashboard
    assert "no_fresh_data='o wake não produziu dados novos'" not in dashboard
    assert dashboard.count(
        "a leitura específica do motor continua não confiável para a iluminação"
    ) == 2
    assert dashboard.count("{% if engine_revalidation_failed %}") == 2
    assert "nova tentativa automática em cerca de" in dashboard
    assert "nova tentativa automática agora" not in dashboard
    assert "sensor.vehicle_primary_api_retry_at" not in dashboard
    assert "api_status == 'rate_limited'" not in dashboard
    assert "nenhuma consulta ao servidor está em andamento" not in dashboard
    refresh_failure_definition = (
        "{% set refresh_failure = state_attr("
        "'sensor.vehicle_primary_refresh_coordinator', 'last_failure_class') %}"
    )
    assert dashboard.count(refresh_failure_definition) == 1
    assert dashboard.index(refresh_failure_definition) < dashboard.index(
        "refresh_health == 'attention' and refresh_failure_label is not none"
    )
    assert "<ha-alert" not in dashboard
    assert "🟢" in dashboard
    assert "🔵" in dashboard
    assert "🟡" in dashboard
    assert "🔴" in dashboard
    assert "Pausa noturna programada" in status
    assert "command == 'cooldown'" in dashboard
    assert "command in ['failed', 'cooldown']" not in dashboard
    assert "O último comando falhou ou ainda está em cooldown" not in dashboard
    assert "Servidor consultado há" in dashboard
    assert "esta consulta não acorda o carro" in dashboard
    assert "o ciclo esperado de 15 min está atrasado" in dashboard
    assert "request_age_s = ([0, as_timestamp(now()) - request_ts] | max)" in dashboard
    assert "request_age_min = (request_age_s / 60) | round(0)" in dashboard
    assert "Último wake aceito pelo Bluelink" in dashboard
    assert "🟢 **Wake pronto**" in dashboard
    assert "🔵 **Wake pronto**" not in dashboard
    assert "success_ts - request_ts <= 1260" not in dashboard
    assert "Ainda sem confirmação causal do último wake" not in dashboard
    assert "aguardando a conclusão da chamada ao Bluelink" in dashboard
    assert "O último wake ainda não produziu dados novos" not in dashboard
    assert "refresh_health == 'active'" in dashboard
    assert "refresh_health == 'critical'" in dashboard
    assert "refresh_health == 'attention'" in dashboard
    assert "refresh_health == 'healthy'" in dashboard
    assert "'interval_minutes') | int(0)" in dashboard
    assert "coordinator_interval_min in [15, 30]" not in dashboard
    assert "30 if both_home else 15" not in dashboard
    for attr in ("approaching_interval_minutes", "away_interval_minutes", "home_interval_minutes",
                 "quiet_start_hour", "quiet_end_hour"):
        assert f"a.{attr}" in card
    details = dashboard.split("    path: details", 1)[1]
    assert "max_columns: 3" in details
    # Owner, 27/12/2026: charts that say something. Kilometres come from the odometer and the
    # percentages keep a fixed 0-100 scale, so a one-point change never looks like a drop.
    history = details.split("heading: Histórico\n", 1)[1].split("\n      - type: grid", 1)[0]
    assert history.count("type: statistics-graph") == 2
    assert history.count("max_y_axis: 100") == 2 and "custom:daily-distance-card" in history
    assert "estimated_fuel_efficiency" not in history
    assert details.count("\n      - type: grid") == 3
    # Owner, 31/12/2026: every trip, by day, with where it began and ended on the map.
    assert "type: custom:vehicle-trips-card" in details and "entity: sensor.vehicle_primary_trips_m\n" in details
    assert details.index("vehicle-trips-card") < details.index("type: custom:day-times-card") < details.index("view: diagnostics") < details.index("view: model")
    trips = (DASHBOARD.parents[1] / "www/house-usage-cards.js").read_text().split("class VehicleTripsCard", 1)[1].split("customElements.define", 1)[0]
    for text in ('type="date"', "Linha reta entre os estacionamentos", "Parado no trânsito", "Velocidade média", "estimado", "Position not confirmed"):
        assert text in trips, text
    assert "callService" not in trips and "http" not in trips
    assert "sensor.vehicle_primary_trips_m*" in controls
    assert details.count("type: custom:vehicle-details-card") == 2
    assert 'toLocaleString("pt-BR"' in card
    assert "ignora o prazo periódico e a pausa noturna" not in dashboard
    assert "Cache consultado em" in dashboard
    assert "Consulta executada em" not in dashboard
    assert "A consulta ao cache não acorda o carro" in card and "15 min" in card
    assert "intervalo pode chegar a 6 horas" in card
    assert "Atualizar agora força o despertar" in card
    assert "**Último comando remoto**" in dashboard
    assert "name: Localizar (segure)" in dashboard
    assert "name: Travar portas" in dashboard
    assert dashboard.count("entity_id: input_button.vehicle_primary_lock_now") == 2
    assert "name: Destravar portas" in dashboard
    assert dashboard.count("entity_id: input_button.vehicle_primary_unlock_now") == 2
    assert dashboard.count("entity: sensor.vehicle_primary_car_battery_level") == 2  # now and by day
    assert "name: Bateria 12 V" in dashboard
    assert "perform_action: lock.lock" not in dashboard
    assert "perform_action: lock.unlock" not in dashboard
    assert "entity: lock.vehicle_primary_door_lock" not in dashboard
    assert "vehicle_primary_lock_now:" in controls
    assert "vehicle_primary_unlock_now:" in controls
    assert "text: Travar as portas do carro remotamente?" in dashboard
    overview = dashboard.split("  - title: Detalhes", 1)[0]
    assert "type: custom:vehicle-range-card" in overview
    # Indicators read the checked readings from the coherence gate, never raw reports.
    assert "native: sensor.vehicle_primary_driving_range_checked" in overview
    assert "fuel: sensor.vehicle_primary_fuel_level_checked" in overview
    assert "odometer: sensor.vehicle_primary_odometer_checked" in overview
    for raw in ("sensor.vehicle_primary_fuel_level\n", "total_driving_range", "garagem_vehicle_primary_odometer"):
        assert raw not in dashboard, raw
    assert "reference: sensor.vehicle_primary_pbev_range" in overview
    assert "snapshot: sensor.vehicle_primary_range_snapshot" in overview
    assert "getCardSize() { return 8; }" in card
    assert "sensor.vehicle_primary_bluelink_window" not in overview
    assert "data_fresh_within_seconds" not in card
    assert "trip_average" not in overview
    assert "estimated_fuel_efficiency" not in overview
    assert "fuel_efficiency" not in overview
    assert "heading: Viagens\n" in dashboard
    assert "O Bluelink não fornece litros consumidos por viagem" in card
    assert "referência da janela" not in dashboard
    assert "Consumo sem amostras suficientes" not in dashboard
    assert dashboard.index("**Último comando remoto**") < dashboard.index(
        "**Atualização dos dados**"
    )
    assert "unique_id: vehicle_primary_current_location_since" not in controls
    assert "moved_outside_zone" not in controls
    assert "0.0023" not in controls
    assert "event_type: kia_uvo_api_retry" in controls
    assert "unique_id: vehicle_primary_api_retry_at" in controls

    print("vehicle_primary dashboard: wake e bypass seguros aprovados.")


class VehiclePrimaryDashboardLocationTest(unittest.TestCase):
    def test_location_wording_and_controls(self):
        main()


if __name__ == "__main__":
    unittest.main()
