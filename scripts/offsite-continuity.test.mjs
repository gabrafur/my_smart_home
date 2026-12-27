import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dietpiPackages = "dropbear dropbear_bin bluez libtomcrypt1 docker_ce docker_ce_cli docker_ce_rootless_extras containerd_io docker_compose_plugin docker_buildx_plugin docker_model_plugin".split(" ");
const dietpiFacts = dietpiPackages.map(name=>"pkg_"+name+"=unchanged").join(" ");
const source = path.dirname(fileURLToPath(import.meta.url));
const id = "20261218T040000Z-41";
const proof = "components=13 recorder_included=true capture_verified=true remote_verified=true protected=true";
const microseconds = 246871;
const timestamp = `backup_timestamp=2026-12-18T01:02:17.${microseconds}-03:00`;
const detail = `stage=offsite-backup stage_exit=0 ${proof} reason=completed ${timestamp} mqtt_coordination=not_installed readiness=ok mode=production`;
const receipt = `status=success ${proof} bundle_sha256=${"a".repeat(64)} bundle_capture_at=2026-12-18T04:01:10Z finished_at=2026-12-18T04:02:18Z backup_timestamp=2026-12-18T04:02:17.246Z`;

// Only sandbox copies of the bridges. No real Git, backup program, npm or recovery poll.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'offsite-continuity-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const git = path.join(root, 'homeassistant/.git-backup-trigger');
  const daily = path.join(root, 'homeassistant/.daily-update-trigger');
  const evidence = path.join(root, '.local-state/offsite-backup-evidence');
  const scripts = path.join(root, 'scripts');
  for (const dir of [git, daily, evidence, scripts]) fs.mkdirSync(dir, {recursive:true});
  const write = (name, text) => fs.writeFileSync(name, text, {mode:0o700});
  const read = name => fs.readFileSync(name, 'utf8');
  // Exercise receipt ordering on the simulated isolated host. The residential
  // hold is covered separately in repository-dependency-hold.test.mjs.
  write(path.join(scripts,'uname'), '#!/bin/sh\necho generic\n');
  write(path.join(root,'model'), 'fixture');
  for (const file of ['process-git-backup-request.sh','process-update-stage-request.sh',
    'process-repository-dependency-update-request.sh','request-host-git-backup.sh','offsite-continuity.py']) {
    const contents = read(path.join(source,file))
      .replaceAll('/proc/device-tree/model', path.join(root,'model'))
      .replaceAll('/sys/firmware/devicetree/base/model', path.join(root,'model'))
      .replaceAll('/usr/local/lib/raspberry-mcp/git_recovery.py', path.join(root,'absent'))
      .replaceAll('/run/git-backup-trigger',git)
      .replace('if on_pi; then', 'if [ "$FIXTURE_PI" = yes ]; then')
      .replace('now = datetime.now(LOCAL)', 'now = instant(os.getenv("CLOCK", "2026-12-18T04:01:05Z"))')
      .replaceAll('effect_time = datetime.now(LOCAL)', 'effect_time = instant(os.getenv("EFFECT_CLOCK", os.getenv("CLOCK", "2026-12-18T04:01:05Z")))')
      .replace('end = datetime.now(LOCAL)', 'end = instant("2026-12-18T04:02:20Z")');
    write(path.join(scripts,file), contents);
  }
  write(path.join(scripts,'date'),`#!/bin/sh
if [ -f after-sync ]; then CLOCK=$(cat after-sync); fi
case "$*" in
  +%H%M) echo "$MINUTE";;
  +%s%6N) /usr/bin/date -u -d "$CLOCK" +%s%6N;;
  -u*) if [ -f homeassistant/.daily-update-trigger/home-assistant-core-processing ] ||
          [ -f homeassistant/.daily-update-trigger/containers-processing ] ||
          [ -f homeassistant/.daily-update-trigger/codex-cli-processing ]; then echo "$CLOCK"
       elif [ -f homeassistant/.daily-update-trigger/dietpi-processing ]; then
         if [ -n "$FINISH" ] && [ -f dietpi-calls ]; then echo "$FINISH"; else echo "$CLOCK"; fi
       elif [ -f starts ]; then echo 2026-12-18T04:02:20Z
       elif [ -f homeassistant/.daily-update-trigger/offsite-backup-processing ]; then echo 2026-12-18T04:01:05Z
       else echo 2026-12-18T04:00:01Z
       fi;;
  +%H) echo 01;;
  +%F|+%Y-%m-%d) echo 2026-12-18;;
  *) echo 2026-12-18T04:01:03Z;;
esac
`);
  write(path.join(scripts,'git-backup.sh'), '#!/bin/sh\necho "git-backup-reason=$REASON"\nexit "$CODE"\n');
  write(path.join(scripts,'run-daily-host-update.sh'), `#!/bin/sh
set -eu
[ "$1" = offsite-backup ]
echo start >> starts
if flock -n .daily-maintenance.lock true || flock -n .offsite-backup-request-worker.lock true; then exit 91; fi
echo '${detail}' > "$DAILY_UPDATE_DETAIL_FILE"
echo '${receipt}' > homeassistant/.daily-update-trigger/offsite-backup-last-success
exit "$STAGE_CODE"
`);
  write(path.join(scripts,'run-resource-safe.sh'), '#!/bin/sh\necho unexpected >> dependency-starts\nexit 94\n');
  write(path.join(scripts,'update-repository-dependency.mjs'),'');
  write(path.join(git,'requested'),id+'\n');
  const prior = 'status=success finished_at=2026-12-17T04:02:12Z';
  for (const name of ['result','last-success']) write(path.join(daily,'offsite-backup-'+name),prior);
  function run(file, args=[], extra={}) {
    const stage=file==='process-update-stage-request.sh';
    const p = spawnSync(stage?'/usr/bin/flock':file==='/usr/bin/python3'?file:path.join(scripts,file),stage?
      ['-n','.daily-maintenance.lock','/usr/bin/flock','-n','.offsite-backup-request-worker.lock',path.join(scripts,file),...args]:args, {cwd:root,encoding:'utf8',timeout:3000,
      env:{PATH:scripts+':/usr/bin:/bin',FIXTURE_PI:'no',REPOSITORY_DEPENDENCY_NODE_BIN:process.execPath,MINUTE:'0100',STAGE_CODE:'0',CODE:'75',REASON:'validation_busy',...extra}});
    assert.ifError(p.error);
    return p.status;
  }
  return {root,git,daily,prior,run,read,write,claim:path.join(evidence,'git-deferred-2026-12-18'),
    starts:()=>fs.existsSync(path.join(root,'starts')) ? read(path.join(root,'starts')).trim().split('\n').length : 0};
}

