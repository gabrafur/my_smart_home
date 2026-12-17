// Turn the recorder answer into rows, keep the hourly cache and the health of
// the statistics read. A failed read keeps a cache younger than 3 h.
const m = msg.mileage;
if (!m || m.test) return null;
const MAX_CACHE_AGE = 3 * 3_600_000;
const statistic = env.get("ODOMETER_STATISTIC") || "sensor.garagem_vehicle_primary_odometer";
const health = flow.get("vehicle_mileage_stats_health_v1", "persistent") ?? {};
const stamp = (value) => typeof value === "number" ? value : Date.parse(value);
const rows = (result) => {
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;
    const list = result[statistic] ?? [];
    if (!Array.isArray(list)) return null;
    return list.map((row) => ({ start: stamp(row?.start), end: stamp(row?.end), state: Number(row?.state) }))
        .filter((row) => Number.isFinite(row.start) && Number.isFinite(row.end) &&
            row.state !== null && Number.isFinite(row.state) && row.state > 0);
};
let cache = flow.get("vehicle_mileage_stats_cache_v1") ?? null;
const read = "mileage_daily_result" in msg || "mileage_hourly_result" in msg || msg.error;
let failure = msg.mileage_stats_error ?? (msg.error ? "statistics_read_failed" : null);
if (read) flow.set("vehicle_mileage_stats_pending_v1", null);
if (!failure && read) {
    const daily = rows(msg.mileage_daily_result);
    const hourly = rows(msg.mileage_hourly_result);
    if (daily && hourly) {
        cache = { month_key: m.periods.month_key, fetched_at: m.now, valid_until: msg.mileage_valid_until, daily, hourly };
        flow.set("vehicle_mileage_stats_cache_v1", cache);
        health.fail_since = null;
        health.last_error = null;
        health.last_success_at = m.now;
    } else {
        failure = "statistics_invalid_response";
    }
}
if (failure) {
    health.fail_since ??= m.now;
    health.last_error = failure;
    health.last_failure_at = m.now;
}
flow.set("vehicle_mileage_stats_health_v1", health, "persistent");
const usable = cache && cache.month_key === m.periods.month_key && m.now - cache.fetched_at <= MAX_CACHE_AGE;
m.stats = usable ? { daily: cache.daily, hourly: cache.hourly, fetched_at: cache.fetched_at } : null;
m.stats_health = { ...health };
delete msg.mileage_daily_result;
delete msg.mileage_hourly_result;
delete msg.mileage_daily_request;
delete msg.mileage_hourly_request;
delete msg.error;
node.status({ fill: failure ? "yellow" : "green", shape: "dot", text: failure ?? "estatísticas lidas" });
return msg;
