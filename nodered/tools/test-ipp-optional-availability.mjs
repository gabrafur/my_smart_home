import assert from 'node:assert/strict';
import fs from 'node:fs';
const load = name => new Function('msg', 'flow', 'node', fs.readFileSync(new URL(`functions/${name}.js`, import.meta.url), 'utf8'));
const steps = ['normalize', 'smlight'].map(name => load(`global-flow-observer-integration-${name}`));
const normalize = (msg, flow, node) => steps.reduce((current, step) => current && step(current, flow, node), msg);
const lifecycle = load('global-flow-observer-integration-lifecycle');
const copy = load('global-flow-observer-notification-copy');
const reason = 'Invalid response from API: Error occurred while communicating with IPP server.';
const node = {error(message) { throw Error(message); }, status() {}, warn() {}, log() {}};
const runCase = (domain, state, failureReason) => {
  const data = new Map([['global_observer_policy_v1', {version:1,complete:true,status_confirm_seconds:60,reminder_hours:12}]]);
  const flow = {get:key=>data.get(key),set:(key,value)=>data.set(key,value)};
  const run = (now, currentState=state) => lifecycle(normalize({_global_observer_test:true,observer_now:now,config_entries:[{entry_id:'synthetic-printer',domain,state:currentState,reason:failureReason,disabled_by:null}]},flow,node),flow,node);
  assert.equal(run(1_000_000), null);
  const alert = run(1_061_000)[0][0];
  assert.equal(run(1_062_000),null,'dedupe remains active');
  let recoveryAt = 1_063_000;
  if (domain === 'ipp' && state === 'setup_retry' && failureReason !== reason) {
    const reminderAt = 1_000_000 + 3141 * 60000;
    const reminder = run(reminderAt)[0][0];
    assert.equal(reminder.payload.integration_reminder, true);
    recoveryAt = reminderAt + 1000;
    for (const notice of [alert, reminder]) {
      const before = structuredClone(notice.payload);
      const rendered = copy(structuredClone(notice), flow, node);
      assert.deepEqual(rendered.payload, before);
      assert.equal(before.mobile_notification, true);
      assert.equal(rendered.alert.severity, 'critical');
      assert.match(rendered.alert.title, /^TESTE — Impressora:/);
      assert.match(rendered.alert.message, /O que fazer:/);
      assert.match(rendered.alert.translations.en.title, /^TESTE — Printer:/);
      assert.match(rendered.alert.translations.en.message, /What to do:/);
      assert.doesNotMatch(JSON.stringify(rendered.alert), /reautenticar|reauthenticate/i);
      if (before.integration_reminder) {
        assert.match(rendered.alert.message, /2 dias, 4 horas e 21 minutos/);
        assert.match(rendered.alert.translations.en.message, /2 days, 4 hours, and 21 minutes/);
      }
      const live = structuredClone(notice);
      live.alert.title = live.alert.title.replace(/^TESTE — /, '');
      assert.match(copy(live, flow, node).alert.title, /^Impressora:/);
    }
  }
  const recovery=run(recoveryAt,'loaded')[0][0];
  assert.equal(recovery.payload.persistent_notification_operation,'dismiss');
  assert.equal(recovery.payload.mobile_notification, !(domain === 'ipp' && state === 'setup_retry' && failureReason === reason));
  assert(!JSON.stringify(data).includes(reason));
  return alert;
};
const optional=runCase('ipp','setup_retry',reason);
runCase('ipp','setup_retry',undefined);
assert.equal(optional.payload.mobile_notification,false,'expected optional availability never sends push');
assert.equal(optional.payload.availability_reason,'optional_printer_unreachable');
assert.equal(optional.payload.availability_classification,'unknown','transport failure is not proof of power state');
assert.match(optional.alert.title,/Impressora indisponível/);
assert.match(optional.alert.message,/pode estar desligada/);
assert.doesNotMatch(optional.alert.message,/reautenticar|servidor.*falh|quebrad/i);
assert.equal(optional.payload.persistent_notification_operation,'create','diagnosis remains visible');
for (const [domain,state,text] of [['ipp','setup_error',reason],['ipp','migration_error',reason],['ipp','setup_retry','Authentication failed'],['ipp','setup_retry',undefined],['mqtt','setup_retry',reason]]) {
 const result=runCase(domain,state,text);
 assert.equal(result.payload.availability_reason,null);
 assert.equal(result.payload.mobile_notification,true,'real failures retain push');
 assert.match(result.alert.title,/Falha na integração/);
}
console.log('PASS: optional IPP transport diagnosis, failure boundaries, dedupe and recovery');

