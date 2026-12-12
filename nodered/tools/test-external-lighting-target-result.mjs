// Per-target result of the exterior lighting command: Zigbee2MQTT evidence, closing once (all answered, deadline,
// restart), a deduplicated radio-failure notice, its dismissal, and the canvas wiring. No device or network is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';

const source = name => fs.readFileSync(new URL(`./functions/${name}.js`, import.meta.url), 'utf8');
const targets = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar'];
const route = id => `Publish 'set' 'state' to '${id}' failed: 'Error: ZCL command 0x0000000000000000/1 genOnOff.on({}) failed (Data request failed with error: 'NWK_NO_ROUTE')'`;

function harness() {
    let now = 1_800_000_000_000;
    class Clock extends Date { static now() { return now; } }
    const memory = new Map(), persistent = new Map(), errors = [];
    const select = store => store === 'persistent' ? persistent : memory;
    const flow = { get: (key, store) => select(store).get(key), set: (key, value, store) => select(store).set(key, value) };
    const node = { error: (...args) => errors.push(args), warn: () => {}, status: () => {} };
    const build = name => {
        const fn = vm.runInNewContext(`(function(msg,node,flow,global){${source(name)}\n})`,
            { Date: Clock, Number, Object, String, RegExp, JSON, Math, Array });
        return msg => fn(msg, node, flow, {});
    };
    const allowed = build('external-lighting-command-allowed');
    const policy = { confirmation_settle_seconds: 5, confirmation_window_seconds: 60 };
    const command = (id, testMode = false, expected = 'on', source = 'sunset', recoveryConfirmed = false) => {
        const msg = { _msgid: id, expected_state: expected, source, external_lighting_recovery_confirmed: recoveryConfirmed,
            _external_command: { test_mode: testMode, policy } };
        assert.equal(allowed(msg), msg);
        return msg;
    };
    return { flow, persistent, memory, errors, command, evidence: build('external-lighting-target-evidence'),
        deadline: build('external-lighting-target-deadline'), close: build('external-lighting-target-close'),
        announcement: build('external-lighting-sunset-announcement'), dryRun: build('external-lighting-dry-run'),
        validateAlexa: build('notification-hub-alexa-validate'),
        catalog: build('external-lighting-incident-catalog'),
        confirm: build('external-lighting-confirmation-message'), synth: build('external-lighting-target-test-evidence'),
        advance: ms => { now += ms; }, now: () => now };
}
const report = (id, state = 'ON') => ({ topic: `zigbee2mqtt/${id}`, payload: { state } });
const failure = id => ({ topic: 'zigbee2mqtt/bridge/logging', payload: { level: 'error', message: route(id) } });

test('three reports and one route failure close the result early with one failure notice and no command', () => {
    const h = harness(), cmd = h.command('op-a');
    h.advance(1500);
    for (const id of targets.slice(0, 3)) assert.equal(h.evidence(report(id)), null);
    assert.equal(h.evidence({ ...report('outro_dispositivo') }), null, 'other devices are ignored');
    assert.equal(h.evidence({ ...report('lampada_varanda', 'OFF'), retain: true }), null, 'retained messages are ignored');
    const done = h.evidence(failure('abajour_sala_de_estar'));
    assert.deepEqual(JSON.parse(JSON.stringify(done)), { _external_lighting_test: false, external_close_reason: 'all_targets_concluded', external_operation_id: 'op-a' });
    const [alert, speech] = h.close(done);
    const result = h.persistent.get('external_operation_result_v1');
    assert.equal(result.outcome, 'target_failure');
    assert.equal(result.command_repeated, false);
    assert.deepEqual(result.targets.map(t => t.verdict), ['confirmed', 'confirmed', 'confirmed', 'failed']);
    assert.equal(result.targets[3].failure_code, 'nwk_no_route');
    assert.equal(h.persistent.get('external_pending_v1'), null, 'the expectation no longer looks open');
    assert.equal(h.persistent.get('external_confirmation_expectation_v2').status, 'closed_by_target_result');
    assert.equal(alert.payload.observer_kind, 'external_lighting_target_failure');
    assert.equal(alert.payload.incident_key, 'exterior_light_targets');
    assert.match(alert.alert.message, /abajur \(sem rota na rede Zigbee\) não confirmou/);
    assert.match(alert.alert.message, /O comando não foi repetido/);
    const copy = h.catalog(alert).alert;
    assert.equal(copy.severity, 'warning');
    assert.match(copy.translations.en.message, /living-room lamp \(no Zigbee route\)/);
    assert.match(copy.translations.en.message, /The command was not repeated/);
    assert.equal(alert._global_observer_test, false);
    const text = h.announcement(speech).notify_text;
    assert.match(text, /O acendimento foi confirmado para a luz da varanda, as luzes da garagem e os refletores do jardim\./);
    assert.match(text, /Houve falha no comando para o abajur da sala\.$/);
    // Closing is once per operation: the deadline after an early close does nothing.
    const late = h.deadline(cmd);
    h.advance(late.delay);
    assert.equal(h.close(late), null);
    assert.equal(h.evidence(report('abajour_sala_de_estar')), null, 'no evidence after the result closed');
    assert.equal(h.errors.length, 0);
});

