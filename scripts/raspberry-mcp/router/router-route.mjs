// Household router route for the isolated MCP frontend. Only the closed argument shapes below travel to
// the Root-side broker (router/broker.py); the router URL, credential, MAC addresses and IPs stay there.
import net from 'node:net';
const SOCKET='/run/raspberry-mcp/router.sock';
export const VIEWS=['summary','clients','client','radios','ports','log','actions'];
export const ACTIONS=['reboot','reconnect_wan','set_channel','block_client','unblock_client'];
const CLIENT_ID='^c[0-9a-f]{12}$', ACTION_ID='^a[0-9a-f]{24}$', SEARCH='^[A-Za-z0-9_ .À-ÿ-]{1,40}$';
const nul=s=>({anyOf:[s,{type:'null'}]});
export const routerDescriptors=[
 {name:'router_read',description:'Read the household router (TP-Link Archer C6, the main router; the separate Wi-Fi access point is not covered). view=summary (default): internet link, uptime and counters, both radios (channel configured and in use, width, mode, power), Ethernet ports with speed, client counts, access-control mode. view=clients: paginated list (page_size up to 50, offset/next_offset) of every client with name, pseudonymous client_id, band (wired/2g/5g), online, blocked, signal for Wi-Fi clients (raw router average: higher is stronger, unit undocumented, not dBm), link rates, connected time, first/last seen, status new/known/returning with the reason, drops in 24 h and 7 days; filter by band, status or a name search. view=client with client_id: one client and its online/offline events. view=radios, ports, log (router log, addresses masked, times relative to the router boot) and actions (recent actions and remaining budgets). Every reply has collection.source (live/cache/stale_cache), observed_at, age_seconds and available. Values are what the router reported at collection time. No MAC or IP is returned. Clients of the separate access point show as wired. Read only.',
  inputSchema:{type:'object',additionalProperties:false,properties:{host:{type:'string',enum:['raspberry']},view:nul({type:'string',enum:VIEWS}),
   client_id:nul({type:'string',pattern:CLIENT_ID}),band:nul({type:'string',enum:['all','wired','2g','5g','offline']}),
   status:nul({type:'string',enum:['all','new','known','returning']}),search:nul({type:'string',pattern:SEARCH,maxLength:40}),
   offset:nul({type:'integer',minimum:0,maximum:1000}),page_size:nul({type:'integer',minimum:1,maximum:50})},required:['host']},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'router_action',description:'Change the household router in two phases. phase=prepare with action and params returns an action_id, the impact in plain words and its expiry (10 min); tell the owner the impact and only after the owner confirms call phase=apply with that action_id. Actions: reboot (internet and Wi-Fi down ~1-2 min; confirmed later through view=actions), reconnect_wan (PPPoE down/up, internet down a few seconds), set_channel (params band 2g|5g, channel 0=auto or a channel the router allows, width auto|20|40|80; 80 only on 5g; Wi-Fi clients of that band reconnect), block_client / unblock_client (params client_id from router_read; the Raspberry, the access point and the Zigbee coordinator are protected). Daily budgets and minimum spacing apply per action and are shared with Home Assistant and Node-RED. Each action is recorded before it is sent, sent once and read back: state confirmed, unconfirmed, sent or uncertain. Never resend after unconfirmed/uncertain; read view=actions or view=summary instead.',
  inputSchema:{type:'object',additionalProperties:false,properties:{host:{type:'string',enum:['raspberry']},phase:{type:'string',enum:['prepare','apply']},
   action:{type:'string',enum:ACTIONS},action_id:{type:'string',pattern:ACTION_ID},
   params:{type:'object',additionalProperties:false,properties:{band:{type:'string',enum:['2g','5g']},channel:{type:'integer',minimum:0,maximum:196},
    width:{type:'string',enum:['auto','20','40','80']},client_id:{type:'string',pattern:CLIENT_ID}}}},required:['host','phase']},
  annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true}},
];
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const absent=v=>v===undefined||v===null;
const re=s=>new RegExp(s);
const intIn=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
export function validRouterArgs(name,a){
 if(!plain(a)||a.host!=='raspberry')return false;
 if(name==='router_read'){
  const keys=['host','view','client_id','band','status','search','offset','page_size'];
  return Object.keys(a).every(k=>keys.includes(k))
   &&(absent(a.view)||VIEWS.includes(a.view))&&(absent(a.client_id)||(typeof a.client_id==='string'&&re(CLIENT_ID).test(a.client_id)))
   &&(absent(a.band)||['all','wired','2g','5g','offline'].includes(a.band))&&(absent(a.status)||['all','new','known','returning'].includes(a.status))
   &&(absent(a.search)||(typeof a.search==='string'&&re(SEARCH).test(a.search)))
   &&(absent(a.offset)||intIn(a.offset,0,1000))&&(absent(a.page_size)||intIn(a.page_size,1,50));
 }
 if(a.phase==='prepare'){
  if(!Object.keys(a).every(k=>['host','phase','action','params'].includes(k))||!ACTIONS.includes(a.action))return false;
  const p=a.params??{};
  if(!plain(p))return false;
  if(['reboot','reconnect_wan'].includes(a.action))return Object.keys(p).length===0;
  if(a.action==='set_channel')return Object.keys(p).sort().join()==='band,channel,width'&&['2g','5g'].includes(p.band)
   &&intIn(p.channel,0,196)&&['auto','20','40','80'].includes(p.width)&&!(p.band==='2g'&&p.width==='80');
  return Object.keys(p).join()==='client_id'&&typeof p.client_id==='string'&&re(CLIENT_ID).test(p.client_id);
 }
 if(a.phase==='apply')return Object.keys(a).sort().join()==='action_id,host,phase'&&typeof a.action_id==='string'&&re(ACTION_ID).test(a.action_id);
 return false;
}
export function invokeRouter(request,socket=SOCKET){return new Promise((resolve,reject)=>{
 const raw=JSON.stringify(request)+'\n';let out=Buffer.alloc(0),done=false;
 // An applied reconnect or channel change waits for the router's read-back (up to ~75 s).
 const c=net.createConnection({path:socket}),timer=setTimeout(()=>finish(Error('router_transport_deadline')),140000);
 function finish(error,value){if(done)return;done=true;clearTimeout(timer);c.destroy();error?reject(error):resolve(value)}
 c.once('connect',()=>c.end(raw));c.on('error',()=>finish(Error('router_transport_unconfirmed')));
 c.on('data',b=>{if(out.length+b.length>524288)return finish(Error('router_response_limit'));out=Buffer.concat([out,b]);});
 c.on('end',()=>{try{if(out.at(-1)!==10)throw Error();finish(null,JSON.parse(out.toString('utf8')))}catch{finish(Error('router_response_unconfirmed'))}});
});}
export function makeRouterRoute(prior,invoke=invokeRouter,audit=()=>{}){
 const names=new Set(routerDescriptors.map(d=>d.name));
 return async(q,...rest)=>{
  if(q?.method==='tools/call'&&names.has(q.params?.name)){
   const name=q.params.name,a=q.params.arguments;
   if(!validRouterArgs(name,a))return{jsonrpc:'2.0',id:q.id??null,error:{code:-32602,message:'router_parameters_refused'}};
   let value;
   try{
    const args={};
    for(const [k,v] of Object.entries(a))if(!absent(v))args[k]=v;
    value=await invoke({name,arguments:args});
    if(!plain(value))throw Error();
   }catch{value={state:'uncertain',source:'fixed_router_broker',collection_error:'router_route_unavailable',automatic_retry:false,
    note:name==='router_action'?'the action may or may not have run; read router_read view=actions before anything else':null};}
   const isError=['refused','unknown','uncertain'].includes(value.state);
   try{audit({tool:name,id:q.id,success:!isError,state:typeof value.state==='string'?value.state.slice(0,32):'unknown'});}catch{}
   return{jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError}};
  }
  const response=await prior(q,...rest);
  if(q?.method==='tools/list'&&Array.isArray(response?.result?.tools))
   for(const d of routerDescriptors)if(!response.result.tools.some(t=>t.name===d.name))response.result.tools.push(structuredClone(d));
  return response;
 };
}
