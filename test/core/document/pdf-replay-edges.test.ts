import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function source(rows: Row[]) {
  const page: PdfPage = { width: 612, height: 792, label: '', text: '', lines: [] };
  for (const [text, x, y, width, height = 9] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  return { pages: [page], outline: [] };
}

it('keeps a single vertical preprint identifier out of a word without losing upright text (#714)', () => {
  const label = 'arXiv:2102.54321v3 [cs.AI] 11 Feb 2023';
  const data = source([
    [label, 17, 213, 20, 352], ['We recorded the evening temper-', 49, 372, 251],
    ['ature on the bridge.', 49, 382, 139], [label, 49, 422, 251],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks[0].text).toContain('temperature');
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.slice(1).map(l => l.start));
});

it('retains a wrapped table caption to the left of the measurement grid (#715)', () => {
  const rows: Row[] = [
    ['Table 4: Coastal temper-', 108, 80, 113, 8],
    ['atures along the shore', 108, 90, 112, 8],
    ['between the lighthouse', 108, 100, 112, 8],
    ['and the eastern beach', 108, 110, 112, 8],
    ['over three winters in', 108, 120, 112, 8],
    ['the survey.', 108, 130, 48, 8],
  ];
  for (const y of [90, 100, 110, 120]) {
    rows.push(['Station', 230, y, 56, 8], ['4.1', 358, y, 24, 8], ['3.8', 410, y, 23, 8]);
  }
  rows.push(['The water was calm.', 108, 162, 396, 11]);
  const data = source(rows);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text).join(' ')).toBe(
    'Table 4: Coastal temperatures along the shore between the lighthouse and the eastern beach over three winters in the survey. The water was calm.',
  );
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('keeps an actual column of short row labels silent', () => {
  const rows: Row[] = [['Table 4: Temperatures', 108, 80, 113, 8]];
  for (const y of [90, 100, 110, 120]) {
    rows.push(['Beach', 108, y, 30, 8], ['Station', 230, y, 56, 8], ['4.1', 358, y, 24, 8], ['3.8', 410, y, 23, 8]);
  }
  expect(buildPdfLayout(source(rows)).blocks.map(b => b.text)).toEqual(['Table 4: Temperatures']);
});

it('finishes a wide abstract and its sidebar before two columns with a narrower gutter (#659)', () => {
  const rows: Row[] = [['Winter on the coast', 51, 76, 477, 20], ['A. Bell', 51, 136, 380, 14]];
  for (let i = 0; i < 6; i++) rows.push(['The field party made observations each morning.', 60, 186 + i * 13, 305, 10]);
  for (let i = 0; i < 9; i++) rows.push(['Results of the survey.', 394, 177 + i * 11, 153]);
  for (const x of [51, 306]) {
    for (let i = 0; i < 12; i++) rows.push(['The water froze at sunrise.', x, 282 + i * 11, 241]);
  }
  const data = source(rows);
  const starts = data.pages[0].lines.map(l => l.start);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(starts);
  expect(buildPdfLayout(data).runs.flat().map(r => r.start)).toEqual(starts);
});
