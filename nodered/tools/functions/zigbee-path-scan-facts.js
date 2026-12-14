const test=msg._zigbee_test===true,suffix=test?'__test':'',store=test?undefined:'persistent',memory=test?undefined:'memoryOnly';
let guard=test?msg.guard_test_facts:msg.payload;try{if(typeof guard==='string')guard=JSON.parse(guard)}catch{guard=null}
const scan=flow.get('zigbee_path_scan'+suffix,store),now=Number(msg.monitor_now??Date.now());
const obs=flow.get('zigbee_bridge_observation'+suffix,memory),boot=flow.get('zigbee_boot_at'+suffix,memory);
const routes=flow.get('zigbee_route_incidents_v1'+suffix,store)||{};
const monitor=flow.get('zigbee_network_monitor_state_v1'+suffix,store);
const proof=monitor?.evidence,session=obs?.session,sample=obs?.first_sample;
const sameSession=typeof session==='string'&&session.length>0&&obs.transport?.session===session&&
 sample?.session===session&&proof?.session===session&&proof.sample?.session===session&&
 Number.isFinite(sample.received_at)&&sample.received_at===proof.sample.received_at&&
 sample.received_at>=boot&&sample.received_at>=obs.transport.received_at;
Object.assign(msg,{zigbee_path_guard:guard,zigbee_path_policy:flow.get('zigbee_path_policy_v1'+suffix,store),zigbee_path_monitor_policy:flow.get('zigbee_monitor_policy_v2','persistent'),
 observation:{sameSession,observing:monitor?.phase==='observing'&&monitor.incident_open===false&&proof?.covered===true&&!proof.direct,
 collecting:obs?.state==='unknown'&&obs.connected===true&&obs.lost_at==null&&!obs.direct,
 sample:sample?.received_at,tick:obs?.tick_at,checked:Date.parse(monitor?.last_checked_at)||null},
 zigbee_path_bridge_online:obs?.state==='online',zigbee_path_boot_age_ms:Number.isFinite(boot)?now-boot:null,zigbee_path_bridge_age_ms:Number.isFinite(obs?.changed_at)?now-obs.changed_at:null,
 zigbee_path_native_pending:Object.values(routes).some(c=>c.pending_transaction!=null),zigbee_path_has_scan:!!scan,zigbee_path_scan_pending:scan?.pending===true,
 zigbee_path_scan_age_ms:scan?now-scan.at:null,zigbee_path_now:now});return msg;
