import test from 'node:test';
import assert from 'node:assert/strict';
import {newerStable,validFirmwareRequest,firmwareTransaction,decodeVendorResponse,classifyFirmwareUpdate,normalizeFirmwareInventory,failureLine,smlightScript} from './zigbee-firmware-maintenance.mjs';
const now=1800000000000;
const request={version:1,id:'a'.repeat(32),requested_at:now,entity_id:'update.synthetic_coordinator',target_version:'20260101',expected_installed_version:'20240101',stable_only:true,source:'daily_updates'};
test('only fresh, strictly scoped stable upgrades are admitted',()=>{
 assert.equal(validFirmwareRequest(request,now),true);
 for(const change of [{target_version:'20230101'},{target_version:'v3.4.5.dev0'},{stable_only:false},{entity_id:'switch.synthetic'},{requested_at:now+1},{requested_at:now-21600001},{command:'anything'}])assert.equal(validFirmwareRequest({...request,...change},now),false);
 assert.equal(newerStable('v3.4.5','v3.4.5.dev0'),true);assert.equal(newerStable('v3.4.4','v3.4.5.dev0'),false);
});
function fixture(){
 const calls=[],job={dispatch_attempted:false,phase:'admitted'},before={state:'on',installed:'20240101',latest:'20260101',in_progress:false};let after=false;
 const ops={save:()=>calls.push('save:'+job.phase),wait:async()=>{},state:async()=>after?{...before,installed:'20260101',state:'off'}:before,
 approveStable:async()=>calls.push('stable'),probe:async()=>calls.push('probe'),backup:async()=>calls.push('backup'),stop:async()=>calls.push('stop'),
 install:async()=>{calls.push('install');after=true},restore:async()=>calls.push('restore'),start:async()=>calls.push('start')};
 return {calls,job,ops,setAfter:v=>{after=v}};
}
test('backup precedes quiesce and firmware; radio restoration and real probe precede success',async()=>{
 const f=fixture(),result=await firmwareTransaction(request,f.ops,f.job);assert.equal(result.status,'updated');
 const events=f.calls.filter(s=>!s.startsWith('save:'));assert.deepEqual(events,['stable','probe','backup','stop','install','restore','start','probe']);
 assert.equal(f.job.phase,'verified');assert.equal(f.job.dispatch_attempted,true);
});
test('failed backup never stops the house or sends firmware',async()=>{
 const f=fixture();f.ops.backup=async()=>{throw Error('backup_failed')};await assert.rejects(firmwareTransaction(request,f.ops,f.job),/backup_failed/);
 assert.equal(f.job.dispatch_attempted,false);assert.ok(!f.calls.includes('stop'));assert.ok(!f.calls.includes('install'));
});
test('uncertain firmware installation is reconciled without repeating it',async()=>{
 const f=fixture();f.ops.install=async()=>{f.calls.push('install');throw Error('response_lost')};
 let reads=0;f.ops.state=async()=>reads++===0?{state:'on',installed:'20240101',latest:'20260101',in_progress:false}:{state:'unavailable',in_progress:true};
 let result=await firmwareTransaction(request,f.ops,f.job);assert.equal(result.status,'pending');assert.ok(!f.calls.includes('start'));
 f.ops.state=async()=>({state:'off',installed:'20260101',latest:'20260101',in_progress:false});
 result=await firmwareTransaction(request,f.ops,f.job);assert.equal(result.status,'updated');assert.equal(f.calls.filter(s=>s==='install').length,1);
});
test('failed radio restoration does not claim success and resumes the service when safe',async()=>{
 const f=fixture();f.ops.restore=async()=>{throw Error('restore_failed')};await assert.rejects(firmwareTransaction(request,f.ops,f.job),/restore_failed/);assert.ok(f.calls.includes('start'));assert.notEqual(f.job.phase,'verified');
});

test('explicit vendor rejection resumes original service without restoring or polling',async()=>{
 const f=fixture();f.ops.install=async()=>{f.calls.push('install');return {accepted:false,dispatched:false}};
 const result=await firmwareTransaction(request,f.ops,f.job);assert.equal(result.status,'failed');assert.equal(f.job.dispatch_attempted,false);assert.ok(f.calls.includes('start'));assert.ok(!f.calls.includes('restore'));
});
test('unsupported restoration implementation blocks firmware before stopping Zigbee',async()=>{
 const f=fixture();f.ops.preflight=async()=>{throw Error('unreviewed_adapter_version')};
 await assert.rejects(firmwareTransaction(request,f.ops,f.job),/unreviewed/);assert.ok(!f.calls.includes('stop'));assert.ok(!f.calls.includes('install'));
});

