import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync('test/manual-test/kit/download-chapter.cjs', 'utf8');
const kit = createRequire(new URL('../manual-test/kit/download-chapter.cjs', import.meta.url));

async function run(mode: 'refused' | 'failed' | 'blocked' | 'missing' | 'unknown' | 'done') {
  const old = { id: 'old', voice: { provider: 'fish', voice: 'v' }, chapters: ['a'], state: 'done', failed: [] };
  const current = { ...old, voice: { ...old.voice, model: 's2-pro' }, id: 'new', state: 'queued' };
  const tasks = [old];
  let accepted = false;
  const runtime = {
    requestPlan() {}, planOf: () => ({ chapters: [{ id: 'a' }] }), downloadTasks: () => tasks,
    enqueue: vi.fn(async () => {
      await Promise.resolve();
      if (mode === 'refused') return false;
      if (mode === 'failed') throw Error('fixture');
      tasks.push(current);
      accepted = true;
      return true;
    }),
    occupied: () => 1, downloadError: () => null,
  };
  const app = createContext({ __r: Object.assign(() => runtime, { getModules: () => new Map([[1, { verboseName: 'src/offline/runtime.ts' }]]) }) });
  let expression = '';
  const modules = new Map<string, unknown>([
    ['node:fs', { mkdtempSync: () => 'run', writeFileSync: (_: string, body: string) => { expression = body; } }],
    ['node:path', { join: (...parts: string[]) => parts.join('/') }], ['node:os', { tmpdir: () => '.' }],
    ['node:child_process', { execFile: (_: string, _args: unknown[], _options: unknown, done: (err: null, text: string) => void) => {
      done(null, JSON.stringify({ value: runInContext(expression, app) }));
    } }],
  ]);
  const host = { argv: ['node', 'script', 'doc', 'title', 'fish', 'v', mode === 'unknown' ? 'absent' : 'a'], exitCode: 0 };
  const log = vi.fn(), error = vi.fn();
  let ticks = 0;
  await runInNewContext(source, {
    process: host, console: { log, error },
    require: Object.assign((name: string) => modules.has(name) ? modules.get(name) : kit(name), { resolve: () => 'fake' }),
    setTimeout(callback: () => void, ms: number) {
      if (++ticks > 150) throw Error('Unbounded wait');
      if (ms === 3000 && accepted) {
        if (mode === 'missing') tasks.pop();
        current.state = mode === 'blocked' ? 'blocked' : 'done';
      }
      queueMicrotask(callback);
    },
  });
  return { code: host.exitCode, lines: log.mock.calls.flat().join(' '), runtime, ticks };
}

it.each(['refused', 'failed', 'unknown'] as const)('does not credit a %s selection to a previous Download', async mode => {
  const result = await run(mode);
  expect(result.code).toBe(1);
  expect(result.lines).not.toContain('enqueued');
  if (mode === 'unknown') expect(result.runtime.enqueue).not.toHaveBeenCalled();
});

it.each(['blocked', 'missing', 'done'] as const)('follows only the newly accepted task when it is %s', async mode => {
  const result = await run(mode);
  expect(result.code).toBe(mode === 'done' ? 0 : 1);
  expect(result.lines).toContain('enqueued');
  if (mode === 'blocked') expect(result.lines).toContain('blocked');
  expect(result.ticks).toBeLessThan(10);
  expect(result.runtime.enqueue).toHaveBeenCalledOnce();
});
