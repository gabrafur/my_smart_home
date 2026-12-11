import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('iCloud candidate enrollment, installer and anchor regressions', () => {
  const result=spawnSync('python3', [
    '-B', '-m', 'unittest', 'test_anchor_reseal', 'test_install_review', 'test_enrollment',
    'test_native_enrollment', 'test_release_integrity',
  ], {cwd:fileURLToPath(new URL('./', import.meta.url)), encoding:'utf8', timeout:120_000, maxBuffer:256*1024});
  assert.equal(result.status,0,result.stdout+result.stderr);
});
