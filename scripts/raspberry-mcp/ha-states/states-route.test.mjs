import assert from 'node:assert/strict';
import fs from 'node:fs';
import {makeStatesRoute, statesDescriptors, READ_DOMAINS, readEventReceipt} from './states-route.mjs';

const priorCalls=[];
const prior=async(q)=>{priorCalls.push(q);return q.method==='tools/list'?{jsonrpc:'2.0',id:q.id,result:{tools:[{name:'x'},{name:'ha_lights_read'}]}}:{jsonrpc:'2.0',id:q.id,result:{ok:true}};};
const sent=[],audited=[];
const route=makeStatesRoute(prior,async r=>{sent.push(r);return {state:'observed',entities:[],collection_error:null};},row=>audited.push(row));

const list=await route({jsonrpc:'2.0',id:1,method:'tools/list'});
assert.deepEqual(list.result.tools.map(t=>t.name),['x','ha_lights_read','ha_states_read','ha_history_read','zigbee_devices_read','nodered_flow_errors_read','incident_timeline_read','infrastructure_read','events_delivery_receipt_read','collector_recovery','household_status_read']);
assert.equal(statesDescriptors[0].annotations.readOnlyHint,true);

// The nightly policy is Root-side; the route only admits readable domains, and every
// entity of the seed policy fits its pattern.
const policy=JSON.parse(fs.readFileSync(new URL('./policy.json',import.meta.url)));
const pattern=new RegExp(statesDescriptors[0].inputSchema.properties.entity_id.anyOf[0].pattern);
for(const id of Object.keys(policy.entities))assert.ok(pattern.test(id),id);
for(const forbidden of ['alarm_control_panel.security_panel','lock.vehicle_primary_door_lock','switch.rele_acionador_portao','person.resident_primary','device_tracker.resident_primary_location'])
 assert.ok(!pattern.test(forbidden),forbidden);
assert.deepEqual(READ_DOMAINS,statesDescriptors[0].inputSchema.properties.domain.anyOf[0].enum);

const all=await route({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',entity_id:null}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry'}});
assert.equal(all.result.isError,false);
await route({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',entity_id:'sensor.raspberry_pi_load_5m'}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',entity_id:'sensor.raspberry_pi_load_5m'}});

await route({jsonrpc:'2.0',id:31,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',domain:'weather',search:'Casa',entity_id:null}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',domain:'weather',search:'Casa'}});

for(const a of [{host:'raspberry',entity_id:'alarm_control_panel.security_panel'},{host:'raspberry',domain:'switch'},{host:'raspberry',domain:'light'},
  {host:'raspberry',entity_id:'switch.lampada_varanda',search:'x'},{host:'raspberry',entity_ids:['light.sala'],offset:0},{host:'raspberry',entity_id:'cover.garagem'},
  {host:'raspberry',entity_id:'person.resident_primary'},{host:'raspberry',domain:'device_tracker'},{host:'raspberry',search:'a;b'},
  {host:'raspberry',service:'turn_on'},{host:'other'},null,[]]){
 const r=await route({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'ha_states_read',arguments:a}});
 assert.equal(r.error.message,'registered_entity_parameters_refused');
}
assert.equal(sent.length,3);
assert.deepEqual(audited.map(r=>r.success),[true,true,true]);

const down=makeStatesRoute(prior,async()=>{throw Error('x')});
const d=await down({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry'}}});
assert.equal(d.result.structuredContent.collection_error,'states_route_unavailable');
assert.equal(d.result.isError,true);

await route({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'ha_light_set',arguments:{}}});
assert.equal(priorCalls.at(-1).params.name,'ha_light_set');
await route({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',entity_ids:['sensor.raspberry_pi_load_5m'],offset:0,page_size:300}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',entity_ids:['sensor.raspberry_pi_load_5m'],offset:0,page_size:300}});
for(const a of [{host:'raspberry',page_size:301},{host:'raspberry',entity_ids:[]},{host:'raspberry',entity_ids:['person.resident_primary']},{host:'raspberry',entity_ids:['sensor.a','sensor.a']},{host:'raspberry',offset:-1}]){
 const r=await route({jsonrpc:'2.0',id:8,method:'tools/call',params:{name:'ha_states_read',arguments:a}});
 assert.equal(r.error.message,'registered_entity_parameters_refused',JSON.stringify(a));
}
// Zigbee lights/switches pass by exact id only; the broker checks the registry binding and denials.
await route({jsonrpc:'2.0',id:71,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',entity_id:'switch.lampada_varanda'}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',entity_id:'switch.lampada_varanda'}});
await route({jsonrpc:'2.0',id:72,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',entity_ids:['light.sala','sensor.raspberry_pi_load_5m']}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',entity_ids:['light.sala','sensor.raspberry_pi_load_5m']}});
assert.match(statesDescriptors[0].description,/never listed/);
// Coverage view: any domain and status filter, never with ids; status only with the view.
await route({jsonrpc:'2.0',id:73,method:'tools/call',params:{name:'ha_states_read',arguments:{host:'raspberry',view:'coverage',domain:'climate',status:'unavailable'}}});
assert.deepEqual(sent.at(-1),{name:'ha_states_read',arguments:{host:'raspberry',view:'coverage',domain:'climate',status:'unavailable'}});
for(const a of [{host:'raspberry',view:'other'},{host:'raspberry',status:'observed'},{host:'raspberry',domain:'climate'},
  {host:'raspberry',view:'coverage',entity_id:'sensor.raspberry_pi_load_5m'},{host:'raspberry',view:'coverage',domain:'Climate'}]){
 const r=await route({jsonrpc:'2.0',id:74,method:'tools/call',params:{name:'ha_states_read',arguments:a}});
 assert.equal(r.error.message,'registered_entity_parameters_refused',JSON.stringify(a));
}
console.log('states route: 10 groups passed');

