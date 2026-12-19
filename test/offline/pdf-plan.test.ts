import { expect, it, vi } from 'vitest';
import type { PdfLayout } from '../../src/core/document/pdf';
import { segmentNarration } from '../../src/core/segmenter/sentencex';
import { descendants, speaks } from '../../src/offline/model';
import { pdfPlan } from '../../src/offline/pdf-plan';

function report(): PdfLayout {
  const texts = ['First. This sentence', 'continues. Last.', '', 'End.'];
  return {
    source: {
      outline: [],
      pages: texts.map((text, i) => ({ text, label: i === 0 ? 'iv' : String(i + 1), width: 500, height: 700, lines: [] })),
    },
    runs: [[{ page: 0, start: 0, end: texts[0].length, offset: 0 },
      { page: 1, start: 0, end: texts[1].length, offset: texts[0].length + 1 }],
      [{ page: 3, start: 0, end: texts[3].length, offset: 0 }]],
    pages: [[0, 1], [3]], language: 'en', anchors: new Map([['p0', 0], ['p1', 0], ['p2', 1], ['p3', 1]]),
    blocks: [texts[0] + ' ' + texts[1], texts[3]].map((text, i) => ({
      text, section: 'document.pdf', sectionIndex: 0, role: 'paragraph', id: `b${i}`, cfi: `pdf:1:${i ? 3 : 0}:0`,
    })),
  };
}

// The first two physical pages share a Block. Two ranges on the first
// page represent a line break inside the joined sentence.
function ranges(layout: PdfLayout, block: number, start: number, end: number) {
  const cut = layout.source.pages[0].text.length;
  const page = block ? 3 : 0;
  return [
    { page, start, end: Math.min(end, 11) },
    { page, start: Math.max(11, start), end: Math.min(end, cut) },
    { page: 1, start: Math.max(0, start - cut - 1), end: end - cut - 1 },
  ].filter(r => r.end > r.start);
}

it('maps partial spans, charges the shared Utterance once per page and excludes silent pages', () => {
  const layout = report();
  const locate = vi.fn(ranges);
  const { chapters } = pdfPlan(layout, locate);
  expect(locate.mock.calls.map(([, block, start, end]) => [block, start, end])).toEqual([
    [0, 0, 6], [0, 7, 31], [0, 32, 37],
  ]);
  expect(chapters.filter(speaks).map(c => [c.section, c.fragment, c.title, c.texts])).toEqual([
    [0, 'p0', 'Page 1 (iv)', ['First.', 'This sentence continues.']],
    [0, 'p1', 'Page 2', ['This sentence continues.', 'Last.']],
    [0, 'p3', 'Page 4', ['End.']],
  ]);
  expect([...new Set(chapters.flatMap(c => c.texts))]).toEqual(
    segmentNarration(layout.blocks, layout.language).filter(u => u.speakable).map(u => u.text));
});

it('maps a sentence rejoined from separate Blocks onto both pages', () => {
  const layout = report();
  const first = layout.blocks[0];
  layout.blocks = layout.source.pages.slice(0, 2).map(({ text }, i) => ({ ...first, text, id: `b${i}`, cfi: `pdf:1:${i}:0` }));
  layout.pages = [[0], [1]];
  const { chapters } = pdfPlan(layout, ranges);
  expect(chapters[0].texts).toEqual(['First.', 'This sentence continues.']);
  expect(chapters[1].texts).toEqual(['This sentence continues.', 'Last.']);
});

it('preserves the Contents hierarchy and anchors, with text before the first destination still selectable', () => {
  const layout = report();
  layout.source.outline = [
    { title: 'Volume', page: 1, depth: 0 }, { title: 'Middle', page: 1, depth: 1 }, { title: 'After', page: 3, depth: 1 },
  ];
  layout.anchors = new Map([['h0', 0], ['h1', 0], ['h2', 1]]);
  const { chapters } = pdfPlan(layout, ranges);
  expect(chapters.map(c => [c.fragment, c.title, c.depth, c.texts])).toEqual([
    ['', 'Part 1', 0, ['First.', 'This sentence continues.']],
    ['h0', 'Volume', 0, []],
    ['h1', 'Middle', 1, ['This sentence continues.', 'Last.']],
    ['h2', 'After', 1, ['End.']],
  ]);
  expect(descendants(chapters, chapters[1].id).map(c => c.fragment)).toEqual(['h1', 'h2']);
});

it('falls back to page selection for unusable Contents and shows no selectable pages for a scan', () => {
  const layout = report();
  layout.source.outline = [{ title: 'Gone', page: 99, depth: 0 }];
  expect(pdfPlan(layout, ranges).chapters[0].fragment).toBe('p0');
  layout.blocks = [];
  layout.pages = [];
  expect(pdfPlan(layout, ranges).chapters.filter(speaks)).toEqual([]);
});

it('does not publish false coverage for a sentence with no source range', () => {
  expect(() => pdfPlan(report(), () => [])).toThrow('could not be located');
});
