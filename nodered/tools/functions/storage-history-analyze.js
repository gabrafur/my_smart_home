const s = msg.storage;
const p = msg.policy;
const retention = p.history_retention_days * 86400000;
const interval = p.sample_interval_min * 60000;
const source = s.testMode ? "test" : "production";
// Samples are tied to the disk that holds the filesystem: media, device, model and capacity
// (10/12/2026, SD card -> USB SSD; a rollback returns to the SD card). Only samples of the
// current disk taken since it became current enter the trend; samples of other disks stay in
// the history until retention, and the transition (previous disk and when) is recorded.
const diskKey = "storage_health_disk_v1" + (s.testMode ? "__test" : "");
const disk = s.input.disk ?? {};
const usedGiB = typeof s.input.used_gb === "string" && s.input.used_gb.trim() === "" ? NaN : Number(s.input.used_gb ?? NaN);
const capacity = Number.isFinite(usedGiB) && usedGiB >= 0 ? usedGiB + s.free : NaN;
const media = typeof disk.media === "string" && /^(sd_card|usb_ssd|usb_disk|nvme_ssd|other)$/.test(disk.media) ? disk.media : null;
const identity = media && Number.isFinite(capacity)
    ? [media, disk.device ?? "?", disk.model ?? "?", Math.round(capacity)].join(":") : null;
let epoch = s.testMode ? flow.get(diskKey) : flow.get(diskKey, "persistent");
if (identity && epoch?.identity !== identity) {
    // First record (no history of the transition): trust the producer's change time, never the future.
    const changed = Date.parse(disk.changed_at ?? "");
    const since = epoch ? s.now : Number.isFinite(changed) && changed <= s.now ? changed : s.now;
    epoch = { identity, since, previous: epoch ? { identity: epoch.identity, until: s.now } : null };
    if (s.testMode) flow.set(diskKey, epoch); else flow.set(diskKey, epoch, "persistent");
}
const since = identity ? epoch.since : Infinity;
s.history_disk = identity;
s.history_since = identity ? new Date(since).toISOString() : null;
s.history_previous_disk = epoch?.previous?.identity ?? null;
s.history_previous_until = epoch?.previous ? new Date(epoch.previous.until).toISOString() : null;
let history = s.testMode ? flow.get(s.historyKey) : flow.get(s.historyKey, "persistent");
if (!Array.isArray(history)) history = [];
history = history.filter((x) => x?.source === source && Number.isFinite(x?.ts) && Number.isFinite(x?.used) && x.ts >= s.now - retention && x.ts <= s.now + interval)
    // Untagged samples taken after the current disk became current belong to it (Recorder seed, older flow).
    .map((x) => x.disk === undefined && identity && x.ts >= since ? { ...x, disk: identity } : x);
const mine = (x) => identity !== null && x.disk === identity && x.ts >= since;
if (identity) {
    const last = history.filter(mine).at(-1);
    const point = { ts: s.now, used: s.used, source, disk: identity };
    if (!last || s.now - last.ts >= interval / 2) history.push(point);
    else history[history.lastIndexOf(last)] = point;
}
history.sort((a, b) => a.ts - b.ts);
if (s.testMode) flow.set(s.historyKey, history); else flow.set(s.historyKey, history, "persistent");
const current = history.filter(mine);
s.history_samples = current.length;
s.history_coverage_hours = current.length ? Math.max(0, Math.round((s.now - current[0].ts) / 360000) / 10) : 0;
s.history_oldest_at = current.length ? new Date(current[0].ts).toISOString() : null;
const growth = (age) => {
    const point = current.filter((x) => x.ts <= s.now - age).at(-1);
    if (!point || Math.abs((s.now - point.ts) - age) > 7200000) return null;
    return Math.round((s.used - point.used) * 10) / 10;
};
s.growth24h = growth(86400000);
s.growth7d = growth(604800000);
s.history_reason = !identity ? "disk_unidentified" : s.growth24h === null ? "insufficient_coverage_on_current_disk" : null;
let categoryHistory = s.testMode ? flow.get(s.categoryHistoryKey) : flow.get(s.categoryHistoryKey, "persistent");
if (!Array.isArray(categoryHistory)) categoryHistory = [];
categoryHistory = categoryHistory.filter((x) => x?.source === source && Number.isFinite(x?.ts) && x.ts >= s.now - retention && x.ts <= s.now + interval)
    .map((x) => x.disk === undefined && identity && x.ts >= since ? { ...x, disk: identity } : x);
if (identity && Object.keys(s.categories).length) {
    const categoryLast = categoryHistory.filter(mine).at(-1);
    const point = { ts: s.now, values: s.categories, source, disk: identity };
    if (!categoryLast || s.now - categoryLast.ts >= interval / 2) categoryHistory.push(point);
    else categoryHistory[categoryHistory.lastIndexOf(categoryLast)] = point;
}
categoryHistory.sort((a, b) => a.ts - b.ts);
if (s.testMode) flow.set(s.categoryHistoryKey, categoryHistory); else flow.set(s.categoryHistoryKey, categoryHistory, "persistent");
const baseline = categoryHistory.filter((x) => mine(x) && x.ts <= s.now - 86400000 && s.now - x.ts >= 79200000 && s.now - x.ts <= 93600000).at(-1);
s.category_growth = {};
for (const [key, value] of Object.entries(s.categories)) if (Number.isFinite(Number(baseline?.values?.[key]))) s.category_growth[key] = value - Number(baseline.values[key]);
const largest = Object.entries(s.category_growth).filter(([, bytes]) => bytes >= 67108864).sort((a, b) => b[1] - a[1])[0];
s.growth_cause = largest ? s.labels[largest[0]] : "nao identificado";
s.growth_cause_bytes = largest?.[1] ?? null;
return msg;