const history = {host:'raspberry',entity_id:'sensor.raspberry_pi_load_5m',days:7,page_size:25};
const requestHistory = arguments_ => route({jsonrpc:'2.0',id:9,method:'tools/call',
 params:{name:'ha_history_read',arguments:arguments_}});
assert.equal((await requestHistory(history)).result.isError,false);
assert.deepEqual(sent.at(-1),{name:'ha_history_read',arguments:history});
assert.equal((await requestHistory({...history,entity_id:'switch.kws_306wf_t1'})).result.isError,false,'past of the house meter switch is readable');
for (const args of [{...history,days:8},{...history,offset:1},{...history,entity_id:'person.resident_primary'},{...history,entity_id:'switch.rele_acionador_portao'}]) {
 assert.equal((await requestHistory(args)).error.message,'registered_entity_parameters_refused');
}

const diagnostics = makeStatesRoute(prior, undefined, undefined,
 async request => ({state:'observed', received:request.name}));
const diagnostic = (name, arguments_) => diagnostics({id:10,method:'tools/call',params:{name,arguments:arguments_}});
assert.equal((await diagnostic('zigbee_devices_read',{host:'raspberry',device:'synthetic_router',view:'logs'}))
 .result.structuredContent.received,'zigbee_devices_read');
assert.equal((await diagnostic('zigbee_devices_read',{host:'raspberry',view:'logs'})).error.code,-32602);
assert.equal((await diagnostic('nodered_flow_errors_read',{host:'raspberry',view:'logs'})).error.code,-32602);

const historyUnavailable = makeStatesRoute(prior, async()=>({
 state:'unavailable',collection_error:'recorder_unavailable',
}));
const unavailableResult = await historyUnavailable({jsonrpc:'2.0',id:11,method:'tools/call',
 params:{name:'ha_history_read',arguments:history}});
assert.equal(unavailableResult.result.isError,false);
assert.equal(unavailableResult.result.structuredContent.collection_error,'recorder_unavailable');

// Event receipt: the registered worker refuses delivery_receipt, so the latest batch comes from its status.
{
  const id='a'.repeat(64),other='b'.repeat(64);
  const latest={batch_id:id,dispatch_state:'webhook_accepted',coverage:['same_authenticated_principal_only']};
  const calls=[];
  const worker=(receipt,status)=>async q=>{calls.push(q.method);return q.method==='delivery_receipt'?receipt:status;};
  const refused={ok:false,error:'event_request_refused',automatic_retry:false};
  const status={ok:true,result:{latest_delivery_receipt:latest}};
  const r=await readEventReceipt(id,worker(refused,status));
  assert.equal(r.batch_id,id);
  assert.deepEqual(r.coverage,['same_authenticated_principal_only','served_from_latest_status_receipt']);
  assert.deepEqual(calls,['delivery_receipt','status']);
  const old=await readEventReceipt(other,worker(refused,status));
  assert.deepEqual(old,{state:'unknown',collection_error:'delivery_receipt_batch_not_latest',coverage:['latest_batch_only_registered_worker_has_no_receipt_route']});
  const direct={ok:true,result:{batch_id:other,dispatch_state:'webhook_accepted'}};
  assert.equal((await readEventReceipt(other,worker(direct,status))).batch_id,other);
  await assert.rejects(readEventReceipt(id,worker({ok:false,error:'forbidden'},status)),/invalid_event_receipt/);
  await assert.rejects(readEventReceipt(id,worker(refused,{ok:false,error:'x'})),/invalid_event_receipt/);
}
console.log('event receipt fallback ok');
