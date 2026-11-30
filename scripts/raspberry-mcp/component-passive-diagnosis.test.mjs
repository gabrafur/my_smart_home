import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('a sealed component can report drift without admitting any effect', () => {
  const cwd = fileURLToPath(new URL('./component-passive-diagnosis/', import.meta.url));
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'test_derive.py'], {
    cwd, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
});
