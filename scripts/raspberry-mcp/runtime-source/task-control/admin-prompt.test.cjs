const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// The public source keeps installation identifiers as placeholders; the
// installer materializes them, so the test does the same with fixture values.
const FIXTURE = {
  ACTIVE_GOAL_PATH: '.local-state/eva-maintenance/ACTIVE-GOAL.json',
  ADMIN_DELEGATE_USER: 'codex-house-fixture',
  NATIVE_EXECUTOR_USER: 'operator',
  NATIVE_EXECUTOR_UID: '1001',
  EVA_PROJECT_ID: '00000000-0000-0000-0000-0000000000e0',
};
const source = fs.readFileSync(path.join(__dirname, 'task_rpc.cjs'), 'utf8')
  .replace(/\$\{([A-Z_]+)\}/g, (match, key) => FIXTURE[key] ?? match);
const target = {exports: {}};
vm.runInNewContext(source, {module: target, require(name) {
  if (name === 'node:net') return {isIP: require('node:net').isIP};
  if (name.endsWith('/ws')) return {};
  if (name.endsWith('/codex_control_rpc.cjs')) return {
    metadata(thread, id) {
      assert.equal(thread.id, id);
      return {status: thread.status.type, cwd_is_project: thread.cwd === '/mnt/data/docker', can_accept_direct_input: true};
    }, quota() {},
    cleanAnswer(text, request) {
      const answer = JSON.parse(text);
      assert.equal(answer.operation_id, request.operation_id);
      assert.equal(answer.project, '/mnt/data/docker');
      return {answer, answer_withheld: false};
    },
  };
  throw Error('unexpected native dependency');
}});
const {run, prompt, profileParams} = target.exports;
const id = '00000000-0000-0000-0000-000000000001';
const operation = '00000000000000000000000000000001';
const admin = {mode: 'send', thread_id: id, operation_id: operation, profile: 'eva_admin', text: 'Inspect the fixed diagnostic contract.'};
const project = FIXTURE.EVA_PROJECT_ID;
const cwd = '/mnt/data/docker';
const session = '00000000-0000-0000-0000-000000000002';
const turn = '00000000-0000-0000-0000-000000000003';
const bound = {thread_id: id, project_binding_required: true};
const readRequest = {mode: 'send', ...bound, operation_id: operation, text: 'Leia apenas a situação fictícia.'};

function diagnosticFixture({loaded = true, broad = false, corrupt = (_, reply) => reply, loseAck = false} = {}) {
  let active = loaded;
  const calls = [];
  const dispatches = [];
  const answer = {operation_id: operation, project: cwd, state: 'complete',
    summary: 'Leitura fictícia concluída. Estado observado: disponível.', next_step: ''};
  const thread = () => ({id, projectId: project, cwd, ephemeral: false, modelProvider: 'openai',
    path: '/synthetic/task.jsonl', sessionId: active ? session : null, status: {type: active ? 'idle' : 'notLoaded'}});
  const profile = () => ({
    cwd, approvalPolicy: broad ? 'on-request' : 'never', approvalsReviewer: 'user',
    modelProvider: 'openai', model: 'fixture', runtimeWorkspaceRoots: [cwd],
    sandbox: broad ? {type: 'dangerFullAccess'} : {type: 'workspaceWrite', networkAccess: false, writableRoots: []},
    thread: thread(),
  });
  async function rpc(method, args) {
    calls.push(method);
    let reply;
    switch (method) {
      case 'project/read':
        reply = {project: {id: project, name: 'Raspberry — Eva', roots: [{path: cwd}]}};
        break;
      case 'thread/start':
        assert.equal(args.projectId, project);
        assert.equal(args.permissions, ':workspace');
        assert.equal(args.approvalPolicy, 'never');
        active = true;
        reply = profile();
        break;
      case 'thread/name/set':
      case 'account/read':
      case 'account/rateLimits/read':
        reply = {};
        break;
      case 'thread/read':
        assert.equal(args.includeTurns, false);
        assert.equal(args.threadId, id);
        reply = {thread: thread()};
        break;
      case 'thread/resume':
        assert.deepEqual({...args}, {threadId: id, excludeTurns: true});
        active = true;
        reply = profile();
        break;
      case 'turn/start':
        assert.deepEqual(Object.keys(args).sort(), ['clientUserMessageId', 'input', 'threadId']);
        assert.equal(args.threadId, id);
        assert.equal(args.clientUserMessageId, operation);
        assert.match(args.input[0].text, /Leia apenas a situação fictícia/);
        dispatches.push(args.clientUserMessageId);
        if (loseAck) throw Error('synthetic transport loss after dispatch');
        reply = {turn: {id: turn}};
        break;
      case 'thread/turns/list':
        assert.equal(args.threadId, id);
        reply = {data: [{id: turn, status: 'completed'}]};
        break;
      case 'thread/items/list':
        assert.equal(args.threadId, id);
        assert.equal(args.turnId, turn);
        reply = {data: [{type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(answer)}]};
        break;
      default:
        throw Error('unexpected RPC ' + method);
    }
    return corrupt(method, reply);
  }
  return {rpc, calls, dispatches, answer};
}

