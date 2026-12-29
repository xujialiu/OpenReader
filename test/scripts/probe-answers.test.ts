import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const stamp = '2026-10-20 14:03:32.345 +08:00 ';
const probe = (text: string) => stamp + '[probe] ' + text + '\n';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'probe-answers-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = (n: number) => join(dir, `debug-log-${String(n).padStart(6, '0')}.txt`);
  const offset = join(dir, 'offset.json');
  const run = (source: string, ...args: string[]) => {
    const result = spawnSync('python3', ['test/manual-test/kit/probe-answers.py', ...args, '--log-file', source],
      { encoding: 'utf8', timeout: 4000 });
    expect(result.error, result.stderr).toBeUndefined();
    return result;
  };
  const capture = () => expect(run(file(1), 'capture', 'host', offset).status).toBe(0);
  const collect = (count = 1, source = file(1)) => run(source, 'collect', 'host', dir, 'run',
    '--expect', String(count), '--offset-file', offset, '--timeout', '0');
  const report = () => JSON.parse(readFileSync(join(dir, 'run-probes.json'), 'utf8'));
  return { dir, file, offset, run, capture, collect, report };
}

it('keeps byte offsets and timestamped records through a Debug Log roll (#874)', () => {
  const { file, offset, run, capture, collect, report } = fixture();
  writeFileSync(file(7), probe('"old"'));
  writeFileSync(file(8), stamp + '[hx] 中文\n' + probe('"previous"'));
  capture();
  appendFileSync(file(8), probe('1') + stamp + '[lookup] drawer=shown playerMounted=false\n');
  writeFileSync(file(9), probe('2') + stamp + '[lookup] drawer=closed playerMounted=true\n');
  expect(collect(2).status).toBe(0);
  expect(report()).toMatchObject({ answers: [1, 2], raw: [probe('1').trim(), probe('2').trim()], error: null });
  const events = run(file(1), 'lookup', 'host', '--offset-file', offset);
  expect(events.status).toBe(0);
  expect(events.stdout).toBe(stamp + '[lookup] drawer=shown playerMounted=false\n' +
    stamp + '[lookup] drawer=closed playerMounted=true\n');
});

it('refuses a different log and a missing intermediate file (#874)', () => {
  const { dir, file, capture, collect } = fixture();
  writeFileSync(file(1), '');
  capture();
  const other = join(dir, 'another.txt');
  writeFileSync(other, probe('1'));
  expect(collect(1, other).status).toBe(2);
  appendFileSync(file(1), probe('1'));
  writeFileSync(file(3), probe('2'));
  expect(collect().status).toBe(2);
});

it.each(['pdf-open 1234abcd attached page=1', 'pdf-resume 1234abcd closed elapsedMs=52'])(
  'distinguishes PDF timings from page answers (%s)', diagnostic => {
    const { file, capture, collect, report } = fixture();
    writeFileSync(file(1), '');
    capture();
    appendFileSync(file(1), probe(diagnostic));
    expect(collect().status).toBe(2);
    const missing = report();

    const answer = probe(JSON.stringify(diagnostic));
    appendFileSync(file(1), answer);
    expect(collect().status).toBe(0);
    expect(report()).toMatchObject({ answers: [diagnostic], raw: [answer.trim()], error: null });
    expect(missing).toMatchObject({ answers: [], raw: [], error: expect.stringContaining('only 0') });
  },
);

it.each([
  stamp + '[debug-note] embedded [probe] 1\n',
  probe('1') + probe('2').trimEnd(),
  probe('NaN'),
  probe('pdf-opened') + probe('1'),
  probe('1') + probe('2'),
  probe('{'),
])('requires exactly the complete JSON probe records after capture (%j)', tail => {
  const { file, capture, collect, report } = fixture();
  writeFileSync(file(1), '');
  capture();
  appendFileSync(file(1), tail);
  expect(collect().status).toBe(2);
  expect(report().error).toEqual(expect.any(String));
});

it('ignores a partial old line before capture and accepts the next answer', () => {
  const { file, capture, collect, report } = fixture();
  writeFileSync(file(1), stamp + '[probe] "stale');
  capture();
  appendFileSync(file(1), '"\n' + probe('{"new":true}'));
  expect(collect().status).toBe(0);
  expect(report().answers).toEqual([{ new: true }]);
});

it.each([
  'place-and-following/contents-first-press-leg.sh',
  'library-and-reader/recorded-touch.sh',
  'library-and-reader/webcontent-killed.sh',
  'voices-and-providers/consent-hold.sh',
])('follows just the complete fresh Debug Log lines in %s', script => {
  const { dir, file } = fixture();
  // Isolate the two file readers. The rest of the script needs a simulator.
  const source = readFileSync(join('test/manual-test', script), 'utf8');
  const readers = source.match(/^log_(?:offset|since)\(\) \{ .* \}$/gm) ?? [];
  expect(readers).toHaveLength(2);
  const read = (action: string, mark = '') => {
    const result = spawnSync('bash', ['-uc', readers.join('\n') + '\n' + action], {
      env: { ...process.env, kit: resolve('test/manual-test/kit'), logdir: dir, mark },
      encoding: 'utf8', timeout: 4000,
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };

  writeFileSync(file(1), probe('"stale"'));
  writeFileSync(file(2), stamp + '[hx] 书名\n' + probe('"earlier"'));
  const mark = read('log_offset').trim();
  expect(mark).toBeTruthy();
  appendFileSync(file(2), stamp + '[reading] note: waiting\n');
  unlinkSync(file(1));
  writeFileSync(file(3), probe('"new"') + stamp + '[probe] "partial');
  const fresh = stamp + '[reading] note: waiting\n' + probe('"new"');
  expect(read('log_since "$mark"', mark)).toBe(fresh);
  appendFileSync(file(3), '"\n');
  expect(read('log_since "$mark"', mark)).toBe(fresh + probe('"partial"'));
});
