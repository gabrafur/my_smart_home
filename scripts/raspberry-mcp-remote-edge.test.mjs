import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

for (const directory of ['scripts/raspberry-mcp/portable-http', 'scripts/raspberry-mcp/remote-edge',
  'scripts/raspberry-mcp/connection-probe']) {
  test(`loopback MCP transport and OAuth edge tests: ${directory}`, () => {
    const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', directory, '-p', 'test_*.py'], {
      cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
      timeout: 60000, maxBuffer: 65536,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.error, undefined);
  });
}

test('every diagnostic tool given to Claude Duet is declared read-only by its own route', async () => {
  const root = new URL('./raspberry-mcp/', import.meta.url);
  const source = readFileSync(new URL('remote-edge/edge.py', root), 'utf8');
  const names = [...source.match(/^DIAGNOSTIC_TOOLS = frozenset\(\{([^}]*)\}\)/m)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.equal(new Set(names).size, 19);
  const [states, infrastructure, lights, router, chain, account, nodered] = await Promise.all([
    'ha-states/states-route.mjs', 'ha-states/infrastructure-observation.mjs', 'ha-lights/lights-route.mjs',
    'router/router-route.mjs', 'incident-chain/chain-route.mjs', 'codex-account-status/account-route.mjs',
    'nodered-admin-candidate/frontend/nodered-admin-route.mjs'].map((path) => import(new URL(path, root))));
  const empty = async () => ({result: {tools: []}});
  const listed = await infrastructure.makeInfrastructureRoute(empty, () => {}, {})({method: 'tools/list'});
  const catalog = JSON.parse(readFileSync(new URL('portable-http/catalog.template.json', root), 'utf8'));
  const declared = new Map([...catalog.tools, ...states.statesDescriptors, ...listed.result.tools, ...lights.lightDescriptors,
    ...lights.actionDescriptors, ...lights.houseDescriptors, ...router.routerDescriptors, ...chain.chainDescriptors,
    account.accountDescriptor, ...nodered.descriptors].map((tool) => [tool.name, tool]));
  const decided = source + readFileSync(new URL('remote-edge/test_parity.py', root), 'utf8');
  assert.deepEqual([...declared.keys()].filter((name) => !decided.includes(`'${name}'`)), [], 'release to Duet or refuse with a reason');
  // These two are declared only by the installed server, outside Git; the live acceptance checks their annotations.
  const installedOnly = ['ha_notification_content', 'maintenance_read'];
  assert.deepEqual(names.filter((name) => !declared.has(name)).sort(), installedOnly);
  for (const name of names.filter((entry) => declared.has(entry))) {
    assert.equal(declared.get(name).annotations.readOnlyHint, true, name);
    assert.equal(declared.get(name).annotations.destructiveHint, false, name);
  }
});
