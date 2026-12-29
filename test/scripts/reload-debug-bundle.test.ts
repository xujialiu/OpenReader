import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

// Run only the local file check between download and hashing. No Metro or simulator.
const script = readFileSync('test/manual-test/kit/reload-debug-simulator.sh', 'utf8');
const check = script.match(/-o "\$bundle"\n([\s\S]+?)\nshasum /)?.[1];
const base = '1.0.8 (43)';
const current = base + '-beta1';
const debug = '"openreader-variant:debug";';

it.each([
  [current, "'" + current + "'; " + debug, 0],
  [current, '"' + current + '4"; ' + debug, 1],
  [base, '"' + current + '"; ' + debug, 1],
  [current, '"' + current + '"; "' + base + '"; ' + debug, 1],
  [current, '"' + current + '"; "openreader-variant:formal";', 1],
  [current, '"' + current + '"; ' + debug + ' "openreader-variant:free";', 1],
  [current, '"' + current + '"; // ' + debug, 1],
] as const)('checks the exact Debug graph for %s in %s', (source, text, expected) => {
  expect(check).toBeTruthy();
  const run = mkdtempSync(join(tmpdir(), 'reload fixture-'));
  onTestFinished(() => rmSync(run, { recursive: true, force: true }));
  const bundle = join(run, 'index.bundle');
  writeFileSync(bundle, text);
  writeFileSync(join(run, 'identity.json'), JSON.stringify({ source, variant: 'debug' }));
  const result = spawnSync('bash', ['-euc', check!], {
    env: { ...process.env, run, bundle }, encoding: 'utf8', timeout: 4000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(expected);
});
