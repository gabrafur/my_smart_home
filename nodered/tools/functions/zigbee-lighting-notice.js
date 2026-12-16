// Only component and route notices reach this gate. Keep the network channel independent.
const route = msg.zigbee_route_current;
const device = msg.zigbee_route_device ?? route?.device ?? msg.zigbee_component;
const key = 'external_lighting_mutes' + (msg._zigbee_test === true ? '__test' : '');
const mute = global.get(key, 'memoryOnly')?.[device];
if (!mute) return msg;
const opened = Date.parse(route?.first_failure_at ?? msg.zigbee_component_current?.outage_started_at);
// A delayed resolution of the same incident must not send another recovery.
if (!mute.until || opened <= mute.until) return null;
return msg;
