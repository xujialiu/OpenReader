import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';

type Row = [string, number, number, number, number];

function paper(rows: Row[]) {
  const p: PdfPage = { width: 600, height: 800, label: '1', text: '', lines: [] };
  for (const [text, x, y, width, height] of rows) {
    const start = p.text.length;
    p.text += text + '\n';
    p.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return { pages: [p], outline: [] };
}

const grid: Row[] = [
  ['Station', 90, 610, 8, 62], ['Condition', 90, 435, 8, 52],
  ['West', 116, 630, 8, 42], ['Closed', 116, 445, 8, 42], ['7', 116, 327, 8, 5],
  ['North', 142, 624, 8, 48], ['Open', 142, 454, 8, 33], ['11', 142, 322, 8, 10],
  ['East', 168, 635, 8, 37], ['Closed', 168, 445, 8, 42],
];
const beside: Row[] = [
  ['At noon the wind dropped.', 315, 112, 218, 12],
  ['We counted 18 arrivals.', 315, 128, 218, 12],
  ['A separate vertical label.', 536, 120, 8, 150],
  ['I', 142, 108, 6, 11],
];

describe('Rotated PDF table boundaries (#666)', () => {
  it('keeps adjacent prose while skipping a split title, counts and short cells', () => {
    const source = paper([
      ['Table 2', 62, 641, 9, 31], ['Station closures', 62, 410, 9, 200],
      ...grid, ...beside,
    ]);
    const p = source.pages[0];
    const layout = buildPdfLayout(source);
    for (const [t] of grid) expect(pdfHit(layout, 0, p.text.indexOf(t + '\n'))).toBeNull();
    for (const t of ['Table 2', 'Station closures']) expect(pdfHit(layout, 0, p.text.indexOf(t))).toBeNull();
    for (const [t] of beside) {
      expect(pdfHit(layout, 0, p.text.indexOf(t))).not.toBeNull();
    }
    expect(selectionText(source, selectionOrder(source)[0])).toContain(
      ['Table 2', 'Station closures', ...grid.map(r => r[0])].join('\n'),
    );
  });

  it.each(['Table 3 – Weather', 'Table 3a – Stops', 'Table 3 (Continued)'])('groups a rotated grid below %s', caption => {
    const source = paper([[caption, 62, 520, 9, 152], ...grid, ...beside]);
    const layout = buildPdfLayout(source);
    expect(layout.blocks.map(b => b.text).join(' ')).not.toContain(caption);
    expect(pdfHit(layout, 0, source.pages[0].text.indexOf('West'))).toBeNull();
  });

  it('keeps a bottom caption after its grid in selection only', () => {
    const source = paper([...grid, ['Table 4: Stops.', 190, 550, 9, 122], ...beside]);
    const layout = buildPdfLayout(source);
    const p = source.pages[0];
    expect(pdfHit(layout, 0, p.text.indexOf('Table 4'))).toBeNull();
    expect(pdfHit(layout, 0, p.text.indexOf('Station'))).toBeNull();
    expect(selectionText(source, selectionOrder(source)[0])).toContain('East\nClosed\nTable 4: Stops.');
  });

  it('keeps uncorroborated vertical lines and prose mentioning a table', () => {
    const source = paper([
      ['Table 2. A landscape', 62, 495, 9, 177],
      ['There were two paths', 80, 510, 9, 162],
      ['through the woods', 98, 530, 9, 142],
      ['and one bridge.', 116, 550, 9, 122],
      ['Table 2 shows two paths.', 230, 448, 9, 224],
      ...grid.map(([t, x, y, w, h]): Row => [t, x + 180, y, w, h]),
    ]);
    const layout = buildPdfLayout(source);
    for (const l of source.pages[0].lines) expect(pdfHit(layout, 0, l.start)).not.toBeNull();
  });
});
