import type { HighlightGroup, HighlightPaintMark, Passage } from './saved-highlight';
import type { PdfLayout, PdfRange, PdfSource } from './pdf';
import { runningMargins, orderedLines } from './pdf-layout-filter';
import { pageLines, uprightSource } from './pdf-layout-order';

// Selection follows the columns even for tables and footnotes excluded from
// speech. Suppress only running matter between the two selected endpoints.
const orders = new WeakMap<PdfSource, PdfRange[][]>();
const margins = new WeakMap<PdfRange[][], PdfRange[]>();

export function selectionOrder(source: PdfSource): PdfRange[][] {
  const saved = orders.get(source);
  if (saved) return saved;
  const original = source;
  source = uprightSource(source);
  const margin = runningMargins(source);
  const outside: PdfRange[] = [];
  const titles = source.pages.map(() => new Set<string>());
  for (const { page, title } of source.outline) titles[page]?.add(title.trim().toLowerCase());
  const result = source.pages.map((page, index) => {
    const lines = pageLines(page, index, titles[index]).filter(line => {
      if (!margin(line, page, titles[index])) return true;
      outside.push({ page: index, start: line.start, end: line.end });
      return false;
    });
    return orderedLines(lines, page, true).map(({ page, start, end }) => ({ page, start, end }));
  });
  orders.set(original, result);
  margins.set(result, outside);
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
  return excerpt(source, ranges, original ? 'original' : 'printed');
}

function excerpt(source: PdfSource, ranges: readonly PdfRange[], mode: 'original' | 'printed' | 'legacy'): string {
  const lines: string[] = [];
  for (const { page, start, end } of ranges) {
    const sheet = source.pages[page];
    if (!sheet) return '';
    // Some PDFs supply a blank for a printed ligature. The verified
    // replacement has the same length, but Share still sees PDFKit's text.
    const text = mode === 'printed' ? sheet.text : sheet.originalText ?? sheet.text;
    if (!text || start < 0 || start >= end || end > text.length) return '';
    let part = text.slice(start, end);
    if (mode !== 'original') {
      for (const { at, text: extra } of (sheet.insertions ?? []).slice().reverse()) {
        if (at > start && at < end) part = part.slice(0, at - start) + extra + part.slice(at - start);
        // A recovered double letter and the following word break can
        // share one offset. Only the letter belongs to the first word.
        if (mode === 'printed' && at === end && extra.endsWith(' ')) part += extra.trimEnd();
      }
    }
    lines.push(part);
  }
  return lines.join('\n').trim();
}

// Earlier marks stored the raw slice or just its interior insertions.
export function matchesSelection(source: PdfSource, ranges: readonly PdfRange[], text: string) {
  return selectionText(source, ranges) === text || selectionText(source, ranges, true) === text ||
    excerpt(source, ranges, 'legacy') === text;
}

export function passageFor(layout: PdfLayout, ranges: readonly PdfRange[]): Passage | null {
  const text = selectionText(layout.source, ranges);
  if (!text) return null;
  const first = ranges[0];
  const last = ranges[ranges.length - 1];
  // Highlights sort by (block, offset). A PDF passage can start or end
  // outside any spoken Block, even on a completely silent page. Use the
  // page and the position within its ordered lines for that sort key.
  let preceding = 0, offset = first.start;
  for (const line of selectionOrder(layout.source)[first.page]) {
    if (line.start <= first.start && first.start < line.end) {
      offset = preceding + first.start - line.start;
      break;
    }
    preceding += line.end - line.start + 1;
  }
  return {
    section: 0, block: first.page, offset, text, endBlock: last.page,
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
