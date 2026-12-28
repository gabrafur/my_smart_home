// Evaluate the meter from its only live fact, the accumulated energy.
// A repeated value after a restart is not a new report, so the age counts
// from the last change of the counter. Never turn a missing value into zero.
// The alert needs frozen_min of numeric readings seen by this process: a cached
// value, a restart or a lost Home Assistant connection starts that count again.
const test = msg.test_mode === true;
if (!test && msg.test_mode !== false) return null;
const store = test ? "memoryOnly" : "persistent";
const key = test ? "energy_meter_test_state_v1" : "energy_meter_state_v1";
const watchKey = test ? "energy_meter_test_watch_v1" : "energy_meter_watch_v1";
if (test && msg.meter_event === "reset") {
    for (const name of [key, watchKey, "energy_meter_test_last_dry_run"]) flow.set(name, null, "memoryOnly");
    node.status({ fill: "blue", shape: "ring", text: "TESTE: estado sintético limpo" });
    return null;
}
const now = test ? Number(msg.meter_now) : Date.now();
if (!Number.isFinite(now)) return null;
const p = { max_gap_min: 45, frozen_min: 180, window_min: 60, max_kw: 75,
    ...(flow.get("energy_meter_policy_v1", "persistent") ?? {}) };
const MIN = 60_000;
// Only a fresh HA response can validate the counter, even if it never changes.
// Reject requests started before a drop, late replies and cache-only messages.
const connected = test ? msg.meter_link === "up" :
    msg.meter_live?.entity_id === "sensor.kws_306wf_t1_energy" &&
    Number.isFinite(msg.meter_started) && msg.meter_started > (flow.get("energy_meter_lost_at", "memoryOnly") ?? -1) &&
    now >= msg.meter_started && now - msg.meter_started <= 30000;
const raw = connected ? msg.meter_raw ?? {} : {};
const num = (v) => (!["number", "string"].includes(typeof v) || String(v).trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const energy = num(raw.energy), power = num(raw.power), frequency = num(raw.frequency);
const parsed = Date.parse(raw.energy_changed_at);
const state = flow.get(key, store) ?? { samples: [], incident: null, discontinuity: null };
const last = state.samples[state.samples.length - 1];
const seen = flow.get(watchKey, "memoryOnly");
const lapse = !test && seen && now - seen.last > 7 * MIN;
const watch = { since: energy === null ? null : seen?.since && !lapse ? seen.since : now, last: now };
flow.set(watchKey, watch, "memoryOnly");
let advanced = false;

if (energy !== null && (!last || energy !== last.kwh)) {
    let at = Number.isFinite(parsed) && parsed <= now ? parsed : now;
    if (last && at <= last.at) at = now;
    if (last) {
        const minutes = (at - last.at) / MIN, delta = energy - last.kwh;
        let kind = null;
        advanced = delta > 0;
        if (delta < 0) kind = "counter_reset";
        else if (delta / (minutes / 60) > p.max_kw) kind = "jump";
        else if (minutes > p.max_gap_min) kind = "gap";
        if (kind === "jump") advanced = false;
        if (kind) {
            // The energy of a gap is real, but its time inside the gap is unknown.
            state.discontinuity = { kind, from: last.kwh, to: energy, since: last.at, at };
            state.samples = [];
        }
    }
    state.samples = [...state.samples, { at, kwh: energy }].slice(-60);
}
const newest = state.samples[state.samples.length - 1];
const age = newest ? (now - newest.at) / MIN : null;
let status = "ok";
if (energy === null) status = "offline";
else if (age > p.frozen_min && (state.incident || (watch.since !== null && (now - watch.since) / MIN > p.frozen_min))) status = "frozen";
else if (age > p.max_gap_min) status = "late";

// Average over the window, from counter differences only.
let average = null, span = null;
if (status === "ok") {
    const window = state.samples.filter((s) => newest.at - s.at <= p.window_min * MIN);
    const exact = (newest.at - window[0].at) / MIN;
    span = Math.round(exact);
    if (exact >= 10) average = Math.round((newest.kwh - window[0].kwh) / (exact / 60) * 100) / 100;
}
// Zero power while the counter advances is an unfilled channel, not a reading.
let channel = "unknown";
if (power !== null && power !== 0) channel = "ok";
else if (power === 0 && average !== null && average >= 0.1) channel = "no_data";

// monitoramento_tuya already announces "offline"; here only a frozen counter opens.
// Only a real advance closes: a reset or a jump is a new reference, not an advance.
let transition = null;
if (status === "frozen" && !state.incident) { state.incident = { since: newest.at }; transition = "open"; }
else if (state.incident && advanced) { state.incident = null; transition = "close"; }
flow.set(key, state, store);

const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());
const d = state.discontinuity;
msg.payload = {
    test_mode: test, status, average_power_kw: average, average_span_min: average === null ? null : span,
    energy_kwh: energy, last_report_at: iso(newest?.at), power_channel: channel,
    raw_power_kw: power, frequency_hz: frequency,
    discontinuity: d ? { ...d, since: iso(d.since), at: iso(d.at) } : null,
    transition, evaluated_at: iso(now),
};
node.status({ fill: status === "ok" ? "green" : "yellow", shape: "dot",
    text: `${status} · ${average === null ? "sem média" : average + " kW"} · potência ${channel}` });
return msg;
