import { expect, it, vi } from 'vitest';
import { pdfReadingPercentage } from '../../src/app/pdf-progress';
import { itemsOf, planAdoption } from '../../src/app/sync-items';
import { asDocumentId, createLocator, parseLibrary, readingPlaceAt, serializeLibrary, stampPlace,
  type LibraryEntry, type ReadingPlace } from '../../src/core/document';
import type { PdfLayout } from '../../src/core/document/pdf';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { segmentNarration } from '../../src/core/segmenter/sentencex';
import { parsePositionsFile, serializePositionsFile, usableItems } from '../../src/core/sync/positions-file';
import { resolveResume } from '../../src/renderer/cursor';

function paper(...texts: string[]): PdfLayout {
  return {
    language: 'en', anchors: new Map(),
    blocks: texts.map((text, page) => ({
      text, id: 'b' + page, cfi: 'pdf:1:' + page + ':0', role: 'paragraph', section: 'document.pdf', sectionIndex: 0,
    })),
    pages: texts.map((_, page) => [page]),
    runs: texts.map((text, page) => [{ page, start: 0, end: text.length, offset: 0 }]),
    source: { outline: [], pages: texts.map(text => ({ text, width: 400, height: 600, label: '', lines: [] })) },
  };
}

function saved(page: number, quote: string, before = '', after = '') {
  return readingPlaceAt(createLocator('pdf', 'pdf:1:' + page + ':0'), before + quote + after, before.length, before.length + quote.length);
}
function resolve(layout: PdfLayout, place: ReadingPlace) {
  return resolveResume(place, segmentNarration(layout.blocks, layout.language), layout.blocks,
    { spine: 1, reported: new Set([0]), pdfPageSpans: layout.pageSpans });
}

function desktop(page: number, exact: string, prefix = '', suffix = '') {
  return { locator: createLocator('pdf', 'pdf:page:' + page), anchor: { exact, prefix, suffix } };
}

it('checks the actual start page inside a multi-page Block before ranking repeated text (#1126)', () => {
  const layout = paper('First. Echo. Echo. Last.');
  layout.pageSpans = [[{ page: 0, start: 0, end: 12 }, { page: 1, start: 13, end: 24 }]];
  const place = desktop(1, 'Echo.');
  expect(resolve(layout, place)).toMatchObject({ outcome: 'resumed', utterance: 2, moved: null });
  expect(pdfReadingPercentage(layout, place)).toBe(pdfReadingPercentage(layout, saved(0, 'Echo.', '', ' Last.')));
  expect(resolve(layout, desktop(1, 'First.'))).toMatchObject({ outcome: 'lost', why: 'not-found' });
  expect(resolve(layout, desktop(7, 'Last.'))).toMatchObject({ outcome: 'lost' });
});

it('uses the start of the local sentence, even across different sentence and page breaks', () => {
  const layout = paper('First. The wind', 'was light. Birds sang.', 'Afterward.');
  expect(resolve(layout, desktop(1, 'was light.'))).toMatchObject({ outcome: 'resumed', utterance: 1 });
  expect(resolve(layout, desktop(0, 'The wind was light. Birds sang.'))).toMatchObject({ outcome: 'resumed', utterance: 1 });
  expect(resolve(layout, desktop(1, 'Birds sang. Afterward.'))).toMatchObject({ outcome: 'resumed', utterance: 2 });
  expect(resolve(layout, desktop(0, 'The wind was not light.'))).toMatchObject({ outcome: 'lost' });
  expect(resolve(layout, desktop(0, 'The wind was light. Birds slept.'))).toMatchObject({ outcome: 'lost' });
});

