const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const tmp = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'eva-history-'));
const stored = tmp + '/history';
const alias = tmp + '/alias';
const other = tmp + '/other';
fs.writeFileSync(stored, '');
fs.symlinkSync(stored, alias);
fs.writeFileSync(other, '');
test.after(() => fs.rmSync(tmp, {recursive: true, force: true}));

const projectId = 'aaaaaaaa-0000-0000-0000-000000000000';
const threadId = 'bbbbbbbb-0000-0000-0000-000000000000';
const sessionId = 'cccccccc-0000-0000-0000-000000000000';
const turnId = 'dddddddd-0000-0000-0000-000000000000';
const cwd = '/mnt/data/docker';
const source = fs.readFileSync(__dirname + '/task_rpc.cjs', 'utf8').replaceAll('${EVA_PROJECT_ID}', projectId);
const old = {
  metadata(thread, id) {
    assert.equal(thread.id, id);
    return {cwd_is_project: thread.cwd === cwd, status: thread.status.type, can_accept_direct_input: thread.canAcceptDirectInput};
  },
  quota(account, usage) {
    assert.ok(account.account.type === 'chatgpt' && usage.ordinaryUsageAllowed);
  },
};
const box = {module: {exports: {}}, process: {argv: []}, require(name) {
  if (name.endsWith('/vendor/ws')) return class {};
  if (name.endsWith('/codex_control_rpc.cjs')) return old;
  return require(name);
}};
vm.runInNewContext(source, box);
const {run} = box.module.exports;
const binding = {thread_id: threadId, profile: 'eva_broad', project_binding_required: true, registered_resume: true};
const request = {...binding, mode: 'send', operation_id: 'a'.repeat(32), text: 'Apenas confirme o recebimento.'};

function fixture(options = {}) {
  const trace = [];
  let resumed = false;
  let admissionCount = 0;
  function thread(status, changes = {}) {
    return {id: threadId, projectId, cwd, ephemeral: false, modelProvider: 'openai', path: stored,
      sessionId, status: {type: status}, canAcceptDirectInput: status === 'idle', ...changes};
  }
  async function rpc(method, args) {
    trace.push(method);
    switch (method) {
      case 'account/read':
        assert.equal(args.refreshToken, false);
        return {account: {type: 'chatgpt', email: resumed && options.accountChanged ? 'other@example.invalid' : 'same@example.invalid'}};
      case 'account/rateLimits/read':
        return {ordinaryUsageAllowed: !(resumed && options.noQuota)};
      case 'project/read':
        return {project: {id: projectId, name: 'Raspberry — Eva', roots: [{path: cwd}]}};
      case 'thread/read':
        if (options.unreadable) throw Object.assign(Error('thread not loaded: ' + threadId), {code: -32600});
        return {thread: thread(options.active ? 'active' : resumed ? 'idle' : 'notLoaded', {
          sessionId: resumed && options.sessionChanged ? turnId : sessionId,
          projectId: options.projectChanged ? turnId : projectId,
        })};
      case 'thread/resume':
        assert.deepEqual({...args}, {threadId, excludeTurns: true});
        resumed = true;
        if (options.gone) throw Object.assign(Error('no rollout found for thread id ' + threadId), {code: -32600});
        if (options.denied) throw Object.assign(Error('private refusal details'), {code: -32600});
        if (options.resumeLost) throw Error('connection_closed');
        return {thread: thread('idle', {path: options.resumePath ?? stored}), cwd, runtimeWorkspaceRoots: [cwd], modelProvider: 'openai', model: 'fixture',
          approvalPolicy: options.profileChanged ? 'never' : 'on-request', approvalsReviewer: 'user',
          sandbox: {type: 'dangerFullAccess'}};
      case 'turn/start':
        assert.equal(args.threadId, threadId);
        assert.equal(args.clientUserMessageId, request.operation_id);
        assert.deepEqual(Object.keys(args).sort(), ['clientUserMessageId', 'input', 'threadId']);
        return {turn: {id: turnId}};
      default:
        throw Error(method);
    }
  }
  function verifyAdmission() {
    trace.push('verify_admission');
    if (++admissionCount === options.revokedAt) throw Error('task_admission_revoked');
  }
  return {trace, invoke: (q = request) => run(q, rpc, () => {}, verifyAdmission)};
}

