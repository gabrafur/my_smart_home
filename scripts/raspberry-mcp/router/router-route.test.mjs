import assert from 'node:assert/strict';
import {makeRouterRoute, routerDescriptors, validRouterArgs} from './router-route.mjs';

const priorCalls=[];
const prior=async q=>{priorCalls.push(q);return q.method==='tools/list'?{jsonrpc:'2.0',id:q.id,result:{tools:[{name:'x'}]}}:{jsonrpc:'2.0',id:q.id,result:{ok:true}};};
const sent=[],audited=[];
const route=makeRouterRoute(prior,async r=>{sent.push(r);return r.name==='router_read'?{state:'observed'}:{state:'prepared',action_id:'a'+'0'.repeat(24)};},row=>audited.push(row));

const list=await route({jsonrpc:'2.0',id:1,method:'tools/list'});
assert.deepEqual(list.result.tools.map(t=>t.name),['x','router_read','router_action']);
assert.equal(routerDescriptors[0].annotations.readOnlyHint,true);
assert.equal(routerDescriptors[1].annotations.destructiveHint,true);

// Nulls are dropped before the broker; only the closed shapes travel.
await route({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'router_read',arguments:{host:'raspberry',view:'clients',band:'5g',offset:null,page_size:10}}});
assert.deepEqual(sent.at(-1),{name:'router_read',arguments:{host:'raspberry',view:'clients',band:'5g',page_size:10}});
const cid='c0123456789ab';
const good=[
 ['router_read',{host:'raspberry'}],['router_read',{host:'raspberry',view:'client',client_id:cid}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'reboot'}],['router_action',{host:'raspberry',phase:'prepare',action:'reconnect_wan',params:{}}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'set_channel',params:{band:'5g',channel:149,width:'80'}}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'block_client',params:{client_id:cid}}],
 ['router_action',{host:'raspberry',phase:'apply',action_id:'a'+'f'.repeat(24)}],
];
for(const [n,a] of good)assert.ok(validRouterArgs(n,a),JSON.stringify(a));
const bad=[
 ['router_read',{host:'other'}],['router_read',{host:'raspberry',view:'raw'}],['router_read',{host:'raspberry',mac:'AA-BB-CC-DD-EE-FF'}],
 ['router_read',{host:'raspberry',page_size:51}],['router_read',{host:'raspberry',search:'a;b'}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'factory_reset'}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'reboot',params:{now:true}}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'set_channel',params:{band:'2g',channel:6,width:'80'}}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'set_channel',params:{band:'2g',channel:6}}],
 ['router_action',{host:'raspberry',phase:'prepare',action:'block_client',params:{client_id:'AA-BB-CC-DD-EE-FF'}}],
 ['router_action',{host:'raspberry',phase:'apply',action_id:'a'+'f'.repeat(24),action:'reboot'}],
 ['router_action',{host:'raspberry',phase:'run',action:'reboot'}],
];
for(const [n,a] of bad){
 const r=await route({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:n,arguments:a}});
 assert.equal(r.error?.message,'router_parameters_refused',JSON.stringify(a));
}
assert.equal(sent.length,1);

const prep=await route({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'router_action',arguments:{host:'raspberry',phase:'prepare',action:'reboot'}}});
assert.equal(prep.result.isError,false);
assert.equal(prep.result.structuredContent.state,'prepared');

// A lost broker reply after apply is uncertain, never success, and points to the ledger.
const down=makeRouterRoute(prior,async()=>{throw Error('x')});
const d=await down({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'router_action',arguments:{host:'raspberry',phase:'apply',action_id:'a'+'1'.repeat(24)}}});
assert.equal(d.result.isError,true);
assert.equal(d.result.structuredContent.state,'uncertain');
assert.match(d.result.structuredContent.note,/view=actions/);

await route({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'ha_states_read',arguments:{}}});
assert.equal(priorCalls.at(-1).params.name,'ha_states_read');
assert.deepEqual(audited.map(r=>r.success),[true,true]);
console.log('router route: 6 groups passed');
