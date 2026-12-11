// Deliver deferred incidents still active after the window, and non-urgent failures at their morning hour.
const test = msg._global_observer_test === true;
const windowOpen = msg.maintenance_window?.active === true;
const now = Number(msg.observer_now ?? Date.now());
const key = test ? "maintenance_deferred_v1__test" : "maintenance_deferred_v1";
const store = test ? undefined : "persistent";
const deferred = store ? flow.get(key, store) : flow.get(key);
const due = [];
const keep = {};
for (const [id, entry] of Object.entries(deferred?.entries ?? {})) {
    const ready = Number.isFinite(entry.release_at) ? now >= entry.release_at : !windowOpen;
    if (ready) due.push(entry);
    else keep[id] = entry;
}
if (due.length === 0) return null;
const next = Object.keys(keep).length ? { ...deferred, entries: keep } : undefined;
if (store) flow.set(key, next, store);
else flow.set(key, next);
node.status({ fill: test ? "blue" : "yellow", shape: "dot", text: (test ? "TESTE " : "") + due.length + " aviso(s) retido(s) liberado(s)" });
return [due.map((entry) => ({
    _global_observer_test: test,
    _maintenance_released: true,
    _maintenance_morning: Number.isFinite(entry.release_at),
    payload: { ...entry.payload, maintenance_released: true,
        maintenance_deferred_at: new Date(entry.deferred_at).toISOString() },
    alert: { ...entry.alert, title: String(entry.alert?.title ?? "Aviso do Node-RED"),
        message: String(entry.alert?.message ?? "") + (Number.isFinite(entry.release_at)
            ? " Aviso retido durante a madrugada; a notificação no Home Assistant foi criada na hora da falha."
            : " Aviso retido durante a manutenção noturna; a condição continuava ativa ao fim da janela.") }
}))];
