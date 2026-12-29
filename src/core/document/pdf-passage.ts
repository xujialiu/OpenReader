import type { HighlightGroup, HighlightPaintMark, Passage } from './saved-highlight';
import type { PdfCacheEntry, PdfLayout, PdfRange, PdfSource } from './pdf';
import { separateMargins, orderedLines } from './pdf-layout-filter';
import { uprightSource } from './pdf-layout-order';

// Selection follows the columns even for tables and footnotes excluded from
// speech. Suppress only running matter between the two selected endpoints.
const orders = new WeakMap<PdfSource, PdfRange[][]>();
const margins = new WeakMap<PdfRange[][], PdfRange[]>();
export interface PdfSelectionOrder { order: PdfRange[][]; margins: PdfRange[] }
const storedOrders = new WeakMap<PdfSource, PdfCacheEntry<PdfSelectionOrder>>();

export function registerPdfSelectionCache(source: PdfSource, entry: PdfCacheEntry<PdfSelectionOrder>) {
  storedOrders.set(source, entry);
}

export function selectionOrder(source: PdfSource): PdfRange[][] {
  const saved = orders.get(source);
  if (saved) return saved;
  const original = source;
  const cache = storedOrders.get(source);
  const prepared = cache?.read();
  if (prepared && Array.isArray(prepared.order) && prepared.order.length === source.pages.length &&
      prepared.order.every(Array.isArray) && Array.isArray(prepared.margins)) {
    orders.set(source, prepared.order);
    margins.set(prepared.order, prepared.margins);
    storedOrders.delete(source);
    return prepared.order;
  }
  source = uprightSource(source);
  const { content } = separateMargins(source);
  const outside: PdfRange[] = [];
  const result = source.pages.map((page, index) => {
    const { visible } = content(index, outside);
    return orderedLines(visible, page, true).map(({ page, start, end }) => ({ page, start, end }));
  });
  orders.set(original, result);
  margins.set(result, outside);
  cache?.write({ order: result, margins: outside });
  storedOrders.delete(original);
  return result;
}

/** These printed ranges can be pressed directly. The native view must
 * distinguish them from invisible text omitted by the layout pass. */
export function selectionMargins(source: PdfSource): PdfRange[] {
  return margins.get(selectionOrder(source))!;
}

/** Source ranges remain selectable even when they contribute no spoken words. */
export function selectionRanges(locator: string): PdfRange[] {
  if (!locator.startsWith('pdf-selection:1:')) return [];
  const ranges: PdfRange[] = [];
  for (const part of locator.slice('pdf-selection:1:'.length).split(',')) {
    if (!/^\d+\.\d+\.\d+$/.test(part)) return [];
    const [page, start, end] = part.split('.').map(Number);
    if (![page, start, end].every(Number.isSafeInteger) || end <= start) return [];
    ranges.push({ page, start, end });
  }
  return ranges;
}

export function selectionText(source: PdfSource, ranges: readonly PdfRange[], original = false): string {
  const parts = excerpt(source, ranges, original ? 'original' : 'printed');
  return parts ? parts.map(part => part.text).join('').trim() : '';
}

function excerpt(source: PdfSource, ranges: readonly PdfRange[], mode: 'original' | 'printed' | 'legacy' | 'aligned') {
  const parts: { text: string; inserted?: boolean }[] = [];
  for (const [i, { page, start, end }] of ranges.entries()) {
    const sheet = source.pages[page];
    if (!sheet) return null;
    // Some PDFs supply a blank for a printed ligature. The verified
    // replacement has the same length, but Share still sees PDFKit's text.
    const text = mode === 'printed' || mode === 'aligned' ? sheet.text : sheet.originalText ?? sheet.text;
    if (!text || start < 0 || start >= end || end > text.length) return null;
    if (i) parts.push({ text: '\n' });
    function slice(from: number, to: number) {
      if (mode !== 'printed' || !sheet.expansions) return text.slice(from, to);
      let part = '';
      for (const glyph of sheet.expansions) {
        if (glyph.at < from) continue;
        if (glyph.at >= to) break;
        part += text.slice(from, glyph.at) + glyph.text;
        from = glyph.at + 1;
      }
      return part + text.slice(from, to);
    }
    let cursor = start;
    if (mode !== 'original') {
      for (const { at, text: extra } of sheet.insertions ?? []) {
        if (at <= start) continue;
        if (at > end) break;
        // The next word break may be recovered at the same offset or
        // already present in PDFKit. Only the letter belongs to this word.
        const boundary = extra.endsWith(' ') || at === text.length || /[\s.,;:!?…)\]}”’]/u.test(text[at]);
        const addition = at < end ? extra : boundary ? extra.trimEnd() : '';
        if (!addition) continue;
        parts.push({ text: slice(cursor, at) }, { text: addition, inserted: true });
        cursor = at;
      }
    }
    parts.push({ text: slice(cursor, end) });
  }
  return parts;
}

