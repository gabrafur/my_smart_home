// TESTE: synthetic recorder rows. History starts on 10/06/2026 00:00
// (Brasília) at 40.000 km and grows 40 km per day; nothing reads the recorder.
const m = msg.mileage;
if (!m?.test) return null;
const HOUR = 3_600_000;
const START = Date.parse("2026-06-10T03:00:00Z");
const reading = (t) => Math.round((40000 + 40 * (t - START) / (24 * HOUR)) * 10) / 10;
const health = flow.get("vehicle_mileage_test_stats_v1", "memoryOnly") ?? {};
if (msg.test_stats_fail === true) {
    health.fail_since ??= m.now;
    health.last_error = "statistics_read_failed";
    flow.set("vehicle_mileage_test_stats_v1", health, "memoryOnly");
    m.stats = null;
    m.stats_health = { ...health };
    return msg;
}
const build = (from, to, step) => {
    const rows = [];
    for (let start = Math.max(from, START); start + step <= to + step && start < to; start += step) {
        rows.push({ start, end: start + step, state: reading(Math.min(start + step, to)) });
    }
    return rows;
};
const p = m.periods;
m.stats = {
    daily: build(p.year_start - 2 * 24 * HOUR, m.now, 24 * HOUR).filter((row) => row.end <= m.now + 24 * HOUR),
    hourly: build(p.previous_start - 26 * HOUR, Math.min(m.now, p.month_start + HOUR), HOUR)
        .filter((row) => row.end <= m.now),
    fetched_at: m.now,
};
health.fail_since = null;
health.last_error = null;
health.last_success_at = m.now;
flow.set("vehicle_mileage_test_stats_v1", health, "memoryOnly");
m.stats_health = { ...health };
return msg;
