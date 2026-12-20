import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function paper(rows: Row[]) {
  const page: PdfPage = { width: 600, height: 790, label: '', text: '', lines: [] };
  for (const [text, x, y, width, height = 9] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  return { pages: [page], outline: [] };
}

it('keeps inline arrays and the next sentence but omits a standalone equation and citation (#718)', () => {
  const data = paper([
    ['We used Sample-A and set (x =', 40, 200, 236],
    ['[1,2,3,4]; y = [3,4,5,6]) and Sample-', 40, 212, 236],
    ['B(red) (x = [1,2,3,4]; y = [7,8,9,1]). We', 40, 224, 236],
    ['then averaged the values [4,5].', 40, 236, 236],
    ['x = 2y', 110, 272, 50],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text).join(' ')).toBe(
    'We used Sample-A and set (x = [1,2,3,4]; y = [3,4,5,6]) and Sample-B(red) (x = [1,2,3,4]; y = [7,8,9,1]). We then averaged the values.',
  );
  expect(pdfHit(layout, 0, data.pages[0].lines[2].start)).not.toBeNull();
  expect(selectionOrder(data)[0]).toHaveLength(5);
});
