return [[{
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
        availability_topic: "nodered/status",
        payload_available: "online",
        payload_not_available: "offline",
        device: {
            identifiers: ["node_red_vault_monitoring"],
            name: "Monitoramento do cofre",
            manufacturer: "Node-RED",
            model: "Cofre de senhas no Raspberry"
        }
    })
}]];