// Existing generic incident becomes diagnostic once, then deduplicates; a later auth fault alerts.
const data = new Map([['global_observer_policy_v1',{version:1,complete:true,status_confirm_seconds:60,reminder_hours:12}],['global_flow_observer_integrations_v1__test',{version:1,incidents:{printer:{entry_id:'printer',domain:'ipp',first_seen_at:1_000_000,notified_at:1_061_000}}}]]);
const flow={get:k=>data.get(k),set:(k,v)=>data.set(k,v)};
const scan=(now,text)=>lifecycle(normalize({_global_observer_test:true,observer_now:now,config_entries:[{entry_id:'printer',domain:'ipp',state:'setup_retry',reason:text}]},flow,node),flow,node);
const replaced=scan(1_062_000,reason)[0][0];
assert.equal(replaced.payload.mobile_notification,false);
assert.equal(replaced.payload.persistent_notification_operation,'create');
assert.equal(scan(1_063_000,reason),null);
assert.equal(scan(1_064_000,'Authentication failed')[0][0].payload.mobile_notification,true);
console.log('PASS: existing notice reclassification and real-failure transition');

for (const [elapsed, pt, en] of [
  [1, '1 minuto', '1 minute'],
  [59, '59 minutos', '59 minutes'],
  [60, '1 hora', '1 hour'],
  [61, '1 hora e 1 minuto', '1 hour and 1 minute'],
  [1440, '1 dia', '1 day'],
  [1501, '1 dia, 1 hora e 1 minuto', '1 day, 1 hour, and 1 minute'],
  [3862, '2 dias, 16 horas e 22 minutos', '2 days, 16 hours, and 22 minutes']
]) {
  for (const [state, reasonText] of [['setup_retry', reason], ['setup_retry', undefined], ['setup_error', reason]]) {
    const data = new Map([['global_observer_policy_v1', {version:1, complete:true, status_confirm_seconds:60, reminder_hours:12}]]);
    const flow = {get:key=>data.get(key), set:(key,value)=>data.set(key,value)};
    const run = now => lifecycle(normalize({_global_observer_test:true, observer_now:now,
      config_entries:[{entry_id:'synthetic-printer', domain:'ipp', state, reason:reasonText, disabled_by:null}]}, flow, node), flow, node);
    assert.equal(run(1_000_000), null);
    const notice = run(1_000_000 + elapsed * 60000)[0][0];
    const rendered = copy(structuredClone(notice), flow, node);
    assert.ok(rendered.alert.message.includes('há ' + pt + '.'));
    assert.ok(rendered.alert.translations.en.message.includes('for ' + en));
    assert.deepEqual(rendered.payload, notice.payload);
  }
}
console.log('IPP duration PT/EN OK');

// HP Printer replaced IPP in this house: the same printer, powered off, must not send a push.
{
  const observe = (fields) => {
    const data = new Map([['global_observer_policy_v1', {version:1, complete:true, status_confirm_seconds:60, reminder_hours:12}]]);
    const flow = {get:key=>data.get(key), set:(key,value)=>data.set(key,value)};
    const run = (now, state='setup_retry') => lifecycle(normalize({_global_observer_test:true, observer_now:now,
      config_entries:[{entry_id:'synthetic-hp', domain:'hp_printer', state, disabled_by:null, ...fields}]}, flow, node), flow, node);
    assert.equal(run(1_000_000), null);
    const notice = run(1_120_000)[0][0];
    return {notice, rendered:copy(structuredClone(notice), flow, node), recovery:run(1_180_000, 'loaded')[0][0]};
  };
  const off = observe({error_reason_translation_domain:'hp_printer', error_reason_translation_key:'update_failed'});
  assert.equal(off.notice.payload.availability_reason, 'optional_printer_unreachable');
  assert.equal(off.notice.payload.mobile_notification, false);
  assert.equal(off.recovery.payload.mobile_notification, false);
  assert.match(off.rendered.alert.message, /a impressora há 2 minutos\. Ela pode estar desligada/);
  assert.match(off.rendered.alert.translations.en.title, /Printer: unavailable/);
  for (const key of ['unverified_printer', undefined]) {
    const other = observe({error_reason_translation_domain:'hp_printer', error_reason_translation_key:key});
    assert.equal(other.notice.payload.mobile_notification, true, 'another cause keeps the push');
    assert.match(other.rendered.alert.message, /integração HP Printer/);
  }
  console.log('HP Printer optional availability OK');
}
