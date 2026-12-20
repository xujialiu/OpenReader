import type { DocumentId } from '../core/document';
import type { PdfLayout, PdfRange } from '../core/document/pdf';
import { segmentNarration } from '../core/segmenter/sentencex';
import type { Chapter, NarrationPlan } from './model';

/** Raise when the PDF reading order, exclusions or coverage change. The
 * shared sentence rules have their own SEGMENTATION revision. */
export const PDF_REVISION = 7;

type Ranges = (layout: PdfLayout, block: number, start: number, end: number) => PdfRange[];

export async function readPdfPlan(id: DocumentId, previous?: NarrationPlan): Promise<NarrationPlan> {
  const { loadPdf } = await import('../app/pdf');
  const { pdfRanges } = await import('../core/document/pdf-layout');
  const layout = await loadPdf(id);
  const next = pdfPlan(layout, pdfRanges);
  if (previous) retainPdfChapterIds(previous, next, layout.source.outline);
  return next;
}

type Outline = readonly { title: string }[];
type Ancestor = { id: string; depth: number };

function chapter(fragment: string, title: string, parents: Ancestor[] = []): Chapter {
  return {
    id: `pdf:${fragment || 'front'}`, title, depth: parents.length, parent: parents.at(-1)?.id ?? null,
    section: 0, fragment, texts: [], prepared: true,
  };
}

/** An old Download can omit a silent destination altogether. Before #650
 * each such gap might also hide an all-padding label that has now gone.
 * Bound the possible positions from both directions in the full Contents,
 * so repeated titles cannot inherit another chapter's permission (#670). */
function matchingHeadings(previous: NarrationPlan, outline: Outline) {
  const titles = outline.map(entry => entry.title.trim());
  const rows: { id: string; ordinal: number; positions: number[] }[] = [];
  const mayShift = (previous.sections?.[0]?.pdfRevision ?? 0) < 7;
  let removed = 0;
  for (const { id, fragment, title } of previous.chapters) {
    if (!fragment?.startsWith('h')) continue;
    const visible = title.replace(/^[\s\u0000]+|[\s\u0000]+$/gu, '');
    if (!visible) { removed++; continue; }
    const ordinal = Number(fragment.slice(1)) - removed;
    // Consecutive labels stay consecutive. At a gap, anywhere from none
    // to all of its old entries may still be present.
    const before = rows.at(-1) ?? { ordinal: -1, positions: [-1] };
    const distance = ordinal - before.ordinal;
    const positions: number[] = [];
    const first = mayShift ? before.positions[0] + 1 : ordinal;
    const last = Math.min(titles.length - 1, before.positions.at(-1)! + distance);
    let at = 0;
    for (let i = first; i <= last; i++) {
      if (titles[i] !== visible) continue;
      while (before.positions[at] < i - distance) at++;
      if (before.positions[at] < i) positions.push(i);
    }
    if (positions.length) rows.push({ id, ordinal, positions });
  }
  const prior = new Map<string, string>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i], after = rows[i + 1];
    // A candidate must also admit the rest of the outline. Keep ambiguous
    // positions for the preceding row's check, but grant none of them the ID.
    if (after) {
      const distance = after.ordinal - row.ordinal;
      let at = 0;
      row.positions = row.positions.filter(position => {
        while (at < after.positions.length && after.positions[at] <= position) at++;
        return at < after.positions.length && after.positions[at] <= position + distance;
      });
    }
    if (row.positions.length === 1) prior.set('h' + row.positions[0], row.id);
  }
  return prior;
}

/** Keep durable Download ownership and Recheck holds on verified destinations.
 * Contents and parent lookup still use the current outline order. */
export function retainPdfChapterIds(previous: NarrationPlan, next: NarrationPlan, outline: Outline): void {
  const prior = matchingHeadings(previous, outline);
  const reserved = new Set(previous.chapters.map(c => c.id));
  const ids = new Map<string, string>();
  for (const row of next.chapters) {
    if (!row.fragment?.startsWith('h')) continue;
    const old = prior.get(row.fragment);
    let id = row.id;
    if (old) id = old;
    else {
      // A newly spoken heading must never inherit another row's permission.
      while (reserved.has(id)) id += '-new';
    }
    ids.set(row.id, id);
    row.id = id;
    if (row.parent) row.parent = ids.get(row.parent)!;
  }
}

function contents(layout: PdfLayout) {
  const parents: Ancestor[] = [];
  const entries: { block: number; page: number; row: Chapter }[] = [];
  layout.source.outline.forEach(({ title, page, depth }, i) => {
    // Source levels can be missing or silent. Two siblings still have
    // equal source depth even when their surviving parent is higher up.
    while (parents.length && parents[parents.length - 1].depth >= depth) parents.pop();
    const fragment = `h${i}`;
    if (layout.silentHeadings?.has(fragment)) return;
    const block = layout.anchors.get(fragment);
    if (!title.trim() || !layout.source.pages[page] || block === undefined || !layout.blocks[block]) return;
    const row = chapter(fragment, title.trim(), parents);
    entries.push({ block, page, row });
    parents.push({ id: row.id, depth });
  });
  return entries;
}

/** A PDF is one continuous Reading. Selection boundaries determine membership
 * only. A joined sentence contributes its full text once to every row it
 * touches, even when a single Block contains sentences on different pages. */
export function pdfPlan(layout: PdfLayout, ranges: Ranges): NarrationPlan {
  const entries = contents(layout);
  const front = chapter('', 'Part 1');
  const chapters = entries.length ? entries.map(e => e.row) : layout.source.pages.map(({ label }, page) => {
    const number = String(page + 1);
    const extra = label.trim();
    return chapter(`p${page}`, `Page ${number}${extra && extra !== number ? ` (${extra})` : ''}`);
  });
  // Preserve the Contents tree in the drawer, even if destinations were
  // listed out of order. At a shared start the last (narrowest) row wins.
  entries.sort((a, b) => a.block - b.block || a.page - b.page);
  let at = -1;
  for (const utterance of segmentNarration(layout.blocks, layout.language)) {
    if (!utterance.speakable) continue;
    const touched = new Set<Chapter>();
    for (const { block, start, end } of utterance.spans) {
      const pages = layout.pages[block];
      const covered = pages.length === 1 ? pages : ranges(layout, block, start, end).map(r => r.page);
      for (const page of covered) {
        if (!entries.length) {
          touched.add(chapters[page]);
          continue;
        }
        while (at + 1 < entries.length) {
          const next = entries[at + 1];
          if (next.block > block || (next.block === block && next.page > page)) break;
          at++;
        }
        touched.add(entries[at]?.row ?? front);
      }
    }
    if (!touched.size) throw new Error('A sentence could not be located on the PDF pages.');
    for (const row of touched) row.texts.push(utterance.text);
  }
  if (front.texts.length) chapters.unshift(front);
  return {
    version: 2, chapters, preparedSections: [0],
    sections: [{ path: 'document.pdf', href: 'document.pdf', pdfRevision: PDF_REVISION }],
  };
}
