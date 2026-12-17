// TESTE: record what production would publish; no MQTT, no service.
const record = { simulated: true, dispatched: false, status: msg.payload?.status ?? null,
    reason: msg.payload?.reason ?? null, payload: msg.payload ?? null };
flow.set("vehicle_mileage_test_last_dry_run", record, "memoryOnly");
node.status({ fill: "blue", shape: "dot", text: `TESTE simulado: ${record.status} · ${record.reason}` });
return null;
