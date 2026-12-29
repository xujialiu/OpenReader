import { debugLog, describeProblem, shortId } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';
import { documentKey, voiceKey } from '../offline/catalog-keys';
import { offlineRepository } from '../offline/database';
import type { DownloadTask } from '../offline/model';
import { downloadError, downloadTasks, downloadsReady, toggleTask } from '../offline/runtime';

/** A leftover harness.json must never resume a Download on the next launch.
 * Offer one short-lived action for the exact stopped selection just inspected. */
let offer: { token: string; until: number; task: DownloadTask; selection: string } | undefined;
const selection = (task: DownloadTask) => JSON.stringify([
  task.document, task.voice, task.state, task.chapters, task.paused, task.failed, task.recheckHeld,
]);
const resumable = (task: DownloadTask) => task.state === 'paused' || task.state === 'blocked' ||
  (task.state === 'done' && task.failed.length > 0);

export async function walkthroughDownload(command: Record<string, unknown>) {
  if (!DEBUG_MODE) return;
  const { document, taskId, seq } = command;
  const log = (message: string) => debugLog('download', `probe seq=${seq} ${message}`);
  const pending = offer;
  offer = undefined;
  try {
    if (typeof document !== 'string' || typeof taskId !== 'string' || !downloadsReady()) return log('not ready');
    const task = downloadTasks(document).find(t => t.id === taskId);
    if (!task) return log('no matching task');
    if (command.do === 'resumedownload') {
      if (!pending || pending.task !== task || pending.token !== command.token || Date.now() >= pending.until ||
          !resumable(task) || pending.selection !== selection(task)) return log('resume refused');
      toggleTask(task);
      return log(`resume requested state=${task.state}`);
    }
    if (command.do !== 'downloadstatus') return;
    const { catalog } = await offlineRepository();
    const key = documentKey(document);
    const plan = await catalog.plan(key);
    if (!plan) return log('no plan');
    const progress = await catalog.progress(key, voiceKey(task.voice));
    const owned = new Set(task.ownedChapters ?? task.chapters);
    const seen = progress.filter(row => owned.has(row.id));
    const saved = seen.reduce((n, row) => n + row.count, 0);
    const total = plan.chapters.reduce((n, chapter) => n + (chapter.textCount ?? 0), 0);
    const count = plan.chapters.filter(c => c.textCount).length;
    if (resumable(task)) {
      const now = Date.now();
      offer = { token: `${now}-${seq}`, until: now + 60_000, task, selection: selection(task) };
    }
    log(`${shortId(document)} state=${task.state} chapters=${seen.filter(c => c.complete).length}/${count} sentences=${saved}/${total} ` +
      `paused=${task.paused?.length ?? 0} failed=${task.failed.length} held=${task.recheckHeld?.length ?? 0} ` +
      `pending=${plan.chapters.filter(c => !c.prepared || c.recheck).length} writing=${task.writing?.join(',') || '-'} ` +
      `resume=${offer?.token ?? '-'} error=${downloadError() ?? task.error ?? '-'}`);
  } catch (error) {
    log(`unavailable ${describeProblem(error)}`);
  }
}