const worker = 'process-git-backup-request.sh';
test('unresolved Git admission is never replayed',t=>{
  const f=fixture(t);
  fs.renameSync(path.join(f.git,'requested'),path.join(f.git,'processing'));
  assert.equal(f.run(worker),75);
  assert.equal(f.read(path.join(f.git,'processing')).trim(),id);
  assert(!fs.existsSync(path.join(f.git,'result')));
  assert.equal(f.starts(),0);
});
test('invalid Git input is quarantined before execution and releases the queue',t=>{
  const f=fixture(t);
  const request=path.join(f.git,'requested');
  for (const bad of ['invalid\n',id+'\nsecond\n',id+'x\n',id+'\0\n','']) {
    f.write(request,bad);
    assert.equal(f.run(worker),65);
    assert(!fs.existsSync(path.join(f.git,'processing')));
    assert(!fs.existsSync(path.join(f.git,'result')));
  }
  const rejected=fs.readdirSync(f.git).filter(n=>n.startsWith('rejected.'));
  assert.equal(rejected.length,5);
  for(const dir of rejected) assert.equal(f.read(path.join(f.git,dir,'result')),'status=failed reason=invalid_git_request exit_code=65\n');
  assert.equal(f.run(worker),0);
  f.write(request,id+'\n');
  assert.equal(f.run(worker,[],{CODE:'0'}),0);
  assert.match(f.read(path.join(f.git,'result')),/status=success/);
  assert.equal(f.starts(),0);
});
test('Pi retains the original dependency ID without running an installer',t=>{
  const f=fixture(t);
  const dep='process-repository-dependency-update-request.sh';
  const pending=path.join(f.daily,'repository-dependency-requested');
  f.write(pending,id+'\njoi\n');
  assert.equal(f.run(dep,[],{FIXTURE_PI:'yes'}),75);
  assert.equal(f.run(dep,[],{FIXTURE_PI:'yes'}),0);
  assert.equal(f.read(pending),id+'\njoi\n');
  assert(!fs.existsSync(path.join(f.root,'dependency-starts')));
});
for(const [stageCount,receiptCount,code] of [[13,13,94],[14,14,94],[14,13,75],[12,12,75]])
test(`component counts ${stageCount}/${receiptCount} ${code===94?'release':'hold'} the dependency stage`,t=>{
  const f=fixture(t),count=(text,n)=>text.replace('components=13','components='+n);
  f.write(path.join(f.daily,'repository-dependency-requested'),id+'\njoi\n');
  assert.equal(f.run(worker,[],{CODE:'0',REASON:'none'}),0);
  f.write(path.join(f.daily,'offsite-backup-last-success'),count(receipt,receiptCount));
  f.write(path.join(f.daily,'offsite-backup-result'),count(`host-update stage=offsite-backup status=success request_id=${id} started_at=2026-12-18T04:01:05Z finished_at=2026-12-18T04:02:20Z ${detail}`,stageCount));
  assert.equal(f.run('process-repository-dependency-update-request.sh',[],{CLOCK:'2026-12-18T04:03:00Z'}),code);
});
test('normal receipt permits only verified, ordered, current prerequisites', t=>{
  const f=fixture(t);
  const dep='process-repository-dependency-update-request.sh';
  f.write(path.join(f.daily,'repository-dependency-requested'),id+'\njoi\n');
  assert.equal(f.run(worker,[],{CODE:'0',REASON:'none'}),0);
  const result=`host-update stage=offsite-backup status=success request_id=${id} started_at=2026-12-18T04:01:05Z finished_at=2026-12-18T04:02:20Z ${detail}`;
  const env={CLOCK:'2026-12-18T04:03:00Z'};
  f.write(path.join(f.daily,'offsite-backup-last-success'),receipt);
  f.write(path.join(f.daily,'offsite-backup-result'),result.replace('protected=true','protected=false'));
  assert.equal(f.run(dep,[],env),75);
  f.write(path.join(f.daily,'offsite-backup-result'),result);
  assert.equal(f.run(dep,[],{CLOCK:'2026-12-19T04:03:00Z'}),75);
  assert(!fs.existsSync(path.join(f.root,'dependency-starts')));
  assert.equal(f.run(dep,[],env),94); // Only the synthetic resource sentinel can return 94.
  assert.equal(f.starts(),0);
});

const stageId='20261218T040100Z-57';
const stage='process-update-stage-request.sh';
// Fixtures share a coarse filesystem clock. Make receipt order explicit.
const queue=(f, order=1)=>{
  const file=path.join(f.daily,'offsite-backup-requested');
  f.write(file,stageId+'\n');
  const stamp=fs.statSync(path.join(f.git,'result')).ctimeMs/1000 + order;
  fs.utimesSync(file,stamp,stamp);
};
for(const normal of [true,false]) test('only the stage worker captures, normal='+normal,t=>{
  const f=fixture(t);
  assert.equal(f.run(worker,[],normal?{CODE:'0',REASON:'none'}:{}),normal?0:75);
  assert.equal(f.run(worker),0);
  assert.equal(f.starts(),0);
  queue(f);
  assert.equal(f.run(stage,['offsite-backup']),0);
  const result=f.read(path.join(f.daily,'offsite-backup-result'));
  assert(result.includes('status=success request_id='+stageId));
  assert(result.includes('git_request='+id+' git_status='+(normal?'success':'deferred')));
  assert.equal(fs.existsSync(f.claim),!normal);
  assert.equal(f.starts(),1);
  assert(result.includes("started_at=2026-12-18T04:01:05Z finished_at=2026-12-18T04:02:20Z"));
  // Feed the original worker output into the compiled flow with isolated state.
  const nodes=JSON.parse(fs.readFileSync(path.join(source,"../nodered/flows.json"),"utf8"));
  const clock=class extends Date {static now(){return Date.parse("2026-12-18T04:03:00Z");}};
  const context=new Map([["offsite_intent_v2",{
    id:stageId,git:id,mode:normal?"normal":"copy",day:"2026-12-18",phase:"accepted",
    rc:true,used:false,at:Date.parse("2026-12-18T04:00:59Z")
  }]]);
  const flow={get:k=>context.get(k),set:(k,v)=>context.set(k,v)};
  const node={status(){},error:assert.fail,warn:assert.fail};
  const run=(key,msg)=>{
    const fn=nodes.find(n=>n.id===key);
    assert(fn?.func,key);
    return new Function("msg","node","flow","Date",fn.func)(msg,node,flow,clock);
  };
  const parse=()=>run("daily_update_offsite_parse_result",{payload:result,rc:{code:0}});
  const [,accepted]=parse();
  assert.equal(accepted?.offsite_release,normal);
  const checked=run("daily_update_check_offsite_check",accepted);
  assert.equal(checked.release,normal);
  if(normal){
    const request=run("daily_update_prepare_request",structuredClone(checked));
    assert.equal(request?.payload.event,"daily_update_requested");
    assert.equal(run("daily_update_prepare_request",checked),null);
    assert.equal(context.get("offsite_intent_v2").phase,"dispatching");
  }
  assert.deepEqual(parse(),[null,null]);
  f.write(path.join(f.root,"scripts/run-daily-host-update.sh"), `#!/bin/sh
set -eu
[ "$1" = dietpi ]
echo "$DAILY_OPERATION_ID" >> dietpi-calls
echo 'stage=dietpi stage_exit=0 failure_stage=complete containers_restarted=0 readiness=ok ${dietpiFacts} mode=production' > "$DAILY_UPDATE_DETAIL_FILE"
`);
  const dietpiId = "20261218T040245Z-73";
  const dietpiResult = path.join(f.daily,"dietpi-result");
  f.write(path.join(f.daily,"dietpi-requested"),dietpiId+"\n");
  assert.equal(f.run(stage,["dietpi"],{CLOCK:"2026-12-18T04:03:00Z"}),normal?0:70);
  if(normal){
    const proof=f.read(dietpiResult);
    assert.ok(proof.includes("offsite_request="+stageId+" git_request="+id));
    run("daily_update_parse_result",{payload:proof,rc:{code:0}});
    assert.equal(context.get("offsite_intent_v2").phase,"released");
    assert.equal(context.get("daily_receipt_dietpi_v1").id,dietpiId);
    f.write(path.join(f.daily,"dietpi-requested"),"20261218T040250Z-74\n");
    assert.equal(f.run(stage,["dietpi"],{CLOCK:"2026-12-18T04:03:00Z"}),0);
    assert.equal(f.read(dietpiResult),proof);
    assert.equal(f.read(path.join(f.root,"dietpi-calls")),dietpiId+"\n");
  } else {
    assert.equal(context.get("offsite_intent_v2").phase,"copy_done");
    assert.ok(!fs.existsSync(dietpiResult));
    assert.ok(!fs.existsSync(path.join(f.root,"dietpi-calls")));
  }
  queue(f);
  assert.equal(f.run(stage,['offsite-backup']),70);
  assert.equal(f.starts(),1);
});
test('a later successful Git result cannot authorize an older offsite request',t=>{
  const f=fixture(t);
  assert.equal(f.run(worker,[],{CODE:'0',REASON:'none'}),0);
  const result=path.join(f.git,'result');
  const original=fs.statSync(result,{bigint:true}).ctimeNs;
  queue(f,0.002);
  const queued=fs.statSync(path.join(f.daily,'offsite-backup-requested'),{bigint:true}).mtimeNs;
  assert(original < queued);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
  f.write(result+'.new',f.read(result).replace(id,'20261218T040101Z-89'));
  fs.renameSync(result+'.new',result);
  assert(queued < fs.statSync(result,{bigint:true}).ctimeNs);
  assert.equal(f.run(stage,['offsite-backup']),70);
  assert.equal(f.starts(),0);
  assert.match(f.read(path.join(f.daily,'offsite-backup-result')),/reason=offsite_admission_refused/);
});

