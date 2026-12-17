// Distance per period = odometer at the end - odometer at the start. A start
// reading is the highest reading reported up to that instant, from the recorder
// rows or the flow's own month-boundary record, if it is at most 26 h older.
// Without it the period starts at the first recorded reading (partial) or is
// unavailable. Nothing is estimated.
const m = msg.mileage;
if (!m) return null;
const GAP = 26 * 3_600_000;
const p = m.periods;
const state = m.state ?? {};
const tolerance = Number(m.policy?.decrease_tolerance_km ?? 5);
const rows = [...(m.stats?.daily ?? []), ...(m.stats?.hourly ?? [])].sort((a, b) => a.end - b.end);
const round = (value) => value === null ? null : Math.round(value * 10) / 10;
const fromRows = (t) => {
    const before = rows.filter((row) => row.end <= t);
    if (!before.length || t - before[before.length - 1].end > GAP) return null;
    return Math.max(...before.map((row) => row.state));
};
const fromBoundary = (t, key) => {
    const entry = state.before?.[key];
    return entry && entry.at < t && t - entry.at <= GAP ? entry.value : null;
};
const readingAt = (t, key) => {
    const values = [fromRows(t), key ? fromBoundary(t, key) : null].filter((value) => value !== null);
    return values.length ? Math.max(...values) : null;
};
const first = rows.length ? rows.reduce((a, b) => (b.end < a.end ? b : a)) : null;
const coverage = first ? { at: first.end, value: first.state } : null;
const latestRow = rows.length ? Math.max(...rows.map((row) => row.state)) : null;
const current = Number.isFinite(state.highest?.value) ? Math.max(state.highest.value, latestRow ?? 0) : latestRow;
let inconsistent = false;
const period = (start, end, endValue, startValue, extra = null) => {
    let base = startValue;
    let kind = "complete";
    let since = start;
    if (base === null) {
        // The earliest real reading inside the period: owner baseline or first recorded row.
        const inside = [extra, coverage].filter((entry) => entry && entry.at >= start && entry.at < end)
            .sort((a, b) => a.at - b.at)[0];
        if (inside) {
            base = inside.value;
            since = inside.at;
            kind = inside.at === start ? "complete" : "partial";
        }
    }
    if (base === null || endValue === null || endValue === undefined) return { km: null, coverage: "unavailable", since: null };
    const km = endValue - base;
    if (km < -tolerance) inconsistent = true;
    return { km: round(Math.max(0, km)), coverage: kind, since };
};
const monthStart = readingAt(p.month_start, p.month_key);
const month = period(p.month_start, m.now, current, monthStart);
const previousStart = readingAt(p.previous_start, p.previous_key);
const previous = period(p.previous_start, p.month_start, monthStart, previousStart);
// Same point in the previous month: as much time since its start as now.
const point = Math.min(p.month_start, p.previous_start + (m.now - p.month_start));
const samePoint = previous.coverage === "complete" ? readingAt(point, null) : null;
const same = samePoint === null ? { km: null, coverage: "unavailable", since: null }
    : period(p.previous_start, point, samePoint, previousStart);
let baseline = null;
const owner = m.policy ?? {};
if (owner.year_baseline_date && String(owner.year_baseline_date).startsWith(String(p.year))) {
    const [y, mo, d] = owner.year_baseline_date.split("-").map(Number);
    // Local midnight of that day; Brasília has no daylight saving time.
    const at = Date.UTC(y, mo - 1, d) - (Date.UTC(y, 0, 1) - p.year_start);
    if (at >= p.year_start && at < m.now) baseline = { value: Number(owner.year_baseline_km), at };
}
const yearStart = readingAt(p.year_start, p.year_key);
const year = period(p.year_start, m.now, current, yearStart, baseline);
const comparable = month.coverage === "complete" && same.coverage === "complete" && same.km !== null;
const comparison = {
    km: comparable ? round(month.km - same.km) : null,
    pct: comparable && same.km >= 1 ? round(100 * (month.km - same.km) / same.km) : null,
    coverage: comparable ? "complete" : "unavailable",
};
m.result = {
    month_km: month.km, month_coverage: month.coverage, month_since: month.since,
    previous_month_km: previous.km, previous_month_coverage: previous.coverage, previous_month_since: previous.since,
    same_period_km: same.km, same_period_until: point,
    comparison_km: comparison.km, comparison_pct: comparison.pct, comparison_coverage: comparison.coverage,
    year_km: year.km, year_coverage: year.coverage, year_since: year.since,
    year_source: baseline && yearStart === null && year.since === baseline.at ? "owner_baseline" : "statistics",
    data_start: coverage?.at ?? null, odometer_km: current === null ? null : round(current),
    statistics_available: rows.length > 0, inconsistent,
};
return msg;