export function matchesSelection(source: PdfSource, ranges: readonly PdfRange[], text: string) {
  if (!text || text.trim() !== text) return false;
  if (selectionText(source, ranges) === text || selectionText(source, ranges, true) === text) return true;
  const aligned = ranges.some(r => source.pages[r.page]?.originalText);
  const expanded = ranges.some(r => source.pages[r.page]?.expansions?.length);
  // After #696 and before #737, a selection could include repaired blanks
  // and still contain the original private glyphs, even across pages (#811).
  if (aligned && expanded && matchesEarlier(excerpt(source, ranges, 'aligned'), text)) return true;
  if (!ranges.some(r => source.pages[r.page]?.insertions?.length)) return false;
  if (matchesEarlier(excerpt(source, ranges, 'legacy'), text)) return true;
  return (aligned || expanded) && matchesEarlier(excerpt(source, ranges, 'printed'), text);
}

// An earlier extractor can have recovered only some of the gaps and
// repeated letters (#720). Every original slice and line break is required.
// Keep distinct candidate offsets instead of enumerating insertion subsets.
function matchesEarlier(parts: ReturnType<typeof excerpt>, text: string) {
  if (!parts) return false;
  let offsets = new Set([0]);
  for (const part of parts) {
    if (part.inserted) {
      for (const glyph of part.text) {
        for (const at of [...offsets]) if (text.startsWith(glyph, at)) offsets.add(at + glyph.length);
      }
      continue;
    }
    const next = new Set<number>();
    for (const at of offsets) {
      // selectionText trims only the two outer edges of the entire excerpt.
      let required = at === 0 ? part.text.trimStart() : part.text;
      if (at + required.length > text.length) required = required.trimEnd();
      if (text.startsWith(required, at)) next.add(at + required.length);
    }
    if (!next.size) return false;
    offsets = next;
  }
  return offsets.has(text.length);
}

/** Physical position within a page, including passages outside speech.
 * A directly selected running margin has only its own native offset. */
export function selectionOffset(source: PdfSource, first: PdfRange) {
  let preceding = 0;
  for (const line of selectionOrder(source)[first.page] ?? []) {
    if (line.start <= first.start && first.start < line.end) {
      return preceding + first.start - line.start;
    }
    preceding += line.end - line.start + 1;
  }
  return first.start;
}

export function passageFor(layout: PdfLayout, ranges: readonly PdfRange[]): Passage | null {
  const text = selectionText(layout.source, ranges);
  if (!text) return null;
  const first = ranges[0];
  const last = ranges[ranges.length - 1];
  return {
    section: 0, block: first.page, offset: selectionOffset(layout.source, first), text, endBlock: last.page,
    cfi: 'pdf-selection:1:' + ranges.map(r => [r.page, r.start, r.end].join('.')).join(','),
  };
}

export function intersects(a: PdfRange, b: PdfRange) {
  return a.page === b.page && a.start < b.end && b.start < a.end;
}

export function measurePdfHighlight(layout: PdfLayout, passage: Passage, marks: readonly HighlightPaintMark[]): HighlightGroup | null {
  const ranges = selectionRanges(passage.cfi);
  if (!ranges.length || !matchesSelection(layout.source, ranges, passage.text)) return null;
  const members: HighlightGroup['members'] = [];
  const remaining = new Set(marks);
  let grew = true;
  while (grew) {
    grew = false;
    for (const mark of remaining) {
      const other = selectionRanges(mark.cfi);
      if (!other.some(r => ranges.some(s => intersects(r, s)))) continue;
      if (!matchesSelection(layout.source, other, mark.text)) return null;
      ranges.push(...other);
      members.push({ id: mark.id, cfi: mark.cfi });
      remaining.delete(mark);
      grew = true;
    }
  }
  if (!members.length) return { passage, members };
  ranges.sort((a,b) => a.page - b.page || a.start - b.start);
  const union: PdfRange[] = [];
  for (const r of ranges) {
    const prev = union.at(-1);
    // Two printed lines can touch in the PDF string without a newline.
    // Their separate ranges are the only record of that break.
    if (prev && intersects(prev, r)) prev.end = Math.max(prev.end, r.end);
    else union.push({ ...r });
  }
  // Numerical offset order is only useful for finding overlaps. Restore
  // visual order before creating the excerpt, handles and exported Note.
  const order = selectionOrder(layout.source);
  const rank = (r: PdfRange) => order[r.page].findIndex(line => intersects(line, r));
  union.sort((a, b) => a.page - b.page || rank(a) - rank(b) || a.start - b.start);
  const merged = passageFor(layout, union);
  return merged && { passage: merged, members };
}
