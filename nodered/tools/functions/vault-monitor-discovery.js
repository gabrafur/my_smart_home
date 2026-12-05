const availability = { availability_topic: "nodered/status", payload_available: "online", payload_not_available: "offline" };
const device = {
    identifiers: ["node_red_vault_monitoring"],
    name: "Monitoramento do cofre",
    manufacturer: "Node-RED",
    model: "Cofre de senhas no Raspberry"
};
// Buttons publish a plain command (not retained); the host bridge pauses or resumes the broker.
const button = (id, name, icon, press) => ({
    topic: `homeassistant/button/${id}/config`,
    payload: JSON.stringify({
        name, object_id: id, default_entity_id: `button.${id}`, unique_id: `node_red_${id}`, icon,
        entity_category: "config", command_topic: "nodered/infrastructure/vault/command", payload_press: press,
        retain: false, qos: 1, ...availability, device
    })
});
return [[
    {
        topic: "homeassistant/sensor/raspberry_vault_state/config",
        payload: JSON.stringify({
            name: "Estado do cofre de senhas",
            object_id: "raspberry_vault_state",
            default_entity_id: "sensor.raspberry_vault_state",
            unique_id: "node_red_raspberry_vault_state",
            icon: "mdi:safe-square-outline",
            entity_category: "diagnostic",
            state_topic: "nodered/infrastructure/vault/state",
            json_attributes_topic: "nodered/infrastructure/vault/attributes",
            ...availability,
            device
        })
    },
    button("raspberry_vault_lock", "Travar cofre de senhas", "mdi:lock", "lock"),
    button("raspberry_vault_unlock", "Destravar cofre de senhas", "mdi:lock-open-variant", "unlock")
]];
