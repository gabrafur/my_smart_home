import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { promotionRetryAllowed, remoteUnavailable, promotionStageEvidence, promotionStageReason, publicPromotionReason, nextPromotionStatus } from './promote-kia-uvo-candidate.mjs';
const source=fs.readFileSync(new URL('./promote-kia-uvo-candidate.mjs',import.meta.url),'utf8');
for(const value of ['PRIVATE_TOKEN=secret','__proto__','constructor','toString',null,undefined,42,{}])test('unrecognized stage never becomes diagnostic text '+String(value),()=>{
 assert.deepEqual(promotionStageEvidence(value),{failure_stage:null,effect_state:'unknown'});
 assert.equal(promotionStageReason(value),'promotion_stage_unknown');
 assert.equal(publicPromotionReason(value),null);
});
test('old failure without stage stays unknown and is never reclassified',()=>{
 const previous={state:'failed',source_commit:'a'.repeat(40),reason:'PRIVATE_REASON',reason_code:null};
 const result=nextPromotionStatus(previous,{state:'failed',source_commit:'a'.repeat(40),reason_code:null},'2026-10-26T06:11:36.374Z');
 assert.equal(result.failure_stage,null);assert.equal(result.effect_state,'unknown');assert.equal(result.reason_code,null);
});
test('successful progress clears previous failure stage',()=>{
 const previous={state:'failed',failure_stage:'runtime_apply',effect_state:'runtime_outcome_unknown'};
 const result=nextPromotionStatus(previous,{state:'runtime_applied',reason:null});
 assert.equal(result.failure_stage,null);assert.equal(result.effect_state,'unknown');assert.equal(result.reason_code,null);
});
test('actual public writer exports only fixed fields and stage enums',()=>{
 const start=source.indexOf('function writePublicStatus('),end=source.indexOf('\nexport function publicPromotionReason',start);
 let publicRow=null;
 const ctx={promotionPublicStatusPath:'synthetic-public-status',process:{pid:1},publicPromotionReason,promotionStageEvidence,
 fs:{writeFileSync(_path,content){publicRow=JSON.parse(content);},renameSync(){}}};
 vm.runInNewContext(source.slice(start,end)+'\nglobalThis.write=writePublicStatus;',ctx,{timeout:1000});
 ctx.write({state:'failed',target:'v3.20.0',updated_at:'2026-10-26T21:00:00Z',failure_stage:'runtime_apply',reason_code:'runtime_application_unconfirmed',reason:'PRIVATE_REASON',token:'PRIVATE_TOKEN',stack:'PRIVATE_STACK'});
 assert.equal(publicRow.failure_stage,'runtime_apply');assert.equal(publicRow.effect_state,'runtime_outcome_unknown');assert.equal(publicRow.reason_code,'runtime_application_unconfirmed');
 assert.ok(!JSON.stringify(publicRow).includes('PRIVATE'));
 assert.deepEqual(Object.keys(publicRow).sort(),['schema_version','state','target','updated_at','reason_code','failure_stage','effect_state'].sort());
});
test('the same candidate is retried only when the runtime was never touched',()=>{
 const now=Date.parse('2027-01-01T15:00:00Z');
 const row={state:'failed',failure_stage:'candidate_validation',effect_state:'runtime_not_attempted',finished_at:'2027-01-01T13:50:40Z'};
 assert.equal(promotionRetryAllowed(row,now),true);
 for(const change of [{finished_at:'2027-01-01T14:56:00Z'},{finished_at:'2027-01-02T00:00:00Z'},{finished_at:undefined},
  {state:'completed'},{state:'applying'},{effect_state:undefined},{effect_state:'unknown'},{failure_stage:undefined},
  {failure_stage:'runtime_apply'},{failure_stage:'runtime_apply',effect_state:'runtime_outcome_unknown'},
  {failure_stage:'git_publication'},{failure_stage:'candidate_cleanup'}])
  assert.equal(promotionRetryAllowed({...row,...change},now),false,JSON.stringify(change));
 assert.equal(promotionRetryAllowed(undefined,now),false);
 for(const [failures,minutes] of [[undefined,5],[1,5],[2,10],[4,40],[5,60],[90,60],['x',5]]){
  const after=m=>promotionRetryAllowed({...row,failures},Date.parse(row.finished_at)+m*60000);
  assert.equal(after(minutes-0.1),false);assert.equal(after(minutes),true);
 }
});
test('a short network loss waits and refused access still fails',()=>{
 for(const text of ['Could not resolve host: github.com','ssh: Could not resolve hostname ssh.github.com: Temporary failure in name resolution','Failed to connect to github.com port 443','connect to host ssh.github.com port 443: Connection timed out'])assert.equal(remoteUnavailable(text),true,text);
 for(const text of ['Host key verification failed.','Permission denied (publickey).',"fatal: couldn't find remote ref refs/heads/x",''])assert.equal(remoteUnavailable(text),false,text);
});