for(const code of ['1','75']) test('no retry after stage exit '+code,t=>{
  const f=fixture(t);
  assert.equal(f.run(worker),75);
  queue(f);
  assert.equal(f.run(stage,['offsite-backup'],{STAGE_CODE:code}),Number(code));
  const result=f.read(path.join(f.daily,'offsite-backup-result'));
  assert.match(result,code==='75'?/status=deferred/:/status=failed/);
  const request=result.match(/request_id=([^ ]+)/)[1];
  f.write(path.join(f.daily,'offsite-backup-processing'),request+'\n');
  assert.equal(f.run(stage,['offsite-backup']),0);
  assert.equal(f.read(path.join(f.daily,'offsite-backup-result')),result);
  assert.equal(f.run(stage,['offsite-backup']),0);
  assert.equal(f.starts(),1);
});
test("Git holds the daily lock through the visible result and deferred claim", t => {
  const f = fixture(t);
  f.write(path.join(f.root, "scripts/mv"), `#!/bin/sh
set -eu
case "$*" in
  *result.tmp.*|*held-*)
    /usr/bin/flock -n .daily-maintenance.lock /bin/true && exit 91
    echo held >> lock-trace
    ;;
esac
exec /usr/bin/mv "$@"
`);
  assert.equal(f.run(worker), 75);
  assert.equal(f.read(path.join(f.root, "lock-trace")), "held\nheld\n");
  assert.equal(f.run(worker), 0);
});

test("fresh nightly request survives the cron wait and the request publisher releasing its lock", t => {
  const f = fixture(t);
  assert.equal(f.run(worker), 75);
  queue(f);
  fs.mkdirSync(path.join(f.daily, "offsite-backup-request.lock"));
  assert.equal(f.run(stage, ["offsite-backup"], {CLOCK: "2026-12-18T04:01:55Z"}), 0);
  assert.equal(f.run(stage, ["offsite-backup"]), 0);
  assert.equal(f.starts(), 1);
});

for (const [label, request, clock, expected] of [
  ["last valid enqueue and worker second", "040131", "04:03:31", 0],
  ["Git receipt expired before enqueue", "040132", "04:03:31", 75],
  ["worker wait expired", "040131", "04:03:32", 75],
  ["request timestamp in the future", "040131", "04:01:30", 75],
]) test("offsite UTC boundary: " + label, t => {
  const f = fixture(t);
  assert.equal(f.run(worker), 75);
  const processing = path.join(f.daily, "offsite-backup-processing");
  const result = path.join(f.git, "result");
  f.write(processing, "20261218T" + request + "Z-57\n");
  const stamp = fs.statSync(result).ctimeMs / 1000 + 1;
  fs.utimesSync(processing, stamp, stamp);
  const args = ["-IB", path.join(f.root, "scripts/offsite-continuity.py"), "admit"];
  assert.equal(f.run("/usr/bin/python3", args, {CLOCK: "2026-12-18T" + clock + "Z"}), expected);
  assert.equal(fs.existsSync(f.claim), expected === 0);
  assert.equal(f.starts(), 0);
});

test("a later receipt cannot authorize captures outside the nightly window", t => {
  const f = fixture(t);
  assert.equal(f.run(worker), 75);
  const result = path.join(f.git, "result");
  f.write(result, f.read(result).replace("04:00:01Z", "04:20:01Z"));
  queue(f);
  const request = path.join(f.daily, "offsite-backup-requested");
  f.write(request, "20261218T042002Z-57\n");
  const stamp = fs.statSync(result).ctimeMs / 1000 + 1;
  fs.utimesSync(request, stamp, stamp);
  assert.equal(f.run(stage, ["offsite-backup"], {CLOCK: "2026-12-18T04:20:05Z"}), 70);
  assert.equal(f.starts(), 0);
});

