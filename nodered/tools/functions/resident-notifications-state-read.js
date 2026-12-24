const testMode = msg._location_test === true;
const key = "resident_notification_delivery_v4" + (testMode ? "__test" : "");
const store = testMode ? undefined : "persistent";
let state = flow.get(key, store);
if (!state || state.version !== 4 || typeof state.deliveries !== "object")
    state = { version: 4, deliveries: {} };
// The extra short notice has its own receipt and never changes the others.
const short = msg.notification_key.endsWith(":short");
const residentId = msg.resident_source + ":" + msg.resident_recipient;
const deliveryId = residentId + (short ? ":short" : "");
const recipient = state.deliveries[deliveryId] ?? {};
const now = Date.now();
const recent = Number.isFinite(recipient.accepted_at) &&
    now - recipient.accepted_at < msg.policy.dedupe_ttl_ms;
const differentCycle = msg.notification_canonical_cycle === true &&
    recipient.accepted_key?.startsWith("cycle:") && recipient.accepted_key !== msg.notification_key;
const homeFollowup = msg.arrival_stage === "home" && recent && !differentCycle &&
    ["approach", "local_return", "home"].includes(recipient.accepted_stage);
const covers = (item, id) => {
    const pending = Number.isFinite(item.pending_at) &&
        now - item.pending_at < msg.policy.service_retry_seconds * 1000;
    return msg.event_at < item.accepted_event_at || pending && msg.event_at < item.pending_event_at ||
        item.accepted_key === id && (recent || msg.notification_canonical_cycle === true) ||
        pending && item.pending_key === id;
};
// Nor does it go out after a notice of the same trip or of a newer event.
const duplicate = covers(recipient, msg.notification_key) || homeFollowup ||
    short && covers(state.deliveries[residentId] ?? {}, msg.notification_key.slice(0, -6));
msg.notification_state_key = key;
msg.notification_delivery_state = state;
msg.notification_delivery_id = deliveryId;
msg.notification_recipient_state = recipient;
msg.notification_duplicate = duplicate;
// Reading and reserving must be one synchronous operation: separate nodes let
// concurrent HOME confirmations both pass before either reservation exists.
if (!duplicate) {
    state.sequence = Number(state.sequence ?? 0) + 1;
    msg.notification_reservation = now + ":" + state.sequence;
    Object.assign(recipient, { pending_key: msg.notification_key, pending_at: now,
        pending_token: msg.notification_reservation, pending_event_at: msg.event_at, pending_dispatched: false });
    state.deliveries[deliveryId] = recipient;
    state.updated_at = now;
    flow.set(key, state, store);
}
return msg;