test('the deadline announces missing sunset reports, while the Zigbee incident stays silent', () => {
    const h = harness(), cmd = h.command('op-b');
    const wait = h.deadline(cmd);
    assert.equal(wait.delay, 60_000);
    h.advance(6000);
    h.confirm({ ...cmd, payload: { observations: Object.fromEntries(targets.map((id, i) => [id,
        { state: 'on', observed_at: new Date(i < 2 ? h.now() - 1 : h.now() - 600_000).toISOString() }])) } });
    assert.ok(h.persistent.get('external_pending_v1'), 'stale reports keep the HA expectation open');
    h.advance(54_000);
    const [alert, speech] = h.close(wait);
    assert.equal(alert, null);
    assert.match(h.announcement(speech).notify_text, /Fiquei sem confirmação para os refletores do jardim e o abajur da sala\.$/);
    const result = h.persistent.get('external_operation_result_v1');
    assert.equal(result.close_reason, 'deadline');
    assert.deepEqual(result.targets.map(t => t.reason), ['home_assistant_fresh_report_matches', 'home_assistant_fresh_report_matches',
        'no_zigbee_or_fresh_home_assistant_report_in_window', 'no_zigbee_or_fresh_home_assistant_report_in_window']);
    assert.equal(result.outcome, 'partial_evidence');
    assert.equal(result.notice, 'none');
    assert.equal(h.persistent.get('external_pending_v1'), null);
});

test('the sunset result announces full confirmation once and suppresses the earlier HA announcement', () => {
    const h = harness(), cmd = h.command('sunset-fresh');
    const wait = h.deadline(cmd);
    h.advance(6000);
    const observed_at = new Date(h.now()).toISOString();
    const [earlySpeech] = h.confirm({ ...cmd, source: 'state_reconciliation', payload: { observations: Object.fromEntries(
        targets.map(id => [id, { state: 'on', observed_at }])) } });
    assert.equal(earlySpeech, null);
    h.advance(54_000);
    const [alert, speech] = h.close(wait);
    assert.equal(alert, null);
    assert.equal(h.announcement(speech).notify_text, 'Pôr do sol. A iluminação externa foi ligada.');
    assert.equal(h.close(wait), null);
});

test('opposite and missing states stay distinct, even when no target confirms sunset', () => {
    const h = harness(), cmd = h.command('sunset-none');
    h.advance(6000);
    h.evidence(report(targets[0], 'OFF'));
    h.evidence(failure(targets[3]));
    const close = h.deadline(cmd);
    h.advance(close.delay);
    const [, speech] = h.close(close);
    const text = h.announcement(speech).notify_text;
    assert.match(text, /Nenhuma luz teve o acendimento confirmado\./);
    assert.match(text, /Houve falha no comando para o abajur da sala\./);
    assert.match(text, /Foi informado o estado desligado para a luz da varanda\./);
    assert.match(text, /Fiquei sem confirmação para as luzes da garagem e os refletores do jardim\.$/);
});

test('every per-target verdict combination fits the Alexa hub contract', () => {
    const h = harness();
    const verdicts = ['confirmed', 'failed', 'mismatch', 'no_report'];
    const combinations = targets.reduce(rows => rows.flatMap(row => verdicts.map(verdict => [...row, verdict])), [[]]);
    for (const states of combinations) {
        const { notify_text } = h.announcement({ external_sunset_result: {
            outcome: states.every(state => state === 'confirmed') ? 'all_confirmed' : 'partial_evidence',
            targets: targets.map((id, index) => ({ id, verdict: states[index] }))
        } });
        const [valid, error] = h.validateAlexa({ payload: notify_text,
            notification: { source: 'iluminacao_externa', mode: 'announce', targets: ['voice_assistant_primary'] } });
        assert.ok(valid, notify_text);
        assert.equal(error, null);
    }
});

