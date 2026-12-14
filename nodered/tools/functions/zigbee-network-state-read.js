const testMode = msg._zigbee_test === true;
const suffix = testMode ? "__test" : "";
const stateKey = "zigbee_network_monitor_state_v1" + suffix;
const historyKey = "zigbee_network_monitor_history_v1" + suffix;
const observationKey = "zigbee_bridge_observation" + suffix;
const get = (key, store) => testMode ? flow.get(key) : flow.get(key, store);
const state = {version: 1, incident_open: false, ...get(stateKey, "persistent")};
const history = get(historyKey, "persistent") || {};
state.last_outage_at ??= history.last_outage_at ?? null;
state.last_recovery_at ??= history.last_recovery_at ?? null;
state.last_outage_duration_s ??= history.last_outage_duration_s ?? null;
const now = Number(msg.monitor_now ?? msg.zigbee_now ?? Date.now());
const bootKey = "zigbee_boot_at" + suffix;
let boot = get(bootKey, "memoryOnly");
if (!Number.isFinite(boot)) {
    boot = now;
    if (testMode) flow.set(bootKey, boot); else flow.set(bootKey, boot, "memoryOnly");
}
msg.zigbee_boot_age_ms = Math.max(0, now - boot);
const obs = get(observationKey, "memoryOnly") || { state: "unknown" };

const delay = msg.policy.failure_confirmation_s * 1000;
const tick = obs.tick_at ?? boot;
const expired = obs.direct?.expires && now >= obs.direct.expires;
if (expired || ((msg.zigbee_watch_tick || obs.tick_at) && now - tick > delay)) {
    obs.lost_at ??= expired ? obs.direct.expires : tick + delay;
    obs.state = "unknown";
    obs.changed_at = obs.lost_at;
    obs.first_sample = null;
    obs.direct = null;
    obs.received_at = now;
    obs.gap = { source: expired ? "expired" : "evaluation_timer", at: obs.lost_at,
        received_at: now, session: obs.session || "startup" };
}
if (msg.zigbee_watch_tick) obs.tick_at = now;
if (testMode) flow.set(observationKey, obs);
else flow.set(observationKey, obs, "memoryOnly");
const sample = obs.first_sample;
const covered = obs.connected === true && sample?.session === obs.session && !!sample;
const direct = covered && obs.direct;
const bridge = state.incident_open && !!state.bridge_down;
const provenOnline = direct?.state === "online" && (!bridge || direct.at > state.bridge_down.at);
const raw = !covered ? "unknown" : direct?.state === "offline" ? "offline" :
    provenOnline || !bridge ? "online" : "unknown";
const changedAt = !covered ? obs.lost_at ?? boot : direct ? obs.changed_at : sample.received_at;
msg.zigbee_evidence = { transport: obs.transport, gap: obs.gap, sample,
    direct: obs.direct, covered, session: obs.session ?? "startup",
    since: changedAt, lost: !covered ? obs.gap ?? (obs.connected === false ? obs.transport : null) ??
        { source: "initial_sample", session: obs.session ?? "startup", at: obs.lost_at ?? boot, received_at: now } : null };
msg.zigbee_state_key = stateKey;
msg.zigbee_history_key = historyKey;
msg.zigbee_state = state;
msg.zigbee_raw_state = raw;
msg.zigbee_now = now;
msg.zigbee_now_iso = new Date(now).toISOString();
msg.zigbee_stable_for_ms = Math.max(0, now - changedAt);

const maintenance = testMode ? msg.zigbee_test_maintenance : get("zigbee_maintenance_window", "memoryOnly");
const maintenanceAt = Number(maintenance?.observed_at);
msg.zigbee_maintenance_active = maintenance?.active === true && Number.isFinite(maintenanceAt) &&
    maintenanceAt <= now + 5000 && now - maintenanceAt <= 120000;
msg.zigbee_maintenance_hold = msg.zigbee_maintenance_active &&
    msg.zigbee_stable_for_ms < Number(msg.policy.maintenance_hold_max_s ?? 1800) * 1000;
const lastNotice = Date.parse(state.last_notification_at || state.outage_started_at || "");
const next = Date.parse(state.next_reminder_at || "");
msg.zigbee_next_reminder_ms = Number.isFinite(next) ? next :
    (Number.isFinite(lastNotice) ? lastNotice + msg.policy.reminder_interval_h * 3600000 : now + msg.policy.reminder_interval_h * 3600000);
return msg;
