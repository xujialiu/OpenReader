import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PdfRange, PdfSource } from '../../../src/core/document/pdf';
import { selectionMargins, selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { ligaturePdf } from './pdf-ligature-fixture';
import { pdfFile, stream } from './pdf-fixture';

const fonts = '/Font << /F 3 0 R >>';

function pdf(pages: string[], attributes = '', resources = fonts, extra: string[] = [], face = 'Helvetica') {
  return pdfFile([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, i) => (4 + i * 2) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /' + face + ' /Encoding /WinAnsiEncoding >>',
    ...pages.flatMap((body, i) => [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 783] ' + attributes +
        ' /Resources << ' + resources + ' >> /Contents ' + (5 + i * 2) + ' 0 R >>', stream(body),
    ]),
    ...extra,
  ]);
}

type Point = [page: number, x: number, y: number];
type Box = [x: number, y: number, width: number, height: number];

describe.runIf(process.platform === 'darwin')('PDFKit point selections and Share', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdf-selection-'));
    const ios = 'modules/open-reader-pdf/ios/';
    execFileSync('swiftc', ['PdfSpacing', 'PdfPrivateGlyph', 'PdfTaggedRegions', 'PdfSource', 'ReaderPdfViewText'].map(name => ios + name + '.swift')
      .concat('test/core/document/pdf-selection-probe.swift', '-o', join(dir, 'probe')));
    return () => rmSync(dir, { recursive: true, force: true });
  }, 30000);

  function open(data: string) {
    const file = join(dir, 'input.pdf');
    writeFileSync(file, data);
    function run(input: unknown) {
      return JSON.parse(execFileSync(join(dir, 'probe'), [file], { input: JSON.stringify(input), encoding: 'utf8', stdio: 'pipe' }));
    }
    const source = run(null) as PdfSource;
    const order = selectionOrder(source).flat();
    const text = (ranges: PdfRange[]) => selectionText(source, ranges);
    function check(points: Point[], ranges: PdfRange[][], drags: [number, number, ('backward' | 'press')?][] = [],
      margins: PdfRange[] = selectionMargins(source)) {
      const marks = ranges.map((spans, i) => ({ ranges: spans, text: selectionText(source, spans, true),
        colour: '#ffc64c', note: i === 0 ? 'A note' : undefined }));
      const output = run({ points, order, marks, margins,
        drags: drags.map(([from, to, direction]) => ({ from, to, start: direction === undefined, press: direction === 'press' })) });
      expect(readFileSync(file, 'utf8')).toBe(data);
      if (!marks.length) expect(readFileSync(join(dir, 'output.pdf'), 'utf8')).toBe(data);
      return output as { words: PdfRange[][]; offsets: number[]; selections: PdfRange[][]; boxes: Box[][];
        pending: number[]; fallback: PdfRange[];
        imported: string[]; annotations: { page: number; bounds: Box; quads: Box[]; note?: string; dx: number; dy: number }[] };
    }
    return { source, order, text, check };
  }

  it('separates a large number painted to the right of a title in the same PDFKit line (#819)', () => {
    const { source, check, text } = open(pdf([
      'BT /F 24 Tf 462 700 Td (Chapter) Tj ET BT /F 92 Tf 465 626.6 Td (13) Tj ET ' +
      'BT /F 34 Tf 243 626 Td (River Crossing) Tj ET BT /F 12 Tf 60 548 Td (13Tests follow.) Tj ET',
    ]));
    const page = source.pages[0];
    const range = (value: string) => {
      const start = page.text.indexOf(value);
      return { page: 0, start, end: start + value.length };
    };
    const title = range('River Crossing'), number = range('13');
    const lines = page.lines.map(l => page.text.slice(l.start, l.end));
    expect(lines).toEqual(expect.arrayContaining(['13', 'River Crossing', '13Tests follow.']));
    const result = check([[0, 248, 635], [0, 371, 635], [0, 481, 645], [0, 532, 645]], [[title], [number]]);
    expect(result.words.map(text)).toEqual(['River', 'Crossing', '13', '13']);
    for (const boxes of [result.boxes, result.annotations.map(a => a.quads)]) {
      expect(boxes[0][0][0]).toBeCloseTo(243, 0);
      expect(boxes[0][0][3]).toBeCloseTo(34, 0);
      expect(boxes[1][0][0]).toBeCloseTo(465, 0);
      expect(boxes[1][0][3]).toBeCloseTo(92, 0);
    }
  });

  it.each(['9', '123'])('separates a reversed chapter label %s from the printed title (#819)', label => {
    const { source, check, text } = open(pdf([
      'BT /F 24 Tf 448 700 Td (Chapter) Tj ET BT /F 92 Tf 451 626.6 Td (' + label + ') Tj ET ' +
      'BT /F 34 Tf 229 626 Td (River Crossing) Tj ET BT /F 12 Tf 63 543 Td (' + label + 'Metres below.) Tj ET',
    ]));
    const page = source.pages[0];
    expect(page.lines.map(l => page.text.slice(l.start, l.end))).toEqual(
      ['Chapter', label, 'River Crossing', label + 'Metres below.']);
    const start = page.text.indexOf(label), end = start + label.length;
    const digits: Point[] = [...label].map((_, i) => [0, 474 + 51 * i, 650]);
    const result = check([[0, 235, 635], [0, 354, 635], ...digits],
      [[{ page: 0, start, end }], [{ page: 0, start: end, end: end + 'River Crossing'.length }]]);
    expect(result.words.map(text)).toEqual(['River', 'Crossing', ...digits.map(() => label)]);
    expect(result.boxes[0][0][0]).toBeCloseTo(451, 0);
    expect(result.boxes[0][0][2]).toBeCloseTo(51.15 * label.length, 0);
    expect(result.boxes[1][0][0]).toBeCloseTo(229, 0);
    expect(result.boxes[1][0][3]).toBeCloseTo(34, 0);
  });

  it('keeps a recovered horizontal line out of blank space in hits, paint and Share (#952)', () => {
    const { source, check, text } = open(pdf([
      'BT /F 10 Tf 20 20 Td (Last line) Tj 1 0 0 1 130 165 Tm (\\000) Tj ET ' +
      'BT /F 10 Tf 20 90 Td (Middle line) Tj ET',
    ], '/CropBox [0 0 300 200]', fonts, [], 'Courier'));
    const page = source.pages[0];
    const start = page.text.indexOf('Last line');
    expect(page.lines.find(l => l.start === start)?.height).toBeCloseTo(10.2);
    const marks = [0, 5, 8].map(offset => [{ page: 0, start: start + offset, end: start + 9 }]);
    const result = check([[0, 23, 22], [0, 58, 22], [0, 71, 22], [0, 71, 51], [0, 23, 92]], marks, [[0, 2]]);
    expect.soft(result.words.map(text)).toEqual(['Last', 'line', 'line', '', 'Middle']);
    expect.soft(result.pending[3]).toBe(-1);
    expect.soft(result.offsets[2]).toBe(start + 8);
    expect.soft(result.selections[0]).toEqual(marks[0]);
    for (const boxes of [result.boxes, result.annotations.map(a => a.quads)]) {
      expect.soft(boxes).toEqual([20, 50, 68].map(x => [[expect.closeTo(x), expect.closeTo(17.54),
        expect.closeTo(74 - x), expect.closeTo(10.2)]]));
    }
    expect(result.annotations.map(mark => mark.dy)).toEqual([0, 0, 0]);
  });

  it('uses the split margin and body for points, painted ranges and outgoing quads (#654)', () => {
    const { source, order, text, check } = open(pdf([
      'BT /F 10 Tf 533 748 Td (Page) Tj ET BT /F 11 Tf 573 714 Td (123) Tj ET ' +
      'BT /F 8 Tf 60 723 Td /Span <</ActualText <FEFF0009>>> BDC ( ) Tj EMC T* ' +
      '(47. Paper with a title and a long subtitle goes over the river.) Tj ET ' +
      'BT /F 8 Tf 74 714 Td (Longer material on a second line.) Tj ET ' +
      'BT /F 8 Tf 60 705 Td (48. Another reference here.) Tj ET',
    ]));
    const body = order.find(r => text([r]).startsWith('47. Paper'))!;
    const start = source.pages[0].text.indexOf('123');
    const tab = { page: 0, start, end: start + 3 };
    const paper = { page: 0, start: body.start + 4, end: body.start + 9 };
    const result = check([[0, 62, 726], [0, 79, 726], [0, 579, 717], [0, 350, 726], [0, 80, 716]],
      [[body], [paper], [tab]], [[1, 4]]);
    expect(result.words.map(text)).toEqual(['47', 'Paper', '123', '', 'Longer']);
    expect(result.words[1]).toEqual([paper]);
    expect(text(result.selections[0])).toMatch(/^Paper with .*river\.\nLo/);
    for (const boxes of [result.boxes, result.annotations.map(a => a.quads)]) {
      const [[line], [part], [label]] = boxes;
      expect(line[0]).toBeCloseTo(60);
      expect(line[2]).toBeLessThan(240);
      expect(line[3]).toBeLessThan(12);
      expect(part[0]).toBeGreaterThan(70);
      expect(part[0] + part[2]).toBeCloseTo(94.7, 0);
      expect(label[0]).toBeCloseTo(573);
      expect(label[2]).toBeLessThan(20);
    }
  });

  it('stops a long press at a recovered space but allows dragging across it (#692)', () => {
    const { source, text, check } = open(pdf([
      'BT /F 10 Tf 20 150 Td [(Red)-165(pine)-165(cone)] TJ 0 -30 Td (Greengrass) Tj ' +
      '0 -30 Td (Don\\047t tell me. We\\222ll wait.) Tj ET',
    ], '', fonts, [], 'Courier'));
    const p = source.pages[0];
    const pressed = check([[0, 23, 152], [0, 46, 152], [0, 77, 152], [0, 53, 122],
      [0, 29, 92], [0, 119, 92]], [], [[0, 2]]);
    expect(pressed.words.map(text)).toEqual(['Red', 'pine', 'cone', 'Greengrass', "Don't", 'We’ll']);
    expect(text(pressed.selections[0])).toMatch(/^Red pine co/);
    const [pine] = pressed.words[1];
    expect(p.text.slice(pine.start, pine.end)).toBe('pine');
    const shared = check([], [[pine]]);
    expect(shared.annotations[0].bounds[0]).toBeCloseTo(shared.boxes[0][0][0]);
  });

  it('keeps hidden words out of point hits and drags while allowing printed margins (#693)', () => {
    const { order, text, check } = open(pdf([
      'BT /F 12 Tf 35 580 Td (The ship returned.) Tj 0 -40 Td (The ship returned.) Tj ET ' +
      'BT /F 10 Tf 303 19 Td (12) Tj ET q 1 0 0 1 30 100 cm .9 0 0 .9 0 0 cm /Figure Do Q',
    ], '', fonts + ' /XObject << /Figure 6 0 R >>', [
      stream('BT /F 10 Tf 20 650 Td (Hidden introduction.) Tj 0 -120 Td (The ship returned.) Tj ' +
        '0 -380 Td (Shown in the figure.) Tj ET',
      '/Type /XObject /Subtype /Form /BBox [0 100 320 200] /Resources << ' + fonts + ' >>'),
    ]));
    expect(text(order)).toBe('The ship returned.\nThe ship returned.\nShown in the figure.');
    const result = check([[0, 51, 687], [0, 68, 579], [0, 62, 583], [0, 66, 543], [0, 306, 21]],
      [[order[0]], [order[1]]], [[2, 0], [2, 3], [2, 4]]);
    expect(result.words.map(text)).toEqual(['', 'ship', 'ship', 'ship', '12']);
    expect(result.words[1]).toEqual(result.words[2]);
    expect(result.words[3]).not.toEqual(result.words[2]);
    expect(text(result.selections[0])).not.toContain('Hidden');
    expect(text(result.selections[1])).toMatch(/^ship returned\.\nThe s/);
    expect(text(result.selections[2]).match(/returned/g)).toHaveLength(2);
    expect(result.annotations.map(a => a.bounds[1])).toEqual(result.boxes.map(([box]) => expect.closeTo(box[1], 1)));
  });

  it('leaves a fully clipped page without a native selection target (#693)', () => {
    const { check, order } = open(pdf(['q 1 0 0 1 30 100 cm .9 0 0 .9 0 0 cm /Figure Do Q'], '',
      fonts + ' /XObject << /Figure 6 0 R >>', [
        stream('BT /F 10 Tf 20 650 Td (Hidden introduction.) Tj ET',
          '/Type /XObject /Subtype /Form /BBox [0 100 320 200] /Resources << ' + fonts + ' >>'),
      ]));
    expect(check([[0, 51, 687]], []).words).toEqual([[]]);
    expect(order).toEqual([]);
  });

  it('filters hits and raw drag fallback through retained intervals, including a mixed line (#704)', () => {
    const { source, order, text, check } = open(pdf([
      'BT /F 10 Tf 40 720 Td (HiddenX) Tj 0 -40 Td (Body here.) Tj ET ' +
      'BT /F 2 Tf 40 650 Td (Small) Tj ET BT /F 0.001 Tf 40 620 Td (Tiny) Tj ET',
    ], '', fonts, [], 'Courier'));
    const raw = source.pages[0].text;
    // Isolate the native consumer from classification: only X survives
    // the first line and the microscopic range is omitted entirely.
    const span = (word: string) => ({ page: 0, start: raw.indexOf(word), end: raw.indexOf(word) + word.length });
    order.splice(0, order.length, span('X'), span('Body here.'), span('Small'));
    const result = check([[0, 43, 722], [0, 79, 722], [0, 43, 682], [0, 41, 650.5], [0, 40.0003, 620.0002]], []);
    expect(result.words.map(text)).toEqual(['', 'X', 'Body', 'Small', '']);
    expect(result.pending[2]).toBe(span('Body').start);
    expect(result.pending[3]).toBeGreaterThanOrEqual(span('Small').start);
    expect(result.pending[4]).toBe(-1);
    expect(text(result.fallback)).toBe('X\nBody here.\nSmall');
    order.length = 0;
    const blank = check([[0, 43, 682]], []);
    expect(blank.words).toEqual([[]]);
    expect(blank.fallback).toEqual([]);
  });

  it('can press either half or the verified ligature without swallowing a genuine space (#696)', () => {
    const { source, check, text } = open(ligaturePdf());
    const word = [{ page: 0, start: 2, end: 8 }];
    expect(text(word)).toBe('proﬁle');
    const result = check([[0, 85, 162], [0, 103, 162], [0, 109, 162], [0, 121, 162]], [word], [[0, 1]]);
    expect(result.words.map(text)).toEqual(['proﬁle', 'proﬁle', 'proﬁle', '']);
    expect(result.offsets).toEqual([2, 5, 6, -1]);
    expect(selectionText(source, word, true)).toBe(source.pages[0].originalText?.slice(2, 8) ?? 'proﬁle');
    expect(result.annotations[0].bounds[2]).toBeCloseTo(36);
    expect(text(result.selections[0])).toBe('proﬁ');
    const partial = check([], [result.selections[0]]);
    expect(partial.annotations[0].bounds[2]).toBeCloseTo(24);
  });

  it.each([0, 90, 180, 270])('keeps both grips and Share on the same cropped text at rotation %i (#694)', angle => {
    const { order, check, text } = open(pdf([
      'BT /F 12 Tf 50 580 Td (First word and second word.) Tj 0 -30 Td (Last word and second word.) Tj ET',
    ], '/Rotate ' + angle + ' /CropBox [29 53 407 721]'));
    const result = check([[0, 82, 583], [0, 191, 584], [0, 54, 584]], [[order[0]], [order[1]]],
      [[0, 1], [0, 2, 'backward']]);
    expect(result.words[0]).toEqual([{ page: 0, start: 6, end: 10 }]);
    expect(text(result.selections[0])).toMatch(/^word and second wo/);
    expect(text(result.selections[1])).toBe('First word');
    expect(result.annotations.map(a => a.note)).toEqual(['A note', null]);
    for (const [i, mark] of result.annotations.entries()) {
      expect(mark.dx).toBeCloseTo(result.boxes[i][0][2]);
      expect(mark.dy).toBeCloseTo(0);
      expect(mark.quads[0][0]).toBeCloseTo(50);
    }
  });

  it.each([0, 90, 180, 270])('keeps a one-letter word on its printed baseline at rotation %i (#694)', angle => {
    const { check, order, text } = open(pdf(['BT /F 14 Tf 50 580 Td (Today I return.) Tj ET'],
      '/Rotate ' + angle + ' /CropBox [29 53 407 721]'));
    const word = [{ page: 0, start: 6, end: 7 }];
    expect(text(word)).toBe('I');
    const { boxes, annotations, words } = check([[0, 95, 583]], [word, order]);
    expect(words[0]).toEqual(word);
    expect(annotations[1].dx).toBeGreaterThan(60);
    expect(annotations[0].dx).toBeCloseTo(boxes[0][0][2]);
    expect(annotations[0].dy).toBeCloseTo(0);
  });

  it('uses the turned baseline of a one-letter word within a page (#694)', () => {
    const { check, order } = open(pdf(['BT /F 14 Tf 0 1 -1 0 120 125 Tm (Today I return.) Tj ET'],
      '/Rotate 180 /CropBox [29 53 407 721]'));
    const { boxes, annotations } = check([], [[{ page: 0, start: 6, end: 7 }], order]);
    expect(annotations[1].dy).toBeGreaterThan(60);
    expect(annotations[0].dy).toBeCloseTo(boxes[0][0][3]);
    expect(annotations[0].dx).toBeCloseTo(0);
  });

  it('preserves upright text turned inside a landscape page (#694)', () => {
    const { check, order } = open(pdf(['BT /F 14 Tf 0 1 -1 0 120 125 Tm (Morning light.) Tj ET'],
      '/Rotate 90 /CropBox [29 53 407 721]'));
    const [mark] = check([], [[order[0]]]).annotations;
    expect(mark.dy).toBeGreaterThan(60);
    expect(mark.dx).toBeCloseTo(0);
  });

  it('preserves the anchored word when the other column comes first in the PDF stream (#699)', () => {
    const { order, check, text } = open(pdf([
      'BT /F 13 Tf 330 630 Td (finish here.) Tj ET BT /F 13 Tf 45 510 Td (The moon rises.) Tj ET',
    ], '', fonts, [], 'Courier'));
    // Supply the two known column ends independently of layout inference.
    order.sort((a, b) => b.start - a.start);
    expect(text(order)).toBe('The moon rises.\nfinish here.');
    const hit = check([[0, 80, 513], [0, 413, 633], [0, 381, 633]], [],
      [[0, 1], [0, 1, 'press'], [1, 0, 'backward'], [0, 2]]);
    expect(hit.selections.slice(0, 3).map(text)).toEqual(Array(3).fill('moon rises.\nfinish here'));
    expect(text(hit.selections[3])).toBe('moon rises.\nfinish');
    expect(hit.selections[0][0].start).toBe(hit.words[0][0].start);
    const [mark] = check([], [hit.selections[0]]).annotations;
    expect(mark.quads).toHaveLength(2);
    expect(mark.quads[0][0]).toBeLessThan(100);
    expect(mark.quads[1][0]).toBeCloseTo(330);
  });

  it('keeps complete graphemes and shared ligature glyphs at a drag endpoint (#699)', () => {
    const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap ' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def ' +
      '/CMapName /Paper def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ' +
      '3 beginbfchar <51> <0301> <59> <D83DDE00> <5A> <006600660069> endbfchar ' +
      'endcmap CMapName currentdict /CMap defineresource pop end end';
    const { text, order, check } = open(pdf([
      'BT /F 14 Tf 30 680 Td (First line.) Tj 0 -30 Td (A CafeQ for long days.) Tj ' +
      '0 -30 Td (Y More text.) Tj 0 -30 Td (eZcient oZce.) Tj ET',
    ], '', fonts, [stream(cmap)], 'Courier /ToUnicode 6 0 R'));
    expect(text(order)).toBe('First line.\nA Cafe\u0301 for long days.\n😀 More text.\nefficient office.');
    const result = check([[0, 36, 683], [0, 79, 653], [0, 34, 623], [0, 43, 593], [0, 103, 593]],
      [], [[0, 1], [0, 2], [0, 3]]);
    expect(result.words.map(text)).toEqual(['First', 'Cafe\u0301', '😀', 'efficient', 'office']);
    expect(result.selections.map(s => text(s).split('\n').at(-1))).toEqual(['A Cafe\u0301', '😀', 'effi']);
    expect(check([], result.selections).annotations).toHaveLength(3);
  });

  it('keeps one word in a date expression and one Note across pages in Share (#702)', () => {
    const { text, check } = open(pdf([
      'BT /F 12 Tf 50 752 Td (Journal) Tj 0 -350 Td (starts tomorrow.) Tj 0 -70 Td (Early rain) Tj 0 -305 Td (1) Tj ET',
      'BT /F 12 Tf 50 752 Td (Journal) Tj 0 -420 Td (ends today.) Tj 0 -305 Td (2) Tj ET',
    ], '/Annots [8 0 R]', fonts, ['<< /Type /Annot /Subtype /Text /Rect [250 420 270 440] /T (Editor) /Contents (Review) >>'], 'Courier'));
    const result = check([[0, 95, 335], [1, 76, 335], [0, 53, 335], [1, 92, 335], [0, 106, 405]],
      [], [[0, 1], [1, 0, 'backward']]);
    expect(result.words.map(text)).toEqual(['rain', 'ends', 'Early', 'today', 'tomorrow']);
    expect(result.selections.map(text)).toEqual(['rain\nends', 'rain\nends']);
    const marked = check([], [result.selections[0], result.words[2]]);
    expect(marked.annotations.map(a => [a.page, a.note])).toEqual([[0, 'A note'], [0, null], [1, null]]);
    expect(marked.imported).toEqual(['Review', 'Review']);
    const plain = check([], []);
    expect(plain.annotations).toEqual([]);
    expect(plain.imported).toEqual(['Review', 'Review']);
  });
});