test('manual and recovery commands retain their own announcements and sunrise reconciliation stays quiet', () => {
    for (const [source, recoveryConfirmed, expected] of [
        ['manual', false, 'on'], ['sunset', true, 'on'], ['sunrise', false, 'off']
    ]) {
        const h = harness(), cmd = h.command('non-sunset', false, expected, source, recoveryConfirmed);
        const wait = h.deadline(cmd);
        h.advance(6000);
        const observed_at = new Date(h.now()).toISOString();
        const [earlySpeech] = h.confirm({ ...cmd, source: 'state_reconciliation', payload: { observations: Object.fromEntries(
            targets.map(id => [id, { state: expected, observed_at }])) } });
        assert.equal(Boolean(earlySpeech), source !== 'sunrise');
        h.advance(wait.delay - 6000);
        assert.equal(h.close(wait), null);
    }
});

test('a replaced command and evidence outside the window are ignored', () => {
    const h = harness(), first = h.command('op-c');
    const firstDeadline = h.deadline(first);
    h.advance(2000);
    h.command('op-d');
    h.advance(58_000);
    assert.equal(h.close(firstDeadline), null, 'the deadline of a replaced command does not close the new one');
    assert.equal(h.persistent.get('external_operation_result_v1'), undefined);
    h.advance(3000);
    assert.equal(h.evidence(failure('abajour_sala_de_estar')), null, 'after the window');
    assert.equal(h.persistent.get('external_target_evidence_v1'), undefined);
});

test('the same failure again is deduplicated; targets confirmed later dismiss the notice', () => {
    const h = harness();
    const run = (id, abajur) => {
        h.command(id); h.advance(1000);
        for (const t of targets.slice(0, 3)) h.evidence(report(t));
        const done = h.evidence(abajur === 'fail' ? failure('abajour_sala_de_estar') : report('abajour_sala_de_estar'));
        const out = h.close(done); h.advance(3_600_000); return out;
    };
    assert.equal(run('op-e', 'fail')[0].payload.persistent_notification_operation, 'create');
    const [duplicate, speech] = run('op-f', 'fail');
    assert.equal(duplicate, null);
    assert.ok(speech, 'a separate sunset command speaks even when the technical notice is deduplicated');
    assert.equal(h.persistent.get('external_operation_result_v1').notice, 'duplicate_of_open_incident');
    const [dismiss] = run('op-g', 'ok');
    assert.deepEqual([dismiss.payload.persistent_notification_operation, dismiss.payload.mobile_notification,
        dismiss.payload.persistent_incident_kind], ['dismiss', false, 'external_lighting_target_failure']);
    assert.equal(h.persistent.get('external_target_incident_v1').open, false);
    assert.equal(run('op-h', 'ok')[0], null, 'no second dismissal');
});

test('restart closes a window from the previous runtime but never a live one', () => {
    const h = harness();
    h.command('op-i');
    assert.equal(h.close({ external_close_reason: 'runtime_restarted' }), null, 'live window keeps its own deadline');
    h.memory.delete('external_confirmation_epoch_v2');
    assert.equal(h.close({ external_close_reason: 'runtime_restarted' }), null, 'restart never speaks');
    assert.equal(h.persistent.get('external_operation_result_v1').close_reason, 'runtime_restarted');
    // A record written before expires_at existed (legacy) also closes, with no evidence and no notice.
    const legacy = harness();
    legacy.persistent.set('external_last_operation_v1', { version: 1, operation_id: 'legacy', issued_at: legacy.now() - 16_000_000, expected: 'on', trigger: 'sunset' });
    legacy.persistent.set('external_pending_v1', { version: 2, operation_id: 'legacy' });
    assert.equal(legacy.close({ external_close_reason: 'runtime_restarted' }), null);
    assert.equal(legacy.persistent.get('external_operation_result_v1').outcome, 'partial_evidence');
    assert.equal(legacy.persistent.get('external_pending_v1'), null);
    // A command issued before the durable record existed is only in the pending expectation: it closes too.
    const pendingOnly = harness();
    pendingOnly.persistent.set('external_pending_v1', { version: 2, expected: 'on', issued_at: pendingOnly.now() - 16_000_000,
        expires_at: pendingOnly.now() - 15_940_000, operation_id: 'pending-only', runtime_epoch: 'old' });
    assert.equal(pendingOnly.close({ external_close_reason: 'runtime_restarted' }), null);
    const closed = pendingOnly.persistent.get('external_operation_result_v1');
    assert.deepEqual([closed.operation_id, closed.close_reason, closed.trigger], ['pending-only', 'runtime_restarted', null]);
    assert.equal(pendingOnly.persistent.get('external_pending_v1'), null);
    assert.equal(pendingOnly.close({ external_close_reason: 'runtime_restarted' }), null, 'closes once');
    // An older durable record never hides a newer pending command.
    const mixed = harness();
    mixed.persistent.set('external_last_operation_v1', { version: 1, operation_id: 'older', issued_at: mixed.now() - 90_000_000, expected: 'off', expires_at: mixed.now() - 89_940_000 });
    mixed.persistent.set('external_pending_v1', { version: 2, operation_id: 'newer', expected: 'on', issued_at: mixed.now() - 1_000_000, expires_at: mixed.now() - 940_000 });
    mixed.close({ external_close_reason: 'runtime_restarted' });
    assert.equal(mixed.persistent.get('external_operation_result_v1').operation_id, 'newer');
});

