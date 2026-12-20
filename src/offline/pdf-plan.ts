import type { DocumentId } from '../core/document';
import type { PdfLayout, PdfRange } from '../core/document/pdf';
import { segmentNarration } from '../core/segmenter/sentencex';
import type { Chapter, NarrationPlan } from './model';

/** Raise when the PDF reading order, exclusions or coverage change. The
 * shared sentence rules have their own SEGMENTATION revision. */
export const PDF_REVISION = 7;

type Ranges = (layout: PdfLayout, block: number, start: number, end: number) => PdfRange[];

export async function readPdfPlan(id: DocumentId): Promise<NarrationPlan> {
  const { loadPdf } = await import('../app/pdf');
  const { pdfRanges } = await import('../core/document/pdf-layout');
  return pdfPlan(await loadPdf(id), pdfRanges);
}

type Ancestor = { id: string; depth: number };

function chapter(fragment: string, title: string, parents: Ancestor[] = []): Chapter {
  return {
    id: `pdf:${fragment || 'front'}`, title, depth: parents.length, parent: parents.at(-1)?.id ?? null,
    section: 0, fragment, texts: [], prepared: true,
  };
}

/** The native outline now trims NUL padding (#650). Dropping an all-padding
 * title shifts every following Contents fragment. Keep the Download IDs the
 * earlier selection and Recheck holds refer to, even across later Rechecks.
 * Silent destinations still occupy their original ordinal in Contents. */
export function retainPdfChapterIds(previous: NarrationPlan, next: NarrationPlan): void {
  const prior = new Map<string, { id: string; title: string }>();
  let removed = 0;
  for (const { id, fragment, title } of previous.chapters) {
    if (!fragment?.startsWith('h')) continue;
    const visible = title.replace(/^[\s\u0000]+|[\s\u0000]+$/gu, '');
    if (!visible) { removed++; continue; }
    prior.set('h' + (Number(fragment.slice(1)) - removed), { id, title: visible });
  }
  const reserved = new Set(previous.chapters.map(c => c.id));
  const ids = new Map<string, string>();
  for (const row of next.chapters) {
    if (!row.fragment?.startsWith('h')) continue;
    const old = prior.get(row.fragment);
    let id = row.id;
    if (old?.title === row.title) id = old.id;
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
