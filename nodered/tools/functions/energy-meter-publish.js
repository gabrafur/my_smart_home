// Production only: retained MQTT discovery (once per start) and the state, not retained.
if (msg.payload?.test_mode !== false) return null;
const STATE = "homeassistant/house_energy_meter/state";
const common = { state_topic: STATE, availability_topic: "nodered/status",
    payload_available: "online", payload_not_available: "offline",
    expire_after: 1800, // the tab publishes every 5 min; without it the values would look current
    device: { identifiers: ["house_energy_meter_check"], name: "Medidor de energia conferido",
        manufacturer: "Node-RED", model: "medidor_energia" } };
const sensors = [
    ["average_power", "Potência média da casa", "average_power_kw",
        { unit_of_measurement: "kW", device_class: "power", state_class: "measurement", suggested_display_precision: 2 }, "mdi:home-lightning-bolt"],
    ["last_report", "Último avanço do contador", "last_report_at", { device_class: "timestamp" }, "mdi:clock-check-outline"],
    ["status", "Situação do medidor", "status", { json_attributes_topic: STATE }, "mdi:meter-electric"],
    ["power_channel", "Canal de potência do medidor", "power_channel", {}, "mdi:flash-alert"],
];
const out = [];
if (!flow.get("energy_meter_discovery_sent")) {
    for (const [id, name, field, extra, icon] of sensors) {
        out.push({ topic: `homeassistant/sensor/house_energy_meter_${id}/config`, retain: true, qos: 1,
            payload: JSON.stringify({ name, unique_id: `house_energy_meter_${id}`,
                default_entity_id: `sensor.house_energy_meter_${id}`, icon, ...common, ...extra,
                value_template: `{{ value_json.${field} if value_json.${field} is not none else 'None' }}` }) });
    }
    flow.set("energy_meter_discovery_sent", true);
}
out.push({ topic: STATE, retain: false, qos: 1, payload: JSON.stringify(msg.payload) });
return [out];
