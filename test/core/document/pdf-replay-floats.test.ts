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
  expect(layout.blocks.map(b => b.text).join(' ')).toBe('A second survey began. We used the same map. The weather was fair. All crossings were safe.');
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('keeps independently labelled figures separate', () => {
  const data = paper([
    ['Fig. 2. Western trail', 51, 520, 238], ['at high tide.', 51, 530, 238],
    ['Fig. 3. Eastern trail', 306, 520, 238], ['at sunset.', 306, 530, 238],
  ]);
  expect(buildPdfLayout(data).blocks).toEqual([]);
  expect(selectionOrder(data)[0]).toHaveLength(4);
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
  expect(text).not.toContain('Elevations');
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

it('skips isolated small plot labels above a caption keyed to two panels (#734)', () => {
  const data = paper([
    ['Fixation', 152, 89, 19, 6],
    ['Inferior', 133, 204, 17, 6],
    ['Fig. 2.4 (A) Elevation. (B) Distance.', 128, 256, 156, 8],
    ['The trail continues.', 76, 273, 170, 12],
  ]);
  const layout = buildPdfLayout(data);
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(pdfHit(layout, 0, data.pages[0].lines[1].start)).toBeNull();
  expect(layout.blocks.map(b => b.text)).toEqual(['The trail continues.']);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('keeps both panels and their scales selectable without speaking them (#734)', () => {
  const data = paper([
    ['Distance', 406, 75, 30, 6],
    ['North', 150, 90, 25, 6],
    ['10 20 30', 190, 96, 35, 18],
    ['Elevation', 90, 108, 6, 25],
    ['East', 274, 160, 20, 6],
    ['20', 411, 160, 7, 6], ['30', 440, 160, 7, 6], ['40', 469, 160, 7, 6],
    ['South', 137, 205, 21, 6],
    ['A', 80, 232, 6, 11], ['B', 328, 232, 6, 11],
    ['Fig. 2.4 (A) Height and (B) distance.', 128, 254, 165, 10],
    ['North of the bridge.', 76, 275, 158, 12],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text)).toEqual(['North of the bridge.']);
  for (const l of data.pages[0].lines.slice(0, -2)) expect(pdfHit(layout, 0, l.start)).toBeNull();
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
});

it('retains short text and unmatched letters above a figure mention (#734)', () => {
  const data = paper([
    ['A', 60, 67, 7, 11], ['B', 60, 80, 7, 11],
    ['Follow the river.', 60, 98, 95, 9],
    ['North', 60, 110, 25, 7], ['South', 60, 120, 26, 7],
    ['Fig. 3 shows the route in (A) and (B).', 60, 133, 201, 10],
  ]);
  const layout = buildPdfLayout(data);
  for (const l of data.pages[0].lines) expect(pdfHit(layout, 0, l.start)).not.toBeNull();
});

it('recognizes an array of numbered charts without suppressing nearby prose (#734)', () => {
  const data = paper([
    ['Chart 1', 80, 130, 26, 9], ['Chart 2', 230, 130, 26, 9],
    ['Chart 3', 80, 265, 26, 9], ['Chart 4', 230, 265, 26, 9],
    ['Fig. 4.1 River charts 1–4.', 200, 289, 130, 10],
    ['Chart 5 covers the next section.', 80, 328, 195, 12],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual([
    'Chart 5 covers the next section.',
  ]);
  expect(selectionOrder(data)[0]).toHaveLength(6);
});

it('leaves the reference in prose and skips a quoted caption in the other column (#734)', () => {
  const data = paper([
    ['A', 70, 145, 6, 11], ['B', 70, 236, 6, 11],
    ['Fig. 2.6 ‘Blue’ route. (A) Dawn.', 60, 257, 225, 10],
    ['(B) Dusk.', 60, 267, 63, 10],
    ['The route in the morning (see', 312, 229, 241, 12],
    ['Fig. 2.6A) was shorter.', 312, 241, 143, 12],
    ['Fig. 2 shows both routes.', 312, 257, 211, 12],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text).join(' ')).toBe(
    'The route in the morning (see Fig. 2.6A) was shorter. Fig. 2 shows both routes.',
  );
  expect(selectionOrder(data)[0]).toHaveLength(7);
});

it('skips a closely printed sheet of scales, without a key in the caption (#734)', () => {
  const rows: Row[] = [
    ['Top of page.', 50, 60, 220, 12],
    ['Survey', 60, 95, 50, 9], ['Distance', 110, 150, 9, 54],
    ['A', 82, 221, 6, 11], ['B', 347, 221, 6, 11],
    ['C', 82, 420, 6, 11], ['D', 347, 420, 6, 11],
    ['Fig. 3.2 Survey results.', 170, 517, 260, 10],
  ];
  for (const y of [135, 182, 325, 378]) {
    for (const x of [155, 177, 199, 366, 388, 410]) rows.push(['10', x, y, 8, 7]);
  }
  const data = paper(rows);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual(['Top of page.']);
  expect(selectionOrder(data)[0]).toHaveLength(rows.length);
});

it('distinguishes scattered diagram labels from a nearby stack of short lines (#734)', () => {
  const data = paper([
    ['West', 52, 90, 25, 9], ['North', 52, 102, 28, 9], ['South', 52, 114, 27, 9],
    ['Fig. 1. A map.', 50, 150, 170, 10],
    ['Hill', 385, 89, 24, 9], ['Pond', 511, 136, 27, 9], ['Mill', 323, 173, 22, 9],
    ['Fig. 2. The route.', 316, 207, 200, 10],
  ]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks.map(b => b.text).join(' ')).toBe('West North South');
  expect(selectionOrder(data)[0]).toHaveLength(8);
});

it('stops a panel at a detached row above its first letter (#734)', () => {
  const data = paper([
    ['Previous item', 270, 114, 55, 10],
    ['A', 81, 320, 6, 11], ['B', 316, 320, 6, 11],
    ['Fig. 8. Views of the river.', 120, 341, 281, 10],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual(['Previous item']);
  expect(selectionOrder(data)[0]).toHaveLength(4);
});

it('keeps roman panel markers and a recurring bottom letter in selection (#734)', () => {
  const source = paper([
    ['I', 65, 410, 6, 11], ['II', 330, 410, 9, 11],
    ['III', 65, 713, 15, 11], ['IV', 330, 713, 14, 11],
    ['Fig. 7.1 Four stages.', 130, 735, 340, 10],
  ]);
  const other = paper([
    ['A', 62, 330, 6, 11], ['B', 325, 330, 6, 11],
    ['C', 62, 540, 6, 11], ['D', 62, 713, 6, 11],
    ['Fig. 7.2 Four views.', 130, 735, 340, 10],
  ]);
  source.pages.push(other.pages[0], structuredClone(other.pages[0]));
  expect(buildPdfLayout(source).blocks).toEqual([]);
  expect(selectionOrder(source).map(ranges => ranges.length)).toEqual([5, 5, 5]);
});

it('keeps repeated measurements in an illustration out of the adjoining prose (#734)', () => {
  const data = paper([
    ['14', 46, 29, 10, 14], ['Testing', 70, 29, 43, 13.8],
    ['4 dB', 140, 131, 16], ['Threshold setting', 210, 140, 79],
    ['second measurement', 197, 149, 90], ['Above', 90, 151, 25],
    ['Below', 90, 166, 41], ['4 dB', 140, 171, 16],
    ['2 dB', 180, 165, 16], ['2 dB', 180, 186, 16],
    ['Fig. 3.7 Results.', 62, 255, 140, 10.7],
    ['The difference was 4 dB.', 62, 282, 222, 12],
    ['The signal changed by 2 dB.', 323, 128, 220, 12],
  ]);
  const layout = buildPdfLayout(data);
  const order = new Set(selectionOrder(data)[0].map(r => r.start));
  for (const l of data.pages[0].lines.slice(2, 11)) {
    expect(pdfHit(layout, 0, l.start)).toBeNull();
    expect(order.has(l.start)).toBe(true);
  }
  for (const l of data.pages[0].lines.slice(11)) expect(pdfHit(layout, 0, l.start)).not.toBeNull();
});

it.each([9.1, 10.7])('groups the fields of both printouts with their %s pt captions (#734)', height => {
  const rows: Row[] = [];
  for (const y of [74, 410]) {
    rows.push(['FIELD REPORT', 72, y, 95], ['SIDE: RIGHT', 452, y, 45],
      ['NAME:', 78, y + 13, 25], ['ID:', 334, y + 13, 10],
      ['CENTRAL THRESHOLD TEST', 72, y + 26, 129],
      ['FIXATION MONITOR: BLIND SPOT', 72, y + 43, 151],
      ['STIMULUS: WHITE', 232, y + 43, 81], ['DATE:', 473, y + 43, 31]);
    for (const dy of [137, 161, 188]) {
      for (const x of [170, 190, 210]) rows.push(['22', x, y + dy, 9]);
    }
    rows.push(['Fig. 4.' + rows.length + ' Test chart.', 127, y + 299, 329, height]);
  }
  const data = paper(rows);
  data.pages.push(structuredClone(data.pages[0]));
  expect(buildPdfLayout(data).blocks).toEqual([]);
  for (const page of selectionOrder(data)) expect(page).toHaveLength(rows.length);
});

it('keeps a compact list of measurements above a figure (#734)', () => {
  const data = paper([
    ['Initial settings', 60, 122, 160, 12],
    ['4 dB', 60, 139, 24], ['2 dB', 60, 150, 24], ['1 dB', 60, 161, 24],
    ['Fig. 3.7 Results.', 60, 255, 140, 10.7],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text).join(' ')).toBe('Initial settings 4 dB 2 dB 1 dB');
});

it('keeps the preceding table independent of diagram labels (#734)', () => {
  const rows: Row[] = [['Table 1. Counts', 60, 72, 193, 10]];
  for (const y of [95, 114, 133]) rows.push(['West', 62, y, 32, 10], ['12', 131, y, 16, 10], ['32', 181, y, 16, 10]);
  const caption: Row = ['Fig. 2. The shoreline.', 60, 440, 205, 10];
  const labels: Row[] = [['Island', 201, 248, 41], ['Beach', 129, 348, 37], ['Pier', 163, 382, 21]];
  const before = paper(rows), after = paper([...rows, ...labels, caption]);
  expect(buildPdfLayout(after).blocks).toEqual(buildPdfLayout(before).blocks);
  expect(selectionOrder(after)[0].slice(0, rows.length)).toEqual(selectionOrder(before)[0]);
  expect(selectionOrder(after)[0]).toHaveLength(rows.length + labels.length + 1);
});

it('omits a caption tail with taller glyphs or a tall label without losing the next sentence (#734)', () => {
  const data = paper([
    ['Fig. 3.4 Measurements in', 123, 130, 350, 10.7],
    ['micrometres (µm).', 123, 140, 156, 14.3],
    ['Ordinary prose.', 123, 162, 159, 12],
    ['Fig. 3.5 Both views show move-', 122, 288, 349, 14.3],
    ['ment of the boat.', 122, 300, 91, 10.7],
    ['We set sail.', 122, 325, 100, 12],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual(['Ordinary prose.', 'We set sail.']);
  expect(selectionOrder(data)[0]).toHaveLength(6);
});

it('handles long callouts, axis text and sparse labels with a separate right column (#734)', () => {
  const data = paper([
    ['Signal amplitude', 61, 100, 9, 83], ['First measurement', 99, 86, 96],
    ['Second measurement', 180, 101, 106], ['Signal', 151, 180, 37],
    ['Fig. 1.1 Traces.', 61, 227, 143, 10.7],
    ['Earlier results.', 317, 115, 218, 12], ['Later results.', 317, 127, 220, 12],
    ['Left', 71, 375, 26], ['Right', 237, 375, 31],
    ['Fig. 1.2 Views.', 61, 404, 177, 10.7],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text).join(' ')).toBe('Earlier results. Later results.');
  expect(selectionOrder(data)[0]).toHaveLength(10);
});

it('skips a small explanation printed inside the frame above a caption, keeping the preceding paragraph (#734)', () => {
  const data = paper([
    ['The test had two steps.', 62, 155, 230, 12],
    ['The red arrow points in the same direction', 80, 360, 210],
    ['as the second marker', 80, 369, 97],
    ['Fig. 1.7 The two arrows.', 62, 385, 230, 10.7],
    ['The next test began.', 62, 425, 215, 12],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual(['The test had two steps.', 'The next test began.']);
  expect(selectionOrder(data)[0]).toHaveLength(5);
});

it('does not discard a lower paragraph with a small type size before a figure reference (#734)', () => {
  const data = paper([
    ['The conference met by the river.', 70, 113, 200],
    ['Both teams sent their reports.', 70, 125, 195],
    ['Fig. 2 shows the region.', 70, 139, 223, 10.7],
  ]);
  for (const l of data.pages[0].lines) expect(pdfHit(buildPdfLayout(data), 0, l.start)).not.toBeNull();
});

it('keeps a measurement with the caption after a taller symbol enlarges its line (#734)', () => {
  const data = paper([
    ['Span', 198, 130, 32, 14.3], ['Area', 157, 144, 24, 11.9],
    ['A', 72, 234, 6, 11], ['B', 72, 423, 6, 11], ['C', 72, 616, 6, 11],
    ['Fig. 2.6 (A) The distance measured at', 62, 643, 237, 10.7],
    ['500 µm from the centre of the circle.', 62, 651, 237, 14.3],
    ['(B) The outer boundary. (C) Both.', 62, 663, 170, 10.7],
    ['This line is in the other column.', 315, 646, 244, 12],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text)).toEqual(['This line is in the other column.']);
  expect(selectionOrder(data)[0]).toHaveLength(9);
});

it('retains a short final word of prose before a large panel gap (#734)', () => {
  const data = paper([
    ['The crew sailed across the', 321, 210, 221, 12],
    ['bay.', 321, 222, 20, 12],
    ['A', 68, 354, 6, 11], ['B', 327, 354, 6, 11],
    ['Fig. 3. Routes.', 125, 376, 315, 10.7],
  ]);
  expect(buildPdfLayout(data).blocks.map(b => b.text).join(' ')).toBe('The crew sailed across the bay.');
});
