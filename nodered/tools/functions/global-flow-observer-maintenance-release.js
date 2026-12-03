// After the window, deliver only deferred incidents whose recovery never arrived.
const test = msg._global_observer_test === true;
if (msg.maintenance_window?.active === true) return null;
const key = test ? "maintenance_deferred_v1__test" : "maintenance_deferred_v1";
const store = test ? undefined : "persistent";
const deferred = store ? flow.get(key, store) : flow.get(key);
const entries = Object.values(deferred?.entries ?? {});
if (entries.length === 0) return null;
if (store) flow.set(key, undefined, store);
else flow.set(key, undefined);
node.status({ fill: test ? "blue" : "yellow", shape: "dot", text: (test ? "TESTE " : "") + entries.length + " aviso(s) ainda ativo(s) liberado(s)" });
return [entries.map((entry) => ({
    _global_observer_test: test,
    _maintenance_released: true,
    payload: { ...entry.payload, maintenance_released: true,
        maintenance_deferred_at: new Date(entry.deferred_at).toISOString() },
    alert: { title: String(entry.alert?.title ?? "Aviso do Node-RED"),
        message: String(entry.alert?.message ?? "") +
            " Aviso retido durante a manutenção noturna; a condição continuava ativa ao fim da janela." }
}))];