for(const name of ['ambiguous','stale','wrong-id','legacy','unresolved','late','prior','no-reason','other','failure','bad-code']) test('refuse '+name,t=>{
  const f=fixture(t);
  assert.equal(f.run(worker,[],{CODE:name==='failure'?'1':'75',REASON:name==='no-reason'?'':name==='other'?'maintenance_busy':'validation_busy'}),name==='failure'?1:75);
  queue(f);
  if(name==='ambiguous') f.write(path.join(f.git,'requested'),id);
  if(name==='wrong-id') f.write(path.join(f.git,'held-'+id),'mismatch');
  if(name==='legacy') fs.mkdirSync(f.claim);
  if(name==='unresolved') f.write(path.join(f.daily,'offsite-backup-unresolved-1'),id);
  if(name==='late') fs.mkdirSync(path.join(path.dirname(f.claim),'offsite-stage-2026-12-18'));
  if(name==='prior') f.write(path.join(f.daily,'offsite-backup-result'),'status=failed finished_at=2026-12-18T04:00:00Z');
  if(name==='bad-code') f.write(path.join(f.git,'result'),f.read(path.join(f.git,'result')).replace('exit_code=75','exit_code=1'));
  assert.equal(f.run(stage,['offsite-backup'],name==='stale'?{CLOCK:'2026-12-18T04:03:01Z'}:{}),70);
  assert.equal(f.starts(),0);
});

for (const scenario of ["terminal","wrong_code","wrong_operation","missing_claim"]) test("next day after 75 "+scenario,t=>{
  const f=fixture(t);
  assert.equal(f.run(worker),75);
  queue(f);
  assert.equal(f.run(stage,['offsite-backup'],{STAGE_CODE:'75'}),75);
  const result=path.join(f.daily,"offsite-backup-result");
  if(scenario==="wrong_code")f.write(result,f.read(result).replace("exit_code=75","exit_code=1"));
  if(scenario==="wrong_operation")f.write(result,f.read(result).replace(stageId,stageId+"0"));
  if(scenario==="missing_claim")fs.unlinkSync(path.join(f.claim,"../offsite-stage-2026-12-18/intent"));
  f.write(path.join(f.git,"result"),"request_id=20261219T040000Z-100 status=success exit_code=0 reason=none finished_at=2026-12-19T04:00:01Z");
  const queued=path.join(f.daily,"offsite-backup-requested");
  f.write(queued,'20261219T040100Z-55\n');
  const stamp=fs.statSync(path.join(f.git,'result')).ctimeMs/1000+1;
  fs.utimesSync(queued,stamp,stamp);
  assert.equal(f.run(stage,["offsite-backup"],{CLOCK:"2026-12-19T04:01:05Z"}),scenario==="terminal"?0:70);
  assert.equal(f.starts(),scenario==="terminal"?2:1);
});

for(const [state,rc,reason] of [["success",0,"none"],["deferred",75,"validation_busy"],["failed",1,"failure"],["success",75,"none"],["deferred",0,"none"]]){
  test("Git crash reconciliation "+state+"/"+rc,t=>{
    const f=fixture(t);
    const file=path.join(f.git,"processing");
    fs.renameSync(path.join(f.git,"requested"),file);
    fs.utimesSync(file,1,1);
    const result="request_id="+id+"\nstatus="+state+"\nexit_code="+rc+"\nreason="+reason+"\nfinished_at=2026-12-18T04:01:00Z\n";
    f.write(path.join(f.git,"result"),result);
    f.write(path.join(f.root,"scripts/git-backup.sh"),"#!/bin/sh\ntouch executed\nexit 99\n");
    const valid=(state==="success" && rc===0) || (state==="deferred" && rc===75) || state==="failed";
    assert.equal(f.run(worker),valid?0:75);
    assert.equal(fs.existsSync(file),!valid);
    assert.equal(fs.existsSync(path.join(f.git,"held-"+id)),valid && state==="deferred");
    assert.equal(f.read(path.join(f.git,"result")),result);
    assert.equal(fs.existsSync(path.join(f.root,"executed")),false);
  });
}

function dietpiFixture(t, finished = "04:02:20") {
  const f = fixture(t);
  assert.equal(f.run(worker, [], {CODE:"0", REASON:"none"}), 0);
  queue(f);
  assert.equal(f.run(stage, ["offsite-backup"]), 0);
  const result = path.join(f.daily, "offsite-backup-result");
  f.write(result, f.read(result).replace("finished_at=2026-12-18T04:02:20Z", "finished_at=2026-12-18T"+finished+"Z"));
  const claim = path.join(f.root, ".local-state/offsite-backup-evidence/offsite-stage-2026-12-18/update");
  f.write(path.join(f.root,"scripts/run-daily-host-update.sh"), `#!/bin/sh
set -eu
[ "$1" = dietpi ]
cp homeassistant/.daily-update-trigger/dietpi-result running-receipt
echo "$DAILY_OPERATION_ID" >> dietpi-calls
echo 'stage=dietpi stage_exit=0 failure_stage=complete containers_restarted=0 readiness=ok ${dietpiFacts} mode=production' > "$DAILY_UPDATE_DETAIL_FILE"
`);
  const run = (request, clock, name = "requested", extra = {}) => {
    f.write(path.join(f.daily, "dietpi-"+name),request+"\n");
    return f.run(stage, ["dietpi"], {CLOCK:clock,...extra});
  };
  return {...f, claim, run, host:f.run, calls:path.join(f.root,"dietpi-calls"), result:path.join(f.daily,"dietpi-result")};
}

for (const [name, finished, requested, clock, expected] of [
  ["fresh at queue limit", "04:02:20", "040245", "2026-12-18T04:04:45Z", 0],
  ["queue expired", "04:02:20", "040245", "2026-12-18T04:04:46Z", 70],
  ["before backup", "04:02:20", "040219", "2026-12-18T04:03:00Z", 70],
  ["future request", "04:02:20", "040301", "2026-12-18T04:03:00Z", 70],
  ["last second", "04:02:20", "041200", "2026-12-18T04:12:19Z", 0],
  ["copy expired under lock", "04:02:20", "041200", "2026-12-18T04:12:20Z", 70],
  ["long copy", "04:55:00", "045915", "2026-12-18T01:59:59-03:00", 0],
  ["local cutoff", "04:55:00", "045915", "2026-12-18T02:00:00-03:00", 70],
  ["afternoon replay", "04:05:00", "185955", "2026-12-18T16:00:00-03:00", 70],
  ["next local day", "04:02:20", "040300", "2026-12-19T01:03:01-03:00", 70],
]) test("DietPi admission: "+name, t => {
  const f = dietpiFixture(t, finished);
  const request = "20261218T"+requested+"Z-73";
  assert.equal(f.run(request, clock), expected);
  assert.equal(fs.existsSync(f.claim), expected === 0);
  assert.equal(fs.existsSync(f.calls), expected === 0);
  if (expected === 0) {
    const result = f.read(f.result);
    assert.equal(f.run(request, "2026-12-18T19:00:00Z", "processing"), 0);
    assert.equal(f.read(f.result), result);
    assert.equal(f.read(f.calls), request+"\n");
  }
});

