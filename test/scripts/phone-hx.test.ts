import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const source = readFileSync('test/manual-test/kit/phone-hx.cjs', 'utf8');

function send(action: string, line: string, ...options: string[]) {
  const writes: string[] = [];
  const printed: string[] = [];
  const files = {
    mkdtempSync: () => 'run',
    readdirSync: () => ['debug-log-000001.txt'],
    readFileSync: (path: string) => path.endsWith('.txt')
      ? '2026-10-21 00:00:00.000 +00:00 ' + line + '\n' : '{"seq":9}',
    writeFileSync: (_: string, body: string) => writes.push(JSON.parse(body).do),
  };
  const modules = new Map<string, unknown>([
    ['node:fs', files], ['node:path', { join: (...parts: string[]) => parts.join('/') }],
    ['node:child_process', { execFileSync: () => '' }],
  ]);
  let code = 0;
  const exit = new Error('Exit');
  try {
    runInNewContext(source, {
      Date: class extends Date { static now() { return Date.parse('2026-10-21T00:00:00Z'); } },
      __dirname: '.', require: (name: string) => modules.get(name),
      process: {
        argv: ['node', 'phone-hx', 'fixture', JSON.stringify({ do: action, code: 'return 1;' }), ...options],
        exit(n: number) { code = n; throw exit; },
      },
      console: { log: (message: string) => printed.push(message) },
    });
  } catch (error) { if (error !== exit) throw error; }
  return { writes, code, printed };
}

it.each([
  ['downloadstatus', '[app] app active'],
  ['resumedownload', '[download] probe seq=100 resume requested state=queued'],
  ['say', '[hx] playing=true app=active utterance=11'],
  ['navstate', '[hx] status playing=false'],
  ['js', '[probe] pdf-open aabbccdd attached page=1'],
  ['js', '[probe] pdf-resume aabbccdd found'],
])('keeps %s pending when the log only contains %s', (action, line) => {
  const result = send(action, line, '--status');
  expect(result.code).toBe(1);
  expect(result.writes).toEqual([action]);
  expect(result.printed.join('\n')).toContain(line);
});

it.each([
  ['downloadstatus', '[download] probe seq=10 not ready'],
  ['resumedownload', '[download] probe seq=10 resume refused'],
  ['say', '[hx] status playing=false'],
  ['navstate', '[hx] navstate null'],
  ['js', '[probe] 1'],
])('accepts the matching reply for %s and respects --keep', (action, line) => {
  expect(send(action, line)).toMatchObject({ code: 0, writes: [action, 'noop'] });
  expect(send(action, line, '--keep')).toMatchObject({ code: 0, writes: [action] });
});
