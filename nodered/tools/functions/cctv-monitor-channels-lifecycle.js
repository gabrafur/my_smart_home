// One incident for every channel, judged only while the NVR is confirmed
// online. A channel's offline time counts from the later of its own change and
// the NVR's return, so cameras still booting after an NVR outage do not alert.
// Joins after the offline confirmation, leaves after the recovery window;
// unknown keeps it as it is. A new channel pushes again, a partial recovery
// only refreshes the notice, the last recovery closes it. A channel removed
// from the policy leaves silently.
const c = msg.cctv;
const store = c.test ? "memoryOnly" : "persistent";
const key = c.test ? "cctv_monitor_test_incidents_v1" : "cctv_monitor_incidents_v1";
const book = flow.get(key, store) ?? { nvr: null, channels: null };
const before = JSON.stringify(book);
const open = book.channels;
const members = Object.assign({}, open?.members);
let grew = false;
let shrank = false;
let retired = false;
for (const [id, channel] of Object.entries(c.channels)) {
    const since = channel.since === null ? null : Math.max(channel.since, c.nvr.since);
    const elapsed = since === null ? null : Math.min((c.now - since) / 1000, channel.elapsed_s);
    if (!members[id] && channel.state === "offline" && elapsed >= c.policy.channel_offline_confirm_s) {
        members[id] = since;
        grew = true;
    } else if (members[id] && channel.state === "online" && channel.elapsed_s >= c.policy.recovery_confirm_s) {
        delete members[id];
        shrank = true;
    }
}
for (const id of Object.keys(members)) if (!c.policy.channels[id]) { delete members[id]; retired = true; }
const ids = Object.keys(members);
let event = null;
if (!open && ids.length) event = "open";
else if (open && !ids.length) event = shrank ? "closed" : "retired";
else if (open && grew) event = "changed";
else if (open && (shrank || retired)) event = "shrunk";
const firstSince = open?.first_since ?? (ids.length ? Math.min(...ids.map((id) => members[id])) : null);
book.channels = ids.length ? { opened_at: open?.opened_at ?? c.now, first_since: firstSince, members } : null;
if (JSON.stringify(book) !== before) flow.set(key, book, store);
const unknown = Object.values(c.channels).filter((channel) => channel.state === "unknown").length;
node.status({
    fill: ids.length ? "yellow" : unknown === Object.keys(c.channels).length ? "grey" : "green",
    shape: ids.length ? "ring" : "dot",
    text: `${c.test ? "TESTE " : ""}CFTV: ${ids.length} canal(is) sem resposta · ${unknown} sem leitura`
});
if (!event) return [null, msg];
return [{ cctv_alert: {
    target: "channels", event, test: c.test, now: c.now, first_since: firstSince,
    members: ids.length ? members : open.members, labels: c.policy.channels
} }, msg];
