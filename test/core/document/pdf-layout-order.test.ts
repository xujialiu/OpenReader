import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function paper(rows: Row[], width = 600) {
  const page: PdfPage = { text: '', width, height: 800, label: '1', lines: [] };
  for (const [text, x, y, width, height = 10] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return { outline: [], pages: [page] };
}

function checkOrders(rows: Row[], order: number[], width?: number) {
  const source = paper(rows, width);
  const expected = order.map(i => {
    const { start, end } = source.pages[0].lines[i];
    return { page: 0, start, end };
  });
  const layout = buildPdfLayout(source);
  const reading = layout.blocks.flatMap(({ text }, block) => pdfRanges(layout, block, 0, text.length));
  expect(reading).toEqual(expected);
  expect(selectionOrder(source)[0]).toEqual(expected);
  for (const [block, runs] of layout.runs.entries()) {
    for (const { page, start, end, offset } of runs) {
      expect(pdfHit(layout, page, start)).toEqual({ block, offset });
      expect(pdfHit(layout, page, end - 1)).toEqual({ block, offset: offset + end - start - 1 });
    }
  }
}

describe('Printed PDF line fragments (#644)', () => {
  it('keeps each glossary term with its definition even when definitions start at different margins', () => {
    checkOrders([
      ['Harbour lights', 60, 100, 91, 14], ['Lights marking the entrance.', 156, 100, 265, 14],
      ['Cloud cover', 60, 121, 72, 14], ['The fraction of sky under clouds.', 137, 121, 268, 14],
      ['Mist', 60, 142, 31, 14], ['Tiny drops suspended above the land.', 96, 142, 332, 14],
      ['The next paragraph.', 60, 163, 372, 14],
    ], [0, 1, 2, 3, 4, 5, 6], 486);
  });

  it('does not turn a fragmented byline beside a sidebar into three columns', () => {
    const rows: Row[] = [];
    for (const y of [100, 114, 128]) {
      rows.push(['The same phrase.', 42, y, 120], ['The same phrase.', 215, y, 110],
        ['Avery and', 325.5, y, 98], ['the team.', 424, y, 120]);
    }
    checkOrders(rows, [0, 4, 8, 1, 2, 3, 5, 6, 7, 9, 10, 11]);
  });

  it('retains separate lines on opposite sides of a narrow gutter', () => {
    checkOrders([
      ['Same line.', 60, 100, 240], ['Same line.', 312, 100, 240],
      ['Next line.', 60, 112, 240], ['Next line.', 312, 112, 240],
    ], [0, 2, 1, 3]);
  });
});

describe('Hanging numbers in PDF Selection Order (#648)', () => {
  it('keeps unpunctuated labels at the start of the right column with their entries', () => {
    checkOrders([
      ['The orchard paths.', 52, 200, 228], ['14', 307, 200, 7], ['The southern track.', 319, 200, 208],
      ['Paths beside the river.', 52, 210, 199], ['The old ford.', 319, 210, 145],
      ['The eastern ridge.', 52, 220, 225], ['15', 307, 220, 7], ['The northern trail.', 319, 220, 222],
      ['A map of the lake.', 52, 230, 210], ['The wooded hills.', 319, 230, 178],
    ], [0, 3, 5, 8, 1, 2, 4, 6, 7, 9]);
  });

  it('does not shift the margin for an isolated measurement at the end of a line', () => {
    checkOrders([
      ['This trail measures', 52, 200, 248], ['12', 302, 200, 9], ['The other trail.', 319, 200, 208],
      ['miles from the lake.', 52, 212, 227], ['Further north.', 319, 212, 205],
    ], [0, 1, 3, 2, 4]);
  });
});