it('refuses equally good columns, ranks them by context, and accepts NFC equivalents', () => {
  const layout = paper('First. Cafe\u0301.', 'Next. Café.', 'Next. Café.');
  layout.blocks[1].cfi = 'pdf:sdt:0:1';
  layout.pages[1] = [0];
  layout.runs[1] = [];
  expect(resolve(layout, desktop(0, 'Café.'))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  expect(pdfReadingPercentage(layout, desktop(0, 'Café.'))).toBeNull();
  expect(resolve(layout, desktop(0, 'Café.', 'Next. '))).toMatchObject({ outcome: 'resumed', utterance: 3 });
  expect(resolve(layout, desktop(0, 'Café.', 'First. '))).toMatchObject({ outcome: 'resumed', utterance: 1 });
});

function roundTrip(place: ReadingPlace) {
  const stamp = { at: 123, device: 'tablet' };
  const entry: LibraryEntry = {
    id: asDocumentId('sha256:' + 'a'.repeat(64))!, title: 'Winds', format: 'pdf', publicationId: null,
    publicationIdSource: 'none', stamp, position: stampPlace(place, stamp),
  };
  const local = parseLibrary(serializeLibrary([entry]));
  if (!local.ok) throw new Error(local.reason);
  const wire = parsePositionsFile(serializePositionsFile(itemsOf(local.entries, 'tablet')));
  if (!wire.ok) throw new Error(wire.reason);
  const copy = planAdoption([{ ...entry, title: 'Renamed', position: null }], usableItems(wire.items)).entries[0];
  expect(copy.position).toEqual(entry.position);
  return copy.position!;
}

const winds = paper('The wind', 'was strong.', 'The wind', 'was light.');
const resumed = { outcome: 'resumed', agreement: 'exact', utterance: 1 };

it('lets Back cancel recovery after a heading splits off the saved PDF paragraph (#766)', async () => {
  const quote = 'The passage belongs to the second paragraph.';
  const book = paper('Heading', quote, ...Array.from({ length: 4096 }, (_, i) => `Other sentence ${i}.`));
  book.blocks[1].cfi = 'pdf:1:0:8';
  const place = roundTrip(saved(0, quote, 'Heading '));
  const utterances = segmentNarration(book.blocks, book.language);
  const rendered = { spine: 1, reported: new Set([0]) };
  const controller = new AbortController();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    setTimeout(() => controller.abort(), 0);
    const pending = resolveResume(place, utterances, book.blocks, rendered, controller.signal);
    await vi.runAllTimersAsync();
    expect(await pending).toBeNull();
    const again = resolveResume(place, utterances, book.blocks, rendered, new AbortController().signal);
    await vi.runAllTimersAsync();
    expect(await again).toEqual({ ...resumed, moved: 'text-disagreed' });
  } finally { vi.useRealTimers(); }
});

