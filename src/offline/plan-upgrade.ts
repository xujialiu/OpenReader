import type { SqlSession } from './catalog';
import { finishSelection } from './completion';
import type { Chapter, DownloadTask, NarrationPlan } from './model';

export function sectionOnly(plan: NarrationPlan): boolean {
  return !!plan.sections && plan.chapters.length > 0 &&
    plan.chapters.length === plan.sections.filter(Boolean).length &&
    plan.chapters.every(c => c.section != null && plan.sections![c.section] && c.id === `section-${c.section}`);
}

export function sameSpine(a: NarrationPlan['sections'], b: NarrationPlan['sections']): boolean {
  return !!a && !!b && a.length === b.length && a.every((s, i) => s?.href === b[i]?.href && s?.path === b[i]?.path);
}

type Replacements = Map<string, string[]>;

export function remapTask(task: DownloadTask, chapters: Replacements): void {
  const expand = (ids: readonly string[]) => [...new Set(ids.flatMap(id => chapters.get(id) ?? [id]))];
  task.chapters = expand(task.chapters);
  task.failed = expand(task.failed);
  if (task.ownedChapters) task.ownedChapters = expand(task.ownedChapters);
  if (task.paused) task.paused = expand(task.paused);
  if (task.recheckHeld) task.recheckHeld = expand(task.recheckHeld);
  if (task.writing) task.writing = expand(task.writing);
}

/** A destination excluded from PDF speech no longer has a Download row.
 * Drop its selection without granting permission to either adjacent row. */
export function retirePdfChapters(tasks: DownloadTask[], document: string, removed: string[]) {
  const replacements: Replacements = new Map(removed.map(id => [id, []]));
  for (const task of tasks) if (task.document === document) {
    remapTask(task, replacements);
    if (!task.chapters.length) finishSelection(task);
  }
}

interface Slice { start: number; texts: string[]; title: string }

/** The renderer returns chapters in page order. A historical Utterance that
 * spans a new boundary stays with its first character, just as sectionChapters
 * uses its first Block. Preserve the old Utterances and their original keys. */
function partition(texts: string[], rendered: Chapter[]): Map<string, Slice> {
  const compact = (text: string) => text.replace(/\s+/gu, '');
  const book = texts.map(compact);
  const parts = rendered.map(c => c.texts.map(compact).join(''));
  if (book.join('') !== parts.join('')) throw new Error('Prepared text differs from the rendered section.');
  const slices = new Map<string, Slice>();
  let ordinal = 0;
  let offset = 0;
  let end = 0;
  rendered.forEach((c, index) => {
    end += parts[index].length;
    const start = ordinal;
    while (ordinal < texts.length && offset < end) offset += book[ordinal++].length;
    slices.set(c.id, { start, texts: texts.slice(start, ordinal), title: c.title });
  });
  if (ordinal !== texts.length) throw new Error('Could not place every prepared sentence.');
  return slices;
}

export function chaptersBySection(plan: NarrationPlan) {
  const sections = new Map<number, Chapter[]>();
  for (const chapter of plan.chapters) if (chapter.section != null) {
    const group = sections.get(chapter.section) ?? [];
    group.push(chapter);
    sections.set(chapter.section, group);
  }
  return sections;
}

/** Runs inside one exclusive catalogue transaction. Read the current texts,
 * keys, holds and task snapshot here, after any asynchronous EPUB rendering.
 * Old rows get a temporary ID so even a surviving section-N preface can take
 * its own slice before the old section rows are removed. */
