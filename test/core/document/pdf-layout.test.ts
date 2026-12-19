import { describe, expect, it } from 'vitest';

import type { PdfLayout, PdfPage, PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfPages, pdfRanges } from '../../../src/core/document/pdf-layout';
import { segmentNarration } from '../../../src/core/segmenter/sentencex';

type Row = [text: string, y: number, x?: number, width?: number, height?: number];

function page(...rows: Row[]): PdfPage {
  const result: PdfPage = { text: '', width: 600, height: 800, label: 'i', lines: [] };
  for (const [text, y, x = 40, width = 520, height = 12] of rows) {
    if (result.text) result.text += '\r\n';
    const start = result.text.length;
    result.text += text;
    result.lines.push({ start, end: result.text.length, x, y, width, height });
  }
  return result;
}

function read(...pages: PdfPage[]) {
  return buildPdfLayout({ pages, outline: [] });
}

function narration(layout: PdfLayout) {
  return segmentNarration(layout.blocks, layout.language);
}

// Check every preserved UTF-16 code unit in both directions, including both
// halves of surrogate pairs and combining sequences. A generated space has
// no page range and must never borrow one from a neighbour.
function checkMapping(layout: PdfLayout) {
  for (const [block, { text }] of layout.blocks.entries()) {
    for (let offset = 0; offset < text.length; offset++) {
      const ranges = pdfRanges(layout, block, offset, offset + 1);
      if (!ranges.length) {
        expect(text[offset]).toBe(' ');
        continue;
      }
      expect(ranges).toHaveLength(1);
      const { page, start, end } = ranges[0];
      expect(layout.source.pages[page].text.slice(start, end)).toBe(text[offset]);
      expect(pdfHit(layout, page, start)).toEqual({ block, offset });
    }
  }
}

