import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

function appendix(captioned: boolean) {
  const page: PdfPage = { label: '1', width: 600, height: 800, text: '', lines: [] };
  function add(text: string, x: number, y: number, width: number, height = 9) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  add('The team recorded two sets of observations.', 59, 110, 477, 11);
  for (const [x, count] of [[76, 5], [314, 9]]) {
    for (let i = 0; i < count; i++) {
      const width = i % 2 ? 30 : 22;
      add(i ? 'Shore' : 'Term', x + 58 - width, 150 + i * 12, width);
      add(i ? 'The edge of a lake' : 'Meaning', x + 74, 150 + i * 12, 120);
    }
    const title = captioned ? 'Table C.' + (count === 5 ? 1 : 2) + ': ' : '';
    add(title + 'Terms from the water-', x, 162 + count * 12, 240, 11);
    add('front survey.', x, 176 + count * 12, 153, 10);
  }
  return { pages: [page], outline: [] };
}

it('keeps adjacent appendix tables in their own rows before both captions (#723)', () => {
  const data = appendix(true);
  const layout = buildPdfLayout(data);
  const text = layout.blocks.map(b => b.text).join(' ');
  expect(text).toBe('The team recorded two sets of observations. Table C.1: Terms from the waterfront survey. Table C.2: Terms from the waterfront survey.');
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toBe(text);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
  expect(pdfHit(layout, 0, data.pages[0].lines[3].start)).toBeNull();
});

it('retains the same aligned terms without a numbered table caption', () => {
  const data = appendix(false);
  const layout = buildPdfLayout(data);
  expect(pdfHit(layout, 0, data.pages[0].lines[3].start)).not.toBeNull();
  expect(layout.blocks.some(b => b.text.includes('The edge of a lake'))).toBe(true);
});
