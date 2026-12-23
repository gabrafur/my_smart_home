// A node error has no success signal. The private technical notice, shared by every
// fault Eva repairs, leaves her queue only after a full error retention without any of
// them repeating: "it did not repeat", not "it was fixed".
// Two witnesses must agree. This context knows the repeats that sent no notice; the queue
// knows when the last notice entered, even if an abrupt stop lost it here. A repeat stays
// silent for at most reminder_hours after an alert, and an escalated alert finds a notice
// renewed at most reminder_hours before: the last repeat is under two periods from the queue.
// The periods are the ones in force back then, so this uses the longest the policy admits.
const RETRY_MS = 6 * 3600000;
const SILENCE_MS = 2 * 48 * 3600000;
const now = Number(msg.observer_now);
const policy = flow.get("global_observer_policy_v1", "persistent");
const retention = Number(policy?.error_retention_days) * 86400000;
const state = flow.get("global_flow_observer_v1", "persistent");
if (msg._global_observer_test === true || state?.version !== 2 || !Number.isFinite(now) || !(retention > 0)) return null;
// First run of this rule, or a clock set back: count a whole retention from now.
if (!Number.isFinite(state.eva_technical_seen_at) || state.eva_technical_seen_at > now) {
    state.eva_technical_seen_at = now;
    flow.set("global_flow_observer_v1", state, "persistent");
}
const asked = flow.get("eva_technical_quiet_asked_v1");
if (now - state.eva_technical_seen_at <= retention || Number.isFinite(asked) && Math.abs(now - asked) < RETRY_MS) return null;
// Nothing is recorded as withdrawn: the request repeats and an empty queue ignores it.
flow.set("eva_technical_quiet_asked_v1", now);
return { _eva_policy: { delivery_mode: "exclusive", audit_retention_days: 30, transport_confirm_ms: 120000 },
    payload: { notification_audience: "eva_private", incident_key: "nodered_technical_fault",
        persistent_notification_operation: "dismiss", mobile_notification: false,
        withdraw_notice_before: new Date(now - retention - SILENCE_MS).toISOString(),
        resolution: "not_repeated", policy_decided_at: new Date(now).toISOString() } };