test("DietPi admission: lost ACK, replacement IDs cannot rewrite the original receipt", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  assert.equal(f.run(first, "2026-12-18T04:03:00Z"), 0);
  const original = f.read(f.result);
  assert.ok(original.includes("status=success request_id="+first+" "));
  assert.ok(original.includes(" offsite_request="+stageId+" git_request="+id+" "));
  assert.equal(f.read(f.claim), "request_id="+stageId+" dietpi_request="+first+"\n");
  for (const name of ["requested","processing"]) {
    assert.equal(f.run("20261218T040310Z-92", "2026-12-18T04:04:00Z", name), 0);
    assert.equal(f.read(f.result), original);
    assert.ok(!fs.existsSync(path.join(f.daily,"dietpi-processing")));
  }
  assert.equal(f.read(f.calls), first+"\n");
});

test("DietPi admission: ambiguous interruption or crossed receipt is held, not replayed", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  f.write(f.claim,"request_id="+stageId+" dietpi_request="+first+"\n");
  const request = "20261218T040310Z-92";
  const clock = "2026-12-18T04:04:00Z";
  assert.equal(f.run(first,clock,"processing"),70);
  assert.ok(!fs.existsSync(f.result));
  const crossed = "host-update stage=dietpi status=success request_id="+first+
    " started_at=2026-12-18T04:02:59Z finished_at=2026-12-18T04:03:00Z offsite_request="+stageId+" git_request="+request;
  f.write(f.result,crossed);
  assert.equal(f.run(request,clock),70);
  assert.equal(f.read(f.result),crossed);
  assert.equal(fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-unresolved-")).length,2);
  assert.ok(!fs.existsSync(f.calls));
});

test("DietPi admission: legacy terminal remains readable but cannot admit a new effect", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  const legacy = "host-update stage=dietpi status=success request_id="+first+" started_at=2026-12-18T04:03:00Z";
  f.write(f.claim,"request_id="+stageId+"\n");
  f.write(f.result,legacy);
  assert.equal(f.run(first,"2026-12-18T04:04:00Z","processing"),0);
  for (const name of ["requested","processing"]) {
    assert.equal(f.run("20261218T040310Z-92","2026-12-18T04:04:00Z",name),70);
    assert.equal(f.read(f.result),legacy);
  }
  assert.equal(fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-refused-legacy-")).length,2);
  assert.ok(!fs.existsSync(f.calls));
});

for (const state of ["success", "running"]) test("DietPi admission: missing marker with "+state+" receipt", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  assert.equal(f.run(first, "2026-12-18T04:03:00Z"), 0);
  const original = state === "success" ? f.read(f.result) : f.read(path.join(f.root,"running-receipt"));
  assert.ok(original.includes("status="+state+" request_id="+first+" "));
  assert.ok(original.includes("offsite_request="+stageId+" git_request="+id));
  assert.ok(Buffer.byteLength(original) < 700);
  fs.unlinkSync(f.claim);
  f.write(f.result,original);
  for (const name of ["requested", "processing"]) {
    assert.equal(f.run("20261218T040310Z-92","2026-12-18T04:04:00Z",name),state==="success"?0:70);
    assert.equal(f.read(f.result),original);
    assert.equal(f.read(f.calls),first+"\n");
    assert.ok(!fs.existsSync(f.claim));
  }
  assert.equal(fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-unresolved-")).length,state==="success"?0:2);
});

for (const reason of ["expired", "malformed", "missing evidence"]) test("DietPi admission: preserve previous result on "+reason, t => {
  const f = dietpiFixture(t);
  const old = "host-update stage=dietpi status=success request_id=20261217T040245Z-90 "+
    "started_at=2026-12-17T04:03:00Z finished_at=2026-12-17T04:04:00Z stage=dietpi stage_exit=0 mode=production\n";
  f.write(f.result,old);
  const request = "20261218T040245Z-91"+(reason==="malformed"?"\nextra":"");
  if (reason==="missing evidence") fs.unlinkSync(path.join(f.daily,"offsite-backup-last-success"));
  assert.equal(f.run(request,reason==="expired"?"2026-12-18T19:00:00Z":"2026-12-18T04:03:00Z"),70);
  assert.equal(f.read(f.result),old);
  const refused = fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-refused-"));
  assert.equal(refused.length,1);
  assert.equal(f.read(path.join(f.daily,refused[0])),request+"\n");
  assert.ok(!fs.existsSync(f.calls));
  assert.ok(!fs.existsSync(f.claim));
});

for (const [status, code] of [["failed",1], ["deferred",75]]) test("DietPi admission: "+status+" remains consumed", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  const script = path.join(f.root,"scripts/run-daily-host-update.sh");
  f.write(script,f.read(script)+"exit "+code+"\n");
  assert.equal(f.run(first,"2026-12-18T04:03:00Z"),code);
  const prior = f.read(f.result);
  assert.ok(prior.includes("status="+status+" request_id="+first+" "));
  assert.equal(f.run("20261218T040310Z-92","2026-12-18T04:04:00Z"),0);
  assert.equal(f.read(f.result),prior);
  assert.equal(f.read(f.calls),first+"\n");
});

test("DietPi admission: keep the processing record if terminal reconciliation cannot sync", t => {
  const f = dietpiFixture(t);
  const first = "20261218T040245Z-91";
  assert.equal(f.run(first,"2026-12-18T04:03:00Z"),0);
  const original = f.read(f.result);
  f.write(path.join(f.root,"scripts/sync"),`#!/bin/sh
case "$*" in
  *dietpi-result*) exit 74 ;;
esac
exec /usr/bin/sync "$@"
`);
  const processing = path.join(f.daily,"dietpi-processing");
  assert.equal(f.run(first,"2026-12-18T04:04:00Z","processing"),74);
  assert.equal(f.read(processing),first+"\n");
  assert.equal(f.read(f.result),original);
  assert.equal(f.read(f.calls),first+"\n");
});

