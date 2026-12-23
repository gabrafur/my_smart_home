const data = msg._observer_event;
// Normalize and admission are separate nodes; another message can reserve
// the same incident between them. Read and reserve atomically here.
const latest = data.store ? flow.get(data.state_key, data.store) : flow.get(data.state_key);
if (latest?.version === 2) data.state = latest;
data.previous = data.state.errors[data.key] ?? {};
const reminderMs = Number(data.policy.reminder_hours) * 3600000;
const retentionMs = Number(data.policy.error_retention_days) * 86400000;
// The retention already forgot this one: a comeback is a new incident, not the old one 24 h later.
if (data.now - Number(data.previous.last_seen_at ?? data.now) > retentionMs) data.previous = {};
// A repeat that sends no alert still keeps Eva's shared private notice open.
if (data.previous.eva_technical === true) data.state.eva_technical_seen_at = data.now;
const notificationDue = !Number.isFinite(data.previous.notified_at) ||
    data.now - data.previous.notified_at >= reminderMs;
data.state.errors[data.key] = {
    flow_id: data.flow_id, flow_label: data.flow_label, source_id: data.source_id,
    source_type: data.source_type, source_name: data.source_name,
    failure_class: data.classification,
    first_seen_at: data.previous.first_seen_at ?? data.now,
    last_seen_at: data.now,
    notified_at: notificationDue ? data.now : data.previous.notified_at,
    // Set by the maintenance gate; lets it recognize a repeat inside the same window.
    maintenance_deferred_at: data.previous.maintenance_deferred_at,
    eva_technical: data.previous.eva_technical
};
for (const [key, entry] of Object.entries(data.state.errors)) {
    if (data.now - Number(entry.last_seen_at ?? data.now) > retentionMs) delete data.state.errors[key];
}
data.notification_due = notificationDue;
if (data.store) flow.set(data.state_key, data.state, data.store);
else flow.set(data.state_key, data.state);
return msg;
