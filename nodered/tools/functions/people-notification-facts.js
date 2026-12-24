const data = msg._people;
if (!data) return null;
const key = "people_notification_cycles_v1" + (data.test_mode ? "__test" : "");
const store = data.test_mode ? undefined : "persistent";
const saved = flow.get(key, store);
const state = saved?.version === 1 ? saved : { version: 1, residents: {} };
const radius = Number(data.policy.notification_approach_radius_m);
const nearRadius = Number(data.policy.near_home_radius_m);
const progress = Number(data.policy.notification_return_progress_m);
data.notification_candidates = [];
for (const [role, resident] of Object.entries(data.people)) {
const observedAt = resident?.updated_at;
const distance = resident?.distance_m;
let cycle = state.residents[role];
// Paired snapshots also carry new GPS positions without a zone transition.
// Only a newer canonical observation advances the saved position.
const current = resident?.ready === true &&
    resident.stale !== true && Number.isFinite(distance) &&
    Number.isFinite(observedAt) && observedAt > 0 &&
    observedAt <= Date.now() + data.policy.future_tolerance_seconds * 1000 &&
    Date.now() - observedAt <= data.policy.location_fresh_minutes * 60000;
if (current && Number.isFinite(radius) && (!cycle || observedAt > cycle.observed_at)) {
    if (!cycle || cycle.radius_m !== radius ||
        cycle.completed && !resident.current_home) {
        // Changing the radius mid-trip ends the chance of a short notice: the
        // new identity cannot see a notice already sent for this trip.
        const midTrip = cycle?.completed === false;
        cycle = { id: role + ":" + observedAt, radius_m: radius,
            outside: false, issued: false, completed: false };
        if (midTrip) cycle.short_issued = true;
    }
    // Short trip: the farthest point stayed between near_home and the notice
    // radius and the resident already came back by the configured progress.
    // Cycles saved before peak_m existed start from their last distance.
    const peak = cycle.peak_m ?? cycle.distance_m;
    const short = !cycle.outside && peak > nearRadius && progress > 0 &&
        peak - distance >= progress;
    // The short notice is an extra: it has its own receipt and never consumes
    // the longer return or the confirmed HOME of the same trip.
    const pending = short ? !cycle.short_issued : cycle.outside && !cycle.issued;
    const eligible = pending && !cycle.completed &&
        distance <= radius && distance < cycle.distance_m && !resident.current_home &&
        data.armed[role] === true;
    if (eligible) {
        // Reserved here, with the state just read: a later write could restore
        // an older snapshot and reopen a trip that HOME already closed.
        if (short) cycle.short_issued = true;
        data.notification_candidates.push({ role, resident, cycle, short });
    }
    cycle.peak_m = Math.max(peak ?? 0, distance);
    if (distance > radius) cycle.outside = true;
    if (resident.current_home) cycle.completed = true;
    cycle.observed_at = observedAt;
    cycle.distance_m = distance;
    state.residents[role] = cycle;
}
}
// A 350 m lighting arrival cannot bypass the independent notification radius.
// Keep HOME confirmation for local trips and missed wider crossings.
// Once the early event exists, later events share its identity for delivery
// dedupe; lighting retains its original contract and independent radius.
data.notification = data.arrival ? { ...data.arrival, payload: { ...data.arrival.payload } } : null;
const cycle = state.residents[data.source];
if (data.notification?.payload.arrival_stage === "approach" && cycle?.outside !== true)
    data.notification = null;
if (cycle && data.notification?.payload) {
    data.notification.payload.notification_cycle_id = cycle.id;
}
data.notification_eligible = data.notification_candidates.length > 0;
data.notification_state = state;
data.notification_state_key = key;
flow.set(key, state, store);
return msg;
