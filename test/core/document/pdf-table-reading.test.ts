import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function check(rows: Row[], prose: string[]) {
  const page: PdfPage = { width: 612, height: 782, label: '', text: '', lines: [] };
  for (const [text, x, y, width, height = 10.6] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  const source = { pages: [page], outline: [] };
  const layout = buildPdfLayout(source);
  const printed = selectionOrder(source)[0];
  for (const [i, l] of page.lines.entries()) {
    const text = rows[i][0];
    expect(printed.some(r => r.start === l.start), text).toBe(true);
    expect(!!pdfHit(layout, 0, l.start), text).toBe(prose.includes(text));
  }
  expect(pdfPlan(layout, pdfRanges).chapters.flatMap(c => c.texts).join(' ')).toBe(prose.join(' '));
}

it.each([7.6, 10.7])('skips adjacent lists below %s pt table titles (#736)', height => {
  const rows: Row[] = [];
  for (const x of [65, 319]) {
    rows.push(['Table 2.' + x + ' Routes', x, 489, 140, height],
      ['1. Morning', x, 504, 81], ['River and harbour', x + 10, 514, 112],
      ['2. Evening', x, 524, 78], ['Western shore of the', x + 10, 534, 202],
      ['inlet', x + 10, 544, 24]);
  }
  check([...rows, ['The ferry left.', 62, 566, 178, 12]], ['The ferry left.']);
});

it('skips wrapped cells spanning both columns and resumes at a change of type (#736)', () => {
  const rows: Row[] = [['Table 10.1 Recommended equipment', 65, 71, 325, 10.7]];
  for (const y of [87, 112, 137]) {
    rows.push(['West', 65, y, 64], ['Rough conditions', 178, y, 136],
      ['Use the route around the point', 332, y, 226], ['in strong winds.', 332, y + 10, 123]);
  }
  check([...rows, ['The crew agreed.', 60, 163, 170, 12]], ['The crew agreed.']);
});

it('retains wrapped references to tables in the prose (#736)', () => {
  const rows: Row[] = [
    ['For the first route see', 62, 89, 221, 12], ['Table 1.2', 74, 101, 39, 12],
    ['Table 2.3 lists all the routes.', 62, 134, 220, 12],
    ['Other options appear in', 62, 165, 211, 12], ['Table 3.4. However, the route is closed.', 62, 177, 227, 12],
  ];
  check(rows, rows.map(r => r[0]));
});

it('keeps a table note with its grid and resumes the body in both columns (#736)', () => {
  check([
    ['Table 5.2 Categories', 68, 71, 210, 10.7],
    ['Typical observations', 68, 86, 151], ['1. Minor', 68, 96, 86],
    ['2. Moderate', 68, 106, 94], ['3. Major', 68, 116, 91],
    ['Categories describe the larger of the two', 62, 132, 220, 8],
    ['measurements.', 62, 140, 70, 8],
    ['We visited again.', 75, 162, 125, 12],
    ['Another group reported.', 324, 91, 220, 12],
  ], ['We visited again.', 'Another group reported.']);
});

it('keeps a taller final bullet with the table entries (#736)', () => {
  check([
    ['Table 7.2 Parts', 65, 72, 180, 10.7],
    ['• Hull', 75, 87, 60], ['• Mast', 75, 97, 61], ['• Sail', 75, 107, 60],
    ['• Anchor', 75, 117, 70, 11.5], ['We left at noon.', 76, 145, 167, 12],
  ], ['We left at noon.']);
});