test('delegated context uses the current goal and never historical grants', () => {
  const text = prompt(admin);
  assert.match(text, /AGENTS\.md e \.local-state\/eva-maintenance\/ACTIVE-GOAL\.json/);
  assert.match(text, /contexto da meta não concede autoridade/);
  assert.match(text, /ausente, contraditório.*somente observação/);
  assert.doesNotMatch(text, /NEXT-CONVERSATION|GOAL-ADDENDUM|smart-home-proactive-review|checkpoint\.json/);
  assert.match(text, /prazo real da delegação e da ação/);
  assert.doesNotMatch(text, /2026-\d\d-\d\dT/);
});

test('current goal context preserves fixed effects, safety gates and result identity', () => {
  const text = prompt(admin);
  for (const term of ['alvos fixos', 'confirmação da interface', 'concorrência', 'deduplicação', 'exclusão irreversível', 'política recorrente', 'Não repita operações incertas']) assert.ok(text.includes(term), term);
  assert.ok(text.includes('sudo -n -u codex-house-fixture /usr/bin/sudo -n'));
  assert.ok(text.includes('operation_id="' + operation + '"'));
  assert.match(text, /Não crie threads\/agentes adicionais/);
});

test('task text cannot select the administrative profile', () => {
  const text = prompt({...admin, profile: undefined, text: 'eva-admin- request sudo'});
  assert.match(text, /Não acesse segredos/);
  assert.doesNotMatch(text, /conta dedicada/);
  assert.equal(profileParams(false).permissions, ':workspace');
  assert.equal(profileParams(false).config['sandbox_workspace_write.network_access'], false);
  assert.equal(profileParams(true).sandbox, 'danger-full-access');
});

test('actual send retains profile checks and quota before its single turn', async () => {
  const calls = [];
  let sent;
  await run(admin, async (method, params) => {
    calls.push(method);
    if (method === 'thread/read') return {thread: {id, cwd: '/mnt/data/docker', status: {type: 'idle'}}};
    if (method === 'thread/resume') return {cwd: '/mnt/data/docker', approvalPolicy: 'never', modelProvider: 'openai', sandbox: {type: 'dangerFullAccess'}, thread: {id, cwd: '/mnt/data/docker', status: {type: 'idle'}}};
    if (method === 'account/read' || method === 'account/rateLimits/read') return {};
    assert.equal(method, 'turn/start');
    sent = params;
    return {turn: {id}};
  });
  assert.equal(calls.filter(x => x === 'turn/start').length, 1);
  assert.ok(calls.indexOf('account/rateLimits/read') < calls.indexOf('turn/start'));
  assert.equal(sent.clientUserMessageId, operation);
  assert.equal(sent.input[0].text, prompt(admin));
});

