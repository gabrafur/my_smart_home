// Production only: MQTT discovery (once per start) and the retained state that
// feeds the Home Assistant sensors. TESTE never reaches this node.
if (msg.payload?.test_mode !== false) return null;
const STATE = "homeassistant/vehicle_primary/mileage/state";
const device = { identifiers: ["vehicle_primary_mileage"], name: "Quilometragem do carro",
    manufacturer: "Node-RED", model: "quilometragem_carro" };
const common = { state_topic: STATE, availability_topic: "nodered/status",
    payload_available: "online", payload_not_available: "offline", device };
const km = { unit_of_measurement: "km", device_class: "distance", state_class: "measurement",
    suggested_display_precision: 0 };
const sensors = [
    ["month", "Mês atual", "month_km", km, "mdi:calendar-month"],
    ["previous_month", "Mês anterior", "previous_month_km", km, "mdi:calendar-arrow-left"],
    ["same_period", "Mesmo período do mês anterior", "same_period_km", km, "mdi:calendar-range"],
    ["month_change", "Variação do mês", "comparison_pct",
        { unit_of_measurement: "%", state_class: "measurement", suggested_display_precision: 0 }, "mdi:swap-vertical"],
    ["year", "Ano", "year_km", km, "mdi:calendar-blank"],
    ["data_start", "Início dos dados", "data_start", { device_class: "timestamp" }, "mdi:calendar-start"],
    ["status", "Estado", "status", {}, "mdi:counter"],
    ["reason", "Motivo do estado", "reason", {}, "mdi:information-outline"],
];
const out = [];
if (!flow.get("vehicle_mileage_discovery_sent")) {
    for (const [id, name, field, extra, icon] of sensors) {
        out.push({ topic: `homeassistant/sensor/vehicle_primary_mileage_${id}/config`, retain: true, qos: 1,
            payload: JSON.stringify({ name, unique_id: `vehicle_primary_mileage_${id}`,
                default_entity_id: `sensor.vehicle_primary_mileage_${id}`, icon, ...common, ...extra,
                value_template: `{{ value_json.${field} if value_json.${field} is not none else 'None' }}`,
                ...(id === "status" ? { json_attributes_topic: STATE } : {}) }) });
    }
    flow.set("vehicle_mileage_discovery_sent", true);
}
out.push({ topic: STATE, retain: true, qos: 1, payload: JSON.stringify(msg.payload) });
return [out];