it('compares every copy across slices and retries changed spacing only after exact recovery fails (#766)', async () => {
  const middle = Array.from({ length: 2200 }, (_, i) => `Other sentence ${i}.`);
  const layout = paper('First.', 'A fine day.', ...middle, 'A fine day. Later.', 'Some  rain.');
  const list = segmentNarration(layout.blocks, layout.language);
  const rendered = { spine: 1, reported: new Set([0]) };
  const resolve = async (place: ReadingPlace) => {
    const pending = resolveResume(place, list, layout.blocks, rendered, new AbortController().signal);
    await vi.runAllTimersAsync();
    return pending;
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    expect(await resolve(saved(0, 'A fine day.'))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
    expect(await resolve(saved(0, 'A fine day.', '', ' Later.')))
      .toMatchObject({ outcome: 'resumed', agreement: 'exact', utterance: 2202 });
    expect(await resolve(saved(0, 'Some rain.')))
      .toMatchObject({ outcome: 'resumed', agreement: 'aligned', utterance: 2204 });
  } finally { vi.useRealTimers(); }
});

function repaired(...lines: string[]) {
  return buildPdfLayout({ outline: [], pages: lines.map(text => ({
    text, originalText: text.replace(/[ﬁﬂ]/gu, ' '), width: 400, height: 600, label: '', lines: [],
  })) });
}

it('verifies an older PDFKit blank at its own Locator before another literal copy (#696)', () => {
  const old = roundTrip(saved(0, 'A pro le is printed.'));
  const layout = repaired('A proﬁle is printed.', 'A pro le is printed.');
  expect(resolve(layout, old)).toMatchObject({ ...resumed, utterance: 0, moved: null });
  expect(pdfReadingPercentage(layout, old)).toBe(0);
  expect(resolve(layout, saved(8, old.anchor.exact))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  expect(resolve(layout, saved(8, 'A proﬁle is printed.'))).toMatchObject({ ...resumed, utterance: 0 });
  expect(resolve(repaired('A proﬁle is painted.'), old)).toMatchObject({ outcome: 'lost' });
  expect(resolve(paper('A proﬁle is printed.'), old)).toMatchObject({ outcome: 'lost' });
});

it('ranks all copies within a repaired Block and only counts an unchanged hit once', () => {
  const layout = repaired('A proﬁle is printed. A pro le is printed. Done.');
  const old = 'A pro le is printed.';
  expect(resolve(layout, saved(0, old))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  expect(resolve(layout, saved(0, old, '', ' ' + old))).toMatchObject({ ...resumed, utterance: 0 });
  expect(resolve(layout, saved(0, old, old + ' ', ' Done.'))).toMatchObject(resumed);
  expect(resolve(layout, saved(0, 'Done.'))).toMatchObject({ ...resumed, utterance: 2 });
});

it('checks the original spelling across rejoined Blocks, including the outer context', () => {
  const layout = repaired('A proﬁle', '', 'of a reﬂection. Lilies.', 'A proﬁle', '', 'of a reﬂection. Roses.');
  const old = saved(8, 'A pro le of a re ection.', '', ' Roses.');
  expect(resolve(layout, old)).toMatchObject({ ...resumed, utterance: 2 });
  expect(resolve(layout, saved(8, old.anchor.exact))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
});

it('checks the complete continuation at the original PDF Locator and after a regrouping (#682)', () => {
  const place = roundTrip(saved(2, 'The wind was light.'));
  expect(resolve(winds, place)).toMatchObject({ ...resumed, moved: null });
  expect(pdfReadingPercentage(winds, place)).toBe(52);
  expect(resolve(paper('The wind was strong.', 'The wind was light.'), place))
    .toMatchObject({ ...resumed, moved: 'locator-did-not-resolve' });
  expect(resolve(winds, saved(9, 'The wind was light.'))).toMatchObject({ ...resumed, moved: 'locator-did-not-resolve' });
  expect(resolve(winds, saved(0, 'The wind was light.'))).toMatchObject({ ...resumed, moved: 'text-disagreed' });
});

it('cannot verify a different ending just because enough opening words match', () => {
  const old = roundTrip(saved(0, 'The tall trees outside the station sheltered us from rain.'));
  const revised = paper('The tall trees outside the station sheltered us from', 'sunshine.');
  expect(resolve(revised, old)).toMatchObject({ outcome: 'lost' });
  expect(pdfReadingPercentage(revised, old)).toBeNull();
  const moved = paper('The tall trees outside the station sheltered us from', 'sunshine.',
    'The tall trees outside the station sheltered us from', 'rain.');
  expect(resolve(moved, old)).toMatchObject({ ...resumed, moved: 'text-disagreed' });
});

it('ranks repeated continuations by context on the last page and refuses a tie', () => {
  const repeated = paper('It grew', 'in the', 'shade. A fern.', 'It grew', 'in the', 'shade. A lily.');
  expect(resolve(repeated, saved(9, 'It grew in the shade.', '', ' A lily.')))
    .toMatchObject({ outcome: 'resumed', utterance: 2, agreement: 'exact' });
  const tied = saved(9, 'It grew in the shade.');
  expect(resolve(repeated, tied)).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  expect(pdfReadingPercentage(repeated, tied)).toBeNull();
});

it('does not count the following sentence twice when it supplies continuation context', () => {
  const page = paper('A line starts', 'here. Then it ends.');
  expect(resolve(page, saved(8, 'Then it ends.'))).toMatchObject(resumed);
});

it.each(['The gift was gone. When', 'The gift was gone when'])(
  'checks the full number beyond the context limit for "%s…" (#682)', opening => {
    const place = saved(0, opening + ' they got a key for Room 10');
    // The 32-unit context ends at 10, in the middle of 107.
    const ending = 'was gone. When they got a key for Room 107, they left.';
    const changed = paper('The gift', ending);
    expect(resolve(changed, place)).toMatchObject({ outcome: 'lost' });
    expect(pdfReadingPercentage(changed, place)).toBeNull();
    expect(resolve(paper('The gift', ending, place.anchor.exact), place))
      .toMatchObject({ outcome: 'resumed', utterance: 2, agreement: 'exact', moved: 'text-disagreed' });
  },
);

it('keeps older first-fragment positions and refuses a tied fallback', () => {
  const old = roundTrip(saved(2, 'The wind'));
  expect(resolve(winds, old)).toMatchObject({ ...resumed, moved: null });
  expect(pdfReadingPercentage(winds, old)).toBe(52);
  expect(resolve(winds, saved(7, 'The wind'))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
});

it('does not skip a new word in a continuation, but can still align spacing changes', () => {
  const place = saved(0, 'The wind was light.');
  expect(resolve(paper('The wind', 'was not light.'), place)).toMatchObject({ outcome: 'lost' });
  const spacing = paper('The wind', 'was  light.');
  expect(resolve(spacing, place)).toMatchObject({ outcome: 'resumed', utterance: 0, agreement: 'aligned' });
  expect(pdfReadingPercentage(spacing, place)).toBeNull();
});

it('does not treat stale segmentation as evidence of the words on the page', () => {
  const stale = segmentNarration(winds.blocks, 'en');
  const changed = paper('The wind', 'was strong.', 'The wind', 'was heavy.');
  expect(resolveResume(saved(2, 'The wind was light.'), stale, changed.blocks, { spine: 1, reported: new Set([0]) }))
    .toMatchObject({ outcome: 'lost' });
});

it('keeps UTF-16 offsets before a decomposed accent and does not count a later match twice', () => {
  const page = paper('Cafe\u0301. The cat', 'slept. The cat slept.');
  expect(resolve(page, saved(0, 'The cat slept.'))).toMatchObject(resumed);
  expect(resolve(page, saved(1, 'The cat slept.'))).toMatchObject({ ...resumed, utterance: 2 });
  expect(resolve(page, saved(7, 'The cat slept.'))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
});

it('round-trips an SDT-only block locator and verifies its quotation after Sync', () => {
  const layout = paper('Same words.', 'Same words.');
  layout.blocks[1].cfi = 'pdf:sdt:1:29';
  layout.runs[1] = [];
  const saved = roundTrip(readingPlaceAt(createLocator('pdf', 'pdf:sdt:1:29'), 'Same words.', 0, 11));
  expect(resolve(layout, saved)).toMatchObject({ ...resumed, moved: null });
});

it('measures a verified silent position at the following speech even if the old words are spoken elsewhere', () => {
  const layout = paper('Same words.', 'Final sentence.');
  layout.source.pages.push({ ...layout.source.pages[0] });
  layout.silentRegions = [{ page: 2, start: 0, end: 11, next: { block: 1, offset: 0 } }];
  expect(pdfReadingPercentage(layout, saved(2, 'Same words.'))).toBe(pdfReadingPercentage(layout, saved(1, 'Final sentence.')));
});

it.each(['  ', '\t', '\u00a0'])('ranks desktop PDF quotations across a %j word gap (#1128)', gap => {
  const first = 'Go now.', second = 'Yes. Go' + gap + 'now.';
  const place = desktop(0, first, 'Yes. ');
  const layout = paper(first, second);
  layout.pageSpans = layout.blocks.map(b => [{ page: 0, start: 0, end: b.text.length }]);
  expect(resolve(layout, place)).toMatchObject({ outcome: 'resumed', agreement: 'exact', utterance: 2 });
  expect(resolve(paper(first + ' ' + second), place)).toMatchObject({ outcome: 'resumed', utterance: 2 });
  expect(resolve(layout, desktop(0, first))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  expect(resolve(layout, saved(0, first))).toMatchObject({ outcome: 'resumed', utterance: 0 });
  expect(resolve(paper(first, second), place)).toMatchObject({ outcome: 'resumed', utterance: 0 });
});

it('keeps a skipped PDF occurrence in the desktop whitespace comparison (#1128)', () => {
  const layout = paper('Go now.');
  layout.omittedText = [['Yes. Go  now.']];
  expect(pdfReadingPercentage(layout, desktop(0, 'Go now.', 'Yes. '))).toBeNull();
  expect(pdfReadingPercentage(layout, desktop(0, 'Go now.'))).toBeNull();
});

it('maps the normalized PDF quotation back past long gaps to its original page and Utterance (#1128)', () => {
  const before = 'First.' + ' '.repeat(50) + 'Cafe\u0301. ';
  const layout = paper(before + 'Go  now. Last.');
  layout.pageSpans = [[{ page: 0, start: 0, end: before.length }, { page: 1, start: before.length, end: layout.blocks[0].text.length }]];
  expect(resolve(layout, desktop(1, 'Go now.'))).toMatchObject({ outcome: 'resumed', agreement: 'exact', utterance: 2 });
  expect(resolve(layout, desktop(0, 'Go now.'))).toMatchObject({ outcome: 'lost' });
  expect(resolve(layout, desktop(1, 'Go no'))).toMatchObject({ outcome: 'lost' });
});

it.each(['A  bird  flew  to  the  oak  tree  now.', 'Cafe\u0301 '.repeat(9).trim() + '.'])(
  'includes the full PDF continuation after source text longer than its shared spelling (#1135)', middle => {
    const exact = 'Go. ' + middle.normalize('NFC').replace(/\s+/gu, ' ') + ' Hi.';
    const layout = paper('First.', 'Go.', middle, 'Hi.');
    expect(resolve(layout, desktop(1, exact))).toMatchObject({ outcome: 'resumed', agreement: 'exact', utterance: 1 });
    expect(resolve(layout, desktop(0, exact))).toMatchObject({ outcome: 'lost' });
    expect(resolve(paper('Go.', middle, 'Bye.'), desktop(0, exact))).toMatchObject({ outcome: 'lost' });
  },
);

it('keeps checking consecutive words beyond punctuation in the continuation (#1135)', () => {
  const layout = paper('Go.', 'A — — — — — bird.', 'Hi.');
  expect(resolve(layout, desktop(0, 'Go. A bird. Hi.'))).toMatchObject({ outcome: 'resumed', agreement: 'aligned', utterance: 0 });
  expect(resolve(layout, desktop(0, 'Go. A bird. Bye.'))).toMatchObject({ outcome: 'lost' });
});

it('checks the last PDF Block before awarding a repeated quotation to the other column (#1135)', () => {
  const quote = 'Start. New road. Hi.';
  const layout = paper('First. ' + quote, 'Yes. Start.', 'New                         road.', 'Hi.');
  layout.pageSpans = layout.blocks.map(b => [{ page: 0, start: 0, end: b.text.length }]);
  expect(resolve(layout, desktop(0, quote, 'Yes. '))).toMatchObject({ outcome: 'resumed', utterance: 5 });
  expect(resolve(layout, desktop(0, quote))).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
});
