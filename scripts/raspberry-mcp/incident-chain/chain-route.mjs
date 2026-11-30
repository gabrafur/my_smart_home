// Read-only incident chain route for the isolated MCP frontend: one closed argument shape travels to the
// Root-side broker (incident-chain/broker.py), which opens the event registry and the task store read-only.
import net from 'node:net';
const SOCKET='/run/raspberry-mcp/incident-chain.sock';
const OBJECT='^[0-9a-f]{64}$', OPERATION='^[0-9a-f]{32}$';
const nul=s=>({anyOf:[s,{type:'null'}]});
export const chainDescriptors=[
 {name:'incident_chain_read',description:'Follow a Home Assistant incident end to end under one ID: the retained notification events (added/updated/removed with times), the task(s) sent for it, how each finished (task state, the released final answer with state, summary, next_step, and the summary split into cause, changed, evidence and pending when it uses those labels), and a passive verification (resolved_after_completion when the notification was removed after the task finished, resolved_before_completion, still_open, no_completion_yet or unknown). link_basis says how a task was tied to the incident: authenticated_incident_binding (recorded by the task adapter) or identity_recipe. Filter by incident_id (the 64-hex object_id of ha_notifications/events_status) or operation_id (32-hex), window_hours 24/72/168 (default 72), offset/page_size up to 20. The link proves origin, not cause; removal is not functional proof. Read only: no task, send, retry or history read.',
  inputSchema:{type:'object',additionalProperties:false,properties:{host:{type:'string',enum:['raspberry']},
   incident_id:nul({type:'string',pattern:OBJECT}),operation_id:nul({type:'string',pattern:OPERATION}),
   window_hours:nul({type:'integer',enum:[24,72,168]}),offset:nul({type:'integer',minimum:0,maximum:1000}),
   page_size:nul({type:'integer',minimum:1,maximum:20})},required:['host']},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
];
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const absent=v=>v===undefined||v===null;
const intIn=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
export function validChainArgs(a){
 return plain(a)&&a.host==='raspberry'
  &&Object.keys(a).every(k=>['host','incident_id','operation_id','window_hours','offset','page_size'].includes(k))
  &&(absent(a.incident_id)||(typeof a.incident_id==='string'&&new RegExp(OBJECT).test(a.incident_id)))
  &&(absent(a.operation_id)||(typeof a.operation_id==='string'&&new RegExp(OPERATION).test(a.operation_id)))
  &&(absent(a.window_hours)||[24,72,168].includes(a.window_hours))
  &&(absent(a.offset)||intIn(a.offset,0,1000))&&(absent(a.page_size)||intIn(a.page_size,1,20));
}
export function invokeChain(request,socket=SOCKET){return new Promise((resolve,reject)=>{
 const raw=JSON.stringify(request)+'\n';let out=Buffer.alloc(0),done=false;
 const c=net.createConnection({path:socket}),timer=setTimeout(()=>finish(Error('chain_transport_deadline')),25000);
 function finish(error,value){if(done)return;done=true;clearTimeout(timer);c.destroy();error?reject(error):resolve(value)}
 c.once('connect',()=>c.end(raw));c.on('error',()=>finish(Error('chain_transport_unconfirmed')));
 c.on('data',b=>{if(out.length+b.length>1048576)return finish(Error('chain_response_limit'));out=Buffer.concat([out,b]);});
 c.on('end',()=>{try{if(out.at(-1)!==10)throw Error();finish(null,JSON.parse(out.toString('utf8')))}catch{finish(Error('chain_response_unconfirmed'))}});
});}
export function makeChainRoute(prior,invoke=invokeChain,audit=()=>{}){
 return async(q,...rest)=>{
  if(q?.method==='tools/call'&&q.params?.name==='incident_chain_read'){
   const a=q.params.arguments;
   if(!validChainArgs(a))return{jsonrpc:'2.0',id:q.id??null,error:{code:-32602,message:'incident_chain_parameters_refused'}};
   let value;
   try{
    const args={};
    for(const [k,v] of Object.entries(a))if(!absent(v))args[k]=v;
    value=await invoke({name:'incident_chain_read',arguments:args});
    if(!plain(value))throw Error();
   }catch{value={state:'unknown',source:'read_only_event_registry_and_task_store',collection_error:'chain_route_unavailable',automatic_retry:false};}
   const isError=['refused','unknown'].includes(value.state);
   try{audit({tool:'incident_chain_read',id:q.id,success:!isError,state:typeof value.state==='string'?value.state.slice(0,32):'unknown'});}catch{}
   return{jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError}};
  }
  const response=await prior(q,...rest);
  if(q?.method==='tools/list'&&Array.isArray(response?.result?.tools))
   for(const d of chainDescriptors)if(!response.result.tools.some(t=>t.name===d.name))response.result.tools.push(structuredClone(d));
  return response;
 };
}
