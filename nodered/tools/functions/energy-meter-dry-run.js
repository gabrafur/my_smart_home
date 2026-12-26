// TESTE: record what production would publish or announce; no MQTT, no notification.
const p = msg.payload ?? {};
flow.set("energy_meter_test_last_dry_run", { simulated: true, dispatched: false,
    alert: p.transition ?? null, payload: p }, "memoryOnly");
node.status({ fill: "blue", shape: "dot", text: `TESTE simulado: ${p.status} · aviso ${p.transition ?? "nenhum"}` });
return null;
