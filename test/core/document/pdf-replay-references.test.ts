import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

it('keeps a tall glyph overprinted inside a reference from reopening the bibliography (#646)', () => {
  const page: PdfPage = { text: '', label: '1', width: 500, height: 720, lines: [] };
  function add(text: string, y: number, width: number, height = 9, x = 50) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  add('k', 469.9, 7, 15.5, 152);
  add('The crew returned.', 414, 105);
  add('References', 430, 57, 13);
  add('1. Avery, R. (2003). The voyage', 450, 170);
  add('to the farthest of the islands.', 460, 165);
  add('Reports from the Atlantic.', 470.3, 134);
  add('2. Bell, L. (2011). The port.', 482, 162);
  add('3. Carr, O. (1998). The boats.', 493, 171);
  add('Afterword', 524, 90, 16);
  add('We met again.', 547, 85);
  const source = { pages: [page], outline: [] };
  const layout = buildPdfLayout(source);
  expect(layout.blocks.map(b => b.text)).toEqual(['The crew returned.', 'Afterword', 'We met again.']);
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(selectionOrder(source)[0]).toHaveLength(page.lines.length);
});
