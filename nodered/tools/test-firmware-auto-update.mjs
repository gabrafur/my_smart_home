import assert from 'node:assert/strict';
import fs from 'node:fs';
import jsonata from 'jsonata';

// Replay the generated decisions, functions and JSONata with synthetic HA
// facts. Residential effects are terminals, never imported or executed.
const flows = JSON.parse(fs.readFileSync(process.argv[2] ?? new URL('../flows.json', import.meta.url)));
const nodes = new Map(flows.map(n => [n.id, n]));
const policy = JSON.parse(nodes.get('daily_update_inventory_parameters').rules[0].to);
assert.equal(policy.device_firmware_auto, true);
assert.equal(nodes.get('daily_update_inventory_classify').checkall, 'false');
assert.equal(nodes.get('daily_update_firmware_install').data, '{"entity_id":payload.entity_id}',
  'omit version so HA installs its current latest, not an old queued target');
assert.equal(nodes.get('daily_update_firmware_dispatch_rbe').topi, 'firmware_dedupe_topic');
const get = (obj, key) => key.split('.').reduce((v, k) => v?.[k], obj);
const set = (obj, key, value) => {
  const parts = key.split('.'); const last = parts.pop(); let dest = obj;
  for (const p of parts) dest = dest[p] ??= {};
  dest[last] = value;
};
function fixture() {
  const store = new Map(), dedupe = new Map(), effects = [], dry = [], alerts = [], protectedRoutes = [], refreshes = [], scans = [];
  const flow = { get: key => store.get(key), set: (key, value) => store.set(key, structuredClone(value)) };
  const node = { status() {}, warn() {}, error(message) { throw Error(message); } };
  async function run(start, input) {
    const queue = [[start, structuredClone(input)]]; let steps = 0;
    while (queue.length) {
      assert.ok(++steps < 300, 'firmware replay must terminate');
      const [id, msg] = queue.shift(), n = nodes.get(id); assert.ok(n, id);
      const send = (i, value) => {
        if (value) for (const target of n.wires?.[i] ?? []) queue.push([target, structuredClone(value)]);
      };
      if (id === 'daily_update_firmware_install') { effects.push(msg); continue; }
      if (id === 'daily_update_coordinator_ha_refresh') { refreshes.push(msg); continue; }
      if (id === 'daily_update_dry_run_terminal') { dry.push(msg); continue; }
      if (id === 'daily_update_coordinator_request_inventory_in') { scans.push(msg); continue; }
      if (id === 'operations_daily_firmware_automatic') {
        const event = JSON.parse(n.rules[0].to); assert.equal(event.active, false);
        assert.equal(event.reason, 'firmware_automatic_enabled'); alerts.push(event); continue;
      }
      if (id === 'operations_daily_resolved') continue;
      if (id.startsWith('operations_daily_')) {
        assert.fail(`normal automatic firmware must not ask for approval: ${id}`);
      }
      if (['daily_update_inventory_kia_out','daily_update_inventory_alexa_out','daily_update_inventory_hacs_out'].includes(id)) { protectedRoutes.push(id); continue; }
      if (id === 'daily_update_inventory_record') continue;
      if (n.type === 'inject') {
        for (const p of n.props) {
          const value = p.vt === 'jsonata' ? await jsonata(p.v).evaluate(msg) : p.vt === 'json' ? JSON.parse(p.v) : p.vt === 'bool' ? p.v === 'true' : p.v;
          set(msg, p.p, value);
        }
        send(0, msg);
      } else if (n.type === 'function') {
        const result = new Function('msg', 'node', 'flow', n.func)(msg, node, flow);
        if (Array.isArray(result)) result.forEach((out, i) => (Array.isArray(out) ? out : [out]).forEach(v => send(i, v)));
        else send(0, result);
      } else if (n.type === 'change') {
        for (const rule of n.rules) {
          assert.equal(rule.t, 'set');
          const value = rule.tot === 'json' ? JSON.parse(rule.to) : rule.tot === 'bool' ? rule.to === 'true' : rule.tot === 'jsonata' ? await jsonata(rule.to).evaluate(msg) : rule.to;
          set(msg, rule.p, value);
        }
        send(0, msg);
      } else if (n.type === 'switch') {
        const value = n.propertyType === 'jsonata' ? await jsonata(n.property).evaluate(msg) : get(msg, n.property);
        let matched = false;
        for (const [i, rule] of n.rules.entries()) {
          const match = rule.t === 'true' ? value === true : rule.t === 'false' ? value === false : rule.t === 'else' ? !matched :
            rule.t === 'eq' ? value === rule.v : rule.t === 'regex' ? new RegExp(rule.v, rule.case === false ? 'i' : '').test(value) : false;
          if (match && (!matched || n.checkall === 'true')) { matched = true; send(i, msg); }
        }
      } else if (n.type === 'rbe') {
        assert.equal(n.func, 'rbe'); assert.equal(n.septopics, true);
        const key = n.id + ':' + get(msg, n.topi), value = get(msg, n.property);
        if (msg.reset !== undefined) { dedupe.delete(n.id + ':' + get(msg,n.topi)); if(value===undefined)continue; }
        if (!dedupe.has(key) || dedupe.get(key) !== value) { dedupe.set(key, value); send(0, msg); }
      } else if (n.type === 'link out') for (const target of n.links) queue.push([target, structuredClone(msg)]);
      else if (n.type === 'link in') send(0, msg);
      else assert.fail(`unexpected real boundary: ${id} (${n.type})`);
    }
  }
  return { run, effects, dry, alerts, protectedRoutes, refreshes, scans, store };
}
const fact = (attrs = {}, entity_id = 'update.synthetic_controller') => ({
  entity_id, last_reported:new Date().toISOString(), state: 'on', attributes: { device_class: 'firmware', supported_features:1, friendly_name: 'Synthetic controller', installed_version: '1', latest_version: '2', in_progress: false, ...attrs },
});
const message = (entity, extra = {}) => ({ payload: [entity], update_policy: policy, ...extra });
for (const [entity,name,features,target] of [
    ["update.tuya_switch","Tuya",1,"ordinary"],["update.tuya_switch","Tuya",0,"hacs"],
    ["update.localtuya_firmware","Firmware",1,"hacs"],["update.tuya_vacuum_maps_firmware","Firmware",1,"hacs"],
    ["update.alexa_media_player_update","Tuya firmware",1,"alexa"],["update.kia_uvo_update","Firmware",1,"kia"],
    ["update.slzb_radio","Tuya",1,"radio"],["update.tuya_bridge","SMLIGHT",1,"radio"]
]) {
    const branch=fixture();
    await branch.run("daily_update_inventory_normalize",message(fact({friendly_name:name,supported_features:features},entity)));
    assert.equal(branch.effects.length,target==="ordinary"?1:0,entity+" cannot cross the wrong physical boundary");
    if (["hacs","alexa","kia"].includes(target)) assert.deepEqual(branch.protectedRoutes,["daily_update_inventory_"+target+"_out"]);
    if (target==="radio") assert.equal(branch.protectedRoutes.length,0);
}
for(const attrs of [{device_class:"software"},{supported_features:0},{supported_features:"1"},{supported_features:undefined}]){
  const noPermission=fixture();
  await noPermission.run("daily_update_inventory_normalize",message(fact({friendly_name:"Firmware",...attrs})));
  assert.equal(noPermission.effects.length,0,"a label alone cannot authorize firmware");
}
const current = fixture();
await current.run('daily_update_inventory_normalize', message(fact()));
assert.equal(current.effects.length, 1, 'new firmware installs automatically without daily/manual authorization');
await current.run('daily_update_inventory_normalize', message(fact()));
assert.equal(current.effects.length, 1, 'same entity/version cannot dispatch twice');
await current.run('daily_update_inventory_normalize', message(fact({ latest_version: '3' })));
assert.equal(current.effects.length, 2, 'a newly offered version is eligible');
await current.run('daily_update_inventory_normalize', message(fact({}, 'update.synthetic_other')));
assert.equal(current.effects.length, 3, 'dedupe is per entity');
await current.run('daily_update_inventory_normalize', message(fact(), { _ha_updates_test: true }));
assert.equal(current.effects.length, 3, 'dry-run never dispatches an installation');
assert.equal(current.dry.length, 1, 'test and production have separate dedupe state');
assert.ok(current.alerts.length > 0);
for (const attrs of [{ in_progress: undefined }, { in_progress: null }, { in_progress: true }, { in_progress: 0 }, { latest_version: null }, { latest_version: '' }, { latest_version: 'unknown' }, { latest_version: 'unavailable' }, { latest_version: '1' }]) {
  const f = fixture(); await f.run('daily_update_inventory_normalize', message(fact(attrs)));
  assert.equal(f.effects.length, 0, JSON.stringify(attrs));
}
for (const age of [-10000, 41 * 60000]) {
  const f = fixture(); await f.run('daily_update_inventory_normalize', message(fact(), { update_observed_at: Date.now() - age }));
  assert.equal(f.effects.length, 0, 'future and stale snapshots cannot install');
}
for(const last_reported of [undefined,null,"invalid",new Date(Date.now()+60000).toISOString(),new Date(Date.now()-41*60000).toISOString(),new Date(1000).toISOString()]){
  const f=fixture();
  await f.run("daily_update_inventory_normalize",message({...fact({friendly_name:"Tuya"},"update.tuya_switch"),last_reported}));
  assert.equal(f.effects.length,0,"stale or missing source time must block physical updates");
}
const shared = fixture(); await shared.run('daily_update_firmware_test_auto', {});
assert.equal(shared.effects.length, 0); assert.equal(shared.dry.length, 1,
  'the manual test crosses the real policy, inventory, classification, freshness, dedupe and final gate');
