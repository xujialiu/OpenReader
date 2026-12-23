import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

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

  it('keeps unconfirmed rows, chapter headings and isolated quantities beside captions', () => {
    const pages = [1, 2, 3].map(n => page(n,
      ['Chapter ' + n, 36, 27, 120, 20], ['The sea.', 36, 120, 80],
      ['Figure 2. The bay.', 36, 510, 200], ['12', 315, 510, 15]));
    pages.push(page(4, ['A forecast / 2024', 35, 25, 150], ['Rain.', 35, 100, 90], ['24', 35, 510, 16]));
    const layout = buildPdfLayout({ pages, outline: [] });
    for (const [i, p] of pages.entries()) {
      for (const l of p.lines) {
        expect(pdfHit(layout, i, l.start) === null).toBe(p.text.startsWith('Figure', l.start));
      }
      expect(selectionOrder(layout.source)[i]).toHaveLength(p.lines.length);
    }
  });

  it('keeps wrapped bottom captions above a real footer in selection alone', () => {
    const pages = [1, 2].map(n => page(n,
      ['North', 36, 170, 135, 7], ['South', 220, 170, 135, 7],
      ['East', 36, 180, 135, 7], ['West', 220, 180, 135, 7],
      ['Outside', 36, 190, 135, 7], ['Inside', 220, 190, 135, 7],
      ['Table ' + n + ': Coastal measurements. All of', 36, 518, 328, 11],
      ['the values are adjusted for the strong currents in', 36, 535, 328, 11],
      ['Winter Harbour.', 36, 552, 80, 11],
      ['Annual survey', 36, 570, 100, 11],
    ));
    const source = { pages, outline: [] };
    const layout = buildPdfLayout(source);
    const plan = pdfPlan(layout, pdfRanges);
    for (const [i, p] of pages.entries()) {
      const caption = p.text.split('\n').slice(6, 9);
      for (const line of p.lines.slice(6, 9)) expect(pdfHit(layout, i, line.start)).toBeNull();
      expect(plan.chapters[i].texts.join(' ')).not.toContain('Coastal measurements');
      expect(selectionText(source, selectionOrder(source)[i])).toMatch(caption.join('\n'));
      expect(pdfHit(layout, i, p.lines[9].start)).toBeNull();
      expect(selectionOrder(source)[i].some(r => r.start === p.lines[9].start)).toBe(false);
    }
  });

  it('does not extend a lower caption into a detached or differently aligned footer', () => {
    const pages = [1, 2].map(n => page(n,
      ['Table ' + n + ': A caption ending without punctuation', 36, 516, 328],
      ['a separate footer', 65, 533, 200], ['the last line', 36, 563, 180],
    ));
    const source = { pages, outline: [] };
    for (const order of selectionOrder(source)) expect(order).toHaveLength(1);
  });
});

it('keeps repeated sentence tails just above a shared footer in opposite columns (#735)', () => {
  const tail = 'under the old bridge.';
  const pages = [36, 215].map((x, i) => page(i + 1,
    ['We crossed the river and walked', x, 529 + 8 * i, 152, 10],
    ['Another column.', 250 - x, 535 + 8 * i, 110, 10],
    [tail, x + 11, 539 + 8 * i, 111, 10],
    [tail, x, 575, 108, 9],
  ));
  const layout = buildPdfLayout({ pages, outline: [] });
  for (const [i, p] of pages.entries()) {
    expect(pdfHit(layout, i, p.lines[2].start)).not.toBeNull();
    expect(pdfHit(layout, i, p.lines[3].start)).toBeNull();
    expect(selectionOrder(layout.source)[i].map(l => l.start)).toContain(p.lines[2].start);
    expect(selectionOrder(layout.source)[i].map(l => l.start)).not.toContain(p.lines[3].start);
  }
});
