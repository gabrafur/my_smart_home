import assert from 'node:assert/strict';
import {harness,flows} from './startup-replay-harness.mjs';
import {STARTUP_GUARDS,STARTUP_HA_GUARDS,STARTUP_TAB,STARTUP_SUBFLOW} from './install-startup-readiness.mjs';
const h=harness();const f=h.flowFor(STARTUP_TAB);const t=1000000;
await h.run('startup_policy_default',{});
assert.equal(f.get('startup_policy_v1','persistent').boot_grace_s,180);
const policy=structuredClone(f.get('startup_policy_v1','persistent'));
await h.run('startup_policy_validate',{payload:{...policy,boot_grace_s:0}});
assert.deepEqual(f.get('startup_policy_v1','persistent'),policy,'invalid policy preserves last valid value');
await h.run('startup_test_reset',{});
async function observe(source,state,at,retain=false){await h.run('startup_observe',{_startup_test:true,startup_source:source,payload:state,startup_now:at,retain})}
const state=()=>f.get('startup_lifecycle_v1__test','memoryOnly');
await observe('internet','online',t,true);await observe('vpn','online',t,true);assert.equal(state().ready,false,'retained online is not readiness');
await observe('internet','online',t+60000);assert.equal(state().reason,'waiting_vpn');
await observe('vpn','online',t+60000);assert.equal(state().ready,false);
await observe('internet','online',t+179999);await observe('vpn','online',t+179999);assert.equal(state().ready,false);
await observe('internet','online',t+180000);assert.equal(state().ready,true,'exact stability and boot boundaries');
await observe('vpn','offline',t+181000);assert.equal(state().ready,false);
await observe('vpn','online',t+182000);assert.equal(state().ready,false,'flap restarts stabilization');
await observe('internet','online',t+302000);await observe('vpn','online',t+302000);assert.equal(state().ready,true);
await h.run('startup_facts',{_startup_test:true,startup_now:t+423000});assert.equal(state().ready,false,'missing producer heartbeat becomes unknown');
assert.equal(h.global.get('startup_readiness_v1','memoryOnly'),undefined,'dry-run does not change production readiness');
assert.ok(h.dry.every(x=>x.msg.payload.simulated===true&&x.msg.payload.dispatched===false));
// A fresh runtime cannot use the preceding runtime's readiness.
await h.run('startup_test_reset',{});await h.run('startup_facts',{_startup_test:true,startup_now:t+500000});assert.equal(state().ready,false);
const gate=h.flowFor(STARTUP_SUBFLOW);gate.set('startup_test_readiness',{ready:false},'memoryOnly');
await h.run('startup_gate_buffer',{_startup_test:true,startup_now:t,job:'first'});
await h.run('startup_gate_buffer',{_startup_test:true,startup_now:t+1,job:'latest'});
assert.equal(gate.get('startup_pending__test','memoryOnly').message.job,'latest');
const dryBefore=h.dry.length;
gate.set('startup_test_readiness',{ready:true,ready_since:t},'memoryOnly');
await h.run('startup_gate_buffer',{_startup_test:true,_startup_tick:true,startup_now:t+200000});assert.equal(h.dry.length,dryBefore+1);
await h.run('startup_gate_buffer',{_startup_test:true,_startup_tick:true,startup_now:t+200001});assert.equal(h.dry.length,dryBefore+1,'consumed request cannot release twice');
gate.set('startup_test_readiness',{ready:false},'memoryOnly');
await h.run('startup_gate_buffer',{_startup_test:true,startup_now:t+200002,job:'expired'});
await h.run('startup_gate_buffer',{_startup_test:true,_startup_tick:true,startup_now:t+200002+policy.pending_ttl_s*1000});assert.equal(gate.get('startup_pending__test','memoryOnly'),undefined);
for(const [id] of STARTUP_GUARDS){const n=h.by.get('startup_caller_'+id);assert.equal(n.type,'subflow:'+STARTUP_SUBFLOW);assert.ok(n.startup_original_wires.flat().length,'released intent re-enters existing decisions')}
const protectedLabels=['monitoramento_internet','monitoramento_vpn','garagem','alarme_casa','iluminacao_seguranca','iluminacao_externa'];
const protectedTabs=new Set(flows.filter(n=>n.type==='tab'&&protectedLabels.includes(n.label)).map(n=>n.id));
assert.ok(!flows.some(n=>n.type==='subflow:'+STARTUP_SUBFLOW&&protectedTabs.has(n.z)),'bootstrap monitors and local protections stay independent');
// Startup reads wait for Home Assistant itself, never for internet or VPN.
const SECOND=1000;
async function start({connects=Infinity,runs=Infinity,until,haRestart,internet=false}){
  let now=t,errors=0;const reads=[];
  const up=()=>now>=t+connects&&!(haRestart&&now>=t+haRestart[0]&&now<t+haRestart[1]);
  const running=()=>up()&&now>=t+runs&&!(haRestart&&now>=t+haRestart[0]&&now<t+haRestart[2]);
  const r=harness({homeAssistant:{
    config(){if(!up())throw Error('NoConnectionError');return {state:running()?'RUNNING':'STARTING',latitude:1}},
    read(n){reads.push({id:n.id,at:now-t})}}});
  // The context cycle has its own suite; here only its release matters.
  const cycle=r.by.get('arrival_context_periodic_request_out');r.by.set(cycle.id,{...cycle,type:'api-current-state'});
  await r.run('startup_policy_default',{});
  r.global.set('startup_readiness_v1',{ready:internet},'memoryOnly');
  const gates=STARTUP_HA_GUARDS.map(([id])=>r.by.get('startup_caller_'+id));
  for(;now<=t+until;now+=SECOND){r.setNow(now);const age=(now-t)/SECOND;
    for(const g of gates){const i=r.by.get(g.id.replace('startup_caller_',''));const once=Math.round(Number(i.onceDelay));
      if(age===once||(i.repeat&&age>once&&(age-once)%Number(i.repeat)===0)){
        await r.run(i.id,{})}}
    if(age>=1&&(age-1)%5===0)try{await r.run('startup_ha_tick',{})}catch(e){assert.equal(e.message,'NoConnectionError');errors++}
    if(age%5===0)for(const g of gates)await r.run('startup_gate_buffer',{_startup_tick:true},g);
  }
  return {reads,errors,ready:r.global.get('startup_ha_v1','memoryOnly')};
}
const first=(s,id)=>s.reads.find(x=>x.id===id)?.at;
const early=s=>s.reads.filter(x=>x.at<s.ready.ready_since-t).length;
{ // Same shape as 2026-12-26: connected after 5 s, entities only when running.
  const s=await start({connects:5000,runs:21000,until:60000});
  assert.equal(s.ready.reason,'running');assert.equal(early(s),0,'no read before Home Assistant is running');
  for(const id of ['arrival_context_periodic_request_out','rtx_metrics_usage','storage_read_ha','storage_visual_history_fetch'])assert.ok(first(s,id)<=30000,id+' runs soon after release');
  assert.equal(s.reads.filter(x=>x.id==='storage_visual_history_fetch').length,1,'one-shot startup read is released once');
}
{ // Away for 40 minutes: longer than the 30 min validity used for external tasks.
  const s=await start({connects:2400000,runs:2410000,until:2460000});
  assert.equal(early(s),0);assert.ok(s.errors>400,'connection evidence keeps reaching the observer');
  assert.equal(s.reads.filter(x=>x.id==='storage_visual_history_fetch').length,1,'startup read survives a long outage');
}
{ // Never returns: nothing is read, the evidence never stops.
  const s=await start({until:600000,internet:true});
  assert.equal(s.reads.length,0);assert.equal(s.ready,undefined);assert.equal(s.errors,120);
}
{ // Connected but stuck loading: released at the visible limit.
  const s=await start({connects:5000,until:240000});
  assert.equal(s.ready.reason,'loading_timeout');assert.equal(early(s),0);assert.equal(s.ready.ready_since-t,186000);
}
{ // Missing probes while still loading restart the 180-second window.
  const s=await start({connects:0,until:460000,haRestart:[30000,270000,500000]});
  assert.equal(s.ready.reason,'loading_timeout');assert.equal(s.ready.ready_since-t,451000);
  assert.equal(early(s),0);
}
{ // Home Assistant alone restarts later: cached states stay readable, so reads are not held.
  const s=await start({connects:0,runs:0,until:180000,haRestart:[60000,80000,110000]});
  assert.ok(s.reads.filter(x=>x.id==='rtx_metrics_usage'&&x.at>=60000&&x.at<110000).length>=25);assert.equal(s.errors,0);
}
assert.ok(!JSON.stringify(h.by.get('startup_ha_facts')).includes('latitude'));
{ // The manual buttons reach only the dry-run terminal.
  const before=h.dry.length;await h.run('startup_test_reset',{});
  for(const id of ['loading','timeout','running'])await h.run('startup_test_ha_'+id,{});
  assert.deepEqual(h.dry.slice(before).map(x=>[x.id,x.msg.payload.decision]),[['startup_ha_dry','running']]);
  assert.equal(h.global.get('startup_ha_v1','memoryOnly'),undefined);
}
assert.equal(h.by.get('startup_worker_confirm').duration,'60');
assert.equal(h.by.get('startup_worker_confirm').bytopic,'topic','manual tests cannot cancel production confirmation');
await h.run('global_observer_policy_validate',{topic:'connection_recovery_grace_seconds',payload:90});
// Match Node-RED output semantics: all three publications reach the one wired output.
const publicationStart=h.dry.length;
await h.run('internet_publications_expand',{_internet_test:true,internet_publications:[
  {topic:'nodered/infrastructure/internet/connection',payload:'ON'},
  {topic:'nodered/infrastructure/internet/attributes',payload:'{}'},
  {topic:'nodered/infrastructure/internet/state',payload:'online'}
]});
assert.equal(h.dry.length,publicationStart+3,'all canonical internet publications reach their dry-run boundary');
for(const tab of new Set([STARTUP_TAB,'monitoramento_internet_tab',...STARTUP_GUARDS.map(([id])=>h.by.get(id).z)])) {
  const before=h.dry.length;
  await h.run('global_observer_coverage__'+tab+'__annotate',{_global_observer_test:true,observer_now:t,error:{message:'synthetic startup replay',source:{id:'synthetic',type:'function',name:'Replay'}}});
  // The owner chose (2026-12-23) that a daily update fault reaches Eva and also the HA panel.
  assert.equal(h.dry.length,before+(tab==='daily_host_updates_tab'?2:1),'functional tab failure reaches shared dry-run: '+tab);
}
console.log('Startup readiness: online/offline/unknown, retained, exact boundaries, flap, stale, restart, policy, queue and dry-run passed.');
