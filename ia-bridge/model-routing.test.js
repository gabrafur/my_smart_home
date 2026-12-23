const test = require('node:test');
const assert = require('node:assert/strict');
const routing = require('./model-routing');
const {resolveCodex, codexExecArgs} = require('./codex-options');

const row = (model, hidden = false) => ({model, hidden,
  supportedReasoningEfforts: ['low','medium','high'].map(reasoningEffort => ({reasoningEffort}))});
const rows = [row('gpt-9-astra'), row('gpt-8-sol'), row('gpt-7-luna'), row('gpt-8.2-terra'),
  row('gpt-8.10-terra'), row('gpt-9-terra', true)];

test('catalog and task role override the server default before any inference', () => {
  for (const [text, role, model, effort] of [
    ['Verifique o status', 'verification', 'gpt-7-luna', 'low'],
    ['Implemente a integração', 'author', 'gpt-8.10-terra', 'medium'],
    ['Revisão independente', 'review', 'gpt-8.10-terra', 'medium'],
    ['Review production permissions', 'review', 'gpt-8-sol', 'high'],
    ['--model gpt-9-astra', 'task', 'gpt-7-luna', 'low'],
  ]) {
    const route = resolveCodex(rows, routing.assess(text), {});
    assert.deepEqual([route.role, route.model, route.effort], [role, model, effort]);
    const config = {'sandbox_workspace_write.network_access':false};
    assert.deepEqual(routing.parameters({config}, route),
      {model, config:{...config, model_reasoning_effort:effort}});
    for (const id of [null, 'existing']) {
      const args = codexExecArgs(text, id, route);
      assert.equal(args[args.indexOf('--model') + 1], model);
      assert.equal(args[args.indexOf('--config') + 1], 'model_reasoning_effort="' + effort + '"');
      assert.deepEqual(args.slice(-2), ['--', text]);
    }
    routing.confirmProfile({model, reasoningEffort: effort}, route);
    for (const reply of [{}, {model:'gpt-9-astra', reasoningEffort: effort}, {model, reasoningEffort:'max'}])
      assert.throws(() => routing.confirmProfile(reply, route));
  }
});

test('absent capability, hidden model or unsupported override cannot select a default', () => {
  const decision = routing.assess('status');
  for (const model of ['gpt-9-astra', 'gpt-9-terra', 'unknown']) {
    assert.throws(() => resolveCodex(rows, decision, {model}));
  }
  assert.throws(() => resolveCodex(rows, decision, {reasoning_effort:'max'}));
  assert.throws(() => resolveCodex([], decision, {}));
  assert.equal(resolveCodex(rows, decision, {model:'terra',reasoning_effort:'medium'}).model,'gpt-8.10-terra');
});

const claudeRows = ['haiku','sonnet'].map(value => ({
  value, resolvedModel: 'claude-' + value + '-future', supportsEffort: true,
  supportedEffortLevels: ['low','medium','high'],
}));

test('Claude receives resolved models, effort and canonical guidance on start and resume', () => {
  for (const [text, model, effort] of [['status','haiku','low'],['review','sonnet','medium'],['security','sonnet','high']]) {
    const route = routing.claudeProfile(routing.assess(text), claudeRows);
    for (const session of [null, 'prior']) {
      const args = routing.claudeArgs(route, session, text, 'instructions');
      assert.equal(args[args.indexOf('--model') + 1], 'claude-' + model + '-future');
      assert.equal(args[args.indexOf('--effort') + 1], effort);
      assert.equal(args[args.indexOf('--append-system-prompt') + 1], 'instructions');
      assert.equal(args.includes('--resume'), Boolean(session));
    }
    assert.deepEqual(routing.observedClaude({}, route), {model:null, effort:null});
    const actual = 'claude-' + model + '-future';
    assert.deepEqual(routing.observedClaude({modelUsage:{[actual]:{}}}, route), {model:actual,effort:null});
    assert.throws(() => routing.observedClaude({model:'claude-opus'}, route));
    assert.throws(() => routing.observedClaude({effort:'max'}, route));
  }
});

test('Claude rejects missing effort, ambiguous aliases and model drift', () => {
  const d = routing.assess('status');
  const [h] = claudeRows;
  for (const rows of [[], [h,h], [{...h, supportsEffort: false}], [{...h, hidden: true}],
    [{...h, supportedEffortLevels:['high']}], [{...h, resolvedModel:'claude-opus-9'}]]) {
    assert.throws(() => routing.claudeProfile(d, rows));
  }
  const long = routing.claudeProfile(d, [{...h, resolvedModel: h.resolvedModel + '[1m]'}]);
  assert.equal(routing.observedClaude({modelUsage:{[h.resolvedModel]:{}}},long).model,h.resolvedModel);
  const review = routing.claudeProfile(routing.assess('review'),claudeRows);
  assert.equal(routing.observedClaude({modelUsage:{[h.resolvedModel]:{},[review.model]:{}}},review).model,review.model);
  const route = routing.claudeProfile(d, [{value:'default',resolvedModel:'claude-opus-9'},h]);
  assert.throws(() => routing.observedClaude({model:'claude-haiku-old'}, route));
  assert.deepEqual(routing.observedClaude({modelUsage:{'claude-haiku-future':{}},effort:'low'}, route),
    {model:'claude-haiku-future', effort:'low'});
});

test('Claude catalog uses only initialize, shares concurrent probes and refreshes after errors', async () => {
  const {claudeCatalog} = require('./claude-catalog');
  const {Writable} = require('node:stream');
  let calls = 0;
  function execute(command, args, options, done) {
    calls++;
    assert.equal(command,'claude');
    assert.ok(args.includes('--no-session-persistence'));
    return {stdin:new Writable({write(chunk, encoding, cb) {
      const req = JSON.parse(chunk);
      assert.deepEqual(req.request,{subtype:'initialize'});
      done(null, calls === 1 ? '{}' : JSON.stringify({type:'control_response',response:{
        request_id:req.request_id, subtype:'success', response:{models:claudeRows}}}));
      cb();
    }})};
  }
  const a = claudeCatalog('.',execute);
  assert.equal(a,claudeCatalog('.',execute));
  await assert.rejects(a,/unavailable/);
  assert.deepEqual(await claudeCatalog('.',execute),claudeRows);
  assert.equal(calls,2);
});

test('Claude process environment cannot override the selected profile', () => {
  const {claudeEnvironment} = require('./claude-catalog');
  const parent = Object.freeze({CLAUDE_CONFIG_DIR:'/personal', ANTHROPIC_MODEL:'claude-opus',
    CLAUDE_CODE_EFFORT_LEVEL:'max', ANTHROPIC_DEFAULT_HAIKU_MODEL:'claude-opus'});
  assert.deepEqual(claudeEnvironment(parent), {CLAUDE_CONFIG_DIR:'/personal'});
  for (const text of ['status','review','security']) {
    const profile = routing.claudeProfile(routing.assess(text),claudeRows);
    assert.deepEqual(claudeEnvironment(parent,profile), {CLAUDE_CONFIG_DIR:'/personal',
      ANTHROPIC_MODEL:profile.model, CLAUDE_CODE_EFFORT_LEVEL:profile.effort});
  }
});
