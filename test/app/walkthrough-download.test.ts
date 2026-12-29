import { beforeEach, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../src/offline/model';
import { walkthroughDownload } from '../../src/app/walkthrough-download';

const h = vi.hoisted(() => ({ log: vi.fn(), toggle: vi.fn(), tasks: [] as DownloadTask[] }));
vi.mock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
vi.mock('../../src/debug/debug-log', () => ({ shortId: () => 'book', debugLog: h.log, describeProblem: String }));
vi.mock('../../src/offline/runtime', () => ({
  downloadsReady: () => true, downloadTasks: (document: string) => h.tasks.filter(t => t.document === document),
  toggleTask: h.toggle, downloadError: () => null,
}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => ({ catalog: {
  plan: async () => ({ chapters: [{ id: 'a', textCount: 3, prepared: true }, { id: 'empty', textCount: 0, prepared: true }] }),
  progress: async () => [{ id: 'a', count: 2, complete: false }],
} }) }));
const status = { do: 'downloadstatus', document: 'book', taskId: 't', seq: 12 };
beforeEach(() => {
  vi.clearAllMocks();
  h.tasks = [{ id: 't', document: 'book', voice: { provider: 'fish', voice: 'id', label: 'Test' },
    state: 'paused', chapters: ['a'], paused: ['a'], failed: [], error: null }];
});
async function inspect() {
  await walkthroughDownload(status);
  const line = h.log.mock.lastCall![1] as string;
  expect(line).toContain('state=paused chapters=0/1 sentences=2/3');
  const token = /resume=(\d+-12)/.exec(line)![1];
  return { ...status, do: 'resumedownload', seq: 13, token };
}
it('resumes only the inspected Download once (#901)', async () => {
  const command = await inspect();
  expect(h.toggle).not.toHaveBeenCalled();
  await walkthroughDownload(command);
  await walkthroughDownload(command);
  expect(h.toggle.mock.calls).toEqual([[h.tasks[0]]]);
});
it.each(['wrong document', 'wrong task', 'expired', 'active', 'changed', 'no token'])('rejects %s without toggling a Download (#901)', async change => {
  vi.useFakeTimers();
  try {
    const command = await inspect();
    if (change === 'wrong document') command.document = 'other';
    if (change === 'wrong task') command.taskId = 'other';
    if (change === 'expired') vi.advanceTimersByTime(60_000);
    if (change === 'active') h.tasks[0].state = 'downloading';
    if (change === 'changed') h.tasks[0].chapters.push('b');
    if (change === 'no token') command.token = '';
    await walkthroughDownload(command);
    expect(h.toggle).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
