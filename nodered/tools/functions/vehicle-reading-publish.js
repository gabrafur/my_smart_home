// Production only: MQTT discovery (once per start) and the retained state of
// the checked readings. TESTE never reaches this node.
if (msg.payload?.test_mode !== false) return null;
const STATE = "homeassistant/vehicle_primary/reading_check/state";
const device = { identifiers: ["vehicle_primary_reading_check"], name: "Leituras conferidas do carro",
    manufacturer: "Node-RED", model: "leituras_carro" };
const common = { state_topic: STATE, availability_topic: "nodered/status",
    payload_available: "online", payload_not_available: "offline", device };
const sensors = [
    ["fuel_level_checked", "Combustível conferido", "fuel_level",
        { unit_of_measurement: "%", state_class: "measurement", suggested_display_precision: 0 }, "mdi:gas-station"],
    ["driving_range_checked", "Autonomia Bluelink conferida", "driving_range",
        { unit_of_measurement: "km", device_class: "distance", state_class: "measurement", suggested_display_precision: 0 }, "mdi:map-marker-distance"],
    ["odometer_checked", "Hodômetro conferido", "odometer",
        { unit_of_measurement: "km", device_class: "distance", state_class: "total_increasing", suggested_display_precision: 1 }, "mdi:counter"],
    ["reading_check", "Conferência das leituras", "status", { json_attributes_topic: STATE }, "mdi:check-decagram"],
    ["reading_check_held", "Leituras retidas", "held_fields", {}, "mdi:pause-octagon-outline"],
];
const out = [];
if (!flow.get("vehicle_reading_discovery_sent")) {
    for (const [id, name, field, extra, icon] of sensors) {
        out.push({ topic: `homeassistant/sensor/vehicle_primary_${id}/config`, retain: true, qos: 1,
            payload: JSON.stringify({ name, unique_id: `vehicle_primary_${id}`,
                default_entity_id: `sensor.vehicle_primary_${id}`, icon, ...common, ...extra,
                value_template: `{{ value_json.${field} if value_json.${field} is not none else 'None' }}` }) });
    }
    flow.set("vehicle_reading_discovery_sent", true);
}
out.push({ topic: STATE, retain: true, qos: 1, payload: JSON.stringify(msg.payload) });
return [out];
