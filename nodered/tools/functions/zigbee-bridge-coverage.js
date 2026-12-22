if (msg._zigbee_test) return null;
const key = "zigbee_bridge_coverage_v1", mem = "memoryOnly";
const s = msg.zigbee_state, e = msg.zigbee_evidence, now = msg.zigbee_now;
const live = flow.get("zigbee_network_monitor_state_v1", "persistent");
const o = flow.get("zigbee_bridge_observation", mem);
const d = o?.direct, src = s.bridge_down;
const entry = global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
const issued = Date.parse(s.last_notification_at), reminder = Date.parse(s.next_reminder_at);
const id = s.incident_id, since = src?.since;
const old = global.get(key, mem) ?? flow.get(key, mem);
flow.set(key, undefined, mem);
const fresh = now === issued && ["network_down","network_reminder"].includes(msg.zigbee_event);
const same = old && old.entry === entry && old.id === id && old.since === since &&
    old.issued === issued && old.checked <= now && now < old.expires;
const tick = msg.zigbee_watch_tick && o?.tick_at === now;
const checked = fresh || tick ? now : old?.checked;
const limit = x => x?.expires === null ? reminder : x?.expires;
const until = Math.min(limit(src), limit(d), reminder, fresh ? reminder : old?.until);
const expires = Math.min(until, checked + msg.policy.failure_confirmation_s * 1000);
const valid = (fresh || same) && live?.incident_open && live.incident_id === id &&
    live.sequence === s.sequence && live.last_notification_at === s.last_notification_at &&
    s.phase === "offline" && s.raw_state === "offline" && o?.connected && o.changed_at === since &&
    d?.state === "offline" && src?.state === "offline" && d.session && d.session === o.session &&
    d.session === src.session && e?.covered && d.at === e.direct?.at && d.at <= d.received_at &&
    d.expires === e.direct.expires && d.received_at <= now && now < expires &&
    typeof entry === "string" && /^(?:[a-f0-9]{32}|[0-9A-HJKMNP-TV-Z]{26})$/.test(entry);
global.set(key, valid ? {entry,id,since,checked,until,expires,issued,reminder} : undefined, mem);
return null;
