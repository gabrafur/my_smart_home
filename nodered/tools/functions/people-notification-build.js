const data = msg._people;
if (!data?.notification_eligible) return msg;
const store = data.test_mode ? undefined : "persistent";
const saved = flow.get(data.notification_state_key, store);
const notifications = data.notification_candidates.map(({role, resident, cycle, short}) => {
// Marks only this cycle in the state as it is now. Writing back the state
// received with the message could undo a newer position of either resident.
// The short notice was already reserved by the previous node.
const now = saved?.residents?.[role];
if (!short && now?.id === cycle.id) now.issued = true;
return {
    _location_test: data.test_mode,
    payload: {
        contract: "security.arrival.v1", kind: "arrival",
        source: role, arriving: [role], arrival_source_type: "person",
        arrival_stage: "approach", arrival_direction: "returning",
        external_cycle_confirmed: true, notification_only: true,
        notification_cycle_id: cycle.id + (short ? ":short" : ""),
        notification_radius_m: Number(data.policy.notification_approach_radius_m),
        event_at: resident.updated_at,
        arrival_resident_snapshot: { ...resident },
        test_mode: data.test_mode,
        test_case: msg._location_test_case ?? null
    }
};
});
// Preserve a simultaneous HOME fallback for the other resident.
if (data.notification && !notifications.some(item =>
    item.payload.source === data.notification.payload.source)) notifications.push(data.notification);
data.notification = notifications.length === 1 ? notifications[0] : notifications;
if (saved) flow.set(data.notification_state_key, saved, store);
return msg;