test('TEST evidence crosses the same nodes with separate keys and ends in a test alert', () => {
    const h = harness();
    assert.equal(h.synth({ _external_lighting_test: true }), null, 'needs a TEST command first');
    h.command('op-test', true);
    const [messages] = h.synth({ _external_lighting_test: true });
    assert.equal(messages.length, 4);
    let done = null;
    for (const m of messages) done = h.evidence(m) ?? done;
    const [alert, speech] = h.close(done);
    assert.equal(alert._global_observer_test, true);
    assert.equal(alert.payload.test_mode, true);
    assert.equal(h.memory.get('external_operation_result_v1__test').outcome, 'target_failure');
    assert.equal(h.persistent.get('external_operation_result_v1'), undefined, 'production untouched');
    assert.equal(h.persistent.get('external_target_incident_v1'), undefined);
    h.dryRun(h.announcement(speech));
    const dry = h.memory.get('external_lighting_last_dry_run_v1');
    assert.deepEqual([dry.reason, dry.simulated, dry.dispatched, dry.alexa_called], ['sunset_announcement', true, false, false]);
    assert.match(dry.announcement, /Houve falha no comando para o abajur da sala\./);
});

test('canvas: the command path schedules the deadline, Zigbee2MQTT feeds the record and alerts reach the central channel', () => {
    const flows = JSON.parse(fs.readFileSync(process.argv[2] ?? new URL('../flows.json', import.meta.url), 'utf8'));
    const by = new Map(flows.map(n => [n.id, n]));
    const node = id => { assert.ok(by.has(id), id); return by.get(id); };
    assert.ok(node('external_visual_command_allowed').wires[0].includes('external_confirmation_deadline_out'));
    assert.deepEqual(node('external_confirmation_deadline_out').links, ['external_confirmation_deadline_in']);
    assert.deepEqual(node('external_confirmation_deadline').wires, [['external_confirmation_deadline_wait']]);
    assert.equal(node('external_confirmation_deadline_wait').pauseType, 'delayv');
    assert.deepEqual(node('external_confirmation_target_reports').topic, 'zigbee2mqtt/+');
    assert.deepEqual(node('external_confirmation_target_failures').topic, 'zigbee2mqtt/bridge/logging');
    for (const id of ['external_confirmation_target_reports', 'external_confirmation_target_failures', 'external_confirmation_test_evidence'])
        assert.deepEqual(node(id).wires, [['external_confirmation_target_evidence']]);
    assert.equal(node('external_confirmation_restart_close').once, true);
    assert.deepEqual(node('external_confirmation_target_close').wires, [['external_confirmation_target_alert_catalog'],
        ['external_confirmation_sunset_result_out']]);
    assert.deepEqual(node('external_confirmation_target_alert_catalog').wires, [['external_confirmation_target_alert_out']]);
    assert.ok(node('global_observer_alert_to_dispatch_in').links.includes('external_confirmation_target_alert_out'));
    // No new path may publish to a device: nothing in group 4 wires to an mqtt out.
    const group = node('external_confirmation_target_group').nodes;
    for (const id of group) for (const wire of node(id).wires ?? []) for (const to of wire) assert.notEqual(by.get(to)?.type, 'mqtt out');
    assert.ok(node('external_confirmation_target_close').func.includes("command_repeated: false"));
    assert.deepEqual(node('external_confirmation_sunset_result_out').links, ['external_confirmation_sunset_result_in']);
    assert.deepEqual(node('external_confirmation_sunset_result_in').wires, [['external_confirmation_sunset_announcement']]);
    assert.deepEqual(node('external_confirmation_sunset_gate').wires,
        [['external_confirmation_sunset_dry_out'], ['external_confirmation_sunset_alexa_out']]);
    assert.deepEqual(node('external_confirmation_sunset_dry_out').links, ['external_visual_dry_in']);
    assert.deepEqual(node('external_confirmation_sunset_alexa_out').links, ['external_visual_alexa_in']);
});
