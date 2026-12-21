// One incident for every channel, judged only while the NVR is confirmed
// online. A channel joins after its offline confirmation and leaves after the
// recovery window; unknown keeps it as it is. A newly failed channel pushes
// again, a partial recovery only refreshes the notice, the last one closes it.
const c = msg.cctv;
const store = c.test ? "memoryOnly" : "persistent";
const key = c.test ? "cctv_monitor_test_incidents_v1" : "cctv_monitor_incidents_v1";
const book = flow.get(key, store) ?? { nvr: null, channels: null };
const open = book.channels;
const members = Object.assign({}, open?.members);
let grew = false;
let shrank = false;
for (const [id, channel] of Object.entries(c.channels)) {
    if (!members[id] && channel.state === "offline" && channel.elapsed_s >= c.policy.channel_offline_confirm_s) {
        members[id] = channel.since;
        grew = true;
    } else if (members[id] && channel.state === "online" && channel.elapsed_s >= c.policy.recovery_confirm_s) {
        delete members[id];
        shrank = true;
    }
}
for (const id of Object.keys(members)) if (!c.policy.channels[id]) { delete members[id]; shrank = true; }
const count = Object.keys(members).length;
let event = null;
if (!open && count) event = "open";
else if (open && !count) event = "closed";
else if (open && grew) event = "changed";
else if (open && shrank) event = "shrunk";
book.channels = count ? { opened_at: open?.opened_at ?? c.now, members } : null;
flow.set(key, book, store);
node.status({
    fill: count ? "yellow" : "green", shape: count ? "ring" : "dot",
    text: `${c.test ? "TESTE " : ""}CFTV: ${count ? count + " canal(is) sem resposta" : "canais respondendo"}`
});
if (!event) return null;
return { cctv_alert: {
    target: "channels", event, test: c.test, now: c.now,
    members: event === "closed" ? open.members : members, labels: c.policy.channels
} };
