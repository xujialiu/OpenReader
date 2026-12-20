import { describe, expect, it } from 'vitest';

import type { PdfPage, PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Box = [x: number, y: number, width: number, height: number];

function check(rotation: 90 | 180 | 270 | undefined, boxes: Box[], order: number[]) {
  const landscape = rotation !== 180;
  const page: PdfPage = {
    label: '1', text: '', lines: [], width: landscape ? 668 : 378, height: landscape ? 378 : 668,
    ...(rotation && { textRotation: rotation }),
  };
  for (const [i, [x, y, width, height]] of boxes.entries()) {
    const start = page.text.length;
    page.text += ['The river bends.', 'Reeds grow here.', 'A bird lands.', 'Waves follow.'][i];
    page.lines.push({ start, end: page.text.length, x, y, width, height });
    page.text += '\n';
  }
  const source: PdfSource = { pages: [page], outline: [] };
  const before = structuredClone(source);
  const layout = buildPdfLayout(source);
  const expected = order.map(i => {
    const { start, end } = page.lines[i];
    return { page: 0, start, end };
  });
  expect(layout.runs.flat().map(({ page, start, end }) => ({ page, start, end }))).toEqual(expected);
  expect(selectionOrder(source)[0]).toEqual(expected);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(
    expected.map(r => page.text.slice(r.start, r.end)),
  );
  for (const [block, runs] of layout.runs.entries()) {
    for (const r of runs) expect(pdfHit(layout, 0, r.start)).toEqual({ block, offset: r.offset });
  }
  expect(layout.source).toBe(source);
  expect(source).toEqual(before);
}

describe('Measured text direction on a rotated PDF page (#697)', () => {
  it('reads downward baselines from the right edge of the cropped page', () => {
    check(90, [[524, 21, 12, 151], [494, 21, 12, 150]], [0, 1]);
  });

  it('reads leftward baselines from the bottom', () => {
    check(180, [[206, 524, 151, 12], [207, 494, 150, 12]], [0, 1]);
  });

  it('ignores the displayed vertical centers of unequal upward lines', () => {
    check(270, [[132, 257, 12, 100], [162, 107, 12, 250]], [0, 1]);
  });

  it('finishes each column even when the native stream interleaves them', () => {
    check(90, [[524, 21, 12, 148], [524, 196, 12, 148], [508, 21, 12, 148], [508, 196, 12, 148]],
      [0, 2, 1, 3]);
  });

  it('keeps upright landscape lines in displayed order even in a reversed stream', () => {
    check(undefined, [[20, 160, 150, 12], [20, 130, 151, 12]], [1, 0]);
  });

  it('projects outline heights for repeated headings and retains silent source offsets', () => {
    const data: PdfPage & { textRotation: 180 } = {
      textRotation: 180, label: '1', text: '', width: 378, height: 668, lines: [],
    };
    for (const [i, text] of ['Report', 'A survey.', 'Report', 'An update.', 'References', '1. Lake, 2020.'].entries()) {
      const start = data.text.length;
      data.text += text + '\n';
      data.lines.push({ start, end: start + text.length, x: 206, y: 524 - 30 * i, width: 151, height: 12 });
    }
    const outline = ['Report', 'Report', 'References'].map((title, i) => ({
      title, page: 0, depth: 0, y: 536 - i * 60,
    }));
    const layout = buildPdfLayout({ pages: [data], outline });
    expect(layout.anchors.get('h0')).toBe(0);
    expect(layout.anchors.get('h1')).toBe(2);
    const { start, end } = data.lines[4];
    expect(layout.silentHeadings?.get('h2')).toEqual({ page: 0, start, end });
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
      ['Report', 'A survey.'], ['Report', 'An update.'],
    ]);
  });
});
