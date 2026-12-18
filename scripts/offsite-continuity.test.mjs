import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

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
      .replace('now = datetime.now(LOCAL)', 'now = instant(os.getenv("CLOCK", "2026-12-18T04:01:05Z"))')
      .replace('end = datetime.now(LOCAL)', 'end = instant("2026-12-18T04:02:20Z")');
    write(path.join(scripts,file), contents);
  }
  write(path.join(scripts,'date'),`#!/bin/sh
case "$*" in
  +%H%M) echo "$MINUTE";;
  -u*) echo 2026-12-18T04:00:01Z;;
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
  write(path.join(git,'processing'),id+'\n');
  write(path.join(git,'daily-window-2026-12-18'),`request_id=${id} observed_at=2026-12-18T04:00:01Z\n`);
  const prior = 'status=success finished_at=2026-12-17T04:02:12Z';
  for (const name of ['result','last-success']) write(path.join(daily,'offsite-backup-'+name),prior);
  function run(file, args=[], extra={}) {
    const p = spawnSync(path.join(scripts,file), args, {cwd:root,encoding:'utf8',timeout:3000,
      env:{PATH:scripts+':/usr/bin:/bin',REPOSITORY_DEPENDENCY_NODE_BIN:process.execPath,
        MINUTE:'0100',STAGE_CODE:'0',CODE:'75',REASON:'validation_busy',...extra}});
    assert.ifError(p.error);
    return p.status;
  }
  return {root,git,daily,prior,run,read,write,claim:path.join(evidence,'git-deferred-2026-12-18'),
    starts:()=>fs.existsSync(path.join(root,'starts')) ? read(path.join(root,'starts')).trim().split('\n').length : 0};
}

const worker = 'process-git-backup-request.sh';
test('bridge records the existing ID only during the local scheduled minute',t=>{
  const f=fixture(t);
  const window=path.join(f.git,'daily-window-2026-12-18');
  fs.unlinkSync(window);
  f.write(path.join(f.git,'result'),`request_id=${id}\nstatus=deferred\nreason=validation_busy\n`);
  const env={GIT_BACKUP_REQUEST_TIMEOUT_SECONDS:'600'};
  assert.equal(f.run('request-host-git-backup.sh',[],{...env,MINUTE:'0059'}),0);
  assert(!fs.existsSync(window));
  assert.equal(f.run('request-host-git-backup.sh',[],env),0);
  assert.equal(f.read(window).trim(),`request_id=${id} observed_at=2026-12-18T04:00:01Z`);
  assert.equal(f.run(worker),75);
  assert.equal(f.starts(),1);
});

test('normal receipt permits only verified, ordered, current prerequisites', t=>{
  const f=fixture(t);
  const dep='process-repository-dependency-update-request.sh';
  f.write(path.join(f.daily,'repository-dependency-requested'),id+'\njoi\n');
  assert.equal(f.run(worker,[],{CODE:'0',REASON:'none'}),0);
  const result=`host-update stage=offsite-backup status=success request_id=${id} started_at=2026-12-18T04:01:05Z finished_at=2026-12-18T04:02:20Z ${detail}`;
  const env={CLOCK:'2026-12-18T04:03:00Z'};
  f.write(path.join(f.daily,'offsite-backup-last-success'),receipt);
  for (const value of ['recorder_included=false','']) {
    f.write(path.join(f.daily,'offsite-backup-result'),result.replace('recorder_included=true',value));
    assert.equal(f.run(dep,[],env),75);
  }
  f.write(path.join(f.daily,'offsite-backup-result'),result.replace('protected=true','protected=false'));
  assert.equal(f.run(dep,[],env),75);
  f.write(path.join(f.daily,'offsite-backup-result'),result);
  assert.equal(f.run(dep,[],{CLOCK:'2026-12-19T04:03:00Z'}),75);
  assert(!fs.existsSync(path.join(f.root,'dependency-starts')));
  assert.equal(f.run(dep,[],env),94); // Only the synthetic resource sentinel can return 94.
  assert.equal(f.starts(),0);
});
test('same deferred Git ID, isolated verified receipt, no update authorization or late duplicate', t=>{
  const f=fixture(t);
  assert.equal(f.run(worker),75);
  assert.match(f.read(path.join(f.git,'result')),/status=deferred\nexit_code=75\nreason=validation_busy/);
  assert.equal(f.read(path.join(f.git,'processing')).trim(),id);
  assert.equal(f.read(path.join(f.daily,'offsite-backup-result')),f.prior);
  assert.match(f.read(path.join(f.claim,'result')),/offsite=verified/);
  assert.equal(f.run(worker),75);
  f.write(path.join(f.daily,'repository-dependency-requested'),id+'\njoi\n');
  assert.equal(f.run('process-repository-dependency-update-request.sh'),75);
  assert(!fs.existsSync(path.join(f.root,'dependency-starts')));
  f.write(path.join(f.daily,'offsite-backup-requested'),id+'\n');
  assert.equal(f.run('process-update-stage-request.sh',['offsite-backup']),70);
  assert.equal(f.starts(),1);
});

for (const code of ['1','75']) test('no retry after child exit '+code,t=>{
  const f=fixture(t);
  assert.equal(f.run(worker,[],{STAGE_CODE:code}),75);
  assert.equal(f.run(worker),75);
  assert.match(f.read(path.join(f.claim,'result')),/unconfirmed/);
  assert.equal(f.starts(),1);
});

for (const [label,code,reason] of [['normal','0','none'],['failure','1','validation_failed'],
  ['lock','75','maintenance_busy'],['missing reason','75','']]) test(label+' never uses fallback',t=>{
  const f=fixture(t);
  assert.equal(f.run(worker,[],{CODE:code,REASON:reason}),Number(code));
  assert.equal(f.starts(),0);
});
for (const name of ['requested','processing','unresolved-1','request.lock','result','last-success','intent','wrong-id','no-window']) {
  test('no second capture with '+name,t=>{
    const f=fixture(t);
    if (name==='intent') fs.mkdirSync(f.claim);
    else if (name==='wrong-id') f.write(path.join(f.git,'processing'),'20261218T040000Z-42');
    else if (name==='no-window') fs.unlinkSync(path.join(f.git,'daily-window-2026-12-18'));
    else f.write(path.join(f.daily,'offsite-backup-'+name),'status=failed finished_at=2026-12-18T04:01:00Z');
    assert.equal(f.run(worker),75);
    assert.equal(f.starts(),0);
  });
}