export async function replaceFallback(tx: SqlSession, document: string, taskDocument: string,
  plan: NarrationPlan, rendered: ReadonlyMap<number, Chapter[]>): Promise<Replacements | null> {
  const [header] = await tx.getAllAsync<{ sections: string }>('SELECT sections FROM plans WHERE document=?', document);
  if (!header || !sameSpine(JSON.parse(header.sections), plan.sections)) return null;
  const old = await tx.getAllAsync<{ id: string; section: number; prepared: number; text_count: number; recheck: number }>(
    'SELECT id,section,prepared,text_count,recheck FROM chapters WHERE document=?', document);
  if (!old.length || old.some(c => c.id !== `section-${c.section}`) || old.length !== plan.sections!.filter(Boolean).length) return null;

  const groups = chaptersBySection(plan);
  const replacements: Replacements = new Map();
  const slices = new Map<string, Slice>();
  for (const chapter of old) {
    const group = groups.get(chapter.section);
    if (!group?.length) throw new Error('Recovered navigation does not cover the saved spine.');
    const ids = group.map(c => c.id);
    replacements.set(chapter.id, ids);
    if (!chapter.prepared || !chapter.text_count || group.length === 1) continue;
    const pages = rendered.get(chapter.section);
    if (!pages) throw new Error('Section preparation changed during navigation recovery.');
    const [row] = await tx.getAllAsync<{ texts: string }>('SELECT texts FROM chapters WHERE document=? AND id=?', document, chapter.id);
    const partitioned = partition(JSON.parse(row.texts), pages);
    const targets = new Set(ids);
    for (const page of pages) {
      const id = page.id;
      const slice = partitioned.get(id)!;
      if (slice.texts.length && !targets.has(id)) throw new Error('Unexpected rendered chapter boundary.');
      // A pending Recheck compares previously complete chapters per Voice.
      // Let it establish its durable hold on the old section first if an
      // entire new chapter falls inside one historical Utterance.
      if (chapter.recheck && !slice.texts.length && page.texts.length) {
        throw new Error('Section awaits Recheck before splitting its prepared text.');
      }
      slices.set(id, slice);
    }
    for (const c of group) if (!slices.has(c.id)) {
      // A leading fragment at block zero leaves the possible preface empty.
      if (c.id !== chapter.id) throw new Error('Missing rendered chapter boundary.');
      slices.set(c.id, { start: 0, texts: [], title: c.title });
    }
  }

  const rows = plan.chapters.map(c => {
    const slice = slices.get(c.id);
    return { id: c.id, title: c.id.startsWith('section-') && slice ? slice.title : c.title,
      parent: c.parent, depth: c.depth, section: c.section, fragment: c.fragment,
      source: c.section == null ? null : `old:section-${c.section}`, start: slice?.start ?? 0, texts: slice?.texts };
  });
  // The membership join visits each saved sentence. Pass only ordinal bounds
  // to it so SQLite never parses an entire chapter of text for each sentence.
  const ranges = JSON.stringify(rows.map(({ id, source, start, texts }) => ({
    id, source, start, end: texts ? start + texts.length : null,
  })));
  await tx.runAsync("UPDATE chapters SET id='old:'||id WHERE document=?", document);
  await tx.runAsync("UPDATE memberships SET chapter='old:'||chapter WHERE document=?", document);
  await tx.runAsync("UPDATE recheck_holds SET chapter='old:'||chapter WHERE document=?", document);
  await tx.runAsync(`INSERT INTO chapters(document,id,ordinal,title,parent,depth,section,fragment,prepared,recheck,texts,text_count)
    SELECT ?,j.value->>'id',j.key,
      CASE WHEN 'old:'||(j.value->>'id')=old.id AND j.value->'texts' IS NULL THEN old.title ELSE j.value->>'title' END,
      j.value->>'parent',j.value->>'depth',j.value->>'section',j.value->>'fragment',COALESCE(old.prepared,1),
      COALESCE(old.recheck,0) AND COALESCE(json_array_length(j.value,'$.texts'),old.text_count,0)>0,
      COALESCE(j.value->'texts',old.texts,'[]'),COALESCE(json_array_length(j.value,'$.texts'),old.text_count,0)
    FROM json_each(?) j LEFT JOIN chapters old ON old.document=? AND old.id=j.value->>'source'`, document, JSON.stringify(rows), document);
  await tx.runAsync(`INSERT INTO memberships SELECT ?,j.value->>'id',m.ordinal-(j.value->>'start'),m.clip_key
    FROM json_each(?) j JOIN memberships m ON m.document=? AND m.chapter=j.value->>'source'
    WHERE m.ordinal BETWEEN (j.value->>'start') AND COALESCE((j.value->>'end')-1,9223372036854775807)`, document, ranges, document);
  await tx.runAsync(`INSERT INTO recheck_holds SELECT ?,h.voice,j.value->>'id' FROM json_each(?) j
    JOIN recheck_holds h ON h.document=? AND h.chapter=j.value->>'source'`, document, ranges, document);
  await tx.runAsync("DELETE FROM memberships WHERE document=? AND chapter LIKE 'old:%'", document);
  await tx.runAsync("DELETE FROM recheck_holds WHERE document=? AND chapter LIKE 'old:%'", document);
  await tx.runAsync("DELETE FROM chapters WHERE document=? AND id LIKE 'old:%'", document);

  const [saved] = await tx.getAllAsync<{ value: string }>("SELECT value FROM state WHERE name='tasks'");
  if (saved) {
    const tasks: DownloadTask[] = JSON.parse(saved.value);
    for (const task of tasks) if (task.document === taskDocument) remapTask(task, replacements);
    await tx.runAsync("UPDATE state SET value=? WHERE name='tasks'", JSON.stringify(tasks));
  }
  return replacements;
}
