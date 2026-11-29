// Read-only Home Assistant state route for the isolated MCP frontend (v2). The policy
// of readable entities is Root-owned and regenerated nightly (Eva exposure stage), so
// the route only checks the shape of the arguments; the broker refuses any entity the
// policy does not name. Entities, credentials and services stay Root-side.
import net from 'node:net';
const SOCKET='/run/raspberry-mcp/ha-states.sock';
export const READ_DOMAINS=['sensor','binary_sensor','input_boolean','update','weather','sun','input_number','input_select','input_datetime','calendar','todo','event'];
const ENTITY=new RegExp(`^(${READ_DOMAINS.join('|')})\\.[a-z0-9_]{1,80}$`);
const SEARCH=/^[A-Za-z0-9_ À-ÿ]{1,40}$/;
export const statesDescriptors=[
 {name:'ha_states_read',description:'Read the live Home Assistant state of every entity exposed to the assistant: sensors and binary sensors (Raspberry health, network, Zigbee, backups, vehicle, vacuum, printer, pet feeder, batteries and more), updates, weather, sun, input helpers, events, the household calendar and the shopping list. The exposed set is reviewed every night. Without entity_id it lists a page (page_size up to 300, default 150, offset/next_offset, capture_id; one 300-row page covers the whole exposed set) filtered by domain and/or search words, or exact entity_ids (up to 50); the reply has total, truncated and per-domain counts. With entity_id it reads one entity; for the household calendar it adds the next 14 days of events and for the shopping list its open items. Each row has value, unit, device_class and, for binary sensors, meaning (what on/off means, e.g. lock on = unlocked), last_changed, reported_at/report_age_seconds (when Home Assistant last received it) and measured_at/age_seconds with age_basis: measured_at and age are null when the value is unknown or unavailable (age_basis no_valid_value), never the query time. Read only: devices are controlled with ha_entities_read/ha_service_call; people, phones, location, alarm codes and automations are not reachable.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
   host:{type:'string',enum:['raspberry']},
   entity_id:{anyOf:[{type:'string',pattern:ENTITY.source,maxLength:100},{type:'null'}]},
   domain:{anyOf:[{type:'string',enum:READ_DOMAINS},{type:'null'}]},
   search:{anyOf:[{type:'string',pattern:SEARCH.source,maxLength:40},{type:'null'}]},
   entity_ids:{anyOf:[{type:'array',minItems:1,maxItems:50,uniqueItems:true,items:{type:'string',pattern:ENTITY.source,maxLength:100}},{type:'null'}]},
   offset:{anyOf:[{type:'integer',minimum:0,maximum:1000},{type:'null'}]},
   page_size:{anyOf:[{type:'integer',minimum:1,maximum:300},{type:'null'}]}},required:['host']},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
];
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const absent=v=>v===undefined||v===null;
export function validStatesArgs(a){
 const ids=a?.entity_ids,intIn=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
 return plain(a)&&a.host==='raspberry'&&Object.keys(a).every(k=>['host','entity_id','entity_ids','domain','search','offset','page_size'].includes(k))
  &&(absent(ids)||(Array.isArray(ids)&&ids.length>=1&&ids.length<=50&&new Set(ids).size===ids.length&&ids.every(i=>typeof i==='string'&&ENTITY.test(i))))
  &&(absent(a.offset)||intIn(a.offset,0,1000))&&(absent(a.page_size)||intIn(a.page_size,1,300))
  &&(absent(a.entity_id)||(typeof a.entity_id==='string'&&ENTITY.test(a.entity_id)))
  &&(absent(a.domain)||READ_DOMAINS.includes(a.domain))
  &&(absent(a.search)||(typeof a.search==='string'&&SEARCH.test(a.search)));
}
export function invokeStates(request,socket=SOCKET){return new Promise((resolve,reject)=>{
 const raw=JSON.stringify(request)+'\n';let out=Buffer.alloc(0),done=false;
 const c=net.createConnection({path:socket}),timer=setTimeout(()=>finish(Error('states_transport_deadline')),20000);
 function finish(error,value){if(done)return;done=true;clearTimeout(timer);c.destroy();error?reject(error):resolve(value)}
 c.once('connect',()=>c.end(raw));c.on('error',()=>finish(Error('states_transport_unconfirmed')));
 c.on('data',b=>{if(out.length+b.length>1048576)return finish(Error('states_response_limit'));out=Buffer.concat([out,b]);});
 c.on('end',()=>{try{if(out.at(-1)!==10)throw Error();finish(null,JSON.parse(out.toString('utf8')))}catch{finish(Error('states_response_unconfirmed'))}});
});}
export function makeStatesRoute(prior,invoke=invokeStates,audit=()=>{}){
 return async(q,...rest)=>{
  if(q?.method==='tools/call'&&q.params?.name==='ha_states_read'){
   const a=q.params.arguments;
   if(!validStatesArgs(a))return{jsonrpc:'2.0',id:q.id??null,error:{code:-32602,message:'registered_entity_parameters_refused'}};
   let value;
   try{
    const args={host:'raspberry'};
    for(const k of ['entity_id','entity_ids','domain','search','offset','page_size'])if(!absent(a[k]))args[k]=a[k];
    value=await invoke({name:'ha_states_read',arguments:args});
    if(!plain(value))throw Error();
   }catch{value={state:'unknown',source:'fixed_home_assistant_state_broker',collection_error:'states_route_unavailable',automatic_retry:false};}
   const isError=['refused','unknown'].includes(value.state);
   try{audit({tool:'ha_states_read',id:q.id,success:!isError,state:typeof value.state==='string'?value.state.slice(0,32):'unknown'});}catch{}
   return{jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError}};
  }
  const response=await prior(q,...rest);
  if(q?.method==='tools/list'&&Array.isArray(response?.result?.tools))
   for(const d of statesDescriptors)if(!response.result.tools.some(t=>t.name===d.name))response.result.tools.push(structuredClone(d));
  return response;
 };
}
