// A mirrored role is healthy and has no incident here: ask the exporter to withdraw a notice
// that an abrupt stop may have left open, if it entered the queue before this evidence.
// Nothing is recorded as done: the request repeats and an empty queue ignores it. A newer
// event is offered at once, since the queue may have refused the older one and the event
// can leave the report before the next request. The report itself always has newer evidence.
// A known incident stays entirely with the lifecycle.
const RETRY_MS = 10 * 60000;
const state = msg._host_window;
const name = state.name === "report" ? "observation_host_report" : `native_${state.source}_${state.name}`;
const now = msg._host_now;
const key = "host_observer_lost_state_v1";
const asked = flow.get(key) ?? {};
const policy = flow.get("eva_notice_policy_v1", "persistent");
const row = flow.get("eva_incidents_v1", "persistent")?.[name];
if (!policy || flow.get("host_observer_incidents_v1", "persistent")?.incidents?.[name] ||
    row && !(row.first_detected_at < state.evidence_at) ||
    asked[name] && Math.abs(now - asked[name].at) < RETRY_MS &&
        (state.name === "report" || !(state.evidence_at > asked[name].evidence_at))) return null;
asked[name] = { at: now, evidence_at: state.evidence_at };
flow.set(key, asked);
const at = new Date(now).toISOString();
const payload = { test_mode: false, observer_kind: "host_recovery", persistent_incident_kind: "host_failure",
    incident_key: name, persistent_notification_operation: "dismiss", mobile_notification: false,
    withdraw_notice_before: new Date(state.evidence_at).toISOString(),
    host_source: state.source, host_role: state.name, source_observed_at: null, source_time_kind: "unknown",
    first_detected_at: at, policy_decided_at: at, resolution: "approved_observation_returned" };
// The registry row survived: close it by the ordinary route, which also ends an escalation.
if (row) return [{ payload }, null];
return [null, { _eva_policy: policy, payload: { ...payload, notification_audience: "eva_private" } }];