const protectedCase = fixture();
await protectedCase.run('daily_update_inventory_normalize', message(fact({ friendly_name: 'Kia UVO firmware' }, 'update.synthetic_kia_uvo')));
assert.equal(protectedCase.effects.length, 0); assert.equal(protectedCase.protectedRoutes.length, 1,
  'versioned Bluelink cannot also reach generic firmware installation');
for (const id of ['update.synthetic_slzb_firmware','update.synthetic_smlight_firmware','update.synthetic_coordinator_firmware']) {
  const protectedCoordinator=fixture();await protectedCoordinator.run('daily_update_inventory_normalize',message(fact({},id)));
  assert.equal(protectedCoordinator.effects.length,0,'coordinator firmware cannot use generic update.install');
}
const coordinator=fixture();
await coordinator.run('daily_update_coordinator_test_nominal',{});
assert.equal(coordinator.effects.length,0);assert.equal(coordinator.dry.length,1);
assert.equal(coordinator.dry[0].coordinator_request.stable_only,true);assert.match(coordinator.dry[0].coordinator_request.id,/^[a-f0-9]{32}$/);
for(const id of ['daily_update_coordinator_test_beta','daily_update_coordinator_test_old','daily_update_coordinator_test_no_window'])await coordinator.run(id,{});
assert.equal(coordinator.dry.length,1,'beta, downgrade and periodic inventory cannot dispatch');
await coordinator.run('daily_update_coordinator_test_reset',{});await coordinator.run('daily_update_coordinator_test_busy',{});
assert.equal(coordinator.dry.length,2,'maintenance queues an intent; the host lock serializes the actual effect');
await coordinator.run('daily_update_coordinator_test_failure',{});assert.equal(coordinator.dry.at(-1).payload.observer_kind,'domain_alert');
assert.equal(coordinator.dry.at(-1).alert.copy_kind, 'coordinator_maintenance_unconfirmed');
assert.equal(coordinator.effects.length,0,'full replay never installs firmware');
// A slow core flash returns pending first; the next run usually confirms it.
// Pending only alerts after 15 min without a later result for the same job.
{const t=Date.UTC(2026,0,1),ev=(status,reason,at)=>({id:'slow',status,reason,at});
 const slow=fixture(),pending={schema_version:1,events:[ev('pending','install_outcome_unknown',t)]};
 await slow.run('daily_update_coordinator_result',{payload:pending,_ha_updates_test:true,monitor_now:t+180000});
 assert.equal(slow.dry.length,0,'young pending is not an alert');
 await slow.run('daily_update_coordinator_result',{payload:{schema_version:1,events:[...pending.events,ev('updated','network_verified',t+160000)]},_ha_updates_test:true,monitor_now:t+240000});
 assert.equal(slow.dry.length,0,'confirmed update after pending sends nothing');
 const stuck=fixture();await stuck.run('daily_update_coordinator_result',{payload:pending,_ha_updates_test:true,monitor_now:t+15*60000});
 assert.equal(stuck.dry.at(-1)?.payload.observer_kind,'domain_alert','pending for 15 min alerts');}
