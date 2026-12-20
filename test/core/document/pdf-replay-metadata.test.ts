import { describe, expect, it } from 'vitest';

import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

const payload = '<sample code="QUJDRA==">' + 'aW5r'.repeat(120) + '</sample>';

function source(text: string, width: number, height: number): PdfSource {
  return { outline: [], pages: [{
    text, width: 612, height: 792, label: '1',
    lines: [{ x: 40, y: 100, width, height, start: 0, end: text.length }],
  }] };
}

describe('Nonprinting encoded text in PDF figures (#704)', () => {
  it('keeps an entirely hidden page silent without falling back to raw text', () => {
    const data = source(payload.repeat(4), 0.0002, 0.000001);
    const layout = buildPdfLayout(data);
    expect(layout.blocks).toEqual([]);
    expect(selectionOrder(data)).toEqual([[]]);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([]);
  });

  it('retains a neighbouring letter in the same native interval and maps only its original offset', () => {
    const text = payload.repeat(4) + ' A';
    const data = source(text, 11, 15);
    const page = data.pages[0];
    const start = text.length - 1;
    page.lines.push({ ...page.lines[0], start, width: 11 });
    const layout = buildPdfLayout(data);
    expect(layout.blocks.map(b => b.text)).toEqual(['A']);
    expect(pdfHit(layout, 0, 0)).toBeNull();
    expect(pdfHit(layout, 0, start)).toEqual({ block: 0, offset: 0 });
    expect(selectionOrder(data)[0]).toEqual([{ page: 0, start, end: text.length }]);
    expect(page.text).toBe(text);
  });

  it('preserves printed markup, true small labels, unmeasured text and incomplete elements', () => {
    for (const data of [
      source(payload, 480, 10), source('Inlet', 0.01, 0.005), source(payload, 0, 0),
      source(payload.slice(0, -1), 0.0001, 0.0001),
      { outline: [], pages: [{ ...source(payload, 0, 0).pages[0], lines: [] }] },
    ]) {
      const layout = buildPdfLayout(data);
      expect(layout.blocks[0].text).toBe(data.pages[0].text);
      expect(selectionText(data, selectionOrder(data)[0])).toBe(data.pages[0].text);
    }
  });

  it('keeps both ends and a citation in their own source coordinates', () => {
    const text = 'A ' + payload.repeat(4) + ' B2';
    const data = source(text, 17, 10);
    const end = text.length;
    data.pages[0].lines[0].citations = [{ start: end - 1, end }];
    const layout = buildPdfLayout(data);
    expect(layout.blocks.map(b => b.text)).toEqual(['A', 'B']);
    expect(pdfHit(layout, 0, end - 1)).toBeNull();
    expect(selectionOrder(data)[0]).toEqual([
      { page: 0, start: 0, end: 1 }, { page: 0, start: end - 2, end },
    ]);
  });
});
