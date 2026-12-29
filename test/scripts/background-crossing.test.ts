import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

// Run only the final Python report on synthetic Debug Log lines.
const script = readFileSync('test/manual-test/place-and-following/background-crossing.sh', 'utf8');
const report = script.match(/<<'PY'\n([\s\S]+)\nPY\s*$/)?.[1];
const away = '[app] app background';
const active = '[app] app active';
const crossing = '[renderer] renderAhead: section 4 asked for, the voice is in section 3, the last view';
const done = '[renderer] renderAhead: section 4 done in 102 ms, views 3,4';
const view = '[renderer] view 4 displayed in 99 ms';

it.each([
  [[away, crossing, done], 'GREEN', '1'],
  [[away, done, crossing, view], 'GREEN', '1'],
  [[away, crossing, '', done], 'RED', '1'],
  [[away, crossing, active, done], 'RED', '1'],
  [[away, crossing, active, away, done], 'RED', '10'], // Within the wait, but after a return.
  [[away, crossing, '[debug-note] ' + done], 'RED', '1'],
  [[away, crossing], 'RED', '1'],
  [[active, crossing, done], 'VOID', '1'],
  [[away, done, crossing], 'VOID', '1'],
  [[away, crossing.replace('section 3,', 'section 30,'), done], 'VOID', '1'],
  [[away, '[debug-note] ' + crossing, done], 'VOID', '1'],
] as const)('checks the background interval and event order %j → %s within %s seconds', (events, expected, wait) => {
  const path = mkdtempSync(join(tmpdir(), 'background-crossing-'));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  const log = join(path, 'window.txt');
  writeFileSync(log, events.map((line, n) => '2026-11-20 12:00:0' + n + '.100 +08:00 ' + line + '\n').join(''));
  expect(report).toBeTruthy();
  const result = spawnSync('python3', ['-', '3', wait, log], { input: report, encoding: 'utf8', timeout: 3000 });
  expect(result.stdout, result.stderr).toMatch(new RegExp('^' + expected + ':'));
  expect(result.status).toBe({ GREEN: 0, RED: 1, VOID: 3 }[expected]);
});
