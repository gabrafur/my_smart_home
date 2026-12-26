import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Eva task service returns the bound reply and its admission', () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./eva-tasks/test_server.py', import.meta.url))], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 9 tests/);
});
