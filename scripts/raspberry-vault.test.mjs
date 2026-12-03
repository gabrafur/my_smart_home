import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Raspberry vault broker unit tests (fake Bitwarden CLI)', () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'scripts/raspberry-vault/tests',
    '-t', 'scripts/raspberry-vault/tests', '-p', 'test_*.py'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 20,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.error, undefined);
});
