import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';

function page(n: number, isGrid: boolean) {
  const p: PdfPage = { text: '', label: '' + n, lines: [], width: 600, height: 800 };
  function add(text: string, x: number, y: number, width = 60) {
    const start = p.text.length;
    p.text += text + ' ';
    p.lines.push({ start, end: start + text.length, x, y, width, height: 10 });
  }
  add('Report ' + n, 35, 14);
  add('No.', 245, 50);
  add('Amount', 310, 50);
  add('Share', 400, 50);
  add('First half', 150, 56);
  add('Observations', 150, 62);
  add('67', 310, 62, 15);
  add('–', 400, 62);
  add('Spring', 150, 74);
  add('2.5 ± 1.2', 310, 74);
  add('Summer', 150, 86);
  add('0.5', 400, 86);
  add('Second half', 150, 93);
  add('Autumn', 150, 100);
  add('14 (22)', isGrid ? 310 : 260, 100);
  add('Winter', 150, 110);
  add('12 (18)', isGrid ? 310 : 365, 110);
  add('–', 400, 110);
  add('Table ' + n + '.', 150, 130, 35);
  add('Seasonal changes.', 188, 130, 155);
  add('At 12 noon the temperature rose by 3 °C.', 150, 168, 320);
  return p;
}

it('keeps a variable grid above its caption silent and selectable in rows (#671)', () => {
  const source = { pages: [page(1, true), page(2, true)], outline: [] };
  const layout = buildPdfLayout(source);
  for (const [i, p] of source.pages.entries()) {
    const selected = selectionText(source, selectionOrder(source)[i]);
    expect(selected).toContain('No.\nAmount\nShare\nFirst half\nObservations\n67\n–\nSpring\n2.5 ± 1.2\nSummer\n0.5');
    for (const line of p.lines.slice(1, -3)) expect(pdfHit(layout, i, line.start)).toBeNull();
    for (const line of p.lines.slice(-3)) expect(pdfHit(layout, i, line.start)).not.toBeNull();
  }
});

it('requires a recurring measurement column before excluding the preceding text (#671)', () => {
  const p = page(1, false);
  const layout = buildPdfLayout({ pages: [p], outline: [] });
  for (const t of ['Autumn', 'Winter', 'Seasonal changes.', '12 noon']) {
    expect(pdfHit(layout, 0, p.text.indexOf(t))).not.toBeNull();
  }
});