test('a cold resume through a storage alias retains the same history', async () => {
  const f = fixture({resumePath: alias});
  assert.equal((await f.invoke()).operation_state, 'accepted');
  assert.equal(f.trace.filter(item => item === 'turn/start').length, 1);
});

test('registered send resumes the persisted identity once between admission checks', async () => {
  const f = fixture();
  await f.invoke({...binding, mode: 'send_preflight'});
  assert.deepEqual(f.trace, ['project/read', 'thread/read', 'account/read', 'account/rateLimits/read']);
  const receipt = await f.invoke();
  assert.equal(receipt.turn_id, turnId);
  assert.equal(receipt.operation_state, 'accepted');
  assert.deepEqual(f.trace.slice(4), ['account/read', 'account/rateLimits/read', 'project/read', 'thread/read',
    'verify_admission', 'thread/resume', 'account/read', 'account/rateLimits/read', 'project/read', 'thread/read',
    'verify_admission', 'turn/start']);
  assert.ok(!JSON.stringify(receipt).includes('@'));
});

for (const [options, reason, resumes] of [
  [{unreadable: true}, 'registered_thread_metadata_unconfirmed', 0],
  [{active: true}, 'thread_busy', 0],
  [{projectChanged: true}, 'project_binding_unconfirmed', 0],
  [{revokedAt: 1}, 'task_admission_revoked', 0],
  [{resumeLost: true}, 'registered_resume_unconfirmed', 1],
  [{denied: true}, 'registered_resume_refused', 1],
  [{gone: true}, 'thread_not_found', 1],
  [{accountChanged: true}, 'registered_account_changed', 1],
  [{noQuota: true}, 'registered_account_unconfirmed', 1],
  [{sessionChanged: true}, 'thread_profile_unconfirmed', 1],
  [{resumePath: other}, 'registered_history_changed', 1],
  [{resumePath: tmp + '/absent'}, 'registered_history_unconfirmed', 1],
  [{profileChanged: true}, 'thread_profile_changed', 1],
  [{revokedAt: 2}, 'task_admission_revoked', 1],
]) {
  test(`refuses send (${Object.keys(options)[0]} ${Object.values(options)[0]})`, async () => {
    const f = fixture(options);
    const refused = await f.invoke();
    assert.equal(refused.reason, reason);
    assert.equal(refused.operation_state, 'not_dispatched');
    assert.equal(refused.automatic_retry, false);
    assert.equal(f.trace.filter(item => item === 'thread/resume').length, resumes);
    assert.ok(!f.trace.includes('turn/start'));
  });
}


test('unloaded task without registered resume proof cannot change the native profile', async () => {
  const f = fixture();
  const q = {...binding, mode: 'send_preflight'};
  delete q.registered_resume;
  await assert.rejects(f.invoke(q), /project_binding_unconfirmed/);
  assert.ok(!f.trace.includes('thread/resume'));
});

test('live route source and portable catalog offer the same registered resume contract', () => {
  const frontend = fs.readFileSync(__dirname + '/../frontend/task-server.mjs', 'utf8');
  const declarations = frontend.slice(frontend.indexOf('const id='), frontend.indexOf('export function makeTaskRoute'));
  const descriptors = vm.runInNewContext(declarations.replace('export const descriptors=', 'const descriptors=') + '\ndescriptors');
  const portable = JSON.parse(fs.readFileSync(__dirname + '/../../portable-http/catalog.template.json')).tools;
  for (const name of ['codex_task_list', 'codex_task_send']) {
    const descriptor = descriptors.find(entry => entry.name === name);
    const equivalent = portable.find(entry => entry.name === name);
    assert.equal(descriptor.description, equivalent.description);
    assert.match(descriptor.description, /notLoaded/);
  }
  const send = descriptors.find(entry => entry.name === 'codex_task_send');
  assert.match(send.description, /task_id from creation/);
  assert.match(send.description, /same operation_id/);
  assert.equal(send.annotations.destructiveHint, true);
  assert.equal(send.inputSchema.additionalProperties, false);
  assert.deepEqual([...send.inputSchema.required].sort(), ['host', 'operation_id', 'task_id', 'text']);
});
