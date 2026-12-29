import { formatLogMessage } from '../../src/debug/debug-log';
import { expect, it } from 'vitest';
import { downloadActionLine, downloadFailureLine, offlineSummaryLine } from '../../src/offline/diagnostics';
import type { DownloadTask } from '../../src/offline/model';

const voice = { provider: 'fish' as const, voice: 'en/voice-id', label: 'Dax', model: 's2.1-pro-free' };
it('names the exact Voice, Model and trigger, with bounded fields and no speech text', () => {
  const task: DownloadTask = { id: 'task', document: 'sha256:12345678abcd', voice, state: 'queued', chapters: ['a', 'b'], error: null, failed: [], recheckHeld: ['b'] };
  const line = formatLogMessage(...downloadActionLine('resumed', task, 'Book', 'Resume all'));
  expect(line).toContain('Dax'); expect(line).toContain('en/voice-id'); expect(line).toContain('s2.1-pro-free');
  expect(line).toContain('2 chapters'); expect(line).toContain('Recheck-held=1'); expect(line).toContain('from Resume all');
  expect(formatLogMessage(...downloadActionLine('started', { ...task, voice: { ...voice, label: 'x'.repeat(5000), voice: 'y'.repeat(5000), model: 'z'.repeat(5000) } }, 'b'.repeat(5000), 'Download selected')).length).toBeLessThan(1900);
});
it('distinguishes pending Recheck from missing audio even while the check is retained', () => {
  const line = formatLogMessage(...offlineSummaryLine('book', 'Book', voice, { chapters: 2, downloaded: 1, awaiting: 2, partial: 1, unprepared: 0, allSaved: 1, clips: 10, orphans: 3 }));
  expect(line).toContain('1 Downloaded, 2 awaiting Recheck, 1 partly saved');
  expect(line).toContain('10 ready Clips, 3 unmatched');
});

it('identifies the exact failed sentence and bounds its quotation (#901)', () => {
  const task: DownloadTask = { id: 'task', document: 'sha256:12345678abcd', voice, state: 'downloading', chapters: ['a'], error: null, failed: [] };
  const line = formatLogMessage(...downloadFailureLine(task, 'a', { ordinal: 13, total: 40, title: 'Here', attempt: 2 },
    'An example ' + 'x'.repeat(120), 60010, new Error('Timeout')));
  expect(line).toContain('12345678 chapter a sentence=13/40 attempt=2 elapsedMs=60010 chars=131');
  expect(line).toContain('An example');
  expect(line).not.toContain('x'.repeat(80));
  expect(line).toContain('Here');
  expect(line).toContain('Timeout');
  const redacted = formatLogMessage(...downloadFailureLine(task, 'a',
    { ordinal: 1, total: 2, title: 'A', attempt: 1 }, 'API-Key: sensitive-key-value', 13, new Error('Timeout')));
  expect(redacted).not.toContain('sensitive-key-value');
  expect(redacted).toContain('[credential]');
});
