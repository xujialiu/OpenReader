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
  it('keeps an attested word beside a large initial on the same paragraph', () => {
    const data = page([
      ['After sunset the keeper lit the lamp of the light-', 126, 248, 348, 57],
      ['house and turned to the sea.', 126, 296, 348, 12],
      ['The lighthouse was ready.', 126, 309, 178, 12],
      ['We headed home.', 126, 322, 98, 12],
    ]);
    expect(buildPdfLayout({ pages: [data], outline: [] }).blocks[0].text).toContain('lighthouse and');
  });

  it('recognizes compressed line heights across a wide wrapped heading (#649)', () => {
    const data = page([
      ['The history of the northern light-', 96, 306, 442, 6],
      ['house and the lighthouse keeper', 96, 323, 199, 6],
    ]);
    expect(buildPdfLayout({ pages: [data], outline: [] }).blocks[0].text).toContain('lighthouse and');
  });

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

  it('uses a recovered space to locate the end of a word after an enlarged line', () => {
    const data = page([...body,
      ['At noon the crew reached the lig-', 46, 147, 242, 13],
      ['hthousein the harbour.', 46, 161, 110, 8],
    ]);
    const start = data.lines.at(-1)!.start;
    data.insertions = [{ at: start + 7, text: ' ' }];
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('lighthouse in the harbour.');
    const a = pdfHit(layout, 0, start + 6)!;
    expect(pdfHit(layout, 0, start + 7)).toEqual({ block: a.block, offset: a.offset + 2 });
  });

  it('keeps an explicit heading separate even when its opening completes a familiar word', () => {
    const data = page([...body, ['The old light-', 46, 144, 242, 8], ['house rules', 46, 154, 80, 15]]);
    const layout = buildPdfLayout({ pages: [data], outline: [{ title: 'house rules', page: 0, depth: 0 }] });
    expect(layout.blocks.at(-1)).toMatchObject({ text: 'house rules', role: 'heading' });
  });

  it('uses the complete row margins when a word crosses two fragmented lines', () => {
    const data = page([
      ['A light rain fell on the rocks.', 135, 241, 346, 13],
      ['We tried to catch a glimpse of the', 135, 253, 346, 13],
      ['crew below.', 135, 265, 346, 13],
      ['Several people were waiting', 135, 277, 195, 13],
      ['next to the har-', 333, 277, 148, 19],
      ['bour just outside', 135, 289, 111, 17],
      ['the main gate.', 249, 289, 231, 19],
      ['The ship slowly came in.', 135, 301, 346, 13],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.map(b => b.text).join('|')).toContain('waiting next to the harbour just outside the main gate.');
  });

  it('keeps a numbered item with its hanging continuation despite the large type box', () => {
    const data = page([...body,
      ['5. Pour the clear liquid into the bottle and wait for the', 164, 172, 290, 19.7],
      ['colour to change.', 177, 186, 91],
      ['6. Close the bottle.', 164, 202, 132],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-2)).toMatchObject({
      role: 'paragraph', text: '5. Pour the clear liquid into the bottle and wait for the colour to change.',
    });
  });

  it('keeps separate selections on the same printed baseline inside the list item', () => {
    const data = page([...body,
      ['1. Mix the grains and leave them to rest in the', 164, 172, 244, 18],
      ['dry bowl', 418, 172, 35, 18],
      ['overnight.', 177, 185, 100],
      ['2. Stir the mixture until the grains are completely coated.', 164, 201, 290],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(selectionOrder(layout.source)[0].slice(-4).map(r => r.start)).toEqual(data.lines.slice(-4).map(l => l.start));
    expect(layout.blocks.at(-2)).toMatchObject({
      role: 'paragraph', text: '1. Mix the grains and leave them to rest in the dry bowl overnight.',
    });
  });

  it('does not join an actual numbered title to its lower-case subtitle', () => {
    const data = page([...body, ['7. Winter days', 46, 170, 210, 17], ['a field diary', 56, 185, 80]]);
    const layout = buildPdfLayout({ pages: [data], outline: [{ title: '7. Winter days', page: 0, depth: 0 }] });
    expect(layout.blocks.at(-2)).toMatchObject({ role: 'heading', text: '7. Winter days' });
  });

  it('keeps two tall lines ending with a word break out of a display title', () => {
    const data = page([...body,
      ['They were still on the open sea when', 46, 156, 244, 13],
      ['they caught sight of the distant light-', 46, 168, 182, 13],
      ['house above the cliff.', 46, 181, 155, 9],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('the distant lighthouse above');
  });

  it('uses aligned margins and regular center spacing for a single occurrence', () => {
    const data = page([...body,
      ['The sailors studied the distant coast through a tele-', 46, 162, 244, 12],
      ['scope borrowed from the captain.', 46, 179, 134, 8],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('telescope borrowed');
  });

  it('preserves an explicit path hyphen at an inflated URL wrap', () => {
    const data = page([...body,
      ['For the records visit https://example.org/old-', 46, 155, 244, 8],
      ['bay/data.pdf today.', 54, 166, 152, 14],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('https://example.org/old-bay/data.pdf');
  });
});

describe('A word ending that resembles a table caption (#712)', () => {
  it('continues the printed word inside a parenthesis', () => {
    const data = page([
      ['Each vegetable has a number.', 120, 400, 213],
      ['We counted the samples (vege-', 120, 412, 213],
      ['table 1, fruit 2).', 120, 424, 213],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(layout.blocks.at(-1)?.text).toContain('(vegetable 1, fruit 2).');
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.at(-1)).toBe('We counted the samples (vegetable 1, fruit 2).');
  });

  it('skips an independent table caption', () => {
    const data = page([
      ['Each vegetable has a number.', 120, 400, 213],
      ['We counted the samples (vege-', 120, 412, 213],
      ['Table 1. Crops.', 120, 424, 213],
    ]);
    const layout = buildPdfLayout({ pages: [data], outline: [] });
    expect(pdfHit(layout, 0, data.lines[2].start)).toBeNull();
    expect(layout.blocks.at(-1)?.text).toContain('(vege-');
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
