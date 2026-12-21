// One NVR incident at a time. Offline must last the confirmation before it
// opens; online must last the recovery window before it closes. Unknown never
// opens or closes. Production survives restarts; TESTE lives in memory.
// Outputs: 1 facts for the channel gate, 2 decided event for the copy.
const c = msg.cctv;
const store = c.test ? "memoryOnly" : "persistent";
const key = c.test ? "cctv_monitor_test_incidents_v1" : "cctv_monitor_incidents_v1";
const book = flow.get(key, store) ?? { nvr: null, channels: null };
const before = JSON.stringify(book);
const nvr = c.nvr;
let event = null;
if (!book.nvr && nvr.state === "offline" && nvr.elapsed_s >= c.policy.nvr_offline_confirm_s) {
    book.nvr = { opened_at: c.now, since: nvr.since };
    event = { target: "nvr", event: "open", since: nvr.since };
} else if (book.nvr && nvr.state === "online" && nvr.elapsed_s >= c.policy.recovery_confirm_s) {
    event = { target: "nvr", event: "closed", since: book.nvr.since, recovered_at: nvr.since };
    book.nvr = null;
}
if (JSON.stringify(book) !== before) flow.set(key, book, store);
nvr.incident_open = Boolean(book.nvr);
nvr.confirmed = book.nvr ? "offline" : nvr.state;
const label = { online: "respondendo", offline: "sem resposta", unknown: "sem leitura confirmada" }[nvr.confirmed];
node.status({
    fill: nvr.confirmed === "online" ? "green" : nvr.confirmed === "offline" ? "yellow" : "grey",
    shape: book.nvr ? "ring" : "dot",
    text: `${c.test ? "TESTE " : ""}CFTV: NVR ${label}${book.nvr ? " · incidente aberto" : ""}${c.uplink === "online" ? "" : " · rede local não confirmada"}`
});
return [msg, event ? { cctv_alert: { ...event, test: c.test, now: c.now } } : null];
