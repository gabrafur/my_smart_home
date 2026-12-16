// TESTE: synthetic Zigbee2MQTT messages for the last TEST command, shaped like the bridge's real ones, so they
// cross the same evidence and closing nodes. Three targets report the expected state; the abajur logs a route failure.
const last = flow.get('external_last_operation_v1__test');
if (msg._external_lighting_test !== true || !last || !['on', 'off'].includes(last.expected)) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'TESTE: rode antes o TESTE 8' });
    return null;
}
const state = last.expected.toUpperCase();
const reports = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim'].map(id =>
    ({ retain: false, _external_lighting_test: true, topic: `zigbee2mqtt/${id}`, payload: { state } }));
const failure = { retain: false, _external_lighting_test: true, topic: 'zigbee2mqtt/bridge/logging', payload: { level: 'error',
    message: `Publish 'set' 'state' to 'abajour_sala_de_estar' failed: 'Error: ZCL command 0x0000000000000000/1 genOnOff.${last.expected}({}) failed (Data request failed with error: 'NWK_NO_ROUTE')'` } };
return [[...reports, failure]];