// The vendor flash bypasses HA, so a verified install asks HA to re-read it
// once per job; pending or failed results never do, and TESTE stays dry.
{const ev=(id,status,entity_id='update.slzb_core_firmware')=>({id,entity_id,status,reason:'x',at:1});
 const f=fixture(),receipt=events=>({payload:JSON.stringify({schema_version:1,events})});
 await f.run('daily_update_coordinator_refresh',receipt([ev('a','pending')]));
 assert.equal(f.refreshes.length,0,'pending never refreshes HA');
 await f.run('daily_update_coordinator_refresh',receipt([ev('a','pending'),ev('a','updated'),ev('b','failed')]));
 assert.deepEqual(f.refreshes.map(m=>m.payload),[{entity_id:'update.slzb_core_firmware'}],'verified install refreshes HA once');
 await f.run('daily_update_coordinator_refresh',receipt([ev('a','pending'),ev('a','updated'),ev('b','failed')]));
 assert.equal(f.refreshes.length,1,'the same receipt is not replayed every minute');
 await f.run('daily_update_coordinator_refresh',receipt([ev('c','updated','update.bad entity')]));
 assert.equal(f.refreshes.length,1,'malformed entity ids are ignored');
 await f.run('daily_update_coordinator_test_refresh',{});
 assert.equal(f.refreshes.length,1,'TESTE never calls HA');assert.equal(f.dry.at(-1).payload.entity_id,'update.synthetic_slzb_coordinator');}
