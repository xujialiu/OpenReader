import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const script = readFileSync('test/manual-test/downloads/download-lock-at.cjs', 'utf8');

// Stop at the missing lock receipt. The fixture has no child processes, files,
// device, Metro connection or audio. CDP expressions see only this one task.
async function measure(fields: { writing?: string[]; current?: string }) {
  const voice = { provider: 'fish', voice: 'v', model: 's2-pro', label: 'Voice' };
  const task = { voice, id: 't', state: 'downloading', chapters: ['a', 'b'], ...fields };
  const runtime = {
    enqueue: async () => true, downloadTasks: () => [task], requestProgress: vi.fn(),
    chapterProgress: vi.fn(() => new Map([['a', { count: 5 }], ['b', { count: 0 }]])),
    planOf: () => ({ chapters: ['a', 'b'].map(id => ({ id, prepared: true, textCount: 7 })) }),
    goesOn: () => task.state === 'downloading', toggleTask: vi.fn(() => { task.state = 'paused'; }),
  };
  const app = createContext({ __r: Object.assign(() => runtime, { getModules: () => new Map([[0, { verboseName: 'src/offline/runtime.ts' }]]) }) });
  const signal = vi.fn();
  let expression = '';
  const files = {
    mkdtempSync: () => 'probe', existsSync: (path: string) => path.endsWith('.log'),
    readFileSync: () => 'LOCKPROBE waiting for probe/lock-now',
    writeFileSync(path: string, text: string) {
      if (path.endsWith('lock-now')) signal();
      else expression = text;
    },
  };
  const tools = {
    spawn() {}, execFileSync: () => 'container',
    execFile(...args: unknown[]) {
      const reply = args.at(-1) as (error: null, body: string) => void;
      reply(null, JSON.stringify({ value: runInContext(expression, app) }));
    },
  };
  const modules = new Map<string, unknown>([
    ['node:fs', files], ['node:child_process', tools], ['node:os', { tmpdir: () => '.' }],
    ['node:path', { join: (...parts: string[]) => parts.join('/') }],
    ['../kit/download-task.cjs', createRequire(import.meta.url)('../manual-test/kit/download-task.cjs')],
    ['../kit/playback-target.cjs', { simulatorName: () => 'fixture', targetUrl: async () => {} }],
  ]);
  let now = 0;
  const error = vi.fn(), log = vi.fn();
  await runInNewContext(script, {
    __dirname: 'downloads', console: { error, log },
    process: { argv: ['node', 'probe', 'fixture', 'book', 'fish', 'v', '1', 'left:2', 'a', 'b'], env: {} },
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback: () => void) { now += 601_000; callback(); },
    require: Object.assign((name: string) => modules.get(name), { resolve: () => 'fake' }),
  });
  return { signal, runtime, voice, error };
}

it.each([{ writing: ['a', 'b'] }, { current: 'a' }])('signals on the leading writing chapter with %j (#1020)', async fields => {
  const { signal, runtime, voice, error } = await measure(fields);
  expect(signal).toHaveBeenCalledOnce();
  expect(runtime.requestProgress).toHaveBeenCalledWith('book', voice);
  expect(runtime.chapterProgress).toHaveBeenCalledWith('book', voice);
  expect(error).toHaveBeenCalledWith('The lock probe did not press the lock button');
  expect(runtime.toggleTask).toHaveBeenCalledOnce();
});

it('does not signal from a stale chapter between windows and pauses after a timeout', async () => {
  const { signal, runtime, error } = await measure({ writing: [], current: 'a' });
  expect(signal).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith('Never left:2');
  expect(runtime.toggleTask).toHaveBeenCalledOnce();
});
