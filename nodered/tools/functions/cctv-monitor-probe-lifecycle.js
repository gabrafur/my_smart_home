// Monitoring health, kept apart from the outage: the required NVR probe giving
// no on/off reading for probe_missing_alert_s raises one owner warning; the
// next reading closes it without a push. It never opens or closes the outage.
// Outputs: 1 facts for the NVR lifecycle, 2 decided event for the copy.
const c = msg.cctv;
const store = c.test ? "memoryOnly" : "persistent";
const key = c.test ? "cctv_monitor_test_incidents_v1" : "cctv_monitor_incidents_v1";
const book = flow.get(key, store) ?? { nvr: null, channels: null };
const before = JSON.stringify(book);
const probe = book.probe ?? { missing_since: null, open: false };
let event = null;
if (c.nvr.probe === "missing") {
    probe.missing_since = probe.missing_since ?? c.now;
    if (!probe.open && c.now - probe.missing_since >= c.policy.probe_missing_alert_s * 1000) {
        probe.open = true;
        event = { target: "probe", event: "open", since: probe.missing_since };
    }
} else {
    if (probe.open) event = { target: "probe", event: "closed", since: probe.missing_since };
    probe.missing_since = null;
    probe.open = false;
}
book.probe = probe;
if (JSON.stringify(book) !== before) flow.set(key, book, store);
return [msg, event ? { cctv_alert: { ...event, test: c.test, now: c.now } } : null];
