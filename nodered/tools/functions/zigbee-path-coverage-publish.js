// Retained HA discovery + values: one summary sensor and one per device.
// TESTE goes to the dry-run only.
const c = msg.zigbee_coverage;
if (!c) return null;
const device = { identifiers: ["node_red_infrastructure_monitoring"], name: "Monitoramento de infraestrutura", manufacturer: "Node-RED", model: "Flows de disponibilidade" };
const base = { icon: "mdi:signal", unit_of_measurement: "lqi", state_class: "measurement", entity_category: "diagnostic",
    availability_topic: "nodered/status", payload_available: "online", payload_not_available: "offline", device };
const root = "nodered/infrastructure/zigbee/coverage";
const out = [
    { topic: "homeassistant/sensor/zigbee_coverage/config", payload: JSON.stringify({ ...base, name: "Cobertura Zigbee",
        object_id: "zigbee_coverage", default_entity_id: "sensor.zigbee_coverage", unique_id: "node_red_zigbee_coverage",
        state_topic: root + "/state", json_attributes_topic: root + "/attributes" }) },
    { topic: root + "/state", payload: String(c.state) },
    { topic: root + "/attributes", payload: JSON.stringify(c.attributes) },
];
for (const name of c.devices) {
    const id = "zigbee_coverage_" + name;
    out.push({ topic: `homeassistant/sensor/${id}/config`, payload: JSON.stringify({ ...base, name: "Cobertura " + name,
        object_id: id, default_entity_id: "sensor." + id, unique_id: "node_red_" + id,
        state_topic: `${root}/device/${name}`, value_template: "{{ value_json.lqi }}" }) });
    out.push({ topic: `${root}/device/${name}`, payload: JSON.stringify({ lqi: c.attributes[name] }) });
}
const test = msg._zigbee_test === true;
const messages = out.map((m) => ({ ...m, _zigbee_test: test, zigbee_coverage: c }));
return test ? [messages, null] : [null, messages];
