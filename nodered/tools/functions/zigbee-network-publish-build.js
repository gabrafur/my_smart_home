const test = msg._zigbee_test === true;
const s = msg.zigbee_state;
const db = test ? undefined : "persistent";
const {last_outage_at, last_recovery_at, last_outage_duration_s} = s;
flow.set(msg.zigbee_state_key, s, db);
flow.set(msg.zigbee_history_key, {last_outage_at, last_recovery_at, last_outage_duration_s}, db);
const rowsByName = flow.get("zigbee_component_outages_v1" + (test ? "__test" : ""), db);
const base = "nodered/infrastructure/zigbee/";
const unstable = Object.entries(rowsByName || {}).map(([name, rows]) => [name, rows.filter((row) => Date.now() - Date.parse(row.start) < 86400000)])
    .filter(([, rows]) => rows.length)
    .map(([name, rows]) => `${name}:${rows.length}:${rows.filter((row) => row.rebooted === false).length}`);
msg.zigbee_publications = [
  {topic: base + "connection", payload:s.phase === "online" ? "ON" : s.incident_open && s.bridge_down ? "OFF" : "unknown" },
  {topic: base + "attributes", payload: JSON.stringify({
    state: s.phase, raw_state: s.raw_state, stable_for_s: s.stable_for_s,
    checked_at: s.last_checked_at,
    incident_id: s.incident_id, incident_open: s.incident_open, kind: s.kind,
    observation_duration_s: s.observation_duration_s, bridge_duration_s: s.bridge_duration_s,
    evidence: s.evidence, bridge_down: s.bridge_down, online: s.online,
    observation_loss: s.loss ?? s.last_loss, restoration: s.restoration,
    last_outage: s.last_outage_at || "Nenhuma queda confirmada",
    last_recovery: s.last_recovery_at || "Nenhuma recuperação registrada",
    last_outage_duration_s: s.last_outage_duration_s,
    failure_confirmation_s: msg.policy.failure_confirmation_s,
    recovery_confirmation_s: msg.policy.recovery_confirmation_s,
    reminder_interval_h: msg.policy.reminder_interval_h,
    unstable_components: unstable.join(" ").slice(0, 64) || "nenhum",
    next_reminder: s.incident_open ? s.next_reminder_at : null
    }) },
  {topic: base + "state", payload:s.phase }
];
return msg;
