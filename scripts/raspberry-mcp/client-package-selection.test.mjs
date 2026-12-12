import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('the client package selector preserves existing authorities in its synthetic suite', () => {
  const cwd = fileURLToPath(new URL('./client-package-selection/', import.meta.url));
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'test_derive'], { cwd, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^Ran [1-9]\d* tests? in /m);
});
