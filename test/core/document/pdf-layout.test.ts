import { describe, expect, it } from 'vitest';

import type { PdfLayout, PdfPage, PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfPages, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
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

describe('PDF text regions (#628, #638)', () => {
  it('visits overlapping source offsets once and keeps identical wording at distinct locations', () => {
    const p = page(['Repeat this.', 100], ['Repeat this.', 145]);
    const [first, last] = p.lines;
    p.lines = [{ ...first, start: 7 }, first, first, { ...first, start: 7 }, last];
    const raw = structuredClone(p);
    const layout = read(p);
    expect(narration(layout).map(u => u.text)).toEqual(['Repeat this.', 'Repeat this.']);
    expect(selectionOrder(layout.source)[0].map(r => r.start)).toEqual([0, last.start]);
    expect(p).toEqual(raw);
    checkMapping(layout);
  });

  it('keeps the unique suffix when two extracted ranges overlap', () => {
    const p = page(['One two three.', 100]);
    const [line] = p.lines;
    p.lines = [{ ...line, start: 4, x: 130, width: 220 }, { ...line, end: 7, width: 90 }];
    const layout = read(p);
    expect(narration(layout).map(u => u.text)).toEqual(['One two three.']);
    expect(selectionOrder(layout.source)[0].map(r => [r.start, r.end])).toEqual([[0, 7], [8, 14]]);
    checkMapping(layout);
  });

  it('recognises an affiliation block starting high in the first column without swallowing the second', () => {
    const p = page(
      ['Background.', 412, 53, 227, 9.5],
      ['We counted', 425, 53, 227, 9.5],
      ['the participants', 437, 53, 227, 9.5],
      ['From the *Department of Geography,', 460, 63, 217, 7.6],
      ['University of Example, and †Institute', 469, 53, 227, 7.6],
      ['of Oceanography.', 478, 53, 170, 7.6],
      ['Supported by a research fellowship.', 487, 63, 217, 7.6],
      ['Reprint requests to: The authors,', 496, 63, 217, 7.6],
      ['e-mail: author@example.org', 505, 53, 180, 7.6],
      ['before the meeting.', 412, 304, 227, 9.5],
      ['A separate note about methods.', 425, 304, 227, 9.5],
      ['Figure 1. The map.', 520, 304, 210, 7.6],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'Background. We counted the participants before the meeting. A separate note about methods. Figure 1. The map.',
    );
    expect(pdfHit(layout, 0, p.text.indexOf('University'))).toBeNull();
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('University of Example');
    checkMapping(layout);
  });

  it('retains uncertain small print, a summary box and a reference to a department in prose', () => {
    const p = page(
      ['Ordinary text.', 380, 50, 240, 10], ['More text.', 394, 50, 240, 10],
      ['The main findings.', 410, 50, 240, 10],
      ['Key Summary Points', 465, 50, 200, 8],
      ['From the Department of Geography we obtained maps.', 477, 50, 231, 8],
      ['The funding question was not answered.', 489, 50, 231, 8],
      ['The result held at 5 mg.', 501, 50, 200, 8],
      ['Details.', 380, 321, 232, 10], ['Other findings.', 400, 321, 232, 10],
    );
    const text = narration(read(p)).map(u => u.text).join(' ');
    expect(text).toContain('Key Summary Points From the Department of Geography we obtained maps.');
    expect(text).toContain('The result held at 5 mg.');
  });

  it('keeps merged numerical cells inside a grid when PDFKit changes their height or width', () => {
    const p = page(
      ['Table 2.', 60, 50, 31, 8], ['Longitudinal changes', 60, 90, 170, 8],
      ['Region', 76, 50, 78, 8], ['Two groups', 76, 222, 107, 8], ['P value', 76, 520, 40, 8],
      ['Annual change in the first group −0.50 (−0.72, 0.01) −0.02 (−0.11, 0.06)', 92, 50, 425, 15], ['0.654', 92, 520, 30, 15],
      ['Southern sector', 103, 50, 97, 8], ['24.68 ± 1.01 31.05 ± 1.03 60.72 ± 3.27', 103, 223, 240, 8], ['0.352', 103, 520, 30, 8],
      ['The difference was 1.2 ± 0.5 mm in 2024.', 122, 50, 490, 10],
    );
    const layout = read(p);
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('Table 2. Longitudinal changes The difference was 1.2 ± 0.5 mm in 2024.');
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('0.654\nSouthern sector\n24.68');
    checkMapping(layout);
  });

  it('recognises a split, centred table label and retains the rows for selection', () => {
    const p = page(
      ['Table', 60, 240, 19, 8], ['2. Outcomes', 60, 270, 72, 8],
      ['Metric', 95, 105, 34, 8], ['First', 95, 260, 36, 8], ['Second', 95, 390, 38, 8],
      ['Early', 106, 105, 36, 8], ['7 (25)', 106, 260, 36, 8], ['5 (16)', 106, 390, 36, 8],
      ['Late', 118, 105, 36, 8], ['3 (11)', 118, 260, 36, 8], ['0 (0)', 118, 390, 36, 8],
      ['The next section.', 141],
    );
    const layout = read(p);
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('Table 2. Outcomes The next section.');
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('Late\n3 (11)\n0 (0)');
    checkMapping(layout);
  });

  it('bounds a two-column grid before the rightmost prose even when a whole row is a single range', () => {
    const p = page(
      ['Table 1. Comparison of outcomes in', 80, 45, 330, 7], ['We used', 80, 395, 45, 9], ['the earlier', 80, 463, 72, 9],
      ['the two groups.', 90, 45, 113, 7], ['method to estimate', 91, 395, 155, 9],
      ['First site', 108, 50, 50, 7], ['Second site', 108, 180, 55, 7], ['Third site', 108, 300, 55, 7],
      ['outcomes for 15 patients.', 102, 395, 155, 9],
      ['Group A', 120, 50, 50, 7], ['4.2 ± 1.2 5.2 ± 1.5 5.5 ± 1.6', 120, 130, 245, 7],
      ['Group B 4.3 ± 1.1 5.7 ± 1.7 5.3 ± 1.8', 132, 50, 325, 7],
      ['Both groups improved.', 160, 45, 325, 10],
    );
    const layout = read(p);
    const text = layout.blocks.map(b => b.text).join(' ');
    expect(text).not.toMatch(/Group [AB]|±|First site/);
    expect(text).toContain('Table 1. Comparison of outcomes in the two groups.');
    for (const phrase of ['the two groups.', 'We used', 'the earlier', 'method to estimate', 'outcomes for 15 patients.', 'Both groups improved.']) {
      expect(text).toContain(phrase);
    }
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('Group B 4.3');
    checkMapping(layout);
  });

  it('keeps the next column of references silent across an electronic page number', () => {
    const p = page(['References', 450, 40, 100, 15], ['1. A cited book (2010).', 470, 40, 220, 7], ['A second line.', 480, 40, 220, 7], ['A third line.', 490, 40, 220, 7],
      ['e1461', 783, 500, 28, 11]);
    const next = page(['2. Another report (2011).', 100, 40, 220, 7], ['Appendix', 260], ['New text.', 300]);
    const layout = read(p, next);
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('Appendix New text.');
    expect(selectionText(layout.source, selectionOrder(layout.source)[1])).toContain('Another report');
  });

  it('keeps a table comment column and its small-print key out of speech, then resumes prose', () => {
    const p = page(
      ['Table 3. A comparison of four tests', 75, 60, 300, 9],
      ['Test', 96, 60, 68, 8], ['Score', 96, 220, 48, 8], ['Comments', 96, 370, 64, 8],
      ['A', 113, 60, 12, 8], ['92%', 113, 220, 40, 8], ['Reliable when the light is bright', 113, 370, 141, 8],
      ['B', 129, 60, 12, 8], ['80%', 129, 220, 40, 8], ['Other checks may be needed', 129, 370, 141, 8],
      ['CI= confidence interval; SD= standard deviation.', 147, 60, 340, 8],
      ['* Adjusted for age and sex.', 157, 60, 160, 8],
      ['Both locations were sampled twice.', 180, 60, 350, 11],
    );
    const layout = read(p);
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('Table 3. A comparison of four tests Both locations were sampled twice.');
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('Other checks may be needed\nCI=');
    checkMapping(layout);
  });

  it('requires a numbered bibliography and repeated citation syntax when the text layer lost all type changes', () => {
    const p = page(
      ['An earlier study.2 Another report,3 and a third study.4’5', 95],
      ['Values were 1.25 in 2024. Section 2 and model3 are unchanged.42', 135],
    );
    const refs = page(['References', 100, 60, 140, 16], ['1.', 130], ['2.', 150], ['3.', 170], ['4.', 190], ['5.', 210]);
    expect(read(p).blocks[0].text).toContain('study.2');
    const layout = read(p, refs);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'An earlier study. Another report, and a third study.',
      'Values were 1.25 in 2024. Section 2 and model3 are unchanged.42',
    ]);
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('study.4’5');
    expect(read(page(['An earlier study.2', 95]), refs).blocks[0].text).toBe('An earlier study.2');
    checkMapping(layout);
  });

  it('filters data in a side table without losing simultaneous prose, its caption or selection', () => {
    const p = page(
      ['The trial used', 104, 45, 235, 10], ['Table 1. Baseline data.', 104, 310, 217, 9],
      ['5 mg. There were', 116, 45, 235, 10], ['Variable', 116, 310, 45, 8], ['Group A', 116, 419, 31, 8], ['Group B', 116, 510, 39, 8],
      ['12 children in the', 128, 45, 235, 10], ['Age', 128, 310, 25, 8], ['7.4 (1.8)', 128, 420, 36, 8], ['8.0 (2.1)', 128, 511, 35, 8],
      ['first arm.', 140, 45, 196, 10], ['Score', 140, 310, 30, 8], ['4.8 (1.2)', 140, 420, 36, 8], ['4.9 (1.4)', 140, 510, 35, 8],
      ['Methods.', 170, 310, 236, 10], ['Data were checked.', 182, 310, 236, 10],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'The trial used 5 mg. There were 12 children in the first arm. Table 1. Baseline data. Methods. Data were checked.',
    );
    const selected = selectionText(layout.source, selectionOrder(layout.source)[0]);
    expect(selected).toContain('first arm.\nTable 1. Baseline data.\nVariable\nGroup A\nGroup B\nAge\n7.4 (1.8)\n8.0 (2.1)');
    expect(pdfHit(layout, 0, p.text.indexOf('Score'))).toBeNull();
    checkMapping(layout);
  });

  it('preserves every wrapped caption line and stops a grid before the prose beneath it', () => {
    const p = page(
      ['Table 1', 56, 38, 28, 6],
      ['Description of our', 64, 38, 520, 7], ['study participants.', 73, 38, 84, 6],
      ['Site', 85, 42, 45, 6], ['Sample', 85, 225, 56, 6], ['Count', 85, 420, 40, 6],
      ['London', 95, 42, 55, 6], ['Adults', 95, 225, 38, 6], ['10', 95, 420, 15, 6],
      ['Paris', 105, 42, 48, 6], ['Children', 105, 225, 42, 6], ['20', 105, 420, 15, 6],
      ['All 30 participants remained.', 129, 38, 418, 10],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'Table 1 Description of our study participants. All 30 participants remained.',
    );
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('participants.\nSite\nSample\nCount');
    checkMapping(layout);
  });

  it('does not use a prose mention to classify later columns or their cells as a table', () => {
    const p = page(
      ['Table 3 shows the distribution.', 122, 45, 225, 11],
      ['First', 137, 45, 110, 11], ['second', 137, 175, 110, 11], ['third', 137, 310, 95, 11],
      ['Next', 150, 45, 110, 11], ['row', 150, 175, 110, 11], ['continues', 150, 310, 96, 11],
      ['A final remark.', 179, 310, 195, 11],
    );
    const layout = read(p);
    for (const line of p.lines) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
  });

  it('never treats three running columns following a table reference as the table', () => {
    const rows: Row[] = [['Table 1. Among the patients', 463, 44, 158, 9],
      ['We found', 463, 216, 100, 9], ['The overall values were similar', 463, 390, 158, 9]];
    for (let i = 0; i < 4; i++) {
      const y = 475 + i * 11;
      rows.push(['A separate line of running prose', y, 44, 158, 9],
        ['More details appear in this column', y, 216, 158, 9],
        ['There were several observations', y, 390, 158, 9]);
    }
    const p = page(...rows);
    const layout = read(p);
    for (const line of p.lines) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
    expect(selectionOrder(layout.source)[0]).toHaveLength(p.lines.length);
  });

  it('resumes both prose columns below a table spanning part of a three-column page', () => {
    const p = page(
      ['Table 1—Categories', 70, 216, 274, 9],
      ['Category', 96, 216, 65, 9], ['Definition', 96, 369, 76, 9],
      ['Minor', 107, 216, 38, 9], ['No change', 107, 369, 100, 9],
      ['Major', 118, 216, 46, 9], ['Several changes', 118, 369, 125, 9],
      ['First left.', 70, 40, 164, 10], ['After the table we', 146, 216, 164, 10], ['Three independent', 146, 392, 164, 10],
      ['Second left.', 157, 40, 164, 10], ['checked the data', 157, 216, 164, 10], ['reviewers agreed', 157, 392, 164, 10],
      ['Third left.', 168, 40, 164, 10], ['again.', 168, 216, 164, 10], ['with us.', 168, 392, 164, 10],
    );
    expect(narration(read(p)).map(u => u.text).join(' ')).toBe(
      'First left. Second left. Third left. Table 1—Categories After the table we checked the data again. Three independent reviewers agreed with us.',
    );
  });

  it('keeps the label and caption of a sideways grid beside normal text', () => {
    const p = page(
      ['The results remained', 110, 45, 242, 10], ['stable for 12 weeks.', 122, 45, 242, 10],
      ['Table 2.', 642, 313, 9, 40], ['Group outcomes.', 215, 313, 9, 412],
      ['Group A', 440, 342, 7, 237], ['1.4 (1.3–1.5)', 110, 342, 7, 279],
      ['Group B', 440, 360, 7, 237], ['1.8 (1.4–2.1)', 110, 360, 7, 279],
      ['Outside label.', 212, 536, 8, 100],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'The results remained stable for 12 weeks. Table 2. Group outcomes. Outside label.',
    );
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('Group A\n1.4 (1.3–1.5)\nGroup B');
    checkMapping(layout);
  });
});

