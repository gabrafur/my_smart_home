const s = msg.zigbee_state;
const e = msg.zigbee_evidence;
const now = msg.zigbee_now;
const opening = msg.zigbee_state_action === "open_failure";
const ready = msg.zigbee_boot_age_ms >= msg.policy.startup_grace_s * 1000;
const stable = ready && msg.zigbee_stable_for_ms >= msg.policy.failure_confirmation_s * 1000;
const iso = at => new Date(at).toISOString();
const seconds = at => Math.floor((now - at) / 1000);
if (opening) {
    s.incident_open = true;
    s.incident_id = "zigbee-" + e.since;
    s.outage_started_at = iso(e.since);
    s.last_loss = s.bridge_down = s.restoration = s.online = null;
    s.observation_duration_s = s.bridge_duration_s = 0;
    s.loss_total_s = 0;
}
if (s.incident_open) {
    s.incident_id ??= "zigbee-" + (Date.parse(s.outage_started_at) || now);
    if (!e.covered && !s.loss && (opening || stable)) {
        s.loss = { ...e.lost, since: e.since };
        if (!opening && ready) msg.zigbee_event = "network_down";
    }
    if (msg.zigbee_raw_state === "offline" && !s.bridge_down &&
        (opening || (stable && !msg.zigbee_maintenance_hold))) {
        s.bridge_down = { ...e.direct, since: e.since };
        s.last_outage_at = iso(e.since);
        msg.zigbee_event = "network_down";
    }
    if (s.loss) {
        s.observation_duration_s = (s.loss_total_s || 0) + seconds(s.loss.since);
        if (ready && e.covered && now - e.sample.received_at >= msg.policy.recovery_confirmation_s * 1000) {
            s.loss_total_s = s.observation_duration_s;
            s.restoration = e.sample;
            s.last_loss = s.loss;
            s.loss = null;
            if (s.bridge_down && msg.zigbee_state_action !== "recover_online") {
                msg.zigbee_event = "network_down";
                msg.collection_restored = true;
            }
        }
    }
}
return msg;
