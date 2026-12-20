import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';

type Row = [string, number, number, number, number?];

function page(n: number, ...rows: Row[]): PdfPage {
  const result: PdfPage = { text: '', lines: [], width: 400, height: 600, label: String(n) };
  for (const [text, x, y, width, height = 11] of rows) {
    const start = result.text.length;
    result.text += text + '\n';
    result.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return result;
}

describe('Running matter in books (#642)', () => {
  it('keeps both ends of a word across alternating inset footers with broken folio glyphs', () => {
    const pages = ['A new jour-', 'ney begins.', 'The first day.', 'The last day.', 'We arrived.', 'Home.']
      .map((s, i) => page(i + 1, [s, 42, 480, 300, 14],
        [i % 2 ? 'Across the sea' : 'The blue boat', i % 2 ? 35 : 245, 510, 110, 9],
        [i === 2 ? '\u0018' : String(i + 1), i % 2 ? 340 : 36, 510, 10, 9]));
    const source = { pages, outline: [] };
    const layout = buildPdfLayout(source);
    expect(layout.blocks[0].text).toBe('A new journey begins.');
    expect(pdfRanges(layout, 0, 6, 13)).toEqual([
      { page: 0, start: 6, end: 10 }, { page: 1, start: 0, end: 3 },
    ]);
    const order = selectionOrder(source);
    for (const [i, p] of pages.entries()) {
      expect(order[i]).toHaveLength(1);
      expect(pdfHit(layout, i, p.lines[1].start)).toBeNull();
      expect(pdfHit(layout, i, p.lines[2].start)).toBeNull();
    }
  });

  it('recognises changing titles with offset folios and keeps the repeated heading below', () => {
    const pages = ['Prologue • vi', 'The shore • 11', 'The harbour • 12', 'At sea • 13']
      .map((s, i) => page(i + 1, [s, 220, 21, 140], ['Questions', 45, 56, 72, 12],
        ['When did we sail?', 45, 76, 300]));
    const source = { pages, outline: [] };
    const layout = buildPdfLayout(source);
    for (const [i, p] of pages.entries()) {
      expect(pdfHit(layout, i, p.lines[1].start)).not.toBeNull();
      expect(selectionText(source, selectionOrder(source)[i])).toBe('Questions\nWhen did we sail?');
    }
  });

  it('distinguishes leading and trailing numbered headers from dates inside the text', () => {
    const pages = Array.from({ length: 8 }, (_, i) => page(i + 1,
      [i % 2 ? 'The journey / ' + (70 + i) : (70 + i) + ' / South', i % 2 ? 240 : 35, 25, 115],
      ['In July ' + (2001 + i), 35, 55, 100],
      ['the wind blew.', 35, 70, 100]));
    const layout = buildPdfLayout({ pages, outline: [] });
    for (const [i, p] of pages.entries()) {
      expect(pdfHit(layout, i, 0)).toBeNull();
      expect(pdfHit(layout, i, p.lines[1].start)).not.toBeNull();
    }
  });

  it('retains repeated numbered headings and prose below a separate header row', () => {
    const pages = [1, 2, 3, 4].map(n => page(n,
      [String(n), 35, 24, 10], ['PART 3', 70, 24, 40], ['Exploration', 130, 24, 75],
      ...(n % 2 ? [['2', 35, 55, 8], ['Equipment', 55, 55, 75]] as Row[] :
        [['We carried the same things', 35, 55, 270]] as Row[]),
      ['on different voyages.', 35, 72, 180]));
    const source = { pages, outline: [] };
    const layout = buildPdfLayout(source);
    for (const [i, p] of pages.entries()) {
      expect(pdfHit(layout, i, p.lines[3].start)).not.toBeNull();
      expect(pdfHit(layout, i, p.lines[1].start)).toBeNull();
      expect(selectionOrder(source)[i].map(r => r.start)).toEqual(p.lines.slice(3).map(l => l.start));
    }
  });

  it('recognises the divider attached to a page count between columns', () => {
    const p = page(1, ['| 3of28', 320, 20, 49, 15], ['|x|', 45, 50, 14], ['We saw 3 of 28 examples.', 45, 90, 210]);
    expect(buildPdfLayout({ pages: [p], outline: [] }).blocks.map(b => b.text)).toEqual([
      '|x|', 'We saw 3 of 28 examples.',
    ]);
  });

  it('keeps unconfirmed rows, chapter headings, captions and isolated quantities', () => {
    const pages = [1, 2, 3].map(n => page(n,
      ['Chapter ' + n, 36, 27, 120, 20], ['The sea.', 36, 120, 80],
      ['Figure 2. The bay.', 36, 510, 200], ['12', 315, 510, 15]));
    pages.push(page(4, ['A forecast / 2024', 35, 25, 150], ['Rain.', 35, 100, 90], ['24', 35, 510, 16]));
    const layout = buildPdfLayout({ pages, outline: [] });
    for (const [i, p] of pages.entries()) {
      for (const l of p.lines) expect(pdfHit(layout, i, l.start)).not.toBeNull();
    }
  });
});