test('negative SDK acknowledgement without proof of rejection remains uncertain',async()=>{
 const f=fixture();let reads=0;f.ops.state=async()=>reads++===0?{state:'on',installed:'20240101',latest:'20260101',in_progress:false}:{state:'on',installed:'20240101',latest:'20260101',in_progress:null};
 f.ops.install=async()=>{f.calls.push('install');return {accepted:false,dispatched:null}};
 const result=await firmwareTransaction(request,f.ops,f.job);assert.equal(result.status,'pending');assert.equal(f.job.dispatch_attempted,true);assert.ok(!f.calls.includes('start'));assert.ok(!f.calls.includes('restore'));
});

test('known pre-dispatch refusal is distinct from lost acknowledgement or vendor outage',()=>{
 assert.deepEqual(decodeVendorResponse({ok:false,reason:'candidate_changed'},'install',1),{accepted:false,dispatched:false});
 for(const reply of [{ok:false,reason:'vendor_observation_unavailable'},{ok:false,reason:'network_timeout'}])assert.throws(()=>decodeVendorResponse(reply,'install',1));
 assert.throws(()=>decodeVendorResponse({ok:false,reason:'candidate_changed'},'install',1,true));
 assert.deepEqual(decodeVendorResponse({accepted:false,dispatched:null},'install',0),{accepted:false,dispatched:null});
});

test('inventory marks installed firmware ahead of release as current',()=>{
 const inventory=normalizeFirmwareInventory({
  schema_version:1,
  observed_at:now,
  updates:[
   {entity_id:'update.synthetic_core',installed_version:'v3.4.5.dev0',latest_version:'v3.3.1',is_stable:true,in_progress:false,observed_at:now,search_key:'smlight coordinator firmware'},
   {entity_id:'update.synthetic_zigbee',installed_version:'20260311',latest_version:'20240716',is_stable:true,in_progress:false,observed_at:now,search_key:'smlight coordinator firmware'},
  ],
 });
 assert.equal(inventory.updates[0].state_class,'current');
 assert.equal(inventory.updates[0].release_relation,'installed_ahead_of_release');
 assert.equal(inventory.updates[1].state_class,'current');
 assert.equal(inventory.updates[1].release_relation,'installed_ahead_of_release');
});

test('inventory marks newer stable releases as pending and equal versions as current',()=>{
 for(const [installed_version,latest_version] of [['v3.3.1','v3.4.0'],['20240716','20260311'],['v3.4.5.dev0','v3.4.5']]){
  const item=classifyFirmwareUpdate({entity_id:'update.synthetic_coordinator',installed_version,latest_version,is_stable:true});
  assert.equal(item.state_class,'pending');
  assert.equal(item.release_relation,'newer_stable_available');
 }
 for(const [installed_version,latest_version] of [['v3.3.1','v3.3.1'],['v3.3.1','3.3.1'],['20260311','20260311']]){
  const item=classifyFirmwareUpdate({entity_id:'update.synthetic_coordinator',installed_version,latest_version,is_stable:true});
  assert.equal(item.state_class,'current');
  assert.equal(item.release_relation,'same');
 }
});

test('inventory never marks development or unreadable versions as pending',()=>{
 for(const candidate of [
  {installed_version:'v3.3.1',latest_version:'v3.5.0.dev0',is_stable:false},
  {installed_version:'v3.3.1',latest_version:'v3.5.0-beta1',is_stable:true},
  {installed_version:'v3.3.1',latest_version:'v3.5.0',is_stable:false},
  {installed_version:'v3.3.1',latest_version:null,is_stable:false},
  {installed_version:'v3.3.1',latest_version:'',is_stable:true},
  {installed_version:'v3.3.1',latest_version:'unknown',is_stable:true},
  {installed_version:'v3.3.1',latest_version:'not-a-version',is_stable:true},
  {installed_version:'unavailable',latest_version:'v3.3.1',is_stable:true},
 ]){
  const item=classifyFirmwareUpdate({entity_id:'update.synthetic_coordinator',...candidate});
  assert.notEqual(item.state_class,'pending');
  assert.ok(['current','unavailable'].includes(item.state_class));
  assert.equal(item.release_relation,'unknown');
 }
});

test('a non-JSON vendor catalog and the run failure keep a specific static code', () => {
 assert.match(smlightScript,/except json\.JSONDecodeError:raise ValueError\('vendor_catalog_unreadable'\)/);
 assert.match(smlightScript,/'vendor_catalog_unreadable','vendor_auth_unavailable'\] else 'vendor_observation_unavailable'/);
 assert.throws(()=>decodeVendorResponse({ok:false,reason:'vendor_catalog_unreadable'},'inventory',1),/^Error: vendor_catalog_unreadable$/);
 assert.equal(failureLine(Error('vendor_catalog_unreadable')),'ZIGBEE_FIRMWARE observation_failed reason=vendor_catalog_unreadable');
 assert.equal(failureLine(Error('connect ECONNREFUSED 192.0.2.1:80')),'ZIGBEE_FIRMWARE observation_failed reason=unclassified');
 assert.equal(failureLine(undefined),'ZIGBEE_FIRMWARE observation_failed reason=unclassified');
});
