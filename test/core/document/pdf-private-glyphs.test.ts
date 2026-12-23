import { expect, it } from 'vitest';
import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfNarration } from '../../../src/core/document/pdf-narration';
import { matchesSelection, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlaces, pdfReadingPlace } from '../../../src/core/document/pdf-position';
import { pdfPlan } from '../../../src/offline/pdf-plan';

function source(...pages: [string, string[]][]): PdfSource {
  return { pages: pages.map(([text, words]) => {
    const expansions = [...text.matchAll(/\ue01f/gu)].map((m, i) => ({ at: m.index, text: words[i] }));
    return { text, expansions, width: 460, height: 600, label: '',
      lines: [{ start: 0, end: text.length, x: 45, y: 86, width: 360, height: 12 }] };
  }), outline: [] };
}

it('expands font-specific ligatures and returns one source glyph for any touched letter (#737)', () => {
  const raw = '\ue01fe \ue01feld can re\ue01fect a di\ue01ferent o\ue01fce.';
  const expected = 'The field can reflect a different office.';
  const data = source([raw, ['Th', 'fi', 'fl', 'ff', 'ffi']]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks[0]).toMatchObject({ text: expected, pdfOriginalText: raw });
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([expected]);
  const range = [{ page: 0, start: 0, end: raw.length }];
  expect(selectionText(data, range)).toBe(expected);
  expect(selectionText(data, range, true)).toBe(raw);
  expect(matchesSelection(data, range, raw)).toBe(true);
  expect(matchesSelection(data, range, expected)).toBe(true);
  expect(pdfRanges(layout, 0, 0, expected.length)).toEqual(range);
  for (const { at, text } of data.pages[0].expansions!) {
    const start = pdfHit(layout, 0, at)!.offset;
    expect(expected.slice(start, start + text.length)).toBe(text);
    for (let i = 0; i < text.length; i++) {
      expect(pdfRanges(layout, 0, start + i, start + i + 1)).toEqual([{ page: 0, start: at, end: at + 1 }]);
    }
    expect(pdfHit(layout, 0, at + 1)?.offset).toBe(start + text.length);
  }
});

it('maps earlier spellings before and inside a sentence spanning pages (#737)', () => {
  const data = source(['The o\ue01fce closed. The le\ue01f', ['ffi', 'ft']], ['\ue01feld was empty.', ['fi']]);
  const earlier = buildPdfLayout({ ...data, pages: data.pages.map(p => ({ ...p, expansions: undefined })) });
  const layout = buildPdfLayout(data);
  const spoken = pdfNarration(layout.blocks, layout.language);
  expect(spoken.map(u => u.text)).toEqual(['The office closed.', 'The left field was empty.']);
  const previous = pdfNarration(earlier.blocks, earlier.language);
  for (const [i, u] of spoken.entries()) {
    const saved = pdfReadingPlace(previous[i], earlier.blocks)!;
    expect(pdfReadingPlace(u, layout.blocks, 'original')).toEqual(saved);
    const place = pdfPlaces(spoken, layout.blocks).at(saved.locator)[0];
    expect(place.match!(saved.anchor)).toMatchObject({ start: u.spans[0].start, end: u.spans[0].start + u.text.length });
  }
  expect(pdfPlan(layout, pdfRanges).chapters[1].texts).toEqual(['The left field was empty.']);
});

it('preserves an unknown symbol, a printed space and a ligature at the end of a selection (#737)', () => {
  const data = source(['\ue001 le\ue01fturn', ['ft']]);
  const page = data.pages[0];
  page.insertions = [{ at: 5, text: ' ' }];
  const word = [{ page: 0, start: 2, end: 5 }];
  expect(selectionText(data, word)).toBe('left');
  expect(selectionText(data, word, true)).toBe('le\ue01f');
  const span = [{ page: 0, start: 0, end: page.text.length }];
  expect(selectionText(data, span)).toBe('\ue001 left turn');
  expect(matchesSelection(data, span, '\ue001 le\ue01f turn')).toBe(true);
  expect(matchesSelection(data, span, '\ue001 leaf turn')).toBe(false);
  expect(buildPdfLayout(data).blocks[0].text).toBe('\ue001 left turn');
});

it('maps adjacent fi and ft outlines to their individual source indices (#737)', () => {
  const data = source(['The \ue01f\ue01fh boat.', ['fi', 'ft']]);
  const layout = buildPdfLayout(data);
  expect(layout.blocks[0].text).toBe('The fifth boat.');
  expect(pdfRanges(layout, 0, 4, 6)).toEqual([{ page: 0, start: 4, end: 5 }]);
  expect(pdfRanges(layout, 0, 6, 8)).toEqual([{ page: 0, start: 5, end: 6 }]);
  expect(selectionText(data, pdfRanges(layout, 0, 4, 9))).toBe('fifth');
});

it('resolves an old quotation across separate Blocks with an expansion in both (#737)', () => {
  const page = source(['The o\ue01fce. We le\ue01f', ['ffi', 'ft']], ['the \ue01feld.', ['fi']]);
  const layout = buildPdfLayout(page);
  const blocks = [
    { ...layout.blocks[0], text: 'The office. We left', pdfOriginalText: 'The o\ue01fce. We le\ue01f', pdfExtraOffsets: [6, 7, 18] },
    { ...layout.blocks[0], id: 'b1', cfi: 'pdf:1:1:0', text: 'the field.', pdfOriginalText: 'the \ue01feld.', pdfExtraOffsets: [5] },
  ];
  const u = { ...pdfNarration(layout.blocks, layout.language).at(-1)!, text: 'We left the field.', spans: [
    { block: 0, start: 12, end: 19, textOffset: 0 }, { block: 1, start: 0, end: 10, textOffset: 8 },
  ] };
  const saved = pdfReadingPlace(u, blocks, 'original')!;
  expect(saved.anchor).toMatchObject({ exact: 'We le\ue01f the \ue01feld.', prefix: 'The o\ue01fce. ' });
  expect(pdfPlaces([u], blocks).at(saved.locator)[0].match!(saved.anchor)).toMatchObject({ start: 12, end: 30 });
});

it('preserves the two source ranges at an inferred space next to a restored glyph (#737)', () => {
  const data = source(['A\ue01feld.', ['fi']]);
  data.pages[0].insertions = [{ at: 1, text: ' ' }];
  const layout = buildPdfLayout(data);
  expect(layout.blocks[0].text).toBe('A field.');
  expect(pdfRanges(layout, 0, 0, 7)).toEqual([{ page: 0, start: 0, end: 1 }, { page: 0, start: 1, end: 5 }]);
});
