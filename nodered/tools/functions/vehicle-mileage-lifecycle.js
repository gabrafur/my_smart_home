// Classify the result and keep one incident. Only a confirmed error alerts;
// a parked car, zero km or partial history never do. Recovery dismisses the
// Home Assistant notice without a push. Outputs: 1 publish, 2 observer.
const m = msg.mileage;
if (!m?.result) return null;
const test = m.test === true;
const store = test ? "memoryOnly" : "persistent";
const key = test ? "vehicle_mileage_test_incident_v1" : "vehicle_mileage_incident_v1";
const MIN = 60_000;
const policy = m.policy;
const state = m.state ?? {};
const health = m.stats_health ?? {};
const result = m.result;
const memory = flow.get(key, store) ?? {};
memory.inconsistent_since = result.inconsistent ? (memory.inconsistent_since ?? m.now) : null;
const staleMs = policy.stale_hours * 60 * MIN;
const lastReport = Number.isFinite(state.latest_report_at) ? state.latest_report_at : null;
const silentSince = lastReport ?? state.first_seen_at ?? m.now;
const checks = [
    ["odometer_decreased", state.decrease && m.now - state.decrease.since >= policy.decrease_confirm_minutes * MIN],
    ["odometer_stale", m.now - silentSince >= staleMs],
    ["statistics_unavailable", health.fail_since && m.now - health.fail_since >= policy.statistics_confirm_minutes * MIN],
    ["calculation_inconsistent", memory.inconsistent_since !== null &&
        m.now - memory.inconsistent_since >= policy.inconsistent_confirm_minutes * MIN],
];
const error = checks.find(([, active]) => active)?.[0] ?? null;
const detectedAt = {
    odometer_decreased: state.decrease?.since, odometer_stale: silentSince + staleMs,
    statistics_unavailable: health.fail_since, calculation_inconsistent: memory.inconsistent_since,
}[error] ?? m.now;
const partial = ["month_coverage", "previous_month_coverage", "year_coverage"]
    .some((name) => result[name] !== "complete");
const status = error ? "error" : !result.statistics_available && lastReport === null ? "waiting"
    : partial ? "partial" : "ok";
const reason = error ?? (status === "waiting" ? "waiting_first_reading" : partial ? "history_partial" : "ok");
const iso = (t) => Number.isFinite(t) ? new Date(t).toISOString() : null;
const published = {
    ...result, status, reason, error: Boolean(error),
    month_start: iso(m.periods.month_start), previous_month_start: iso(m.periods.previous_start),
    year_start: iso(m.periods.year_start), month_since: iso(result.month_since),
    previous_month_since: iso(result.previous_month_since), year_since: iso(result.year_since),
    same_period_until: iso(result.same_period_until), data_start: iso(result.data_start),
    odometer_reported_at: iso(lastReport), statistics_read_at: iso(m.stats?.fetched_at),
    calculated_at: iso(m.now), test_mode: test,
};
delete published.inconsistent;
delete published.statistics_available;

const fmt = (value, en) => Number(value).toLocaleString(en ? "en-US" : "pt-BR", { maximumFractionDigits: 1 });
const when = (t, en) => Number.isFinite(t) ? new Intl.DateTimeFormat(en ? "en-GB" : "pt-BR", {
    timeZone: m.periods.tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(t) : "—";
const copy = (en) => {
    const tab = "quilometragem_carro";
    const t = (pt, english) => (en ? english : pt);
    if (error === "odometer_decreased") return [t("Carro: hodômetro diminuiu", "Car: odometer went down"), t(
        `O carro informa ${fmt(state.decrease.value)} km, abaixo da maior leitura (${fmt(state.decrease.highest)} km). A quilometragem segue pela maior leitura. O que fazer: confira o hodômetro no painel do carro. Se ele foi trocado, use "Aceitar hodômetro atual" na aba ${tab} do Node-RED.`,
        `The car reports ${fmt(state.decrease.value, true)} km, below the highest reading (${fmt(state.decrease.highest, true)} km). Mileage keeps using the highest reading. What to do: check the odometer on the car's dashboard. If it was replaced, use "Aceitar hodômetro atual" in the ${tab} Node-RED tab.`)];
    if (error === "odometer_stale") return [t("Carro: hodômetro sem leitura", "Car: no odometer reading"), t(
        `O carro não envia uma leitura válida do hodômetro desde ${when(silentSince)}. Os quilômetros do mês e do ano podem estar desatualizados. O que fazer: confira a integração Bluelink e o estado no painel do carro.`,
        `The car has not sent a valid odometer reading since ${when(silentSince, true)}. Month and year mileage may be out of date. What to do: check the Bluelink integration and the status on the car dashboard.`)];
    if (error === "statistics_unavailable") return [t("Carro: cálculo da quilometragem falhou", "Car: mileage calculation failed"), t(
        `O Node-RED não consegue ler o histórico do hodômetro no Home Assistant desde ${when(health.fail_since)}. A quilometragem do mês e do ano pode ficar indisponível. O que fazer: confira o Recorder do Home Assistant e a aba ${tab} do Node-RED.`,
        `Node-RED cannot read the odometer history from Home Assistant since ${when(health.fail_since, true)}. Month and year mileage may be unavailable. What to do: check the Home Assistant Recorder and the ${tab} Node-RED tab.`)];
    return [t("Carro: quilometragem inconsistente", "Car: inconsistent mileage"), t(
        `Uma leitura de início de período ficou acima do hodômetro atual (${fmt(result.odometer_km)} km). Os quilômetros desse período aparecem como zero. O que fazer: confira o histórico do hodômetro e a aba ${tab} do Node-RED.`,
        `A period's start reading is above the current odometer (${fmt(result.odometer_km, true)} km). That period shows zero km. What to do: check the odometer history and the ${tab} Node-RED tab.`)];
};
const alert = (incident, open) => {
    const [title, message] = open ? copy(false) : ["Carro: alerta da quilometragem encerrado", "A condição foi resolvida."];
    const [titleEn, messageEn] = open ? copy(true) : ["Car: mileage alert closed", "The condition was resolved."];
    const body = { audience: "owner", severity: open ? "warning" : "resolved", title, message,
        translations: { en: { title: titleEn, message: messageEn } } };
    return { _global_observer_test: test, observer_alert: body, alert: body, payload: {
        test_mode: test, observer_kind: "domain_alert", incident_key: "vehicle_mileage_" + incident,
        flow_id: "vehicle_mileage_tab", source_id: "vehicle_mileage_lifecycle", reason: open ? incident : "closed",
        severity: body.severity, mobile_notification: open, persistent_notification_operation: open ? "create" : "dismiss",
        source_observed_at: iso(open ? detectedAt : m.now), source_time_kind: "producer_observation",
        first_detected_at: iso(open ? detectedAt : m.now), policy_decided_at: iso(m.now),
    } };
};
const alerts = [];
if (memory.open && memory.open.reason !== error) {
    alerts.push(alert(memory.open.reason, false));
    memory.open = null;
}
if (error && !memory.open) {
    memory.open = { reason: error, since: m.now };
    alerts.push(alert(error, true));
}
flow.set(key, memory, store);
msg.payload = published;
node.status({ fill: status === "ok" ? "green" : "yellow", shape: error ? "ring" : "dot",
    text: `${test ? "TESTE " : ""}${status} · ${reason}` });
return [msg, alerts.length ? alerts : null];
