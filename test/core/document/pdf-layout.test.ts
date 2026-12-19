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

  it('uses overlapping column extents when widely spaced paragraphs have no matching baselines', () => {
    const layout = read(
      page(
        ['Title above both columns', 25],
        ['Left begins.', 100, 40, 225],
        ['into the right column.', 120, 320, 210],
        ['From the left', 140, 40, 225],
        ['The sentence continues', 160, 320, 220],
      ),
      page(['on the next page.', 90]),
    );
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Title above both columns', 'Left begins.', 'From the left into the right column.',
      'The sentence continues on the next page.',
    ]);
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

describe('PDF speech exclusions (#624)', () => {
  it('omits citations but preserves years, counts, units, uncertain brackets and the original punctuation', () => {
    const paper = page(
      ['In 2024, the dose was 5 mg [12].', 110],
      ['12 patients [1, 3–5] stayed [6][7] for testing.', 145],
      ['[8] This is [unclear] (2024) and covers 12 m².', 190],
      ['Earlier work (Smith et al., 2020) agrees.', 236],
    );
    const layout = read(paper);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'In 2024, the dose was 5 mg.',
      '12 patients stayed for testing.',
      'This is [unclear] (2024) and covers 12 m².',
      'Earlier work agrees.',
    ]);
    expect(layout.blocks[2].cfi).toBe('pdf:1:0:' + paper.text.indexOf('This'));
    expect(pdfRanges(layout, 0, 0, layout.blocks[0].text.length).map(r => paper.text.slice(r.start, r.end)))
      .toEqual(['In 2024, the dose was 5 mg', '.']);
    for (const citation of ['[12]', '[1, 3–5]', '[6]', '[7]', '[8]', '(Smith et al., 2020)']) {
      expect(pdfHit(layout, 0, paper.text.indexOf(citation) + 1)).toBeNull();
    }
    checkMapping(layout);
  });

  it('removes discretionary hyphens in a word and at a wrap but keeps a nonbreaking hyphen', () => {
    const paper = page(['A co\u00adordi\u00ad', 180], ['nated long‑term plan.', 196]);
    const layout = read(paper);
    expect(layout.blocks[0].text).toBe('A coordinated long‑term plan.');
    expect(pdfHit(layout, 0, paper.text.indexOf('\u00ad'))).toBeNull();
    checkMapping(layout);
  });

  it('removes running margins and page numbers while retaining headings, one-off lines and repeated body text', () => {
    const pages = [1, 2].map(n => page(
      ['Journal of Medicine ' + n, 24, 90, 360, 10],
      ['Chapter ' + n, 63, 90, 360, 18],
      ['Journal of Medicine', 150],
      ['12 patients remained.', 175],
      ['Copyright © The Authors', 745],
      [n === 1 ? '– 1 –' : 'Page 2 of 2', 780],
    ));
    const layout = read(...pages, page(['A unique heading', 24], ['The end.', 130], ['iv', 765]));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Chapter 1', 'Journal of Medicine', '12 patients remained.',
      'Chapter 2', 'Journal of Medicine', '12 patients remained.',
      'A unique heading', 'The end.',
    ]);
    expect(pdfHit(layout, 0, 0)).toBeNull();
    expect(pdfHit(layout, 1, pages[1].text.indexOf('Copyright'))).toBeNull();
    expect(pdfHit(layout, 1, pages[1].text.lastIndexOf('Journal'))?.block).toBe(4);
    checkMapping(layout);
  });

  it('leaves a footnote selectable but untappable between two halves of a sentence', () => {
    const paper = page(
      ['Stable results were seen.', 180],
      ['Figure 3. The treatment arms.', 410, 40, 300, 9],
      ['This finding was replicated', 632],
      ['1. An explanation about the sample', 690, 40, 300, 9],
      ['continues in smaller print.', 701, 40, 290, 9],
      ['1', 776],
    );
    const layout = read(paper, page(['in 12 patients.', 103], ['12 patients agreed.', 723]));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Stable results were seen.', 'Figure 3. The treatment arms.',
      'This finding was replicated in 12 patients.', '12 patients agreed.',
    ]);
    expect(layout.source.pages[0].text).toContain('An explanation');
    expect(pdfHit(layout, 0, paper.text.indexOf('explanation'))).toBeNull();
    expect(pdfHit(layout, 0, paper.text.indexOf('smaller'))).toBeNull();
    expect(pdfHit(layout, 1, 0)?.block).toBe(2);
    checkMapping(layout);
  });

  it('reads table and figure captions, skipping numerical grids and displayed equations only', () => {
    const paper = page(
      ['Table 1. Group scores', 126],
      ['Group', 154, 48, 80], ['Mean', 154, 214, 42], ['SD', 154, 390, 24],
      ['Control', 170, 48, 77], ['2.5', 170, 218, 30], ['0.3', 170, 390, 30],
      ['Treated   3.1   0.4', 185],
      ['Figure 2. A comparison', 300, 60, 480, 10],
      ['The authors use E = mc² here.', 363],
      ['E = mc²', 389, 210, 145],
      ['x = a + b  (1)', 430, 224, 118],
      ['In 2024, 12 patients received 5 mg.', 543],
    );
    const layout = read(paper);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Table 1. Group scores', 'Figure 2. A comparison',
      'The authors use E = mc² here.', 'In 2024, 12 patients received 5 mg.',
    ]);
    expect(pdfHit(layout, 0, paper.text.indexOf('Mean'))).toBeNull();
    expect(pdfHit(layout, 0, paper.text.indexOf('Treated'))).toBeNull();
    expect(pdfHit(layout, 0, paper.text.lastIndexOf('mc'))).toBeNull();
    checkMapping(layout);
  });

  it('recognises a captioned table with one value per row, keeping adjacent prose', () => {
    const paper = page(
      ['Table 2. Participants', 125],
      ['Group', 155, 45, 120], ['Number', 155, 315, 80],
      ['Treatment', 171, 45, 120], ['12', 171, 315, 24],
      ['Control', 187, 45, 120], ['14', 187, 315, 24],
      ['12 patients received 5 mg.', 208],
      ['Table 3. Sites', 291],
      ['City    Country', 317],
      ['Paris    France', 333],
      ['London    United Kingdom', 349],
      ['The sites differed.', 401],
    );
    const layout = read(paper);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Table 2. Participants', '12 patients received 5 mg.', 'Table 3. Sites', 'The sites differed.',
    ]);
    expect(pdfHit(layout, 0, paper.text.indexOf('Paris'))).toBeNull();
    expect(pdfHit(layout, 0, paper.text.indexOf('12'))).toBeNull();
    expect(pdfHit(layout, 0, paper.text.lastIndexOf('12'))).toEqual({ block: 1, offset: 0 });
    checkMapping(layout);
  });

  it('omits a bibliography across pages and resumes at the appendix', () => {
    const layout = read(
      page(['The argument ends here.', 210], ['References', 254], ['[1] A. Author. Publication, 2001.', 300]),
      page(['[2] B. Author. Publication, 2002.', 109]),
      page(['[3] C. Author. Publication, 2003.', 102], ['Appendix A', 198, 40, 320, 18], ['An example.', 228]),
    );
    expect(layout.blocks.map(b => b.text)).toEqual(['The argument ends here.', 'Appendix A', 'An example.']);
    expect(layout.anchors.get('p1')).toBe(1);
    expect(layout.pages).toEqual([[0], [2], [2]]);
    expect(pdfHit(layout, 1, 6)).toBeNull();
    checkMapping(layout);
  });

  it('keeps an ambiguous date, a word wrapped alone and small print without a footnote marker', () => {
    const layout = read(
      page(
        ['12 May 2024', 110],
        ['The following', 186], ['references', 201], ['are useful.', 216],
        ['Please retain this line.', 683, 40, 180, 9],
      ),
      page(['More discussion.', 104]),
    );
    expect(layout.blocks.map(b => b.text)).toEqual([
      '12 May 2024', 'The following references are useful.', 'Please retain this line.', 'More discussion.',
    ]);
    checkMapping(layout);
  });
});