console.log('Firmware automatic latest: real generated decisions, freshness, in-progress, dedupe, protected integrations and full dry-run passed.');

const independent=fixture(),now=Date.now(),stable={entity_id:'update.synthetic_slzb_coordinator',installed_version:'20240101',latest_version:'20260101',is_stable:true,observed_at:now};
const stableFacts={schema_version:1,observed_at:now,last_good_available:true,firmware_inventory:{schema_version:1,observed_at:now,updates:[stable]}};
await independent.run('daily_update_inventory_normalize',message({...fact({latest_version:'v9.0.0.dev0'},stable.entity_id),state:'off'},{_ha_updates_test:true,_update_apply_authorized:true,monitor_now:now,coordinator_test_facts:stableFacts}));
assert.equal(independent.dry.filter(m=>m.coordinator_request).length,1,'stable vendor facts remain visible when HA selected a beta or skipped update');assert.equal(independent.dry.find(m=>m.coordinator_request).coordinator_request.target_version,'20260101');
for(const facts of [{...stableFacts,firmware_inventory:{...stableFacts.firmware_inventory,observed_at:now-2400001}},{...stableFacts,firmware_inventory:null}]){
 const f=fixture();await f.run('daily_update_inventory_normalize',message(fact({},stable.entity_id),{_ha_updates_test:true,_update_apply_authorized:true,monitor_now:now,coordinator_test_facts:facts}));assert.equal(f.dry.filter(m=>m.coordinator_request).length,0,'missing or stale vendor facts fail closed');
}

