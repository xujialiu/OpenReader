import { describe, expect, it } from 'vitest';
import { pdfNavigation } from '../../../src/app/pdf-navigation';
import { segmentDocument } from '../../../src/app/segment';
import { contentsOf } from '../../../src/core/document/contents';
import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { segmentBlocks } from '../../../src/core/segmenter';
import { splitWithSentencex } from '../../../src/core/segmenter/sentencex';
import { pdfPlan } from '../../../src/offline/pdf-plan';
import { blockIds, EMPTY_BLOCKS, withSection } from '../../../src/renderer/blocks';
import { utteranceAt } from '../../../src/renderer/cursor';
import { BLOCKS_MESSAGE, readWebViewMessage, type BlocksMessage } from '../../../src/renderer/messages';

function article(lines: string[], titles: string[], language = 'en') {
  const page: PdfPage = { width: 500, height: 800, label: '', lines: [], text: '' };
  for (const [i, text] of lines.entries()) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x: 40, y: 100 + i * 16, width: 375, height: 12 });
  }
  const outline = titles.map(title => ({ title, page: 0, depth: 0 }));
  return buildPdfLayout({ pages: [page], outline, language });
}

describe('An English PDF section number belongs to its heading (#706)', () => {
  it('keeps both tap targets, Contents and Download on each printed heading', () => {
    const titles = ['1 Introduction', '3.4 Distant regions', '3.4.1 Distant regions'];
    const printed = ['1. Introduction', '3.4. Distant regions', '3.4.1. Distant regions'];
    const layout = article(printed.flatMap(title => [title, 'The road was clear.']), titles);
    const message: BlocksMessage = {
      type: BLOCKS_MESSAGE, section: 'document.pdf', sectionIndex: 0, sizes: null, blocks: layout.blocks,
    };
    const report = readWebViewMessage(message);
    if (report?.type !== BLOCKS_MESSAGE) throw new Error('Expected a PDF section');
    const { blocks } = withSection(EMPTY_BLOCKS, report);
    const reading = segmentDocument(blocks, layout.language);
    const chapters = pdfPlan(layout, pdfRanges).chapters;
    const contents = contentsOf(pdfNavigation(layout.source), ['document.pdf']);
    expect(contents.rows.map(row => row.label)).toEqual(titles);
    expect(chapters.map(ch => ch.title)).toEqual(titles);
    expect(chapters.map(ch => ch.texts)).toEqual(printed.map(title => [title, 'The road was clear.']));
    expect(reading.map(u => u.text)).toEqual(chapters.flatMap(ch => ch.texts));

    for (const [i, row] of contents.rows.entries()) {
      const block = layout.anchors.get(row.fragment)!;
      expect(chapters[i].fragment).toBe(row.fragment);
      expect(blocks[block].text).toBe(printed[i]);
      const line = layout.source.pages[0].lines[2 * i];
      for (const offset of [line.start, line.end - 1]) {
        const hit = pdfHit(layout, 0, offset)!;
        expect(utteranceAt(reading, blockIds(blocks), blocks[hit.block].id, hit.offset)).toBe(2 * i);
      }
    }
  });

  it.each(['en-GB', 'ENG', 'en_US'])('retains the original %s whitespace, wraps and later sentence cut', language => {
    const title = '2.4.  Finding the river';
    const layout = article(['2.4.  Finding', 'the river', '3. A question? An answer.'],
      ['2.4 Finding the river', '3. A question? An answer.'], language);
    const reading = segmentDocument(layout.blocks, language);
    expect(reading.map(u => u.text)).toEqual([title, '3. A question?', 'An answer.']);
    expect(reading[0].spans).toEqual([{ block: 0, start: 0, end: title.length, textOffset: 0 }]);
    expect(pdfRanges(layout, 0, 0, title.length)).toEqual([
      { page: 0, start: 0, end: 13 }, { page: 0, start: 14, end: 23 },
    ]);
    const tail = reading[2].spans[0];
    expect(layout.blocks[tail.block].text.slice(tail.start, tail.end)).toBe('An answer.');
  });

  it('preserves numbered prose, list items, isolated numbers and unverified heading-like lines', () => {
    const blocks = [
      { text: 'We counted 3. The day ended.' },
      { text: '1. First item. 2. Second item.', item: 1 },
      { text: '2. Add the water.', role: 'heading' as const },
      { text: '3.', role: 'heading' as const },
      { text: 'No continuation.' },
    ];
    expect(segmentDocument(blocks, 'en').map(u => u.text)).toEqual([
      'We counted 3.', 'The day ended.', '1.', 'First item.', '2.', 'Second item.',
      '2.', 'Add the water.', '3.', 'No continuation.',
    ]);
    const layout = article(['1. Stir the water.', '2. Stir the mixture.'], []);
    expect(segmentDocument(layout.blocks, 'en').map(u => u.text))
      .toEqual(['1.', 'Stir the water.', '2.', 'Stir the mixture.']);
  });

  it('respects the original split for other languages and applies the safety cap after joining', () => {
    const title = '3.4. Distant regions';
    const layout = article([title], [title]);
    expect(segmentDocument(layout.blocks, 'fr').map(u => u.text)).toEqual(splitWithSentencex('fr', title));
    const parts = segmentBlocks(layout.blocks, 'en', { splitSentences: splitWithSentencex, maxLength: 13 });
    expect(parts.map(u => u.text)).toEqual(['3.4. Distant', 'regions']);
    expect(parts.every(u => u.text.length <= 13)).toBe(true);
  });

  it('distinguishes a verified prefix from the same text in an unverified Block', () => {
    const title = '1. Prepare the sample';
    const { blocks } = article([title], [title]);
    const message: BlocksMessage = {
      type: BLOCKS_MESSAGE, section: 'document.pdf', sectionIndex: 0, sizes: null, blocks,
    };
    const without = withSection(EMPTY_BLOCKS, { ...message, blocks: [{ ...blocks[0], headingNumberEnd: undefined }] });
    const verified = withSection(without, message);
    expect(segmentDocument(without.blocks, 'en').map(u => u.text)).toEqual(['1.', 'Prepare the sample']);
    expect(segmentDocument(verified.blocks, 'en').map(u => u.text)).toEqual([title]);
    expect(segmentDocument([{ ...blocks[0], item: 0 }], 'en').map(u => u.text)).toEqual(['1.', 'Prepare the sample']);
    expect(readWebViewMessage({ ...message, blocks: [{ ...blocks[0], headingNumberEnd: 99 }] })).toBeNull();
  });
});
