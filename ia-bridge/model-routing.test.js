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

test('Claude receives native aliases, effort and canonical guidance on start and resume', () => {
  for (const [text, model, effort] of [['status','haiku','low'],['review','sonnet','medium'],['security','sonnet','high']]) {
    const route = routing.claudeProfile(routing.assess(text));
    for (const session of [null, 'prior']) {
      const args = routing.claudeArgs(route, session, text, 'instructions');
      assert.equal(args[args.indexOf('--model') + 1], model);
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
