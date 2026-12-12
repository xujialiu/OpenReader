import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

const suiteTimeout = 60_000;
it('silence.sh and silence-observe.py fail closed (host-only Apple-tool doubles)', () => {
  const result = spawnSync('python3', ['test/scripts/silence_test.py'], {
    encoding: 'utf8', timeout: suiteTimeout,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  expect(result.error, result.stderr).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
}, suiteTimeout + 5_000);
