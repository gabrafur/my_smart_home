// HA door semantics. A radio report is never a contact sample.
const {now, test, ha_link, policy, nvr, channels} = msg.cctv;
const rows = new Map((msg.cctv_entities ?? []).map(e => [e.entity_id, e]));
const get = id => ha_link === "up" ? rows.get(id) : null;
const out = {};
for (const [role, source] of Object.entries(policy.contacts)) {
    const contact = get("binary_sensor." + source + "_contact");
    const radio = get("binary_sensor." + source + "_radio")?.state;
    const online = radio === "on";
    const valid = ["on", "off"].includes(contact?.state);
    const changed = Date.parse(contact?.last_changed);
    const reported = Date.parse(contact?.last_reported ?? contact?.last_updated);
    const timed = valid && changed <= reported && reported <= now;
    const quality = radio === "off" ? "offline" : !online ? "unknown" :
        !timed ? "missing" : now - reported > policy.max_report_s * 1000 ? "stale" : "fresh";
    const low = get("binary_sensor." + source + "_battery_low")?.state;
    const battery = get("sensor." + source + "_battery")?.state;
    const level = /^([0-9]{1,2}|100)$/.test(battery) ? Number(battery) : null;
    const position = quality !== "fresh" ? "unknown" : contact.state === "off" ? "closed" : "not_closed";
    out[role] = {
        radio: online ? "online" : radio === "off" ? "offline" : "unknown", quality,
        position, reading: quality === "fresh" ? position : quality,
        changed: timed ? contact.last_changed : null,
        reported: timed ? contact.last_reported ?? contact.last_updated : null,
        low: !online ? null : low === "on" ? true : level !== null ? level < policy.low_pct : low === "off" ? false : null
    };
}
const book = flow.get(test ? "cctv_monitor_test_incidents_v1" : "cctv_monitor_incidents_v1",
    test ? "memoryOnly" : "persistent") ?? {};
const status = Object.fromEntries(Object.entries(channels).map(([id, c]) =>
    [id, nvr.confirmed === "online" ? c.state : "unknown"]));
msg.security = { ...out, recorder: { ping: nvr.state, channels: status,
    recording: "unverified", incident: !!book.nvr, probe: !!book.probe?.open,
    affected: Object.keys(book.channels?.members ?? {}) } };
return msg;
