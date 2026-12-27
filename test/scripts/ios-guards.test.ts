import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// Real locks, process groups and CLI entries; Apple tools are test doubles.
// Each suite has its own HOME, so it never takes the real machine's iOS slot.
for (const file of ['ios_guard_test.py', 'ios_ready_test.py', 'run_probe_test.py']) {
  // One child runs a whole suite. run_probe has seventeen 19 s host watchdogs.
  const suiteTimeout = file === 'run_probe_test.py' ? 17 * 19_000 + 9_000 : 60_000;
  it(`host-only iOS guard: ${file}`, () => {
    const result = spawnSync('python3', [`test/scripts/${file}`], {
      encoding: 'utf8', timeout: suiteTimeout,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }, suiteTimeout + 5_000);
}
