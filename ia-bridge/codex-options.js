const {catalog, select} = require('./model-routing');

function resolveCodex(rows, decision, {model, reasoning_effort: effort}) {
  const tier = ['luna', 'terra', 'sol'].includes(model) ? model : null;
  const request = {...decision};
  if (tier) request.tier = tier;
  if (effort) request.effort = effort;
  if (model || effort) request.reason = 'explicit';
  if (model != null && typeof model !== 'string') throw Error('invalid model');
  const route = select(catalog(rows), request, tier ? undefined : model);
  return {...route, tier: route.model.split('-').at(-1), reasoningEffort: route.effort};
}

function validateCodexOptions({model, reasoningEffort}) {
  if (typeof model !== 'string' || !/^gpt-[1-9]\d{0,2}(?:\.\d{1,3})?-(luna|terra|sol)$/.test(model))
    throw Error('unsupported Codex model');
  if (!['low','medium','high','xhigh','max','ultra'].includes(reasoningEffort) ||
      (model.endsWith('-luna') && reasoningEffort === 'ultra')) throw Error('unsupported reasoning effort');
  return {model, reasoningEffort};
}

function codexSessionKey(conversationId, options) {
  if (!conversationId) return null;
  const { model, reasoningEffort } = validateCodexOptions(options);
  return `codex:${conversationId}:model=${model}:reasoning=${reasoningEffort}`;
}

function codexExecOptions(options) {
  const { model, reasoningEffort } = validateCodexOptions(options);
  const args = ['--disable', 'apps'];
  if (model) args.push('--model', model);
  if (reasoningEffort) args.push('--config', `model_reasoning_effort="${reasoningEffort}"`);
  return args;
}

function codexExecArgs(message, sessionId, options, workdir = '/workspace') {
  const common = [
    ...codexExecOptions(options),
    '--json',
    '--dangerously-bypass-approvals-and-sandbox',
    '-C',
    workdir,
  ];
  return sessionId
    ? ['exec', ...common, 'resume', sessionId, '--', message]
    : ['exec', ...common, '--', message];
}

module.exports = {
  resolveCodex,
  validateCodexOptions,
  codexSessionKey,
  codexExecArgs,
  codexExecOptions,
};
