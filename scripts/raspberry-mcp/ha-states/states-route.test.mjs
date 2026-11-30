import assert from 'node:assert/strict';
import fs from 'node:fs';
import {makeStatesRoute, statesDescriptors, READ_DOMAINS} from './states-route.mjs';

const priorCalls=[];
const prior=async(q)=>{priorCalls.push(q);return q.method==='tools/list'?{jsonrpc:'2.0',id:q.id,result:{tools:[{name:'x'},{name:'ha_lights_read'}]}}:{jsonrpc:'2.0',id:q.id,result:{ok:true}};};
const sent=[],audited=[];
const route=makeStatesRoute(prior,async r=>{sent.push(r);return {state:'observed',entities:[],collection_error:null};},row=>audited.push(row));

const list=await route({jsonrpc:'2.0',id:1,method:'tools/list'});
assert.deepEqual(list.result.tools.map(t=>t.name),['x','ha_lights_read','ha_states_read','ha_history_read','zigbee_devices_read','nodered_flow_errors_read','incident_timeline_read','infrastructure_read','events_delivery_receipt_read']);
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

for(const a of [{host:'raspberry',entity_id:'alarm_control_panel.security_panel'},{host:'raspberry',entity_id:'switch.rele_acionador_portao'},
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
console.log('states route: 8 groups passed');

const history = {host:'raspberry',entity_id:'sensor.raspberry_pi_load_5m',days:7,page_size:25};
const requestHistory = arguments_ => route({jsonrpc:'2.0',id:9,method:'tools/call',
 params:{name:'ha_history_read',arguments:arguments_}});
assert.equal((await requestHistory(history)).result.isError,false);
assert.deepEqual(sent.at(-1),{name:'ha_history_read',arguments:history});
for (const args of [{...history,days:8},{...history,offset:1},{...history,entity_id:'person.resident_primary'}]) {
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
