if (msg._zigbee_test) return null;
const key = "zigbee_bridge_coverage_v1", memory = "memoryOnly";
const s = msg.zigbee_state, e = msg.zigbee_evidence;
const live = flow.get("zigbee_network_monitor_state_v1", "persistent");
const obs = flow.get("zigbee_bridge_observation", memory);
const d = obs?.direct, origin = s.bridge_down;
const entry = global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
const issued = Date.parse(s.last_notification_at), now = msg.zigbee_now;
const id = s.incident_id, since = origin?.since;
const reminder = Date.parse(s.next_reminder_at);
// A tick never renews a sample or the original acceptance.
const limit = x => x?.expires === null ? Infinity : Number.isFinite(x?.expires) ? x.expires : NaN;
const expires = Math.min(limit(origin), limit(d), reminder, issued + msg.policy.failure_confirmation_s * 1000);
const old = global.get(key, memory);
const same = old && old.entry === entry && old.id === id && old.since === since && old.issued === issued;
const fresh = now === issued && ["network_down","network_reminder"].includes(msg.zigbee_event);
const valid = live?.incident_open && live.incident_id === id && live.sequence === s.sequence &&
    live.last_notification_at === s.last_notification_at && s.phase === "offline" && s.raw_state === "offline" &&
    obs?.connected && obs.changed_at === since && d?.state === "offline" && origin?.state === "offline" &&
    d.session && d.session === obs.session && d.session === origin.session && e?.covered &&
    d.at === e.direct?.at && d.at <= d.received_at && d.expires === e.direct.expires && d.received_at <= now && issued <= now && now < expires &&
    typeof entry === "string" && /^(?:[a-f0-9]{32}|[0-9A-HJKMNP-TV-Z]{26})$/.test(entry);
global.set(key, valid && fresh ? {entry,id,since,checked:now,expires,issued,reminder} :
    valid && same && now < old.expires ? {...old, expires:Math.min(old.expires, expires)} : undefined, memory);
return null;