describe('PDF Reading order (#624)', () => {
  it('reads each column downwards under the title even when PDFKit interleaves their lines', () => {
    const paper = page(
      ['  Paper title  ', 40, 60, 480, 22],
      ['The first sentence starts', 110, 40, 242],
      ['in the other column.', 108, 320, 240],
      ['here and finishes', 126, 40, 240],
      ['A second sentence.', 125, 320, 150],
      ['Figure 1. Both groups improved.', 230, 90, 420],
      ['Right last.', 272, 320, 150],
      ['Left first.', 270, 40, 190],
    );
    const original = structuredClone(paper);
    const layout = read(paper);
    expect(layout.source.pages[0]).toEqual(original);
    expect(layout.blocks[0]).toMatchObject({
      id: 'b0', cfi: 'pdf:1:0:2', role: 'heading', sectionIndex: 0, section: 'document.pdf',
    });
    expect(narration(layout).map(u => u.text)).toEqual([
      'Paper title', 'The first sentence starts here and finishes in the other column.',
      'A second sentence.', 'Figure 1.', 'Both groups improved.', 'Left first.', 'Right last.',
    ]);
    const { spans } = narration(layout)[1];
    expect(spans).toHaveLength(1);
    const { block, start, end } = spans[0];
    expect(pdfRanges(layout, block, start, end).map(r => paper.text.slice(r.start, r.end))).toEqual([
      'The first sentence starts', 'here and finishes', 'in the other column.',
    ]);
    expect(pdfHit(layout, 0, paper.text.indexOf('here'))).toEqual({ block, offset: 26 });
    expect(pdfHit(layout, 0, paper.text.indexOf('other'))?.block).toBe(block);
    checkMapping(layout);
  });

  it('maps a broken word and the one shared Utterance to both pages, without charging its neighbours', () => {
    const a = page(['Only here. Cafe\u0301 🐳 inter-', 640]);
    const b = page(['national trade is steady. A new thought.', 110]);
    const layout = read(a, b);
    expect(layout.blocks).toHaveLength(1);
    expect(layout.pages).toEqual([[0, 1]]);
    expect(layout.language).toBe('en');
    const utterances = narration(layout);
    expect(utterances.map(u => u.text)).toEqual(['Only here.', 'Cafe\u0301 🐳 international trade is steady.', 'A new thought.']);
    expect(utterances.map(u => u.spans.flatMap(s => pdfPages(layout, s.block, s.start, s.end)))).toEqual([[0], [0, 1], [1]]);
    const start = layout.blocks[0].text.indexOf('inter');
    expect(pdfRanges(layout, 0, start, start + 'international'.length)).toEqual([
      { page: 0, start: a.text.indexOf('inter'), end: a.text.length - 1 },
      { page: 1, start: 0, end: 'national'.length },
    ]);
    expect(pdfHit(layout, 0, a.text.length - 1)).toBeNull();
    expect(pdfHit(layout, 1, 0)).toEqual({ block: 0, offset: start + 5 });
    expect(layout.anchors.get('p1')).toBe(0);
    checkMapping(layout);
  });

  it('preserves duplicate sentences and stable physical Locators in visual order', () => {
    const paper = page(['Again.', 240, 321, 210], ['Again.', 240, 42, 210]);
    const source: PdfSource = { pages: [page(), paper], outline: [], language: ' de-DE ' };
    const layout = buildPdfLayout(source);
    expect(layout.language).toBe('de-DE');
    expect(layout.blocks.map(b => [b.id, b.cfi])).toEqual([['b0', 'pdf:1:1:8'], ['b1', 'pdf:1:1:0']]);
    expect(pdfHit(layout, 1, 0)).toEqual({ block: 1, offset: 0 });
    expect(pdfHit(layout, 1, 8)).toEqual({ block: 0, offset: 0 });
    expect(buildPdfLayout(source)).toEqual(layout);
    checkMapping(layout);
  });

  it('uses column geometry for a capitalized continuation and joins Chinese lines without an extra space', () => {
    const layout = read(
      page(['I travelled to', 610, 35, 228], ['Paris by train.', 610, 322, 190]),
      page(['昨天我去', 320], ['了书店。', 334]),
    );
    expect(layout.blocks.map(b => b.text)).toEqual(['I travelled to Paris by train.', '昨天我去了书店。']);
    expect(pdfRanges(layout, 0, 14, 15)).toEqual([]);
    checkMapping(layout);
  });

  it('keeps ordinary wrapped sentences together and starts new paragraphs at indents and vertical gaps', () => {
    const layout = read(page(
      ['Start of a long paragraph.', 90],
      ['This thought continues', 106],
      ['on the next line.', 122, 40, 150],
      ['An indented paragraph.', 138, 60, 500],
      ['After a gap.', 189],
    ));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Start of a long paragraph. This thought continues on the next line.',
      'An indented paragraph.', 'After a gap.',
    ]);
    checkMapping(layout);
  });

  it('anchors each physical page, looking forward across scans, and finds Contents by heading or y', () => {
    const layout = buildPdfLayout({
      pages: [page(), page(['Prologue.', 100]), page(), page(['Earlier.', 100], ['New section', 160], ['Text.', 198]), page()],
      outline: [
        { page: 2, title: 'Plate', depth: 0 },
        { page: 3, title: 'New section', depth: 0 },
        { page: 3, title: 'Different caption', y: 195, depth: 1 },
        { page: 4, title: 'Afterword', depth: 0 },
      ],
    });
    expect(Object.fromEntries(layout.anchors)).toEqual({
      p0: 0, p1: 0, p2: 1, p3: 1, p4: 4, h0: 1, h1: 2, h2: 3, h3: 4,
    });
    expect(layout.pages).toEqual([[1], [3], [3], [3]]);
    expect(pdfHit(layout, 2, 0)).toBeNull();
    expect(pdfHit(layout, 3, -1)).toBeNull();
    expect(pdfHit(layout, 3, 8)).toBeNull();
    expect(pdfHit(layout, 9, 0)).toBeNull();
    expect(pdfRanges(layout, 10, 0, 1)).toEqual([]);
    expect(pdfRanges(layout, 0, 2, 2)).toEqual([]);
  });

  it('keeps a scan silent but can read an available text layer without bounds', () => {
    const empty = read(page(), page([' * * * ', 50]));
    expect(empty.blocks).toEqual([]);
    expect(Object.fromEntries(empty.anchors)).toEqual({ p0: 0, p1: 0 });
    const layout = read({ ...page(), text: '  Words on a\r\nscan.  ' });
    expect(layout.blocks[0]).toMatchObject({ text: 'Words on a scan.', cfi: 'pdf:1:0:2' });
    checkMapping(layout);
  });
});
