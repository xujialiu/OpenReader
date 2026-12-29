import { fragmentOf, rowOfPlace, type ContentsRow, type ReadingSpineItem } from '../core/document/contents';
import type { ChapterProgress } from '../offline/catalog';
import type { ProviderId } from '../core/providers/types';
import { chapterTextCount, speaks, type Chapter, type DownloadTask, type OfflineVoice, type TaskState } from '../offline/model';
import { narrationLabel, openRouterPair } from '../offline/narration-voice';
import { isPaused } from '../offline/pausing';
import { compareLabels } from './voices';

/**
 * What the right-hand column of a chapter row shows, decided here so that the
 * drawer renders it and the suite can check it without rendering (test/README.md).
 *
 * The picture is the App Store's (design 0027, "Choose chapters or the whole
 * document"): a chapter that belongs to a download that has not finished carries
 * a ring whose arc is the chapter's saved clips over its text count, spinning
 * while the text is still being counted; a completed chapter carries a check;
 * anything else carries the selection circle, which behaves as a checkbox.
 *
 * With `manage` set the same rule lists what Manage downloads shows (#37): the
 * ring on every chapter being written (#311), a checkbox on anything with a
 * saved clip, and nothing — `null` — for a chapter that occupies no space,
 * because there is nothing there to delete.
 */
export type Marker =
  | { kind: 'check' }
  | { kind: 'checkbox' }
  | { kind: 'ring'; fraction: number; spinning: boolean; halted: boolean };

/**
 * States in which the whole download waits for the owner: every ring holds a
 * triangle. In the others the download goes on by itself, and a ring holds the
 * square unless the owner paused its own chapter (#56).
 */
export const HALTED: readonly TaskState[] = ['paused', 'blocked', 'interrupted'];
/**
 * States in which the scheduler is writing and `task.writing` names the
 * chapters being written. Only these read `writing`: a task restored after a
 * restart comes back `queued` still naming the chapters it was on, and stays so
 * until a pass on it begins, behind another document's download or while the
 * scheduler is held back (ADR 0027).
 */
export const WRITING: readonly TaskState[] = ['preparing', 'downloading'];

/** The chapter is in a download that has not finished, and has not failed in it. */
export const inTask = (chapter: Chapter, task: DownloadTask | undefined): task is DownloadTask =>
  !!task && task.state !== 'done' && task.chapters.includes(chapter.id) && !task.failed.includes(chapter.id) && !task.recheckHeld?.includes(chapter.id);

export function marker(
  chapter: Chapter,
  progress: ChapterProgress | undefined,
  task: DownloadTask | undefined,
  manage: boolean,
): Marker | null {
  const count = progress?.count ?? 0;
  const total = chapterTextCount(chapter);
  const writing = !!task && WRITING.includes(task.state) && !!task.writing?.includes(chapter.id);
  const ring = (halted: boolean): Marker => ({
    kind: 'ring',
    fraction: total > 0 ? Math.min(1, count / total) : 0,
    // Only while the text is being counted is there no fraction to show: a
    // chapter being written whose text is not prepared yet. The scheduler names
    // the chapters being written (ADR 0027), so it is never guessed from order,
    // and a chapter prepared ahead of its turn does not spin (#76).
    spinning: writing && chapter.prepared === false,
    halted,
  });
  if (manage) {
    if (inTask(chapter, task) && writing) return ring(isPaused(task, chapter.id));
    return count > 0 ? { kind: 'checkbox' } : null;
  }
  if (progress?.complete) return { kind: 'check' };
  if (inTask(chapter, task)) return ring(HALTED.includes(task.state) || isPaused(task, chapter.id));
  return { kind: 'checkbox' };
}

/**
 * The shown row the reading is in, marked and opened at as Contents marks and
 * opens at its own (#88), or null when no shown row can contain it.
 *
 * `reading` is where the reading is, as the Contents is given it. The rule is
 * the Contents' own (`rowOfPlace`), applied to the rows the download view shows
 * rather than to every chapter, so what it names is on screen there: a file the
 * drawer hides, a cover or a copyright page with nothing to say, gives the
 * nearest shown row before it; chapters sharing one file give the one the
 * reading is in once the page has said where each starts (#212), and the first
 * of them until then, or when only the stored Reading Position is known; a
 * folded volume gives its heading. Nothing before the reading, as for a
 * document not started, gives null, and the list opens at its top. Manage
 * downloads, which lists fewer rows, marks the answer only where it lists it,
 * rather than asking again among its own rows and marking a chapter that is not
 * being read.
 */
export function readingChapter(shown: readonly Chapter[], reading: ReadingSpineItem | null): string | null {
  if (reading === null) return null;
  const at = rowOfPlace(shown, (c) => c.section ?? null, (c) => c.fragment ?? '', reading);
  return at ? shown[at.row].id : null;
}

/**
 * Every chapter and volume that is **Downloaded** (CONTEXT.md) in the Voice
 * `progress` was read in: each chapter in it with something to speak is
 * complete, and there is at least one. A volume's chapters are its descendants
 * (`descendants`), so a volume heading is Downloaded once every chapter under
 * it is, and a part with nothing to speak never is.
 *
 * The one answer behind the Download drawer's check and Contents' (#134), so
 * the two drawers cannot disagree about a chapter. One pass from the end,
 * because the navigation lists a parent before its children: each chapter's
 * subtree is folded into its parent before the parent is reached. Asking
 * `descendants` per row, as the drawer did, walks the whole plan for every row,
 * which over Contents' 2,076 rows is four million steps on every update.
 */
