import { describe, expect, it } from 'vitest';

import type { PdfLayout, PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { segmentNarration } from '../../../src/core/segmenter/sentencex';

type Row = [text: string, x?: number, width?: number, height?: number, y?: number];

function page(...rows: Row[]): PdfPage {
  const data: PdfPage = { text: '', width: 320, height: 460, label: '', lines: [] };
  for (const [i, [text, x = 32, width = 240, height = 12.8, y = 75 + i * 12]] of rows.entries()) {
    if (i) data.text += '\n';
    const start = data.text.length;
    data.text += text;
    data.lines.push({ start, end: data.text.length, x, width, height, y });
  }
  return data;
}

function read(...pages: PdfPage[]) {
  return buildPdfLayout({ pages, outline: [] });
}

function narration(layout: PdfLayout) {
  return segmentNarration(layout.blocks, layout.language).map(u => u.text);
}

function checkRanges(layout: PdfLayout) {
  for (const [block, runs] of layout.runs.entries()) {
    for (const { page, start, end, offset } of runs) {
      const raw = layout.source.pages[page].text.slice(start, end);
      expect(layout.blocks[block].text.slice(offset, offset + raw.length)).toBe(raw);
      expect(pdfRanges(layout, block, offset, offset + raw.length)).toEqual([{ page, start, end }]);
      expect(pdfHit(layout, page, start)).toEqual({ block, offset });
      expect(pdfHit(layout, page, end - 1)).toEqual({ block, offset: offset + raw.length - 1 });
    }
  }
}

describe('English PDF paragraphs (#641)', () => {
  it('separates short replies even when consecutive paragraphs have the same inset', () => {
    const p = page(
      ['‘Do you remember the long road', 42.4, 230],
      ['that wound along the coast and over the'],
      ['hill to the old mill?’', 32, 193],
      ['‘No.’', 42.4, 30],
      ['‘Shall we take it again?’', 42.4, 133],
      ['He nodded.', 44, 54],
    );
    const layout = read(p);
    const texts = [
      '‘Do you remember the long road that wound along the coast and over the hill to the old mill?’',
      '‘No.’', '‘Shall we take it again?’', 'He nodded.',
    ];
    expect(layout.blocks.map(b => b.text)).toEqual(texts);
    expect(narration(layout)).toEqual(texts);
    expect(pdfHit(layout, 0, p.text.indexOf('‘No.'))).toEqual({ block: 1, offset: 0 });
    checkRanges(layout);
  });

  it('keeps flush wraps but starts the indented quotation after a colon', () => {
    const layout = read(page(
      ['Rain fell on the harbour.'],
      ['She turned to the crew and called:', 32, 211],
      ['‘Set sail now,’ she said, ‘while', 42, 230],
      ['the tide is high.’', 32, 96],
    ));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Rain fell on the harbour. She turned to the crew and called:',
      '‘Set sail now,’ she said, ‘while the tide is high.’',
    ]);
  });

  it('does not split an inline quotation, a lowercase continuation or aligned full lines', () => {
    const layout = read(page(
      ['On the hill a weathered sign said'],
      ['‘Keep away.’ Below it was a warning'],
      ['in faded ink that was', 42, 230],
      ['hard to read.'],
      ['We walked on.'],
    ));
    expect(layout.blocks).toHaveLength(1);
  });

  it('keeps a hanging indent in one paragraph', () => {
    const layout = read(page(
      ['Earlier text.'],
      ['The earlier paragraph ends here.', 32, 178],
      ['The first line begins at the margin and'],
      ['the remaining lines are inset.', 44, 228],
      ['This is still part of the note.', 44, 188],
    ));
    expect(layout.blocks.at(-1)?.text).toBe(
      'The first line begins at the margin and the remaining lines are inset. This is still part of the note.',
    );
  });

  it('sees the paragraph inset even after two lines beside a drop capital', () => {
    const layout = read(page(
      ['One morning they lit a fire in the', 31, 241, 36, 70],
      ['courtyard behind the house.', 40.5, 224, 12.8, 87],
      ['In the evening they brought the', 44, 228, 12.8, 99],
      ['remaining wood back indoors and'],
      ['closed the front door.', 32, 122],
    ));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'One morning they lit a fire in the courtyard behind the house.',
      'In the evening they brought the remaining wood back indoors and closed the front door.',
    ]);
  });
});

describe('Oversized PDF prose lines (#645)', () => {
  it('keeps the rest of a broken word on a line enlarged by a raised number', () => {
    const p = page(
      ['We followed the wooded path', 32, 240, 10.6, 90],
      ['until we found the missing com-', 32, 240, 10.6, 101.5],
      ['pass.¹', 32, 31, 14.4, 109.2],
      ['We turned east.', 43, 92, 10.6, 124.5],
    );
    const layout = read(p);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'We followed the wooded path until we found the missing compass.¹', 'We turned east.',
    ]);
    expect(pdfHit(layout, 0, p.text.indexOf('-'))).toBeNull();
    expect(p.lines[2].height).toBe(14.4);
    checkRanges(layout);
  });

  it('follows the centres of successive overlapping boxes with regular body spacing', () => {
    const layout = read(page(
      ['At dawn the temperature', 32, 240, 9.5, 70],
      ['fell below 3 °C and', 32, 240, 9.5, 83],
      ['the first ice covered a sur-', 32, 240, 42.6, 79.45],
      ['face of about 10 m² in the', 32, 240, 42.6, 92.45],
      ['shade of the mountain.', 32, 124, 9.5, 122],
      ['We waited.', 42, 88, 9.5, 135],
    ));
    expect(narration(layout)).toEqual([
      'At dawn the temperature fell below 3 °C and the first ice covered a surface of about 10 m² in the shade of the mountain.',
      'We waited.',
    ]);
    checkRanges(layout);
  });

  it('keeps a separate larger heading and an explicitly outlined overlapping title', () => {
    const p = page(
      ['Our path ended.', 32, 186, 10.6, 75],
      ['The Return Journey', 32, 200, 14.4, 90],
      ['We returned by boat.', 32, 147, 10.6, 112],
      ['A New Beginning', 32, 178, 14.4, 119.7],
      ['We started again.', 32, 163, 10.6, 136],
    );
    const layout = buildPdfLayout({
      pages: [p], outline: [{ title: 'A New Beginning', page: 0, depth: 0 }],
    });
    expect(layout.blocks.filter(b => b.role === 'heading').map(b => b.text)).toEqual([
      'The Return Journey', 'A New Beginning',
    ]);
  });

  it('does not flatten display lettering on a title page', () => {
    const layout = read(page(
      ['Proceedings of the', 32, 200, 14, 100],
      ['RIVER SURVEY', 32, 256, 29, 111],
      ['Autumn meeting', 32, 158, 14, 160],
    ));
    expect(layout.blocks[1]).toMatchObject({ text: 'RIVER SURVEY', role: 'heading' });
  });
});
