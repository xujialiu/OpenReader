import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function page(rows: Row[]): PdfPage {
  const data: PdfPage = { width: 600, height: 790, label: '1', text: '', lines: [] };
  for (const [text, x, y, width, height = 10] of rows) {
    const start = data.text.length;
    data.text += text + '\n';
    data.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return data;
}

describe('Inflated boxes at a printed word break (#645)', () => {
  const body: Row[] = [
    ['The lighthouse stands on a reef.', 46, 100, 242, 8],
    ['The water was calm.', 46, 111, 130, 8],
    ['The wind picked up.', 46, 122, 128, 8],
    ['We made for the shore.', 46, 133, 150, 8],
  ];

  it('does not promote a short final fragment enlarged by an inline symbol to a heading', () => {
    const data = page([...body, ['We slept in the light-', 46, 144, 242, 8], ['house.', 46, 154, 38, 15]]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('the lighthouse.');
    expect(layout.blocks.at(-1)?.role).toBe('paragraph');
    expect(data.lines.at(-1)?.height).toBe(15);
  });

  it('keeps a word divided after a raised line even when the two boxes do not touch', () => {
    const data = page([...body, ['At noon we left the light-', 46, 147, 242, 12], ['house behind.', 46, 161, 70, 8]]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('the lighthouse behind.');
    expect(layout.blocks.at(-1)?.role).toBe('paragraph');
  });

  it('keeps an explicit heading separate even when its opening completes a familiar word', () => {
    const data = page([...body, ['The old light-', 46, 144, 242, 8], ['house rules', 46, 154, 80, 15]]);
    const layout = buildPdfLayout({ pages: [data], outline: [{ title: 'house rules', page: 0, depth: 0 }] });
    expect(layout.blocks.at(-1)).toMatchObject({ text: 'house rules', role: 'heading' });
  });
});

describe('Printed words across an inferred column change (#701)', () => {
  const start: Row[] = [
    ['Notes', 40, 100, 90], ['The lighthouse is a well-known place.', 300, 100, 250],
    ['Details', 40, 112, 90], ['Its beam reaches the harbour.', 300, 112, 250],
  ];

  it('keeps a short right fragment with the line below, including the original tap offsets', () => {
    const data = page([...start, ['light-', 508, 124, 42], ['house lamps are bright.', 140, 136, 410]]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    const left = data.lines[4], right = data.lines[5];
    const hit = pdfHit(layout, 0, left.start)!;
    expect(pdfHit(layout, 0, right.start)).toEqual({ block: hit.block, offset: hit.offset + 5 });
    expect(pdfHit(layout, 0, left.end - 1)).toBeNull();
    expect(pdfRanges(layout, hit.block, hit.offset, hit.offset + 10)).toEqual([
      { page: 0, start: left.start, end: left.end - 1 }, { page: 0, start: right.start, end: right.start + 5 },
    ]);
    expect(selectionOrder(layout.source)[0].at(-2)?.end).toBe(left.end);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toContain('lighthouse lamps');
  });

  it('retains the hyphen in an attested compound without adding a space', () => {
    const data = page([...start, ['It is well-', 300, 124, 250], ['known along the coast.', 140, 136, 410]]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('well-known along');
    expect(pdfHit(layout, 0, data.lines[4].end - 1)).not.toBeNull();
  });

  it('respects a gap or disjoint columns even when the halves could form a word', () => {
    for (const last of [['house lamps.', 140, 180, 410], ['house lamps.', 140, 136, 210]] satisfies Row[]) {
      const data = page([...start, ['light-', 508, 124, 42], last]);
      const layout = buildPdfLayout({ pages: [data], outline: [] });
      expect(layout.blocks.some(b => b.text.includes('lighthouse lamps'))).toBe(false);
    }
  });
});
