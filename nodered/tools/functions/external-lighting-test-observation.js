if (msg._external_command?.test_mode !== true) return null;
const expected = msg.expected_state;
const observedAt = new Date().toISOString();
const scenario = msg._external_test_scenario;
const scenarioState = scenario === 'mismatch' ? (expected === 'on' ? 'off' : 'on') : scenario === 'unknown' ? 'unknown' : null;
// route_failure: the abajur keeps a reading from before the command, as when its 'set' never reached it.
const before = new Date(Number(msg.external_issued_at) - 60000).toISOString();
const ids = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar'];
msg.payload = { test_mode: true, observations: Object.fromEntries(ids.map(id => [id,
    msg._external_test_observations?.[id] ?? (scenario === 'route_failure' && id === ids[3] ? { state: expected === 'on' ? 'off' : 'on', observed_at: before }
        : { state: id === ids[0] && scenarioState ? scenarioState : expected, observed_at: observedAt })])) };
msg._external_lighting_test = true;
return msg;
