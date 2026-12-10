const now = Date.now();
const policy = flow.get("storage_health_config_v1", "persistent");
const age = Number(policy?.historyRetentionMs);
const step = Number(policy?.sampleIntervalMs) > 0 ? Number(policy.sampleIntervalMs) : 900000;
const retention = age >= 172800000 && age <= 2592000000 ? age : 691200000;
// Keeps stored samples of any disk; imports only the current disk's rows, never over a sample.
const epoch = flow.get("storage_health_disk_v1", "persistent");
const cutoff = now - retention;
const rows = Array.isArray(msg.payload) ? msg.payload.flat(2) : [];
let history = flow.get("storage_health_history_v1", "persistent");
if (!Array.isArray(history)) history = [];
const valid = (point, from) => point?.source === "production" && Number.isFinite(point.ts) &&
    Number.isFinite(point.used) && point.used >= 0 && point.used <= 100 &&
    point.ts >= from && point.ts <= now + step;
const imported = rows.map((row) => ({
    ts: Date.parse(row?.last_updated ?? row?.last_changed ?? ""),
    used: row?.state === "" || row?.state == null ? NaN : Number(row.state),
    source: "production", origin: "recorder", disk: epoch?.identity
})).filter((p) => valid(p, Math.max(cutoff, epoch?.since ?? 0)));
const buckets = new Map();
for (const p of [...imported, ...history.filter((p) => valid(p, cutoff))]) {
    buckets.set((p.disk ?? "") + Math.floor(p.ts / step), p);
}
history = [...buckets.values()].sort((a, b) => a.ts - b.ts);
const limit = 2 * Math.ceil(retention / step) + 4;
if (history.length > limit) history = history.slice(-limit);
flow.set("storage_health_history_v1", history, "persistent");
msg.storage_history_seeded = {
    imported: imported.length, points: history.length,
    oldest_at: history.length ? new Date(history[0].ts).toISOString() : null
};
node.status(history.length
    ? { fill: "green", shape: "dot", text: `${history.length} amostras reais` }
    : { fill: "yellow", shape: "ring", text: "Recorder sem histórico" });
return msg;
