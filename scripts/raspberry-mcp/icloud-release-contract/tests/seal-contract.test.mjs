import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('iCloud release contract operator and daemon patch regressions', () => {
  const result=spawnSync('python3', [
    '-B', '-m', 'unittest', 'test_seal_contract',
  ], {cwd:fileURLToPath(new URL('./', import.meta.url)), encoding:'utf8', timeout:120_000, maxBuffer:256*1024});
  assert.equal(result.status,0,result.stdout+result.stderr);
});