export function downloadedChapters(
  chapters: readonly Chapter[],
  progress: ReadonlyMap<string, ChapterProgress>,
): Set<string> {
  // Folded up from each chapter's subtree: whether any part of it speaks, and
  // whether every part of it that speaks is complete.
  const subtreeSpeaks = new Map<string, boolean>();
  const subtreeComplete = new Map<string, boolean>();
  const downloaded = new Set<string>();
  for (let index = chapters.length - 1; index >= 0; index--) {
    const chapter = chapters[index];
    let groupSpeaks = subtreeSpeaks.get(chapter.id) ?? false;
    let groupComplete = subtreeComplete.get(chapter.id) ?? true;
    if (speaks(chapter)) {
      groupSpeaks = true;
      groupComplete = groupComplete && !!progress.get(chapter.id)?.complete;
    }
    if (groupSpeaks && groupComplete) downloaded.add(chapter.id);
    if (chapter.parent) {
      subtreeSpeaks.set(chapter.parent, (subtreeSpeaks.get(chapter.parent) ?? false) || groupSpeaks);
      subtreeComplete.set(chapter.parent, (subtreeComplete.get(chapter.parent) ?? true) && groupComplete);
    }
  }
  return downloaded;
}

/**
 * The Contents rows that carry the Downloaded check (#134), as indexes into
 * `rows`, for the Voice `progress` was read in: a row whose chapter or volume
 * is Downloaded (`downloadedChapters`).
 *
 * A row is matched to the download plan's chapter for the same navigation
 * entry by the place both point to, the spine item and the fragment, and never
 * by position. Contents is the renderer's reading of the navigation and the
 * plan is the app's own (`navigation.ts`), and the two keep different entries:
 * the app keeps an entry with no link that the renderer drops, and adds a part
 * the navigation does not list. Entries pointing to one place, such as a volume
 * heading and its first chapter on the same file, are paired in order, so each
 * row answers for its own chapter. A row that cannot be opened has no place and
 * is never checked; neither is a row that matches no chapter.
 */
export function downloadedRows(
  rows: readonly ContentsRow[],
  chapters: readonly Chapter[],
  progress: ReadonlyMap<string, ChapterProgress>,
): Set<number> {
  const checked = new Set<number>();
  if (!progress.size) return checked;
  const downloaded = downloadedChapters(chapters, progress);
  const byPlace = new Map<string, string[]>();
  for (const chapter of chapters) {
    if (chapter.section === null || chapter.section === undefined) continue;
    const key = place(chapter.section, chapter.fragment ?? '');
    const waiting = byPlace.get(key);
    if (waiting) waiting.push(chapter.id);
    else byPlace.set(key, [chapter.id]);
  }
  rows.forEach((row, index) => {
    if (row.target === null) return;
    const id = byPlace.get(place(row.target, fragmentOf(row.href)))?.shift();
    if (id !== undefined && downloaded.has(id)) checked.add(index);
  });
  return checked;
}
const place = (section: number, fragment: string) => `${section}#${fragment}`;

/**
 * What Manage downloads lists: every chapter with a marker, and every heading
 * above one, so a volume appears only over chapters it can act on (#37).
 * Headings are walked by `parent`, which the navigation guarantees exists.
 */
export function listedInManage(chapters: readonly Chapter[], markers: ReadonlyMap<string, Marker | null>): Set<string> {
  const listed = new Set<string>();
  const byId = new Map(chapters.map((c) => [c.id, c]));
  for (const c of chapters) if (markers.get(c.id)) for (let at: string | null = c.id; at && !listed.has(at); at = byId.get(at)?.parent ?? null) listed.add(at);
  return listed;
}

/**
 * The Download drawer's two counts, `N chapters downloaded` under the Voice and
 * `N chapters failed` when a download ends with failures, in the number of
 * what they count: one chapter is `1 chapter downloaded` (#144).
 */
export const chapterCount = (count: number, what: 'downloaded' | 'failed', unit: 'chapter' | 'page' = 'chapter'): string =>
  `${count} ${unit}${count === 1 ? '' : 's'} ${what}`;

/** The OpenRouter Voice ID includes the exact Model, even across free and paid variants. */
export const voiceKey = (voice: Pick<OfflineVoice, 'provider' | 'voice'>): string => `${voice.provider}/${voice.voice}`;

/**
 * The entries of `Switch voice` (#329): the Voices given, each once, in the
 * order the Voice drawer's Voice menu sorts by (`compareLabels`, design 0081).
 * An entry is the Voice's name alone, as the rows it replaced were; where two
 * entries share a name, each carries its Provider in brackets, which is what
 * tells them apart. OpenRouter always shows its Model, straight from the
 * recording so the menu also works offline.
 *
 * Which Voices are given is the drawer's: those the Document has Offline
 * Narration in, in the Fish Audio Model shown.
 */
export function voiceChoices(voices: readonly OfflineVoice[], providers: Readonly<Record<ProviderId, string>>): { value: string; label: string; voice: OfflineVoice }[] {
  const once = new Map<string, OfflineVoice>();
  for (const voice of voices) if (!once.has(voiceKey(voice))) once.set(voiceKey(voice), voice);
  const keep = [...once.values()].map(voice => ({ voice, name: narrationLabel(voice), pair: openRouterPair(voice) }));
  const entries = keep.map(({ voice, name, pair }) => {
    const shared = keep.some(other => other.voice !== voice && other.name === name &&
      (!pair || other.pair?.model === pair.model));
    const provider = providers[voice.provider];
    let label = name;
    if (pair) {
      const speaker = shared && pair.voice && pair.voice !== name ? `${name} · ${pair.voice}` : name;
      label = `${speaker} (${provider} · ${pair.model})`;
    } else if (shared) label = `${name} (${provider})`;
    return { value: voiceKey(voice), label, voice };
  });
  return entries.sort((a, b) => compareLabels(a.label, b.label));
}