// On-demand coordinator request (dashboard or Eva pressing the input_button): authorizes the coordinator path only,
// for 40 minutes and once per entity; every later gate is the daily one and TEST ends in the shared dry-run.
{
  const f = fixture();
  await f.run('daily_update_coordinator_test_no_window', {});
  assert.equal(f.dry.filter(m => m.coordinator_request).length, 0, 'without a request the periodic inventory stays blocked');
  await f.run('daily_update_coordinator_test_request', {});
  assert.equal(f.dry.filter(m => m.coordinator_request).length, 1, 'one request reaches the final gate in dry-run');
  assert.equal(f.effects.length, 0);
  assert.deepEqual(f.store.get('coordinator_manual_authorization_v1__test').used_for, ['update.synthetic_slzb_coordinator']);
  assert.equal(f.store.get('coordinator_manual_authorization_v1'), undefined, 'TEST never writes the production authorization');
  await f.run('daily_update_coordinator_test_request_repeat', {});
  assert.equal(f.dry.filter(m => m.coordinator_request).length, 1, 'a second press within 10 minutes is ignored');
  await f.run('daily_update_coordinator_test_no_window', {});
  assert.equal(f.dry.filter(m => m.coordinator_request).length, 1, 'the authorization is used once per entity');
  await f.run('daily_update_coordinator_test_request_reset', {});
  assert.equal(f.store.get('coordinator_manual_authorization_v1__test'), undefined);

  const p = fixture(), now = Date.now();
  await p.run('daily_update_coordinator_request_authorize', {pressed_state: new Date(now - 600000).toISOString(), monitor_now: now});
  assert.equal(p.scans.length, 0, 'a stale or replayed press is ignored');
  await p.run('daily_update_coordinator_request_authorize', {pressed_state: new Date(now).toISOString(), monitor_now: now});
  assert.equal(p.scans.length, 1);
  assert.deepEqual([p.scans[0].payload.source, p.scans[0]._update_apply_authorized], ['coordinator_request', false],
    'the inventory scan does not authorize any other update class');
  const auth = p.store.get('coordinator_manual_authorization_v1');
  assert.equal(auth.expires_at - auth.requested_at, 2400000);
  await p.run('daily_update_coordinator_request_authorize', {pressed_state: new Date(now).toISOString(), monitor_now: now + 60000});
  assert.equal(p.scans.length, 1, 'production requests are also spaced by 10 minutes');
  // A production coordinator inventory message within the window passes the daily gate exactly once.
  const n = nodes.get('daily_update_coordinator_pending');
  const flow = {get: key => p.store.get(key), set: (key, value) => p.store.set(key, structuredClone(value))};
  const first = new Function('msg', 'node', 'flow', n.func)({payload: {entity_id: 'update.slzb_core_firmware'}, monitor_now: now + 1000}, {}, flow);
  const again = new Function('msg', 'node', 'flow', n.func)({payload: {entity_id: 'update.slzb_core_firmware'}, monitor_now: now + 2000}, {}, flow);
  const late = new Function('msg', 'node', 'flow', n.func)({payload: {entity_id: 'update.slzb_zigbee_firmware'}, monitor_now: now + 2400001}, {}, flow);
  assert.deepEqual([first.coordinator_manual_authorized, again.coordinator_manual_authorized, late.coordinator_manual_authorized], [true, undefined, undefined]);
  assert.equal(nodes.get('daily_update_coordinator_request_button').entities.entity[0], 'input_button.zigbee_coordenador_atualizar_firmware');
}
console.log('Coordinator on-demand request: one spaced authorization, coordinator only, once per entity, same gates and dry-run.');
