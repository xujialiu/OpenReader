import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

function sample(n: number) {
  const p: PdfPage = { width: 600, height: 800, text: '', lines: [], label: String(n) };
  const add = (s: string, x: number, y: number, width: number, height = 9) => {
    const start = p.text.length;
    p.text += s + '\n';
    p.lines.push({ start, end: start + s.length, x, y, width, height });
  };
  for (let i = 0; i < 15; i++) add('Ordinary prose from a separate column continues here.', 40, 512 + i * 11, 240, 11);
  add('Table 4. Maps of the coastal paths', 315, 512, 226);
  add('and early routes', 315, 523, 83);
  const first = p.lines.length;
  add('Description', 415, 539, 61);
  add('1. North', 315, 551, 40);
  add('Rocks along the beach', 415, 551, 113);
  for (let i = 0; i < 6; i++) add('under the cliffs', 425, 562 + i * 11, 83);
  add('2. South', 315, 628, 40);
  add('Meadows', 415, 628, 47);
  add('3. East', 315, 640, 40);
  add('Dunes', 415, 640, 45);
  add('4. West and', 315, 652, 68);
  add('Hills', 415, 652, 34);
  add('the summit', 325, 663, 57);
  add('Distances are approximate.', 315, 677, 220);
  add('Adapted from the coastal atlas.', 315, 688, 203);
  add('Second edition revised by', 322, 699, 148);
  add('Harbour Press, 1975.', 322, 710, 155);
  add('Paragraph ' + n + ' follows.', 315, 723, 230);
  return { p, first };
}

it('keeps indented side-table entries and their attached source in selection only (#676)', () => {
  const { p, first } = sample(1);
  const source = { pages: [p, sample(2).p], outline: [] };
  const layout = buildPdfLayout(source);
  const order = selectionOrder(source)[0];
  for (const line of p.lines.slice(first - 2, -1)) {
    expect(pdfHit(layout, 0, line.start), p.text.slice(line.start, line.end)).toBeNull();
    expect(order.some(r => r.start === line.start)).toBe(true);
  }
  for (const line of [...p.lines.slice(0, first - 2), p.lines.at(-1)!]) {
    expect(pdfHit(layout, 0, line.start)).not.toBeNull();
  }
});
