import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Row = [string, number, number?, number?, number?];

function page(...rows: Row[]): PdfPage {
  const p: PdfPage = { width: 600, height: 800, label: '', text: '', lines: [] };
  for (const [text, y, height = 8, x = 50, width = 240] of rows) {
    const start = p.text.length;
    p.text += text + '\n';
    p.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return p;
}

function references() {
  return page(['References', 520, 14], ['1. A. Rowe, 1987. The view from here.', 542]);
}

describe('PDF bibliography boundaries (#646)', () => {
  it.each([
    ['3 The Coast', 320], ['3. The Coast', 320], ['3 | The Coast', 222], ['', 320],
  ] as const)('resumes after numbered references at a new section with outline “%s” (#719)', (title, y) => {
    const p = page(
      ['The first part ends.', 100], ['References', 160, 16],
      ['1. Lee et al. Papers of the North.', 190], ['2. King et al. The Southern Sea.', 205],
      ['3. The Coast', y, 20], ['The water rose.', 395], ['The weather improved.', 425],
    );
    const source = { language: 'en', pages: [p, page(['We went home.', 105])],
      outline: title ? [{ page: 0, title, depth: 0, y }] : [] };
    const layout = buildPdfLayout(source);
    const section = ['3. The Coast', 'The water rose.', 'The weather improved.', 'We went home.'];
    expect(layout.blocks.map(b => b.text)).toEqual(['The first part ends.', ...section]);
    expect(pdfHit(layout, 0, p.text.indexOf('King'))).toBeNull();
    expect(pdfHit(layout, 0, p.text.indexOf('The Coast'))).toMatchObject({ block: 1 });
    expect(selectionText(source, selectionOrder(source)[0])).toBe(p.text.trim());
    if (title) {
      expect(layout.anchors.get('h0')).toBe(1);
      expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([['The first part ends.'], section]);
    }
  });

  it.each([220, 280])('keeps a tall third reference at y=%i silent before a verified fourth section (#719)', y => {
    const p = page(
      ['References', 160, 16], ['1. Lee et al. Papers of the North.', 190],
      ['2. King et al. The Southern Sea.', 205], ['3. Vale, J. The Coast. 1998.', y, 15],
      ['4. Our Findings', 325, 20], ['The wind had turned.', 365], ['We saw land.', 400],
    );
    const layout = buildPdfLayout({ pages: [p], language: 'en', outline: [{ page: 0, title: '4 Our Findings', depth: 0 }] });
    expect(pdfHit(layout, 0, p.text.indexOf('Vale'))).toBeNull();
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
      ['4. Our Findings', 'The wind had turned.', 'We saw land.'],
    ]);
  });

  it.each(['index of coastal changes.', 'INDEX: a measure of wind.'])(
    'keeps a wrapped citation beginning with %s and resumes at the standalone Index',
    text => {
      const p = page(['2. M. Bell (2012). A new', 122], [text, 133], ['3. Green, C. (2015). Tides.', 144],
        ['Index', 174], ['Boats, 23.', 189]);
      const q = page(['3. M. Rain (1986). Sea and sky.', 121], ['Publisher’snoteThe dates are approximate.', 150]);
      const layout = buildPdfLayout({ pages: [references(), p, references(), q], outline: [] });
      expect(layout.blocks.map(b => b.text).join(' ')).toBe(
        'Index Boats, 23. Publisher’snoteThe dates are approximate.',
      );
    },
  );

  it('keeps a split title on its reference baseline, and restarts at an actual heading', () => {
    const p = page(
      ['2. E. Hyde, 1994. A History of Printing.', 102],
      ['Journal of', 113, 8, 60, 39], ['Methods', 113, 8, 108, 36], ['14.', 113, 8, 154, 12],
      ['3. A. King, 1997. The city at night.', 125],
      ['Methods', 160], ['We checked both accounts.', 178],
    );
    const source = { pages: [references(), p], outline: [] };
    const layout = buildPdfLayout(source);
    expect(layout.blocks.map(b => b.text)).toEqual(['Methods', 'We checked both accounts.']);
    expect(pdfHit(layout, 1, p.text.indexOf('Methods'))).toBeNull();
    expect(pdfHit(layout, 1, p.text.lastIndexOf('Methods'))).not.toBeNull();
    expect(selectionText(source, selectionOrder(source)[1])).toContain('Journal of\nMethods\n14.');
  });

  it('ignores isolated tall boxes inside aligned references and keeps the following declaration', () => {
    const p = page(
      ['2. R. Snow, T. Coast, and S. Lane (2002).', 100],
      ['Wind and waves off the islands. Ocean Reports 22 (3), 80–93.', 108, 13, 60],
      ['3. J. Bell (2004). Changing signs at the harbour.', 122],
      ['Field reports from the northern shores, Series II.', 130, 15, 60],
      ['Vol. 2, pp. 4–12.', 144, 8, 60],
      ['Conflict of Interest: The writers have none.', 170],
    );
    const layout = buildPdfLayout({ pages: [references(), p], outline: [] });
    expect(layout.blocks.map(b => b.text)).toEqual(['Conflict of Interest: The writers have none.']);
    for (const line of p.lines.slice(0, -1)) expect(pdfHit(layout, 1, line.start)).toBeNull();
  });

  it('keeps a tall first entry in its numbered series even with a merged margin number', () => {
    const p = page(
      ['19 45. Grey, A. Railways.', 70, 19, -120, 710],
      ['Journal of Travel 1978;12:34–36.', 80],
      ['46. Lane, B. The road south.', 91], ['Journal of Travel 1980;1:18–22.', 102],
      ['47. Gray, D. Travelling home.', 113], ['New York, 1998.', 124],
    );
    const q = page(
      ['4. The road north', 92, 20], ['We left at dawn in 2026.', 142],
      ['5. The last stop', 200], ['6. Home', 250],
    );
    const layout = buildPdfLayout({ pages: [references(), p, q], outline: [] });
    expect(layout.blocks.map(b => b.text).join(' ')).toBe(
      '4. The road north We left at dawn in 2026. 5. The last stop 6. Home',
    );
  });

  it('keeps consecutive tall lines within the last numbered entry and stops at a gap', () => {
    const p = page(
      ['21. Lane, C. The lake.', 52], ['Travel Reports 1985;1:1.', 63],
      ['22. Rain, C. The hill.', 75], ['23. Moon, J. Harbour lights. Maritime Review 1988;1:12.', 90],
      ['24. Wood, F. and Bell, J. The view from the cliffs', 102],
      ['of the southern counties. Coast 1998;15:48–53.', 111, 12],
      ['25. Lane, R. The changing wind.', 123, 12],
      ['A journal of exploration', 135, 12],
      ['2012;1:24–27.', 147, 12],
      ['The last word', 195, 15],
      ['We knew the tides.', 218],
    );
    const layout = buildPdfLayout({ pages: [references(), p], outline: [] });
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('The last word We knew the tides.');
  });

  it('resumes at separate biographical prose even without a section title', () => {
    const p = page(
      ['2. Bell, M. (2001).', 105],
      ['Taylor Dale', 140, 8, 50, 48], ['and A. Grey, 2003. Wind and rain.', 140, 8, 101],
      ['River Moon', 330, 8, 50, 47], ['received her degree in art.', 330, 8, 101],
      ['Her first work was a portrait.', 342],
    );
    const q = page(['4. A. Rowe (1992).', 110], ['River Moon is a visiting lecturer.', 148]);
    const layout = buildPdfLayout({ pages: [references(), p, references(), q], outline: [] });
    expect(layout.blocks.map(b => b.text).join(' ')).toBe(
      'River Moon received her degree in art. Her first work was a portrait. River Moon is a visiting lecturer.',
    );
  });

  it('reads the epigraph and attribution above a new chapter after the bibliography', () => {
    const p = page(
      ['We sail because we want', 78], ['to see the other side.', 89], ['— A. Sailor', 101, 8, 65, 62],
      ['Back on land', 143, 28, 150, 310], ['We had been away a long time.', 207, 10],
    );
    const layout = buildPdfLayout({ pages: [references(), p], outline: [] });
    expect(layout.blocks.map(b => b.text).join(' ')).toBe(
      'We sail because we want to see the other side. — A. Sailor Back on land We had been away a long time.',
    );
    expect(pdfHit(layout, 1, 0)).not.toBeNull();
  });

  it('keeps entries above a new chapter silent and respects an outlined title in tight leading', () => {
    const p = page(
      ['2. B. Grey, The morning watch.', 76], ['Boston, 2001.', 88], ['The crossing', 145, 26],
      ['The ship arrived.', 193, 10],
    );
    const q = page(
      ['3. G. Hood, The lighthouse.', 104],
      ['A short history of spring storms on the outer islands', 112, 13],
      ['The signal sounded early.', 126],
    );
    const layout = buildPdfLayout({ pages: [references(), p, references(), q],
      outline: [{ page: 3, title: q.text.split('\n')[1], depth: 0 }] });
    expect(layout.blocks.map(b => b.text).join(' ')).toBe(
      'The crossing The ship arrived. A short history of spring storms on the outer islands The signal sounded early.',
    );
  });
});
