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

it('finishes both sides of one figure caption before the body resumes (#716)', () => {
  const data = paper([
    ['Fig. 2. The old road crosses', 51, 520, 238],
    ['a small stream near the water-', 51, 530, 238],
    ['fall before reaching the mill', 306, 520, 238],
    ['where the', 306, 530, 59], ['trail ends.', 383, 530, 81],
    ['A second survey began.', 51, 562, 238],
    ['We used the same map.', 51, 575, 238],
    ['The weather was fair.', 306, 562, 238],
    ['All crossings were safe.', 306, 575, 238],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text).join(' ')).toContain('waterfall before reaching the mill where the trail ends.');
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('keeps independently labelled figures separate', () => {
  const data = paper([
    ['Fig. 2. Western trail', 51, 520, 238], ['at high tide.', 51, 530, 238],
    ['Fig. 3. Eastern trail', 306, 520, 238], ['at sunset.', 306, 530, 238],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual([
    'Fig. 2. Western trail at high tide.', 'Fig. 3. Eastern trail at sunset.',
  ]);
});

it('does not promote an inline figure mention in two ongoing columns to a caption band', () => {
  const data = paper([
    ['The rain persisted.', 51, 500, 238],
    ['Fig. 2 shows the extent', 51, 512, 238],
    ['of the flooding along the water-', 51, 524, 238],
    ['front during winter.', 306, 500, 238],
    ['several weeks before', 306, 512, 238],
    ['the weather improved.', 306, 524, 238],
  ]);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('does not interrupt the third column with a note that spans only the first two (#717)', () => {
  const rows: Row[] = [];
  for (const x of [44, 217, 390]) {
    for (const y of [100, 112, 124, 156, 168, 180]) rows.push(['More observations.', x, y, 158]);
  }
  rows.push(['The measurement scale for the first two groups.', 50, 137, 282, 7]);
  const data = paper(rows);
  const starts = data.pages[0].lines.slice(12, 18).map(l => l.start);
  const layout = buildPdfLayout(data);
  expect(layout.runs.flat().slice(-6).map(r => r.start)).toEqual(starts);
  expect(selectionOrder(data)[0].slice(-6).map(r => r.start)).toEqual(starts);
});

it('keeps small chart labels out of a word beside the chart (#717)', () => {
  const rows: Row[] = [];
  for (const y of [80, 92, 104, 116, 128, 140, 152, 164]) {
    rows.push(['The western survey continued.', 48, y, 252]);
    rows.push([y === 116 ? 'The distant water-' : y === 128 ? 'fall came into view.' : 'We followed the path.', 312, y, 127]);
  }
  for (const y of [91, 105, 118, 131, 148]) rows.push(['Rise', 475, y, 24, 8]);
  rows.push(['Fig. 1. Elevations.', 451, 165, 113, 7]);
  const data = paper(rows);
  const layout = buildPdfLayout(data);
  const text = layout.blocks.map(b => b.text).join(' ');
  expect(text).toContain('waterfall came into view.');
  expect(text).toContain('Fig. 1. Elevations.');
  expect(text).not.toContain('Rise');
  expect(selectionOrder(data)[0]).toHaveLength(rows.length);
});

it('keeps an isolated smaller label beside a text inset from breaking a wrapped word (#717)', () => {
  const data = paper([
    ['The crew made a note about the temperature.', 72, 603, 228, 8],
    ['They inspected the', 192, 615, 108, 8],
    ['falling temper-', 192, 626, 108, 8],
    ['Date of survey', 72, 638, 75, 7],
    ['ature that morning.', 192, 638, 108, 8],
    ['It was still cold.', 192, 649, 108, 8],
    ['Everyone wore gloves.', 72, 660, 228, 8],
    ['The next column.', 312, 603, 228, 8],
    ['Another survey.', 312, 615, 228, 8],
    ['The final result.', 312, 626, 228, 8],
    ['More figures.', 312, 638, 228, 8],
    ['A brief account.', 312, 649, 228, 8],
    ['The end.', 312, 660, 228, 8],
  ]);
  const starts = selectionOrder(data)[0].map(r => r.start);
  expect(starts.indexOf(data.pages[0].lines[4].start)).toBe(starts.indexOf(data.pages[0].lines[2].start) + 1);
  expect(buildPdfLayout(data).blocks.map(b => b.text).join(' ')).toContain('falling temperature');
});

it('keeps an enlarged left fragment before the word end on its baseline (#717)', () => {
  const data = paper([
    ['The temperature rose.', 141, 90, 193, 10],
    ['After', 141, 106, 32, 37],
    ['a further rise in temper-', 180, 113, 154, 18],
    ['ature the snow melted.', 141, 126, 193, 10],
    ['We left.', 141, 138, 75, 10],
    ['A different observation.', 347, 90, 193, 9],
    ['The second day.', 347, 114, 193, 9],
    ['The light returned.', 347, 126, 193, 9],
  ]);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
  expect(buildPdfLayout(data).blocks.map(b => b.text).join(' ')).toContain('rise in temperature');
});
