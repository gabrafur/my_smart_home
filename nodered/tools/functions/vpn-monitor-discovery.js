const availability = {
    availability_topic: "nodered/status",
    payload_available: "online",
    payload_not_available: "offline"
};
const device = {
    identifiers: ["node_red_vpn_monitoring"],
    name: "Monitoramento de VPN",
    manufacturer: "Node-RED",
    model: "Disponibilidade de túneis privados"
};
const VPNS = [["vpn_primary", "Conexão VPN principal", "Estado da VPN principal"],
    ["vpn_backup", "Conexão VPN reserva", "Estado da VPN reserva"]];
return [VPNS.flatMap(([role, connection, state]) => {
    const base = `nodered/infrastructure/vpn/${role}`;
    return [
        {
            topic: `homeassistant/binary_sensor/${role}_connection/config`,
            payload: JSON.stringify({
                name: connection,
                object_id: `${role}_connection`,
                default_entity_id: `binary_sensor.${role}_connection`,
                unique_id: `node_red_${role}_connection`,
                device_class: "connectivity",
                state_topic: `${base}/connection`,
                json_attributes_topic: `${base}/attributes`,
                payload_on: "ON",
                payload_off: "OFF",
                ...availability,
                device
            })
        },
        {
            topic: `homeassistant/sensor/${role}_connection_state/config`,
            payload: JSON.stringify({
                name: state,
                object_id: `${role}_connection_state`,
                default_entity_id: `sensor.${role}_connection_state`,
                unique_id: `node_red_${role}_connection_state`,
                icon: "mdi:vpn",
                entity_category: "diagnostic",
                state_topic: `${base}/state`,
                json_attributes_topic: `${base}/attributes`,
                ...availability,
                device
            })
        }
    ];
})];