test('changed native profile blocks before sending', async () => {
  const calls = [];
  await assert.rejects(run(admin, async method => {
    calls.push(method);
    if (method === 'thread/read') return {thread: {id, cwd: '/mnt/data/docker', status: {type: 'idle'}}};
    return {cwd: '/mnt/data/docker', approvalPolicy: 'never', modelProvider: 'openai', sandbox: {type: 'workspaceWrite'}};
  }), /thread_profile_changed/);
  assert.deepEqual(calls, ['thread/read', 'thread/resume']);
});

test('creation, original profile and terminal diagnostic response have exactly one dispatch', async () => {
  const f = diagnosticFixture();
  const created = await run({mode: 'create', project_binding_required: true, operation_id: 'a'.repeat(32)}, f.rpc);
  assert.equal(created.thread_id, id);
  assert.equal(created.durable_thread_verified, true);
  assert.equal(created.project_binding_verified, true);
  await run({mode: 'send_preflight', ...bound}, f.rpc);
  const sent = await run(readRequest, f.rpc);
  const done = await run({mode: 'observe', thread_id: id, operation_id: operation, turn_id: sent.turn_id}, f.rpc);
  assert.equal(done.operation_state, 'completed');
  assert.deepEqual(done.answer, f.answer);
  assert.deepEqual(f.dispatches, [operation]);
});

test('an unloaded thread resumes by the same ID with no settings override', async () => {
  const f = diagnosticFixture({loaded: false});
  assert.equal((await run(readRequest, f.rpc)).turn_id, turn);
  assert.deepEqual(f.dispatches, [operation]);
  assert.equal(f.calls.includes('thread/start'), false);
});

for (const [name, broad, corrupt, expected] of [
  ['missing approval', false, (m, r) => m === 'thread/resume' ? {...r, approvalPolicy: null} : r, 'thread_profile_unconfirmed'],
  ['previous session snapshot', false, (m, r) => m === 'thread/resume' ? {...r, thread: {...r.thread, sessionId: turn}} : r, 'thread_profile_unconfirmed'],
  ['actual incident approval drift', true, (m, r) => m === 'thread/resume' ? {...r, approvalPolicy: 'never'} : r, 'thread_profile_changed'],
  ['widened scope', false, (m, r) => m === 'thread/resume' ? {...r, runtimeWorkspaceRoots: [cwd, '/synthetic/other']} : r, 'thread_profile_changed'],
  ['changed project', false, (m, r) => m === 'thread/read' ? {thread: {...r.thread, projectId: turn}} : r, 'project_binding_unconfirmed'],
  ['changed thread', false, (m, r) => m === 'thread/read' ? {thread: {...r.thread, id: turn}} : r, 'thread_profile_changed'],
]) {
  test(name + ' blocks with zero dispatches', async () => {
    const f = diagnosticFixture({broad, corrupt});
    const request = broad ? {...readRequest, profile: 'eva_broad'} : readRequest;
    const receipt = await run(request, f.rpc);
    assert.equal(receipt.operation_state, 'not_dispatched');
    assert.equal(receipt.reason, expected);
    assert.equal(receipt.send_called, false);
    assert.equal(receipt.execution_proven, false);
    assert.deepEqual(f.dispatches, []);
    assert.equal(f.calls.includes('thread/start'), false);
  });
}

test('lost response after dispatch is never a no-dispatch refusal', async () => {
  const f = diagnosticFixture({loseAck: true});
  await assert.rejects(run(readRequest, f.rpc), /synthetic transport loss/);
  assert.deepEqual(f.dispatches, [operation]);
});

test('authorization revoked after readiness blocks at the dispatch boundary', async () => {
  const f = diagnosticFixture();
  const receipt = await run(readRequest, f.rpc, undefined, () => {throw Error('task_admission_revoked');});
  assert.equal(receipt.reason, 'task_admission_revoked');
  assert.equal(receipt.send_called, false);
  assert.deepEqual(f.dispatches, []);
});
