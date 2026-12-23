const state = msg.zigbee_state;
const test = msg._zigbee_test === true;
const current = flow.get(msg.zigbee_state_key, test ? undefined : "persistent");
const live = flow.get("zigbee_bridge_observation" + (test ? "__test" : ""), test ? undefined : "memoryOnly");
if (current?.sequence !== state.sequence || live?.session !== msg.zigbee_evidence.transport?.session ||
    live?.direct?.at !== msg.zigbee_evidence.direct?.at) return null;
state.sequence = (state.sequence || 0) + 1;
const action = msg.zigbee_state_action;
const proof = msg.zigbee_evidence;
const now = msg.zigbee_now;
const interval = msg.policy.reminder_interval_h * 3600000;
const due = action === "open_failure" || action === "network_reminder";
const seconds = at => Math.floor((now - at) / 1000);
if (state.incident_open) {
    state.kind = state.bridge_down ? "bridge" : "observation";
    if (state.bridge_down) state.bridge_duration_s = seconds(state.bridge_down.since);
    state.phase = action === "mark_recovering" ? "recovering" :
        state.bridge_down ? "offline" : "observation_lost";
    if (due || msg.zigbee_event === "network_down") state.last_notification_at = msg.zigbee_now_iso;
    state.next_reminder_at = new Date(due ? now + interval : msg.zigbee_next_reminder_ms).toISOString();
    if (action === "recover_online") {
        state.incident_open = false;
        state.phase = proof.direct ? "online" : "observing";
        state.next_reminder_at = null;
        if (state.bridge_down) {
            state.online = proof.direct;
            state.last_recovery_at = msg.zigbee_now_iso;
            state.last_outage_duration_s = state.bridge_duration_s;
        }
    }
} else {
    state.phase = action === "baseline_online" ? (proof.direct ? "online" : "observing") : "checking";
}
state.evidence = proof;
state.raw_state = msg.zigbee_raw_state;
state.last_checked_at = msg.zigbee_now_iso;
state.stable_for_s = Math.floor(msg.zigbee_stable_for_ms / 1000);
return msg;
