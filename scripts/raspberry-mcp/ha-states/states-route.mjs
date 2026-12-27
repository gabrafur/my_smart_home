// Read-only Home Assistant state route for the isolated MCP frontend (v2). The policy
// of readable entities is Root-owned and regenerated nightly (Eva exposure stage), so
// the route only checks the shape of the arguments; the broker refuses any entity the
// policy does not name. Entities, credentials and services stay Root-side.
import net from 'node:net';
import {makeInfrastructureRoute} from './infrastructure-observation.mjs';
const SOCKET='/run/raspberry-mcp/ha-states.sock';
const DIAGNOSTICS_SOCKET='/run/raspberry-mcp/household-diagnostics.sock';
const ZIGBEE='zigbee_devices_read';
const FLOW_ERRORS='nodered_flow_errors_read';
const DIAGNOSTICS_NAMES=[ZIGBEE,FLOW_ERRORS];
export const READ_DOMAINS=['sensor','binary_sensor','input_boolean','update','weather','sun','input_number','input_select','input_datetime','calendar','todo','event'];
const ENTITY=new RegExp(`^(${READ_DOMAINS.join('|')})\\.[a-z0-9_]{1,80}$`);
// Zigbee lights/switches: exact ids only, never listed; the broker checks the registry binding.
const ACTUATOR=/^(light|switch)\.[a-z0-9_]{1,80}$/;
const COVERAGE_STATUS=['observed','no_recent_report','unavailable','unknown','out_of_scope'];
const ANY_DOMAIN=/^[a-z_]{1,32}$/;
const READABLE_ID=i=>typeof i==='string'&&(ENTITY.test(i)||ACTUATOR.test(i));
const SEARCH=/^[A-Za-z0-9_ À-ÿ]{1,40}$/;
const HISTORY_NAME='ha_history_read';
const HISTORY_ENTITY=/^(?:(?:sensor|binary_sensor|input_boolean|input_number)\.[a-z0-9_]{1,80}|(?:switch|time|button|number)\.kws_306wf_t1[a-z0-9_]{0,60})$/;
const HISTORY_KEYS=['host','entity_id','days','window_minutes','window_end','offset','page_size','expected_digest'];
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/;
const DIGEST=/^[a-f0-9]{64}$/;
const DEVICE=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const DIAGNOSTICS_SEARCH=/^[a-zA-Z0-9 _-]{0,48}$/;
const DIAGNOSTICS_FIELDS={
 host:{type:'string',enum:['raspberry']},search:{type:'string',pattern:DIAGNOSTICS_SEARCH.source},
 offset:{type:'integer',minimum:0,maximum:1000},page_size:{type:'integer',minimum:1,maximum:50},
 window_end:{type:'string',pattern:UTC.source},expected_digest:{type:'string',pattern:DIGEST.source},
};
const diagnosticsDescriptor=(name,description,extra={})=>({
 name,description,inputSchema:{type:'object',additionalProperties:false,
  properties:{...DIAGNOSTICS_FIELDS,...extra},required:['host']},
 annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
});
export const statesDescriptors=[
 {name:'ha_states_read',description:'Read the live Home Assistant state of every entity exposed to the assistant: sensors and binary sensors (Raspberry health, network, Zigbee, backups, vehicle, vacuum, printer, pet feeder, batteries and more), updates, weather, sun, input helpers, events, the household calendar and the shopping list. The exposed set is reviewed every night. Without entity_id it lists a page (page_size up to 300, default 150, offset/next_offset, capture_id; one 300-row page covers the whole exposed set) filtered by domain and/or search words, or exact entity_ids (up to 50); the reply has total, truncated and per-domain counts. With entity_id it reads one entity; for the household calendar it adds the next 14 days of events and for the shopping list its open items. Each row has value, unit, device_class and, for binary sensors, meaning (what on/off means, e.g. lock on = unlocked), last_changed, reported_at/report_age_seconds (when Home Assistant last received it) and measured_at/age_seconds with age_basis: measured_at and age are null when the value is unknown or unavailable (age_basis no_valid_value), never the query time. Zigbee lights and switches (light.*/switch.* bound to a Zigbee2MQTT device in the registry) are read only by exact entity_id or entity_ids, never listed and never with domain/search/offset: their rows add origin, device_last_seen_at, confirmation (device_contact_recent or not_confirmed) and confirmation_reason; measured_at/age_seconds are the device radio contact, set only when it is recent and at or after the last state change, never the Home Assistant report or cache time. view=coverage compares every Home Assistant entity with what the assistant can read: totals, by_domain and by_integration counts of read_path (ha_states_read, ha_states_read_by_exact_id, ha_entities_read, coverage_state_only for camera health, none), status (observed, no_recent_report, unavailable, unknown, out_of_scope) and out_of_scope reasons, plus paged items with area, function, integration and dependencies; filter with domain (any domain), status and search; ids that could reveal people, places or identifiers are only counted (withheld_ids). Read only: devices are controlled with ha_entities_read/ha_service_call; people, phones, location, alarm codes, the gate relay and automations are not reachable.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
   host:{type:'string',enum:['raspberry']},
   entity_id:{anyOf:[{type:'string',pattern:ENTITY.source,maxLength:100},{type:'string',pattern:ACTUATOR.source,maxLength:100},{type:'null'}]},
   domain:{anyOf:[{type:'string',enum:READ_DOMAINS},{type:'string',pattern:ANY_DOMAIN.source},{type:'null'}]},
   view:{anyOf:[{type:'string',enum:['coverage']},{type:'null'}]},
   status:{anyOf:[{type:'string',enum:COVERAGE_STATUS},{type:'null'}]},
   search:{anyOf:[{type:'string',pattern:SEARCH.source,maxLength:40},{type:'null'}]},
   entity_ids:{anyOf:[{type:'array',minItems:1,maxItems:50,uniqueItems:true,items:{anyOf:[{type:'string',pattern:ENTITY.source,maxLength:100},{type:'string',pattern:ACTUATOR.source,maxLength:100}]}},{type:'null'}]},
   offset:{anyOf:[{type:'integer',minimum:0,maximum:1000},{type:'null'}]},
   page_size:{anyOf:[{type:'integer',minimum:1,maximum:300},{type:'null'}]}},required:['host']},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:HISTORY_NAME,description:'Read up to seven days of retained Recorder state changes for one exposed sensor or numeric/binary helper. Includes covered and uncovered intervals, observed durations, unavailable transitions and limitations of the Recorder period API. Values are numeric or on/off only. Reuse the returned window_end and digest with next_offset to page; changed history invalidates the page.',
  inputSchema:{type:'object',additionalProperties:false,properties:{host:{type:'string',enum:['raspberry']},
   entity_id:{type:'string',pattern:HISTORY_ENTITY.source},days:{type:'integer',minimum:1,maximum:7},
   window_minutes:{type:'integer',enum:[30],description:'Recent 30-minute window. Omit days when using it.'},
   window_end:{type:'string',pattern:UTC.source},offset:{type:'integer',minimum:0,maximum:30000},
   page_size:{type:'integer',minimum:1,maximum:100},expected_digest:{type:'string',pattern:DIGEST.source}},
   required:['host','entity_id']},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 diagnosticsDescriptor(ZIGBEE,'List registered Zigbee devices or read one exact device by name. Includes available type, power, retained availability, cached LQI, last-seen and last known Node-RED map route and timestamp. view=logs requires the device name and returns recent sanitized codes and timestamps. Reuse window_end and digest when paging.',
  {view:{type:'string',enum:['devices','logs']},device:{type:'string',pattern:DEVICE.source}}),
 diagnosticsDescriptor(FLOW_ERRORS,'List Node-RED tabs and the latest retained sanitized error per tab (bounded observer index). Filter by tab label or ID with search. Missing error evidence stays unknown. Reuse window_end and digest when paging.'),
];
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const absent=v=>v===undefined||v===null;
export function validStatesArgs(a){
 const ids=a?.entity_ids,intIn=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
 return plain(a)&&a.host==='raspberry'&&Object.keys(a).every(k=>['host','entity_id','entity_ids','domain','search','offset','page_size','view','status'].includes(k))
  &&(absent(a.view)||a.view==='coverage')&&(absent(a.status)||(a.view==='coverage'&&COVERAGE_STATUS.includes(a.status)))
  &&(absent(a.view)||(absent(a.entity_id)&&absent(ids)))
  &&(absent(ids)||(Array.isArray(ids)&&ids.length>=1&&ids.length<=50&&new Set(ids).size===ids.length&&ids.every(READABLE_ID)))
  &&(absent(a.offset)||intIn(a.offset,0,1000))&&(absent(a.page_size)||intIn(a.page_size,1,300))
  &&(absent(a.entity_id)||READABLE_ID(a.entity_id))
  &&(![a.entity_id,...(Array.isArray(ids)?ids:[])].some(i=>typeof i==='string'&&ACTUATOR.test(i))||(absent(a.domain)&&absent(a.search)&&absent(a.offset)))
  &&(absent(a.domain)||READ_DOMAINS.includes(a.domain)||(a.view==='coverage'&&typeof a.domain==='string'&&ANY_DOMAIN.test(a.domain)))
  &&(absent(a.search)||(typeof a.search==='string'&&SEARCH.test(a.search)));
}
export function validHistoryArgs(a){
 const optionalInt=(v,lo,hi)=>v===undefined||(Number.isInteger(v)&&v>=lo&&v<=hi);
 return plain(a)&&a.host==='raspberry'&&Object.keys(a).every(k=>HISTORY_KEYS.includes(k))
  &&typeof a.entity_id==='string'&&HISTORY_ENTITY.test(a.entity_id)
  &&optionalInt(a.days,1,7)&&(a.window_minutes===undefined||(a.window_minutes===30&&a.days===undefined))
  &&optionalInt(a.offset,0,30000)&&optionalInt(a.page_size,1,100)
  &&(a.window_end===undefined||(typeof a.window_end==='string'&&UTC.test(a.window_end)))
  &&(a.expected_digest===undefined||(typeof a.expected_digest==='string'&&DIGEST.test(a.expected_digest)))
  &&(!a.offset||(a.window_end&&a.expected_digest));
}
function validDiagnosticsArgs(name,a){
 if(!plain(a)||a.host!=='raspberry')return false;
 const keys=Object.keys(DIAGNOSTICS_FIELDS);
 if(name===ZIGBEE)keys.push('view','device');
 const int=(v,lo,hi)=>v===undefined||(Number.isInteger(v)&&v>=lo&&v<=hi);
 return Object.keys(a).every(k=>keys.includes(k))&&int(a.offset,0,1000)&&int(a.page_size,1,50)
  &&(a.search===undefined||(typeof a.search==='string'&&DIAGNOSTICS_SEARCH.test(a.search)))
  &&(a.window_end===undefined||(typeof a.window_end==='string'&&UTC.test(a.window_end)))
  &&(a.expected_digest===undefined||(typeof a.expected_digest==='string'&&DIGEST.test(a.expected_digest)))
  &&(!a.offset||(a.window_end&&a.expected_digest))
  &&(a.view===undefined||['devices','logs'].includes(a.view))
  &&(a.device===undefined||(typeof a.device==='string'&&DEVICE.test(a.device)))
  &&(a.view!=='logs'||typeof a.device==='string');
}
const EVENTS_SOCKET='/run/raspberry-mcp-events/events.sock';
export function invokeStates(request,socket=SOCKET){return new Promise((resolve,reject)=>{
 const raw=JSON.stringify(request)+'\n';let out=Buffer.alloc(0),done=false;
 const c=net.createConnection({path:socket}),timer=setTimeout(()=>finish(Error('states_transport_deadline')),20000);
 function finish(error,value){if(done)return;done=true;clearTimeout(timer);c.destroy();error?reject(error):resolve(value)}
 c.once('connect',()=>c.end(raw));c.on('error',()=>finish(Error('states_transport_unconfirmed')));
 c.on('data',b=>{if(out.length+b.length>1048576)return finish(Error('states_response_limit'));out=Buffer.concat([out,b]);});
 c.on('end',()=>{try{if(out.at(-1)!==10)throw Error();finish(null,JSON.parse(out.toString('utf8')))}catch{finish(Error('states_response_unconfirmed'))}});
});}
// The registered client package worker has no delivery_receipt method (event_request_refused); its status
// already carries latest_delivery_receipt from the same registry query. That serves the latest batch, which is
// the batch_id events_status hands out; an older batch is reported as such instead of a generic failure.
export async function readEventReceipt(batch_id,invoke=invokeStates,socket=EVENTS_SOCKET){
 const reply=await invoke({method:'delivery_receipt',params:{batch_id}},socket);
 if(reply?.ok===true&&plain(reply.result))return reply.result;
 if(reply?.ok!==false||reply.error!=='event_request_refused')throw Error('invalid_event_receipt');
 const status=await invoke({method:'status',params:{}},socket);
 const latest=status?.ok===true&&plain(status.result)?status.result.latest_delivery_receipt:null;
 if(!plain(latest))throw Error('invalid_event_receipt');
 if(latest.batch_id!==batch_id)return{state:'unknown',collection_error:'delivery_receipt_batch_not_latest',
  coverage:['latest_batch_only_registered_worker_has_no_receipt_route']};
 return{...latest,coverage:[...(Array.isArray(latest.coverage)?latest.coverage:[]),'served_from_latest_status_receipt']};
}
export function makeStatesRoute(prior,invoke=invokeStates,audit=()=>{},invokeDiagnostics=q=>invokeStates(q,DIAGNOSTICS_SOCKET)){
 const readState=async(q,...rest)=>{
  const name=q?.params?.name;
  if(q?.method==='tools/call'&&DIAGNOSTICS_NAMES.includes(name)){
   const a=q.params.arguments;
   if(!validDiagnosticsArgs(name,a))return{jsonrpc:'2.0',id:q.id??null,error:{code:-32602,message:'diagnostic_parameters_refused'}};
   let value;
   try {
    value=await invokeDiagnostics({name,arguments:a});
    if(!plain(value))throw Error();
   } catch {
    value={state:'unavailable',source:name,collection_error:'diagnostics_broker_unavailable',automatic_retry:false};
   }
   try{audit({tool:name,id:q.id,success:value.state==='observed'||value.state==='empty',state:value.state});}catch{}
   return{jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError:false}};
  }
  if(q?.method==='tools/call'&&['ha_states_read',HISTORY_NAME].includes(name)){
   const a=q.params.arguments;
   const history=name===HISTORY_NAME;
   if(!(history?validHistoryArgs(a):validStatesArgs(a)))return{jsonrpc:'2.0',id:q.id??null,error:{code:-32602,message:'registered_entity_parameters_refused'}};
   let value;
   try{
    const args={host:'raspberry'};
    const keys=history?HISTORY_KEYS:['entity_id','entity_ids','domain','search','offset','page_size','view','status'];
    for(const k of keys)if(!absent(a[k]))args[k]=a[k];
    value=await invoke({name,arguments:args});
    if(!plain(value))throw Error();
   }catch{value={state:'unknown',source:'fixed_home_assistant_state_broker',collection_error:'states_route_unavailable',automatic_retry:false};}
   const unavailable=['refused','unknown','unavailable'].includes(value.state);
   const isError=!history&&unavailable;
   try{audit({tool:name,id:q.id,success:!unavailable,state:typeof value.state==='string'?value.state.slice(0,32):'unknown'});}catch{}
   return{jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError}};
  }
  const response=await prior(q,...rest);
  if(q?.method==='tools/list'&&Array.isArray(response?.result?.tools))
   for(const d of statesDescriptors)if(!response.result.tools.some(t=>t.name===d.name))response.result.tools.push(structuredClone(d));
  return response;
 };
 return makeInfrastructureRoute(readState,audit,{
  diagnose:(view,args)=>invokeDiagnostics({name:'infrastructure_observation',arguments:{host:'raspberry',view,...args}}),
  eventReceipt:batch_id=>readEventReceipt(batch_id),
 });
}