describe('Journal PDF Reading (#626)', () => {
  it('finishes a wide abstract before the narrower, more closely spaced sidebar', () => {
    const paper = page(
      ['Journal title', 80, 44, 500, 22],
      ['A short byline', 115, 44, 193], ['with names', 115, 248, 175], ['and more', 115, 435, 48],
      ['Abstract', 290, 44, 35, 9],
      ['1234567890():,;', 300, 7, 4, 34],
      ['We measured early', 304, 44, 365, 9],
      ['childhood exposure to sec-', 318, 44, 365, 8],
      ['ondhand smoke.', 332, 44, 160, 8],
      ['Plain Language Summary', 291, 420, 104, 9],
      ['How much smoke', 303, 420, 132, 8],
      ['do people inhale?', 315, 420, 132, 8],
    );
    const layout = read(paper);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'Journal title A short byline with names and more Abstract We measured early childhood exposure to secondhand smoke. Plain Language Summary How much smoke do people inhale?',
    );
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain(
      'early\nchildhood exposure to sec-\nondhand smoke.\nPlain Language Summary',
    );
    checkMapping(layout);
  });

  it('restores measured word spaces and a collapsed double letter without shifting original offsets', () => {
    const p = page(['An unusualywidegap followed.', 100]);
    p.insertions = [
      { at: 10, text: 'l' }, { at: 11, text: ' ' }, { at: 15, text: ' ' },
    ];
    const layout = read(p);
    expect(narration(layout)[0].text).toBe('An unusually wide gap followed.');
    expect(selectionText(layout.source, [{ page: 0, start: 3, end: 18 }])).toBe('unusually wide gap');
    expect(pdfHit(layout, 0, 15)).toEqual({ block: 0, offset: 18 });
    expect(pdfRanges(layout, 0, 18, 21)).toEqual([{ page: 0, start: 15, end: 18 }]);
  });

  it('joins around a drop capital, closing parenthesis and printed compound hyphens', () => {
    const p = page(
      ['Education in early childhood', 41, 44, 248, 45],
      ['included groups (1, 2 or over', 59, 65, 227, 11],
      ['10) for a school-', 71, 65, 227, 9],
      ['based study with self-', 82, 44, 248, 9],
      ['reported inter-', 93, 44, 248, 9],
      ['national results.', 104, 44, 110, 9],
      ['Other school-based studies agreed.', 140, 44, 248, 9],
      ['For ex-', 175, 44, 248, 9], ['ample, multiple courses.', 186, 44, 248, 9],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text)).toEqual([
      'Education in early childhood included groups (1, 2 or over 10) for a school-based study with self-reported international results.',
      'Other school-based studies agreed.', 'For example, multiple courses.',
    ]);
    checkMapping(layout);
  });

  it('keeps hanging reference numbers in their own column for selection', () => {
    const p = page(
      ['1.', 50, 44, 9, 7], ['First entry', 50, 58, 232, 7],
      ['3.', 50, 304, 9, 7], ['Third entry', 50, 318, 232, 7],
      ['continues.', 59, 58, 180, 8], ['also continues.', 59, 318, 197, 8],
      ['2.', 68, 44, 9, 7], ['Second entry.', 68, 58, 201, 7],
    );
    const source = { pages: [p], outline: [] };
    expect(selectionText(source, selectionOrder(source)[0]).split('\n')).toEqual([
      '1.', 'First entry', 'continues.', '2.', 'Second entry.', '3.', 'Third entry', 'also continues.',
    ]);
  });

  it('finds a wrapped title and inline outline entries without assigning prose to References', () => {
    const p = page(
      ['Journal', 42], ['An article about', 110, 42, 498, 21], ['reading', 135, 42, 340, 21],
      ['Introduction ends.', 181], ['Sampling. We recruited', 196], ['two groups.', 210],
      ['References', 245], ['1. Another report.', 261],
    );
    const layout = buildPdfLayout({
      pages: [p], outline: ['An article about reading', 'Sampling', 'References'].map(title => ({ title, page: 0, depth: 0 })),
    });
    expect(layout.blocks[layout.anchors.get('h0')!].text).toBe('An article about reading');
    expect(layout.blocks[layout.anchors.get('h1')!].text).toBe('Sampling. We recruited two groups.');
    expect(layout.anchors.get('h2')).toBe(layout.blocks.length);
    expect(layout.silentHeadings?.get('h2')?.start).toBe(p.text.indexOf('References'));
  });

  it('keeps authors but leaves the numbered affiliations and email out of speech', () => {
    const p = page(
      ['A paper', 100, 40, 500, 21],
      ['Anne Brown1,2, Jamie Jones1, Pat Chen2', 158, 40, 500, 13],
      ['Abstract', 250], ['The story.', 280],
      ['1 First institution. 2 Second institution.', 698, 40, 500, 11],
      ['Correspondence details.', 712, 40, 230, 11],
    );
    const layout = read(p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe('A paper Anne Brown, Jamie Jones, Pat Chen Abstract The story.');
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('Brown1,2');
    checkMapping(layout);
  });

  it('groups three established margins without alternating the middle and last columns (#632)', () => {
    const layout = read(page(
      ['Study design', 50],
      ['First', 80, 44, 45], ['sentence', 80, 99, 104],
      ['begins in', 92, 44, 158], ['column one.', 104, 44, 158], ['It continues', 116, 44, 158],
      ['into column two.', 80, 220, 158], ['A further', 92, 220, 158], ['sentence goes', 104, 220, 158],
      ['into column three.', 80, 393, 158], ['We finish', 92, 393, 158], ['here.', 104, 393, 158],
    ));
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'Study design First sentence begins in column one. It continues into column two. A further sentence goes into column three. We finish here.',
    );
    checkMapping(layout);
  });

  it('omits repeated vertical margin notices while retaining interior vertical text (#633)', () => {
    const pages = [1, 2].map(n => page(
      ['Body ' + n + '.', 105], ['Manuscript copy', 85, 20, 12, 568],
      ['Interior label.', 245, 220, 12, 102], ['Downloaded from https://example.org', 25, 580, 6, 744],
    ));
    expect(narration(read(...pages)).map(u => u.text)).toEqual([
      'Body 1.', 'Interior label.', 'Body 2.', 'Interior label.',
    ]);
  });

  it('recognises aligned intervals above a bottom caption without cutting ordinary data in prose (#628)', () => {
    const p = page(
      ['No events', 50, 290, 50, 10], ['Events', 50, 355, 44, 10], ['P', 50, 428, 24, 10],
      ['Age, years', 64, 159, 50, 9], ['52.93 (8.89)', 64, 299, 34, 9],
      ['61.45 (11.72)', 64, 368, 36, 9], ['< 0.001', 64, 428, 21, 9],
      ['BMI', 76, 159, 50, 9], ['23.5 (3.4)', 76, 299, 35, 9],
      ['24.6 (3.9)', 76, 368, 35, 9], ['0.03', 76, 428, 21, 9],
      ['Table 1. Main characteristics.', 96, 159, 364, 10],
      ['The study involved 30 adults.', 130, 159, 357, 10],
    );
    expect(narration(read(p)).map(u => u.text).join(' ')).toBe('Table 1. Main characteristics. The study involved 30 adults.');
  });

  it('resumes at separate figure plates after a reference list (#634)', () => {
    const layout = read(
      page(['References', 180], ['1. A study.', 211]),
      page(['2. Another paper.', 200]),
      page(['Figure 1.', 490], ['A view of the subject.', 505]),
    );
    expect(narration(layout).map(u => u.text).join(' ')).toBe('Figure 1. A view of the subject.');
  });

  it('keeps a short line with a distorted left edge in the right column (#635)', () => {
    const layout = read(page(
      ['左栏开始。', 120, 48, 240], ['左栏继续。', 138, 48, 240], ['左栏结束。', 156, 48, 240],
      ['右栏开始。', 120, 310, 240], ['图片说明。', 136, 290, 125, 20], ['右栏结束。', 156, 310, 240],
    ));
    expect(layout.blocks.map(b => b.text).join('')).toBe('左栏开始。左栏继续。左栏结束。右栏开始。图片说明。右栏结束。');
  });

  it('keeps a flow chart beside the left column with its caption in the right column (#635)', () => {
    const p = page(
      ['左边第一段。', 375, 48, 240, 18], ['右边第一段。', 375, 331, 219, 18],
      ['右边介绍图表。', 391, 310, 225, 18], ['左边第二段。', 407, 48, 158, 18],
      ['出发', 426, 290, 24, 7], ['左边第三段。', 451, 48, 158, 18],
      ['甲组', 450, 245, 30, 7], ['乙组', 450, 340, 30, 7], ['丙组', 450, 480, 30, 7],
      ['分支甲', 478, 245, 30, 7], ['分支乙', 478, 340, 30, 7], ['分支丙', 478, 480, 30, 7],
      ['终点', 504, 354, 28, 7], ['图 工作流程', 520, 230, 68, 13],
      ['左边结束。', 530, 48, 158, 18], ['右边继续。', 540, 310, 240, 18],
      ['右边结束。', 560, 310, 240, 18],
    );
    const layout = read(p);
    const left = '左边第一段。左边第二段。左边第三段。左边结束。';
    const right = '右边第一段。右边介绍图表。';
    const rest = '图 工作流程右边继续。右边结束。';
    expect(layout.blocks.map(b => b.text).join('')).toBe(left + right + rest);
    const selected = selectionOrder(layout.source)[0];
    expect(selectionText(layout.source, selected).replaceAll('\n', '')).toBe(
      left + right + '出发甲组乙组丙组分支甲分支乙分支丙终点' + rest,
    );
    checkMapping(layout);
  });

  it('retains small prose beside a caption without repeated rows of diagram labels (#635)', () => {
    const layout = read(page(
      ['第一段。', 180, 48, 240, 18], ['第二段。', 200, 48, 240, 18], ['第三段。', 220, 48, 240, 18],
      ['文中提到图。', 245, 48, 240, 18], ['短句。', 260, 48, 36, 7], ['另一句。', 274, 48, 40, 7],
      ['图 2 实例', 290, 48, 72, 12],
    ));
    expect(layout.blocks.map(b => b.text).join('')).toContain('短句。另一句。图 2 实例');
  });

  it('keeps the central gutter when right-column prose narrows beside a figure (#635)', () => {
    const p = page(
      ['左栏开头。', 98, 53, 240], ['右栏开头。', 98, 315, 240],
      ['左栏继续。', 114, 53, 240], ['右栏继续。', 114, 315, 240],
      ['左栏说明。', 130, 53, 240], ['右栏说明。', 130, 315, 240],
      ['右栏突出。', 146, 263, 286, 31], ['左栏后段。', 162, 53, 240],
      ['图旁第一行。', 178, 403, 152], ['图旁第二行。', 194, 403, 152],
      ['图旁第三行。', 210, 403, 152], ['图旁第四行。', 226, 403, 152],
      ['图旁第五行。', 242, 403, 152], ['图 2 图注', 270, 58, 116],
    );
    const layout = read(p);
    const expected = '左栏开头。左栏继续。左栏说明。左栏后段。图 2 图注右栏开头。右栏继续。右栏说明。右栏突出。' +
      '图旁第一行。图旁第二行。图旁第三行。图旁第四行。图旁第五行。';
    expect(layout.blocks.map(b => b.text).join('')).toBe(expected);
    expect(selectionText(layout.source, selectionOrder(layout.source)[0]).replaceAll('\n', '')).toBe(expected);
  });

  it('respects an off-centre gutter in a clean CJK layout (#635)', () => {
    const layout = read(page(
      ['左一。', 100, 68, 237], ['右一。', 100, 327, 230],
      ['左二。', 116, 68, 237], ['右二。', 116, 327, 230],
      ['左三。', 132, 68, 237], ['右三。', 132, 327, 230],
      ['左四。', 148, 68, 205], ['右四。', 148, 327, 230],
      ['左五。', 164, 68, 205], ['右五。', 164, 327, 230],
      ['左六。', 180, 68, 205], ['右六。', 180, 327, 230],
    ));
    expect(layout.blocks.map(b => b.text).join('')).toBe('左一。左二。左三。左四。左五。左六。右一。右二。右三。右四。右五。右六。');
  });

  it('keeps a wide table below the right column separate from the prose at its left (#635)', () => {
    const p = page(
      ['左一。', 190, 53, 240], ['右一。', 190, 315, 240],
      ['左二。', 206, 53, 240], ['右二。', 206, 315, 240],
      ['左三。', 222, 53, 240], ['右三。', 222, 315, 240],
      ['表 判别标准', 242, 325, 105, 16],
      ['左四。', 258, 53, 120], ['类型', 258, 187, 31], ['说明', 258, 390, 40],
      ['一级', 274, 187, 31], ['甲类。', 274, 266, 180], ['左五。', 274, 53, 120],
      ['二级', 290, 187, 31], ['乙类。', 290, 266, 180], ['左六。', 290, 53, 120],
    );
    const layout = read(p);
    const prose = '左一。左二。左三。左四。左五。左六。右一。右二。右三。表 判别标准';
    expect(layout.blocks.map(b => b.text).join('').startsWith(prose)).toBe(true);
    expect(selectionText(layout.source, selectionOrder(layout.source)[0]).replaceAll('\n', '')).toBe(
      prose + '类型说明一级甲类。二级乙类。',
    );
  });

  it('keeps two-column prose above a short three-column author section in both orders (#637)', () => {
    const p = page(
      ['First left.', 605, 72, 228, 8], ['First right.', 605, 312, 228, 8],
      ['Second left.', 619, 72, 228, 8], ['Second right.', 619, 312, 228, 8],
      ['Third left.', 633, 72, 228, 8], ['Third right.', 633, 312, 228, 8],
      ['End left.', 660, 72, 138, 8], ['End right.', 660, 312, 55, 9],
      ['Information', 689, 72, 71, 6], ['Author.', 689, 232, 137, 6], ['Date.', 689, 392, 110, 6],
      ['Affiliation.', 700, 72, 134, 6], ['Department.', 700, 232, 139, 6], ['Link.', 700, 392, 116, 6],
      ['Hospital.', 710, 72, 130, 6], ['City.', 710, 232, 127, 6], ['Disclosure.', 710, 392, 147, 6],
    );
    const layout = read(p);
    const ordered = [
      'First left.', 'Second left.', 'Third left.', 'End left.',
      'First right.', 'Second right.', 'Third right.', 'End right.',
      'Information', 'Affiliation.', 'Hospital.', 'Author.', 'Department.', 'City.', 'Date.', 'Link.', 'Disclosure.',
    ];
    expect(narration(layout).map(u => u.text).join(' ')).toBe(ordered.join(' '));
    expect(selectionText(layout.source, selectionOrder(layout.source)[0]).split('\n')).toEqual(ordered);
    checkMapping(layout);
  });

  it('re-estimates the gutter below a wide gap when both column widths change (#626)', () => {
    const rows: Row[] = [];
    for (const [start, x] of [[90, 204], [290, 310]]) {
      for (let i = 0; i < 4; i++) {
        rows.push(['Left ' + start + i + '.', start + i * 14, 48, x - 62]);
        rows.push(['Right ' + start + i + '.', start + i * 14, x, 555 - x]);
      }
    }
    const layout = read(page(...rows));
    expect(narration(layout).map(u => u.text)).toEqual([
      'Left 900.', 'Left 901.', 'Left 902.', 'Left 903.', 'Right 900.', 'Right 901.', 'Right 902.', 'Right 903.',
      'Left 2900.', 'Left 2901.', 'Left 2902.', 'Left 2903.', 'Right 2900.', 'Right 2901.', 'Right 2902.', 'Right 2903.',
    ]);
  });

  it('starts with the article title but keeps DOI text outside a publisher masthead', () => {
    const p = page(
      ['ARTICLE', 84, 44, 70], ['https://doi.org/10.1234/example', 104, 44, 166],
      ['OPEN', 104, 234, 40], ['Study title', 125, 44, 470, 23],
      ['The full text is available.', 202], ['https://doi.org/10.1234/example', 222],
    );
    expect(narration(read(p)).map(u => u.text).join(' ')).toBe(
      'Study title The full text is available. https://doi.org/10.1234/example',
    );
  });

  it('keeps linked superscripts out of prose and retains punctuation split off by PDFKit', () => {
    const p = page(
      ['A measured increase', 110, 40, 240, 9],
      ['persisted1–3 at 20 mg in 2024', 120, 40, 240, 11.6],
      ['and reached 5 m² in group B2', 133, 40, 240, 9],
      ['after follow-up10', 142, 40, 116, 10.7], ['.', 144, 156, 2, 9],
      ['The next sentence.', 155, 50, 190, 9],
    );
    p.lines[1].citations = [{ start: p.text.indexOf('1–3'), end: p.text.indexOf('1–3') + 3 }];
    p.lines[3].citations = [{ start: p.text.indexOf('10'), end: p.text.indexOf('10') + 2 }];
    const layout = read(p);
    expect(narration(layout).map(u => u.text)).toEqual([
      'A measured increase persisted at 20 mg in 2024 and reached 5 m² in group B2 after follow-up.',
      'The next sentence.',
    ]);
    expect(pdfHit(layout, 0, p.text.indexOf('1–3'))).toBeNull();
    expect(pdfHit(layout, 0, p.text.indexOf('.'))).not.toBeNull();
    checkMapping(layout);
  });

  it('keeps a leading caption and skips a variable grid without interrupting the page continuation', () => {
    const p = page(
      ['Table 1. Outcomes.', 55, 48, 306, 8],
      ['Control', 76, 200, 65, 10], ['Treatment', 76, 350, 90, 10], ['P values', 76, 480, 40, 10],
      ['Measure', 88, 48, 45, 9], ['Mean (95% CI)', 88, 200, 68, 9],
      ['Model 1', 100, 48, 30, 7], ['7.5 (1.2)', 100, 200, 44, 7], ['8 (1.5)', 100, 350, 40, 7],
      ['<0.001', 100, 480, 30, 7],
      ['Other measures', 110, 48, 90, 7],
      ['Model 2', 120, 48, 30, 7], ['7.6 (1.3)', 120, 200, 44, 7], ['9 (1.7)', 120, 350, 40, 7],
      ['Bold values indicate significance.', 136, 48, 131, 6],
      ['and 3.6 µm, respectively.', 164, 44, 248, 9],
      ['Other results', 175, 44, 248, 9],
      ['follow here.', 186, 44, 140, 9],
      ['We counted 12 people in 2024.', 164, 304, 248, 9],
      ['They received 5 mg.', 175, 304, 150, 9],
    );
    const layout = read(page(['The differences were 9.8 µm', 712]), p);
    expect(narration(layout).map(u => u.text).join(' ')).toBe(
      'The differences were 9.8 µm and 3.6 µm, respectively. Table 1. Outcomes. Other results follow here. We counted 12 people in 2024. They received 5 mg.',
    );
    expect(pdfHit(layout, 1, p.text.indexOf('Model 1'))).toBeNull();
    expect(selectionText(layout.source, selectionOrder(layout.source)[1])).toContain('Model 1\n7.5 (1.2)\n8 (1.5)\n<0.001\nOther measures');
    checkMapping(layout);
  });

  it('keeps a slightly taller reference line inside the bibliography until the next section', () => {
    const layout = read(
      page(['References', 520], ['1. Author, A. A report.', 536]),
      page(
        ['2. Author, B. Another report.', 50, 48, 220, 6.7],
        ['20, 200–209 (2023).', 60, 48, 220, 8.1],
        ['3. A further work.', 70, 48, 220, 6.7],
        ['Acknowledgements', 94, 48, 220, 8.6],
        ['Thank you.', 107, 48, 220, 6.7],
      ),
    );
    expect(narration(layout).map(u => u.text).join(' ')).toBe('Acknowledgements Thank you.');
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
