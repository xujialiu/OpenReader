import { expect, it, vi } from 'vitest';
import { pdfReadingPercentage } from '../../src/app/pdf-progress';
import { createLocator, readingPlaceAt } from '../../src/core/document';
import type { PdfLayout } from '../../src/core/document/pdf';

function layout(...texts: string[]): PdfLayout {
  return {
    runs: texts.map((text, page) => [{ page, start: 0, end: text.length, offset: 0 }]),
    language: 'en', anchors: new Map(),
    blocks: texts.map((text, index) => ({
      text, role: 'paragraph', id: `b${index}`, sectionIndex: 0,
      section: 'document.pdf', cfi: `pdf:1:${index}:0`,
    })),
    source: {
      outline: [],
      pages: texts.map((text, index) => ({ text, label: String(index + 1), width: 500, height: 700, lines: [] })),
    },
    pages: texts.map((_, index) => [index]),
  };
}
const saved = (page: number, text: string, start = 0) =>
  readingPlaceAt(createLocator('pdf', `pdf:1:${page}:0`), text, start, text.length);

it('measures the verified sentence start in speakable text, skipping silent pages and counting one continuation', () => {
  const pdf = layout('One.', '...', 'Across pages. Last.');
  pdf.pages[2] = [2, 3];
  pdf.source.pages[2].text = 'Across';
  pdf.source.pages.push({ ...pdf.source.pages[2], text: 'pages. Last.', label: '4' });
  expect(pdfReadingPercentage(pdf, saved(0, 'One.'))).toBe(0);
  expect(pdfReadingPercentage(pdf, saved(2, 'Across pages.'))).toBe(19);
  expect(pdfReadingPercentage(pdf, saved(2, 'Across pages. Last.', 14))).toBe(76);
});

it('uses a recovered quotation but omits lost, ambiguous and silent positions', () => {
  const pdf = layout('Same.', 'Here.', 'Same.');
  expect(pdfReadingPercentage(pdf, saved(0, 'Here.'))).toBe(33);
  expect(pdfReadingPercentage(pdf, saved(1, 'Gone.'))).toBeNull();
  expect(pdfReadingPercentage(pdf, saved(1, 'Same.'))).toBeNull();
  expect(pdfReadingPercentage(layout('...'), saved(0, '...'))).toBeNull();
  expect(pdfReadingPercentage(layout(), saved(0, 'Here.'))).toBeNull();
});

it('withdraws a Library check when its row loses focus during recovery (#766)', async () => {
  const book = layout('Heading', 'Line.', ...Array(2200).fill('Next.'));
  const position = saved(0, 'Line.');
  const controller = new AbortController();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const check = pdfReadingPercentage(book, position, controller.signal);
    controller.abort();
    await vi.runAllTimersAsync();
    expect(await check).toBeNull();
    const visible = pdfReadingPercentage(book, position, new AbortController().signal);
    await vi.runAllTimersAsync();
    expect(await visible).toBe(0);
  } finally { vi.useRealTimers(); }
});
