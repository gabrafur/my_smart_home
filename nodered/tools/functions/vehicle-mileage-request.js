// Decide whether the long-term statistics must be read again. They are
// compiled once per hour, so a cached read stays valid until the next compile.
// Outputs: 1 read statistics, 2 continue with the cache, 3 TESTE statistics.
const m = msg.mileage;
if (!m) return null;
if (m.test) return [null, null, msg];
const HOUR = 3_600_000;
const COMPILE_MARGIN = 12 * 60_000;
const PENDING_LIMIT = 5 * 60_000;
const cache = flow.get("vehicle_mileage_stats_cache_v1") ?? null;
const pending = flow.get("vehicle_mileage_stats_pending_v1") ?? null;
const fresh = cache && cache.month_key === m.periods.month_key && m.now < cache.valid_until;
if (fresh) return [null, msg, null];
if (pending && m.now - pending.at < PENDING_LIMIT) {
    // A read is in flight: answer from the cache without a second request.
    return [null, msg, null];
}
if (pending) {
    // The previous read never answered: record it as a failed read.
    flow.set("vehicle_mileage_stats_pending_v1", null);
    msg.mileage_stats_error = "statistics_no_response";
    return [null, msg, null];
}
const statistic = env.get("ODOMETER_STATISTIC") || "sensor.garagem_vehicle_primary_odometer";
const iso = (t) => new Date(t).toISOString();
const base = { type: "recorder/statistics_during_period", statistic_ids: [statistic],
    types: ["state"], units: { distance: "km" } };
const p = m.periods;
// Daily rows: the year start, the start of the data and the owner baseline.
msg.mileage_daily_request = { ...base, period: "day",
    start_time: iso(p.year_start - 2 * 24 * HOUR), end_time: iso(m.now) };
// Hourly rows: the previous month, its same-period point and the month start.
msg.mileage_hourly_request = { ...base, period: "hour",
    start_time: iso(p.previous_start - 26 * HOUR), end_time: iso(Math.min(m.now, p.month_start + HOUR)) };
msg._observer_owned = ["vehicle_mileage_stats_daily", "vehicle_mileage_stats_hourly"];
flow.set("vehicle_mileage_stats_pending_v1", { at: m.now });
const hour = Math.floor(m.now / HOUR) * HOUR;
msg.mileage_valid_until = m.now - hour < COMPILE_MARGIN ? hour + COMPILE_MARGIN : hour + HOUR + COMPILE_MARGIN;
return [msg, null, null];
