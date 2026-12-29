import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { type DownloadTask, type NarrationPlan } from '../../src/offline/model';
import { goesOn, pauseAll, tapChapter } from '../../src/offline/pausing';
import { createScheduler } from '../../src/offline/scheduler';

const script = readFileSync('test/manual-test/downloads/download-prepare.cjs', 'utf8');
afterEach(() => { vi.useRealTimers(); });

// Run the host command and its actual CDP expressions in separate VMs. No
// files, debugger, renderer or speech service are involved.
async function stage(mode: 'normal' | 'fast' | 'prepared' | 'refused' | 'failed' | 'timeout' | 'replaced' | 'aborted') {
  vi.useFakeTimers();
  const plan: NarrationPlan = { version: 2, chapters: ['a', 'b', 'last'].map(id => ({
    id, title: id, parent: null, depth: 0, prepared: mode === 'prepared', texts: [id], textCount: 1,
  })) };
  const task: DownloadTask = { id: 't', document: 'book', voice: { provider: 'fish', voice: 'voice', label: 'Voice' },
    state: 'queued', chapters: [], failed: [], error: null };
  const tasks: DownloadTask[] = [];
  const fetch = vi.fn(async () => {});
  const scheduler = createScheduler({
    tasks: () => tasks, plan: () => plan, connected: () => true, allowed: () => true,
    changed: () => {}, exists: () => false, fetch, wait: async () => {},
    prepare: async (_, chapter) => {
      if (mode === 'failed') throw Error('Unavailable');
      if (mode === 'normal') await new Promise(resolve => setTimeout(resolve, 100));
      chapter.prepared = true;
      return chapter;
    },
  });
  const runtime = {
    planOf: () => plan, downloadTasks: () => tasks, downloadsReady: () => true,
    enqueue: async (_: string, _voice: unknown, chapters: string[]) => {
      if (mode === 'refused') return false;
      task.chapters = chapters;
      tasks.push(task);
      if (mode !== 'timeout' && mode !== 'aborted') setTimeout(() => void scheduler.run(), 0);
      return true;
    },
    toggleChapter: (t: DownloadTask, id: string) => tapChapter(t, id, new Set()),
    goesOn: (t: DownloadTask) => goesOn(t, new Set()), toggleTask: pauseAll,
  };
  const app = createContext({
    __r: Object.assign(() => runtime, { getModules: () => new Map([[1, { verboseName: 'src/offline/runtime.ts' }]]) }),
    Date, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const replacement = { run: 'later', cancel: vi.fn() };
  if (mode === 'replaced') setTimeout(() => { app.__downloadPrepare = replacement; }, 500);
  let expression = '';
  const modules = new Map<string, unknown>([
    ['node:fs', { mkdtempSync: () => '.', writeFileSync: (_: string, body: string) => { expression = body; } }],
    ['node:path', { join: (...parts: string[]) => parts.join('/') }], ['node:os', { tmpdir: () => '.' }],
    ['node:child_process', { execFileSync: () => {
      if (mode === 'aborted' && expression.includes('.check()')) throw Error('Lost response');
      return JSON.stringify({ value: runInContext(expression, app) });
    } }],
  ]);
  const host = { argv: ['node', 'stage', 'book', 'fish', 'voice', 'last', 'a', 'b'], exitCode: 0 };
  const log = vi.fn(), error = vi.fn();
  const run = runInNewContext(script, {
    process: host, setTimeout, Date, console: { log, error },
    require: Object.assign((name: string) => modules.get(name), { resolve: () => 'fake' }),
  });
  await vi.advanceTimersByTimeAsync(121_000);
  await run;
  return { task, plan, fetch, host, log, error, app, replacement };
}

it.each(['normal', 'fast', 'prepared'] as const)('prepares %s chapters with no synthesis (#1017)', async mode => {
  const { task, plan, fetch, host, log } = await stage(mode);
  expect(fetch).not.toHaveBeenCalled();
  expect(task.state).toBe('paused');
  expect(plan.chapters.slice(0, 2).every(c => c.prepared)).toBe(true);
  expect(host.exitCode).toBe(0);
  expect(log.mock.calls.flat().join(' ')).toContain('b prepared=true');
  expect(Object.getOwnPropertyDescriptor(task, 'writing')?.set).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['refused', 'failed', 'timeout', 'aborted'] as const)('fails cleanly when preparation is %s', async mode => {
  const { task, fetch, host, error } = await stage(mode);
  expect(host.exitCode).toBe(1);
  expect(error).toHaveBeenCalled();
  if (mode === 'timeout' || mode === 'aborted') expect(task.state).toBe('paused');
  expect(fetch).not.toHaveBeenCalled();
  expect(Object.getOwnPropertyDescriptor(task, 'writing')?.set).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('leaves a newer preparation alone during host cleanup', async () => {
  const { host, app, replacement } = await stage('replaced');
  expect(host.exitCode).toBe(1);
  expect(app.__downloadPrepare).toBe(replacement);
  expect(replacement.cancel).not.toHaveBeenCalled();
});
