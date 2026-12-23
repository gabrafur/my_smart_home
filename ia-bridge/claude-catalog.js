'use strict';

const {execFile} = require('node:child_process');

// The CLI gives CLAUDE_CODE_EFFORT_LEVEL precedence over --effort.
// Keep authentication and organization policy intact in the child.
function claudeEnvironment(parent, route) {
  const env = {...parent};
  for (const key of ['CLAUDE_CODE_EFFORT_LEVEL', 'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) delete env[key];
  if (route) {
    env.ANTHROPIC_MODEL = route.model;
    env.CLAUDE_CODE_EFFORT_LEVEL = route.effort;
  }
  return env;
}

// The SDK initialize exchange has no user message and starts no inference.
// Share only concurrent probes. A later turn can see a changed subscription.
let pending;
function claudeCatalog(cwd, execute = execFile) {
  if (pending) return pending;
  const request = {type: 'control_request', request_id: 'catalog', request: {subtype: 'initialize'}};
  pending = new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Claude catalog unavailable'));
    const child = execute('claude', ['-p', '--input-format', 'stream-json', '--output-format',
      'stream-json', '--verbose', '--no-session-persistence', '--model', 'haiku',
      '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
    {cwd, env: claudeEnvironment(process.env), timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024}, (error, stdout) => {
      if (error) return fail();
      try {
        for (const line of stdout.trim().split('\n')) {
          if (!line.trimStart().startsWith('{')) continue;
          const event = JSON.parse(line);
          if (event.type !== 'control_response' || event.response?.request_id !== request.request_id) continue;
          const rows = event.response.response?.models;
          if (event.response.subtype === 'success' && Array.isArray(rows)) return resolve(rows);
          return fail();
        }
      } catch { return fail(); }
      fail();
    });
    child.stdin.on('error', fail);
    child.stdin.end(JSON.stringify(request) + '\n');
  }).finally(() => { pending = undefined; });
  return pending;
}

module.exports = {claudeCatalog, claudeEnvironment};
