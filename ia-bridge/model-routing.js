'use strict';

// Untrusted text can change the cost within these bounds, never permissions,
// RPC methods, provider, exceptional tiers or a previous session's profile.
function assess(text) {
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const role = /\b(review|revis\w*|audit\w*)\b/.test(words) ? 'review'
    : /\b(implement\w*|corrig\w*|altere|fix|refator\w*|refactor\w*)\b/.test(words) ? 'author'
    : /\b(verifi\w*|valid\w*|check|status|confir\w*)\b/.test(words) ? 'verification' : 'task';
  const sensitive = /\b(security|seguranca|acessos?|permissions?|permissoes|credenciais|destrutiv\w*|production|producao|deploy\w*|rollback|migr\w*)\b/.test(words);
  const complex = /\b(arquitetura|architecture|multissistema|multi-system|rca|causa raiz|deadlock|concorrencia)\b/.test(words);
  const engineering = ['author', 'review'].includes(role) ||
    /\b(debug\w*|investig\w*|diagnos\w*|integra\w*|multiple files|varios arquivos|regress\w*)\b/.test(words);
  if (sensitive || complex) return {role, tier: 'sol', effort: 'high', reason: sensitive ? 'risk' : 'complexity'};
  if (engineering) return {role, tier: 'terra', effort: 'medium', reason: 'engineering'};
  return {role, tier: 'luna', effort: 'low', reason: 'bounded'};
}

function catalog(rows) {
  const models = {};
  for (const row of rows) {
    if (row.hidden !== false || row.deprecated || row.discontinued ||
        typeof row.model !== 'string' || !/^gpt-[1-9]\d{0,2}(?:\.\d{1,3})?-(luna|terra|sol)$/.test(row.model)) continue;
    models[row.model] = row.supportedReasoningEfforts.map(item => item.reasoningEffort);
  }
  return models;
}

function select(models, decision, requested) {
  const {tier, effort} = decision;
  const names = Object.keys(models).filter(name => name.endsWith('-' + tier) && models[name].includes(effort));
  const model = requested || names.sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))[0];
  if (!Object.hasOwn(models, model) || !models[model].includes(effort)) throw Error('unsupported model or effort');
  return {...decision, model};
}

function parameters(base, route) {
  return {...base, model: route.model, config: {...base.config, model_reasoning_effort: route.effort}};
}

function confirmProfile(reply, route) {
  if (reply?.model !== route.model || reply.reasoningEffort !== route.effort) throw Error('thread_profile_changed');
}

function claudeProfile(decision, rows) {
  const family = decision.tier === 'luna' ? 'haiku' : 'sonnet';
  const candidates = rows.filter(row => row.value === family && !row.hidden && !row.deprecated);
  const [row] = candidates;
  if (candidates.length !== 1 || typeof row.resolvedModel !== 'string' ||
      !/^claude-(haiku|sonnet)-[a-z0-9._@-]+(?:\[1m\])?$/.test(row.resolvedModel) ||
      !row.resolvedModel.startsWith('claude-' + family + '-') || row.supportsEffort !== true ||
      !Array.isArray(row.supportedEffortLevels) || !row.supportedEffortLevels.includes(decision.effort))
    throw Error('unsupported Claude model or effort');
  // Pin the resolved ID for execution, resume, retries and session isolation.
  return {...decision, model: row.resolvedModel};
}

function claudeArgs(route, sessionId, message, instructions) {
  const args = ['-p', '--output-format', 'json', '--model', route.model, '--effort', route.effort,
    '--append-system-prompt', instructions];
  if (sessionId) args.push('--resume', sessionId);
  return [...args, '--', message];
}

function observedClaude(result, route) {
  const models = Object.keys(result.modelUsage || {});
  // Usage can also contain auxiliary Haiku calls. Do not mistake one for the main turn.
  const base = name => name.replace(/\[1m\]$/, '');
  const matches = name => base(name) === base(route.model);
  const model = result.model || models.find(matches) || (models.length === 1 ? models[0] : null);
  if (!model && models.length) throw Error('ambiguous Claude model usage');
  const effort = result.effort ?? result.reasoning_effort;
  if ((model && !matches(model)) || (effort && effort !== route.effort))
    throw Error('effective profile changed');
  return {model: model ?? null, effort: effort ?? null};
}

module.exports = {assess, catalog, select, parameters, confirmProfile, claudeProfile, claudeArgs, observedClaude};