test("DietPi admission: unreadable prior proof is ambiguous, not a confirmed refusal", t => {
  const f = dietpiFixture(t);
  fs.mkdirSync(f.result);
  assert.equal(f.run("20261218T040310Z-92","2026-12-18T04:04:00Z"),70);
  assert.ok(fs.statSync(f.result).isDirectory());
  assert.equal(fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-unresolved-")).length,1);
  assert.ok(!fs.existsSync(f.calls));
});

for (const previous of [false, true]) test("DietPi admission: retained uncertainty blocks a new effect, prior result="+previous, t => {
  const f = dietpiFixture(t);
  const uncertain = path.join(f.daily,"dietpi-unresolved-original");
  const original = "20261218T040245Z-91\n";
  f.write(uncertain,original);
  const last = "host-update stage=dietpi status=success request_id=20261217T040245Z-90 "+
    "started_at=2026-12-17T04:03:00Z finished_at=2026-12-17T04:04:00Z stage=dietpi stage_exit=0 mode=production\n";
  if (previous) f.write(f.result,last);
  const attempted = "20261218T040310Z-92";
  assert.equal(f.run(attempted,"2026-12-18T04:04:00Z"),70);
  assert.equal(f.read(uncertain),original);
  assert.equal(fs.existsSync(f.result),previous);
  if (previous) assert.equal(f.read(f.result),last);
  assert.ok(!fs.existsSync(f.claim));
  assert.ok(!fs.existsSync(f.calls));
  const refused = fs.readdirSync(f.daily).filter(n=>n.startsWith("dietpi-refused-admission-"));
  assert.equal(refused.length,1);
  assert.equal(f.read(path.join(f.daily,refused[0])),attempted+"\n");
});

test("DietPi admission: cutoff reached during reservation leaves no effect", t => {
  const f = dietpiFixture(t, "04:55:00");
  const request = "20261218T045915Z-73";
  assert.equal(f.run(request,"2026-12-18T04:59:59Z","requested",{
    EFFECT_CLOCK:"2026-12-18T05:00:00Z",
  }),70);
  assert.ok(f.read(f.claim).includes("dietpi_request="+request));
  assert.ok(!fs.existsSync(f.calls));
  assert.ok(!fs.existsSync(f.result));
});

const core = "home-assistant-core";
const parentId = "20261218T040245Z-91";
const coreId = "20261218T040400Z-92";
const coreNow = "2026-12-18T04:04:15Z";
function coreFixture(t, finish = "04:03:30", syncFailure = false) {
  const f = dietpiFixture(t);
  const scripts = path.join(f.root,"scripts");
  const update = path.join(scripts,"run-daily-host-update.sh");
  const sync = path.join(scripts,"sync");
  if (syncFailure) f.write(sync,`#!/bin/sh
case "$*" in *dietpi-result.*) if [ -f dietpi-calls ]; then exit 74; fi ;; esac
exec /usr/bin/sync "$@"
`);
  assert.equal(f.run(parentId,"2026-12-18T04:03:00Z","requested",{FINISH:"2026-12-18T"+finish+"Z"}),syncFailure?74:0);
  if (syncFailure) fs.unlinkSync(sync);
  f.write(update,`#!/bin/sh
set -eu
[ "$1" = home-assistant-core ]
cp homeassistant/.daily-update-trigger/home-assistant-core-result core-running
echo "$DAILY_OPERATION_ID" >> core-calls
echo 'stage=home-assistant-core stage_exit=0 readiness=ok image_homeassistant=current mode=production' > "$DAILY_UPDATE_DETAIL_FILE"
exit "$STAGE_CODE"
`);
  const claim = path.dirname(f.claim);
  const file = name => path.join(f.daily,core+"-"+name);
  function start(request=coreId, clock=coreNow, extra={}, pending="requested") {
    f.write(file(pending), request+"\n");
    return f.host(stage,[core],{CLOCK:clock,...extra});
  }
  return {...f, file, start, seal:path.join(claim,"dietpi-result"), marker:path.join(claim,"core"),
    terminal:path.join(claim,core+"-result"), effects:path.join(f.root,"core-calls")};
}

const containers = "containers";
const codexCli = "codex-cli";
const containersId = "20261218T040430Z-93";
const cliId = "20261218T040500Z-94";
const successorClock = (time) => "2026-12-18T" + time + "Z";

function successorsFixture(t) {
  const f = coreFixture(t);
  assert.equal(f.start(), 0);
  f.write(path.join(f.root, "scripts/run-daily-host-update.sh"), `#!/bin/sh
set -eu
echo "$DAILY_OPERATION_ID" >> successor-calls
case "$1" in
  containers) echo 'stage=containers stage_exit=0 readiness=ok image_portainer=current image_mosquitto=held image_matter_server=current image_zigbee2mqtt=converged image_appdaemon=current image_nodered=current mode=production' ;;
  codex-cli) echo 'stage=codex-cli stage_exit=0 codex-cli-update status=success action=current from=1.2.3 to=1.2.3 mode=production' ;;
  *) exit 64 ;;
esac > "$DAILY_UPDATE_DETAIL_FILE"
`);
  const queue = (next, request, parent, deadline, phase = "requested") => {
    f.write(path.join(f.daily, next + "-" + phase), `${request}\nparent_request=${parent} deadline_ms=${Date.parse(successorClock(deadline))}\n`);
  };
  const run = (next, time) => f.host(stage, [next], { CLOCK: successorClock(time) });
  const calls = () => {
    const file = path.join(f.root, "successor-calls");
    return fs.existsSync(file) ? f.read(file).trim().split("\n") : [];
  };
  const projection = (next) => path.join(f.daily, next + "-result");
  const privateFile = (name) => path.join(path.dirname(f.marker), name);
  return { ...f, queue, run, calls, projection, privateFile };
}

test("bound successors use the same ID after pre-reservation recovery and replay", t => {
  const f = successorsFixture(t);
  f.queue(containers, containersId, coreId, "04:14:15", "processing");
  assert.equal(f.run(containers, "04:04:35"), 0);
  assert.match(f.read(f.projection(containers)), new RegExp(`request_id=${containersId} .*parent_request=${coreId}`));
  assert.equal(f.read(f.projection(containers)), f.read(f.privateFile(containers + "-result")));
  f.queue(containers, "20261218T040437Z-95", coreId, "04:14:15");
  assert.equal(f.run(containers, "04:04:40"), 0);
  f.queue(codexCli, cliId, containersId, "04:14:35");
  assert.equal(f.run(codexCli, "04:05:08"), 0);
  assert.equal(f.read(f.projection(codexCli)), f.read(f.privateFile(codexCli + "-result")));
  assert.deepEqual(f.calls(), [containersId, cliId]);
});

test("bound successor rechecks the deadline after syncing and preserves the terminal receipt", t => {
  const f = successorsFixture(t);
  f.queue(containers, containersId, coreId, "04:04:43");
  f.write(path.join(f.root, "scripts/sync"), `#!/bin/sh
set -eu
/usr/bin/sync "$@"
case "$*" in
  */.daily-update-trigger)
    if grep -q 'status=running ' "${f.projection(containers)}"; then
      echo "2026-12-18T04:04:43Z" > after-sync
    fi ;;
esac
`);
  assert.equal(f.run(containers, "04:04:40"), 75);
  assert.match(f.read(f.projection(containers)), /status=deferred .*reason=admission_expired effect=not_started/);
  assert.equal(f.read(f.projection(containers)), f.read(f.privateFile(containers + "-result")));
  assert.deepEqual(f.calls(), []);
});

test("a reserved successor without a result cannot execute again", t => {
  const f = successorsFixture(t);
  const deadline = "04:14:15";
  f.queue(containers, containersId, coreId, deadline, "processing");
  const reserved = `request_id=${stageId} git_request=${id} child_request=${containersId} parent_request=${coreId} deadline_ms=${Date.parse(successorClock(deadline))}\n`;
  f.write(f.privateFile(containers), reserved);
  assert.equal(f.run(containers, "04:04:36"), 70);
  assert.deepEqual(f.calls(), []);
  assert.equal(f.read(f.privateFile(containers)), reserved);
  assert.equal(fs.existsSync(f.projection(containers)), false);
  assert.equal(fs.readdirSync(f.daily).filter(name => name.startsWith("containers-unresolved-")).length, 1);
});

test("a same-day receipt cannot authorize the afternoon CLI update", t => {
  const f = successorsFixture(t);
  f.queue(containers, containersId, coreId, "04:14:15");
  assert.equal(f.run(containers, "04:04:35"), 0);
  f.queue(codexCli, "20261218T190000Z-96", containersId, "19:05:00");
  assert.equal(f.run(codexCli, "19:00:05"), 70);
  assert.deepEqual(f.calls(), [containersId]);
});

test("Core admission: the flow reconciles the real worker receipt after a lost ACK", t=>{
  const f=coreFixture(t);
  const graph=JSON.parse(fs.readFileSync(path.join(source,"../nodered/flows.json"),"utf8"));
  const nodes=new Map(graph.map(node=>[node.id,node]));
  const state=new Map();
  const flow={get:(key,store="memoryOnly")=>state.get(store+" "+key),
    set:(key,value,store="memoryOnly")=>state.set(store+" "+key,structuredClone(value))};
  const node={status(){},error:assert.fail,warn:assert.fail};
  const clock=class extends Date {static now(){return Date.parse(coreNow);}};
  const step=(name,msg)=>new Function("msg","node","flow","Date",nodes.get("daily_update_"+name).func)(msg,node,flow,clock);
  const rc={code:0};
  flow.set("daily_receipt_dietpi_v1",{
    id:parentId,at:Date.parse("2026-12-18T04:02:45Z"),offsite:stageId,git:id,used:false,
  },"persistent");
  step("core_parse_result",{payload:"",rc});
  const [,parent]=step("parse_result",{payload:f.read(f.result),rc});
  const check=step("check_dietpi_check",parent);
  assert.equal(check.release,true);
  assert.equal(step("core_prepare",check).payload.stage,core);
  assert.equal(f.start(),0);

  const terminal=f.read(f.file("result"));
  const [,completed]=step("core_parse_result",{payload:terminal,rc});
  assert.equal(completed.payload.status,"success");
  assert.equal(flow.get("daily_receipt_core_v1","persistent").id,coreId);
  assert.equal(flow.get("daily_core_handoff_v1","persistent").phase,"released");
  assert.equal(f.start("20261218T040420Z-97","2026-12-18T04:04:25Z"),0);
  assert.equal(f.read(f.file("result")),terminal);
  assert.equal(f.read(f.effects),coreId+"\n");
});

for(const code of [0,1,75]) test("Core admission: replay terminal "+code+" without reapplying", t=>{
  const f=coreFixture(t);
  assert.equal(f.start(coreId,coreNow,{STAGE_CODE:String(code)}),code);
  const binding="dietpi_request="+parentId+" offsite_request="+stageId+" git_request="+id;
  assert.ok(f.read(path.join(f.root,"core-running")).includes(binding));
  const terminal=f.read(f.terminal);
  assert.ok(terminal.includes(binding) && terminal.length<700);
  assert.equal(f.read(f.file("result")),terminal);
  assert.ok(!fs.existsSync(f.file("requested")));
  assert.ok(f.read(f.marker).includes("core_request="+coreId));
  for(const kind of ["requested","processing"]){
    assert.equal(f.start("20261218T040420Z-97","2026-12-18T04:04:25Z",{},kind),0);
    assert.equal(f.read(f.file("result")),terminal);
  }
  fs.unlinkSync(f.marker);
  assert.equal(f.start(),0);
  assert.equal(f.read(f.effects),coreId+"\n");
});

for(const [scenario,finish,requested,clock,rc] of [
  ["10 minutes","040330","041325","041330",70],
  ["queue limit","040330","040400","040600",0],
  ["queue expired","040330","040400","040601",70],
  ["before parent","040330","040329","040400",70],
  ["last second","055900","055910","055959",0],
  ["03h BRT","055900","055910","060000",70],
  ["afternoon","040330","185959","190000",70],
]) test("Core admission: "+scenario, t=>{
  const time=s=>s.replace(/(..)(..)(..)/,"$1:$2:$3");
  const f=coreFixture(t,time(finish));
  assert.equal(f.start("20261218T"+requested+"Z-92","2026-12-18T"+time(clock)+"Z"),rc);
  assert.equal(fs.existsSync(f.effects),rc===0);
});

test("Core admission: sealed DietPi survives failed sync until exact reconciliation", t=>{
  const f=coreFixture(t,"04:03:30",true);
  assert.match(f.read(f.seal),/status=success/);
  assert.match(f.read(f.result),/status=running/);
  assert.equal(f.start(),70);
  assert.ok(!fs.existsSync(f.effects));
  assert.equal(f.host(stage,["dietpi"],{CLOCK:coreNow}),0);
  assert.equal(f.read(f.result),f.read(f.seal));
  assert.equal(f.read(f.calls),parentId+"\n");
  assert.equal(f.start(),0);
});

for(const [scenario,breakProof] of [
  ["absent private receipt", f=>fs.unlinkSync(f.seal)],
  ["legacy DietPi", f=>f.write(f.claim,"request_id="+stageId+"\n")],
  ["crossed marker", f=>f.write(f.claim,f.read(f.claim).replace(parentId,coreId))],
  ["different Git", f=>f.write(path.join(f.git,"result"),f.read(path.join(f.git,"result")).replace(id,coreId))],
  ["different copy", f=>f.write(path.join(f.daily,"offsite-backup-result"),f.read(path.join(f.daily,"offsite-backup-result")).replace(stageId,coreId))],
  ["replaced projection", f=>f.write(f.result,f.read(f.result).replace(parentId,coreId))],
  ["held package changed", f=>[f.seal,f.result].forEach(file=>f.write(file,f.read(file).replace("pkg_bluez=unchanged","pkg_bluez=changed_held")))],
  ["uncertain earlier effect", f=>f.write(f.file("unresolved-original"),coreId+"\n")],
  ["same day legacy Core", f=>f.write(f.file("result"),"host-update stage=home-assistant-core status=success request_id="+coreId+" started_at="+coreNow+" finished_at="+coreNow+"\n")],
]) test("Core admission: no effect with "+scenario, t=>{
  const f=coreFixture(t);
  breakProof(f);
  assert.equal(f.start(),70);
  assert.ok(!fs.existsSync(f.effects));
  assert.ok(!fs.existsSync(f.marker));
});

test("Core admission: interrupted execution remains uncertain and cannot be repeated", t=>{
  const f=coreFixture(t);
  assert.equal(f.start(),0);
  fs.unlinkSync(f.terminal);
  fs.copyFileSync(path.join(f.root,"core-running"),f.file("result"));
  assert.equal(f.start(coreId,coreNow,{},"processing"),70);
  assert.equal(f.start(),70);
  assert.equal(f.read(f.effects),coreId+"\n");
  assert.match(f.read(f.file("result")),/status=running/);
});
test("Core admission: a cutoff during the durable reservation leaves no effect", t=>{
  const f=coreFixture(t,"05:59:00");
  assert.equal(f.start("20261218T055910Z-92","2026-12-18T05:59:59Z",{EFFECT_CLOCK:"2026-12-18T06:00:00Z"}),70);
  assert.ok(fs.existsSync(f.marker));
  assert.ok(!fs.existsSync(f.effects));
});

const oneMicrosecondLater = time => time + "." + String(1).padStart(6,"0");
for (const [name, which, finish, requested, before, after, code] of [
  ["Core absolute", core, "05:59:00", "055910", "05:59:59", "06:00:00", 75],
  ["Core parent", core, "04:03:30", "041300", "04:13:29", "04:13:30", 75],
  ["DietPi absolute", "dietpi", "04:55:00", "045910", "04:59:59", "05:00:00", 75],
  ["DietPi parent", "dietpi", "04:02:20", "041205", "04:12:19", "04:12:20", 75],
  ["Core exact queue age", core, "04:03:30", "040400", "04:05:59", "04:06:00", 0],
  ["Core past queue age", core, "04:03:30", "040400", "04:05:59", oneMicrosecondLater("04:06:00"), 75],
  ["DietPi past queue age", "dietpi", "04:02:20", "040300", "04:04:59", oneMicrosecondLater("04:05:00"), 75],
]) test("Worker admission after running sync: "+name, t=>{
  const f=which===core?coreFixture(t,finish):dietpiFixture(t,finish);
  const request="20261218T"+requested+"Z-95";
  const effect=which===core?f.effects:f.calls;
  const launch=which===core?f.start:f.run;
  const result=path.join(f.daily,which+"-result");
  const privateResult=path.join(path.dirname(f.claim),which+"-result");
  f.write(path.join(f.root,"scripts/sync"),`#!/bin/sh
set -eu
/usr/bin/sync "$@"
case "$*" in
  */.daily-update-trigger)
    if grep -q 'status=running ' "${result}"; then
      cp "${result}" running-before-cutoff
      echo "2026-12-18T${after}Z" > after-sync
    fi ;;
esac
`);
  assert.equal(launch(request,"2026-12-18T"+before+"Z"),code);
  const terminal=f.read(result);
  const running=f.read(path.join(f.root,"running-before-cutoff"));
  assert.doesNotMatch(terminal+running,/admission_(from|until)=/);
  assert.equal(terminal,f.read(privateResult));
  assert.ok(fs.existsSync(which===core?f.marker:f.claim));
  assert.equal(fs.existsSync(effect),code===0);
  if (code===75) {
    assert.ok(terminal.includes("status=deferred request_id="+request+" "));
    assert.match(terminal,/exit_code=75 .*stage_exit=75 reason=admission_expired effect=not_started/);
    assert.ok(!fs.existsSync(path.join(f.daily,which+"-requested")));
    assert.equal(launch(request,"2026-12-18T"+after+"Z"),0);
    assert.equal(f.read(result),terminal);
    assert.ok(!fs.existsSync(effect));
  }
});

for(const which of ["dietpi",core]) for(const fault of ["absent","no mode","wrong stage","exit","readiness"]) {
  test("Worker receipt: "+which+" "+fault, t=>{
    const f=which===core?coreFixture(t):dietpiFixture(t);
    const launch=which===core?f.start:f.run;
    const effect=which===core?f.effects:f.calls;
    const script=path.join(f.root,"scripts/run-daily-host-update.sh");
    const body={
      absent:":",
      "no mode":'echo "stage=$1 stage_exit=0 readiness=ok" > "$DAILY_UPDATE_DETAIL_FILE"',
      "wrong stage":'echo "stage=containers stage_exit=0 readiness=ok mode=production" > "$DAILY_UPDATE_DETAIL_FILE"',
      exit:'echo "stage=$1 stage_exit=1 readiness=ok mode=production" > "$DAILY_UPDATE_DETAIL_FILE"',
      readiness:'echo "stage=$1 stage_exit=0 mode=production" > "$DAILY_UPDATE_DETAIL_FILE"',
    }[fault];
    f.write(script,`#!/bin/sh
set -eu
echo "$DAILY_OPERATION_ID" >> "${effect}"
${body}
`);
    assert.equal(launch(coreId,coreNow),70);
    const result=path.join(f.daily,which+"-result");
    const line=f.read(result);
    assert.match(line,/status=failed .*exit_code=70 .*offsite_request=.*git_request=/);
    if (which===core) assert.ok(line.includes("dietpi_request="+parentId));
    assert.equal(line,f.read(path.join(path.dirname(f.claim),which+"-result")));
    assert.equal(launch(coreId,coreNow),0);
    assert.equal(f.read(result),line);
    assert.equal(f.read(effect),coreId+"\n");
  });
}

for(const [which, original, replacement, allowed=false] of [
  [core," image_homeassistant=current",""],
  [core,"image_homeassistant=current","image_homeassistant=unknown"],
  [core,"image_homeassistant=current","image_homeassistant=held",true],
  [core,"image_homeassistant=current","image_homeassistant=converged publication=deferred",true],
  ["dietpi"," failure_stage=complete",""],
  ["dietpi","failure_stage=complete","failure_stage=apt-get-upgrade"],
  ["dietpi"," containers_restarted=0",""],
  ["dietpi","containers_restarted=0","containers_restarted=-1"],
  ["dietpi"," pkg_docker_model_plugin=unchanged",""],
  ["dietpi","pkg_bluez=unchanged","pkg_bluez=changed_held"],
  ["dietpi","pkg_bluez=unchanged","pkg_bluez=unknown"],
  ["dietpi","pkg_dropbear=unchanged pkg_dropbear_bin=unchanged","pkg_dropbear=held pkg_dropbear_bin=changed",true],
  ...[core,"dietpi"].map(stage=>[stage,"readiness=ok","readiness=degraded:homeassistant,mqtt"]),
]) test("Bound facts "+which+": "+original+" -> "+replacement, t=>{
  const f=which===core?coreFixture(t):dietpiFixture(t);
  const launch=which===core?f.start:f.run;
  const script=path.join(f.root,"scripts/run-daily-host-update.sh");
  const base=f.read(script);
  assert.ok(base.includes(original));
  f.write(script,base.replace(original,replacement));
  assert.equal(launch(coreId,coreNow),allowed?0:70);
  const line=f.read(path.join(f.daily,which+"-result"));
  assert.equal(line,f.read(path.join(path.dirname(f.claim),which+"-result")));
  assert.ok(line.includes("status="+(allowed?"success":"failed")+" request_id="+coreId+" "));
  if (original==="readiness=ok") {
    assert.ok(line.includes("reason=maintenance_return_unconfirmed"));
    assert.ok(line.includes(replacement));
  } else if (!allowed) assert.ok(line.includes("reason=stage_receipt_invalid"));
  assert.equal(launch(coreId,coreNow),0);
  assert.equal(f.read(which===core?f.effects:f.calls),coreId+"\n");
});
