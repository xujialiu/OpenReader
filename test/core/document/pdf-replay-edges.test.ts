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
