import assert from 'node:assert/strict';
import {makeChainRoute, chainDescriptors, validChainArgs} from './chain-route.mjs';

const prior=async q=>q.method==='tools/list'?{jsonrpc:'2.0',id:q.id,result:{tools:[{name:'x'}]}}:{jsonrpc:'2.0',id:q.id,result:{ok:true}};
const sent=[];
const route=makeChainRoute(prior,async r=>{sent.push(r);return {state:'observed',chains:[]};});
const list=await route({jsonrpc:'2.0',id:1,method:'tools/list'});
assert.deepEqual(list.result.tools.map(t=>t.name),['x','incident_chain_read']);
assert.equal(chainDescriptors[0].annotations.readOnlyHint,true);
await route({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'incident_chain_read',arguments:{host:'raspberry',incident_id:'a'.repeat(64),offset:null,window_hours:168}}});
assert.deepEqual(sent.at(-1),{name:'incident_chain_read',arguments:{host:'raspberry',incident_id:'a'.repeat(64),window_hours:168}});
for(const a of [{host:'other'},{host:'raspberry',incident_id:'x'},{host:'raspberry',operation_id:'A'.repeat(32)},{host:'raspberry',window_hours:12},
  {host:'raspberry',page_size:21},{host:'raspberry',send:true},null]){
 assert.equal(validChainArgs(a),false,JSON.stringify(a));
 const r=await route({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'incident_chain_read',arguments:a}});
 assert.equal(r.error.message,'incident_chain_parameters_refused');
}
assert.equal(sent.length,1);
const down=makeChainRoute(prior,async()=>{throw Error('x')});
const d=await down({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'incident_chain_read',arguments:{host:'raspberry'}}});
assert.equal((d.result.isError,d.result.structuredContent.collection_error),'chain_route_unavailable');
const other=await route({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'ha_states_read',arguments:{}}});
assert.deepEqual(other.result,{ok:true});
console.log('incident chain route: 5 groups passed');
