import { expect, it } from 'vitest';
import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfReadingPlace } from '../../../src/core/document/pdf-position';
import { createLocator, readingPlaceAt } from '../../../src/core/document/position';
import { segmentNarration } from '../../../src/core/segmenter/sentencex';
import { resolveResume } from '../../../src/renderer/cursor';
import { PdfReader } from '../../../src/renderer/pdf-reader';

type Row = [text: string, y?: number, x?: number, width?: number, height?: number];

function page(...rows: Row[]): PdfPage {
  const p: PdfPage = { width: 600, height: 800, label: '', lines: [], text: '' };
  for (const [text, y = 150, x = 40, width = 240, height = 10] of rows) {
    const start = p.text.length;
    p.text += text + '\n';
    p.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return p;
}

function open(pages: PdfPage[], target = 0) {
  const layout = buildPdfLayout({ pages, outline: [] });
  const utterances = segmentNarration(layout.blocks, layout.language);
  const reader = new PdfReader();
  const noop = () => {};
  reader.attach({ command: async () => {} }, layout, target, noop, noop, noop, noop);
  const index = reader.firstOnPage(utterances);
  const first = utterances[index];
  const ranges = first?.spans.flatMap(s => pdfRanges(layout, s.block, s.start, s.end));
  return { index, first, ranges, layout, utterances };
}

// Paired books keep the target, neighbors, outline, language and page count
// identical. Only unseen pages change. These are full-path oracles for #741.
it.each([['header', 25], ['footer', 760]] as const)(
  'can start identical words on a different physical page because a distant %s recurs', (_, y) => {
    const prefix = [page(['Listen here.', y]), page(['Listen here.']), page(['Next page.'])];
    const once = open([...prefix, page(['Elsewhere.', y])]);
    const repeated = open([...prefix, page(['Listen here.', y])]);
    expect(once.first.text).toBe('Listen here.');
    expect(repeated.first.text).toBe(once.first.text);
    expect(once.ranges).toEqual([{ page: 0, start: 0, end: 12 }]);
    expect(repeated.ranges).toEqual([{ page: 1, start: 0, end: 12 }]);
  },
);

it('uses spellings beyond the next page to retain a printed hyphen', () => {
  const prefix = [page(['A rain-', 110], ['coat dried.', 123]), page(['It cleared.']), page()];
  const closed = open([...prefix, page(['The raincoat dried.'])]);
  const hyphenated = open([...prefix, page(['The rain-coat dried.'])]);
  expect(closed.first.text).toBe('A raincoat dried.');
  expect(hyphenated.first.text).toBe('A rain-coat dried.');
  expect(hyphenated.ranges![0].end).toBe(closed.ranges![0].end + 1);
});

it('joins a line ending in a supplementary Han character without inserting a space', () => {
  const { first, ranges } = open([page(['山𠮷', 110], ['川。', 123])]);
  expect(first.text).toBe('山𠮷川。');
  expect(ranges).toEqual([{ page: 0, start: 0, end: 3 }, { page: 0, start: 4, end: 6 }]);
});

it('uses distant reference numbering to distinguish flattened citations in the opening line', () => {
  const prefix = [page(['We found,1 three shells.'], ['We counted,2 two stones.', 175],
    ['We measured,3 four footprints.', 205]), page(), page()];
  const entries = page(['References'], ['1.', 175], ['2.', 200], ['3.', 225]);
  expect(open([...prefix, page()]).first.text).toBe('We found,1 three shells.');
  expect(open([...prefix, entries]).first.text).toBe('We found, three shells.');
});

it('can enter a bibliography before the target and resume beyond its neighbors', () => {
  const remainder = [
    page(['A record of tides.']), page(['Another voyage.']), page(['A distant harbour.']),
    page(['Methods', 145, 40, 200, 24], ['We inspected the shore.', 230]),
  ];
  expect(open([page(['A prologue.']), ...remainder], 2).first.text).toBe('Another voyage.');
  const references = page(['References', 145, 40, 140, 24], ['1. Smith, 1998. A survey.', 200]);
  const resumed = open([references, ...remainder], 2);
  expect(resumed.first.text).toBe('Methods');
  expect(resumed.ranges?.[0].page).toBe(4);
});

it('needs both ends of a sentence extending beyond the two neighboring pages', () => {
  const middle = [page(['along the coast']), page(['and over the dunes']), page(['until we reached'])];
  const first = open([page(['We walked']), ...middle, page(['a quiet bay.'])], 2);
  const second = open([page(['We hurried']), ...middle, page(['a fishing port.'])], 2);
  expect(first.first.text).toBe('We walked along the coast and over the dunes until we reached a quiet bay.');
  expect(second.first.text).toBe('We hurried along the coast and over the dunes until we reached a fishing port.');
  expect(first.ranges?.map(r => r.page)).toEqual([0, 1, 2, 3, 4]);
});

it('can preserve the spoken sentence and ranges while changing its saved quotation context', () => {
  const prefix = [page(['We waited. A']), page(['long'])];
  const first = open([...prefix, page(['journey began.'])]);
  const second = open([...prefix, page(['pause followed.'])]);
  expect(first.first.text).toBe('We waited.');
  expect(second.first).toEqual(first.first);
  expect(second.ranges).toEqual(first.ranges);
  expect(pdfReadingPlace(first.first, first.layout.blocks)?.anchor.suffix).toBe(' A long journey began.');
  expect(pdfReadingPlace(second.first, second.layout.blocks)?.anchor.suffix).toBe(' A long pause followed.');
});

it('preserves the closed opening heading with every combination of two recurring footers', () => {
  const first = page(['Harbour lights', 125, 40, 250, 26], ['We sailed.', 210], ['We came home.', 235],
    ['North coast', 735], ['South coast', 770]);
  const expected = { page: 1, start: 0, end: first.lines[0].end };
  for (const north of [false, true]) {
    for (const south of [false, true]) {
      const far = page([north ? 'North coast' : 'East coast', 735], [south ? 'South coast' : 'West coast', 770]);
      const result = open([page(), first, page(), page(), far]);
      expect(result.index).toBe(0);
      expect(result.layout.blocks[0].role).toBe('heading');
      expect(result.first.text).toBe('Harbour lights');
      expect(result.ranges).toEqual([expected]);
      expect(pdfReadingPlace(result.first, result.layout.blocks)?.anchor)
        .toEqual({ exact: 'Harbour lights', prefix: '', suffix: '' });
    }
  }
});

it('skips empty covers and picks the first printed column despite reversed source offsets', () => {
  const covers = [page(), page(), page()];
  const columns = page(['Right side.', 140, 312], ['Left side.', 140, 42],
    ['Right again.', 154, 312], ['Left again.', 154, 42]);
  const result = open([...covers, columns]);
  expect(result.index).toBe(0);
  expect(result.first.text).toBe('Left side.');
  expect(result.ranges).toEqual([{ page: 3, start: columns.lines[1].start, end: columns.lines[1].end }]);
  expect(open([...covers, page()]).index).toBe(-1);
});

it('can keep the same target quotation and ranges while earlier pages change its ordinal', () => {
  const tail = [page(['The sea was calm.']), page(['Boats arrived.']), page(['The last stop.'])];
  const early = open([page(['We waited.']), ...tail], 2);
  const late = open([page(['We waited. It rained.']), ...tail], 2);
  expect(late.first.text).toBe(early.first.text);
  expect(late.ranges).toEqual(early.ranges);
  expect(pdfReadingPlace(late.first, late.layout.blocks)).toEqual(pdfReadingPlace(early.first, early.layout.blocks));
  expect(late.index).toBe(early.index + 1);
});

it('recovers a moved quotation only while its occurrence is unique across the book', () => {
  const text = 'The same wave broke.';
  const place = readingPlaceAt(createLocator('pdf', 'pdf:1:1:0'), text, 0, text.length);
  function resolve(last: string) {
    const book = open([page(['It was calm.']), page(['The tide was low.']), page([text]), page(), page([last])], 1);
    return resolveResume(place, book.utterances, book.layout.blocks, { spine: 1, reported: new Set([0]) });
  }
  expect(resolve('We went home.')).toMatchObject({ outcome: 'resumed', utterance: 2 });
  expect(resolve(text)).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
});
