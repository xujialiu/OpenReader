import { pdfPlan } from '../../src/offline/pdf-plan';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSdtPdfLayout } from '../../src/core/document/pdf-sdt';
import { sdtFixture } from './pdf-sdt-fixture';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../src/core/document/pdf-layout';
import type { PdfPage, PdfSource } from '../../src/core/document/pdf';
import { measurePdfHighlight, passageFor, selectionOrder, selectionRanges } from '../../src/core/document/pdf-passage';
import { createLocator, readingPositionAt, type DocumentId, type LibraryEntry } from '../../src/core/document';
import { isCarried, parsePositionsFile, serializePositionsFile, usableItems } from '../../src/core/sync/positions-file';
import { itemsOf, planAdoption, samePlace } from '../../src/app/sync-items';
import { resolveResume, speakMessage } from '../../src/renderer/cursor';
import { PdfReader, skippedPages } from '../../src/renderer/pdf-reader';
import { type WebViewMessage, readWebViewMessage } from '../../src/renderer/messages';
import { segmentDocument } from '../../src/app/segment';
import { pdfNavigation } from '../../src/app/pdf-navigation';
import { contentsOf } from '../../src/core/document/contents';

function page(text: string): PdfPage {
  return { text, width: 500, height: 600, label: '', lines: text.length ?
    [{ start: 0, end: text.length, x: 50, y: 130, width: 390, height: 17 }] : [] };
}
const report: PdfSource = {
  pages: [page('First paragraph.'), page(''), page('An example continues'), page('over a page. Next sentence.')],
  outline: [{ title: 'Opening', page: 0, depth: 0 }, { title: 'Example', page: 2, depth: 1 }],
};

function mounted(source = report) {
  const reader = new PdfReader();
  const layout = buildPdfLayout(source);
  const utterances = segmentDocument(layout.blocks, layout.language);
  const messages: WebViewMessage[] = [];
  const notices: number[][] = [];
  const command = vi.fn(async (_: string) => {});
  reader.attach({ command }, layout, 0, message => {
    expect(readWebViewMessage(message)).not.toBeNull();
    messages.push(message);
  }, () => {}, list => notices.push(list), error => { throw new Error(error); });
  function speak(utterance: number) {
    const message = speakMessage({ utterance, duration: 2, rate: 1, words: null },
      utterances, layout.blocks.map(b => b.id), { reveal: false, recover: true })!;
    reader.send(message);
    return message;
  }
  const latest = () => JSON.parse(command.mock.calls.at(-1)![0]);
  return { layout, reader, utterances, messages, notices, speak, command, latest };
}

afterEach(() => vi.useRealTimers());

describe('Reading the original PDF', () => {
  it('uses the same utterance for both halves and starts at the viewed page', () => {
    const { reader, utterances, messages, notices, speak, latest } = mounted();
    expect(utterances.map(u => u.text)).toEqual(['First paragraph.', 'An example continues over a page.', 'Next sentence.']);
    reader.event({ kind: 'page', page: 3 });
    expect(reader.firstOnPage(utterances)).toBe(1);
    reader.event({ kind: 'tap', page: 3, offset: 3, x: 85, y: 125 });
    expect(messages.at(-1)).toMatchObject({ type: 'openreader:tap', block: 'b1' });
    reader.event({ kind: 'page', page: 0 });
    expect(reader.firstOnPage(utterances)).toBe(0);
    speak(0); speak(1);
    expect(latest().sentence.map((r: {page:number}) => r.page)).toEqual([2,3]);
    expect(notices).toEqual([[1]]);
    expect(skippedPages([1,2,3,5])).toBe('Skipped pages 2–4, 6');
    reader.event({ kind: 'browse' });
    speak(2);
    expect(latest().follow).toBe(false);
    reader.send({ kind: 'return' });
    expect(latest().follow).toBe(true);
    reader.detach();
  });

  it('uses only supplied word boundaries, corrects from the audio clock and holds on pause', () => {
    vi.useFakeTimers();
    const { reader, layout, speak, latest, command } = mounted();
    const cue = speak(1);
    const [first, second] = cue.utteranceRanges;
    const a = { ...first, end: first.start + 2 };
    const b = second ?? { ...first, start: first.start + 'An example continues '.length };
    reader.send({ ...cue, words: [{ atMs: 0, ranges: [a] }, { atMs: 800, ranges: [b] }] });
    expect(latest().word[0].page).toBe(2);
    vi.advanceTimersByTime(400);
    expect(latest().word[0].page).toBe(2);
    reader.send({ kind: 'correct', utterance: 1, elapsedMs: 810, word: 1, hold: false });
    expect(latest().word[0].page).toBe(3);
    reader.send({ ...cue, words: [{ atMs: 0, ranges: [a] }, { atMs: 800, ranges: [b] }] });
    reader.send({ kind: 'hold' });
    const count = command.mock.calls.length;
    vi.advanceTimersByTime(2000);
    expect(command).toHaveBeenCalledTimes(count);
    expect(pdfRanges(layout, 1, 0, 2)[0]).toMatchObject({ page: 2, end: 2 });
    reader.detach();
  });

  it('keeps Contents and physical page jumps distinct, without selecting a sentence', () => {
    const { reader, latest, messages } = mounted();
    const contents = contentsOf(pdfNavigation(report), ['document.pdf']);
    expect(contents.rows.map(row => [row.depth, row.fragment, row.target])).toEqual([[0, 'h0', 0], [1, 'h1', 0]]);
    reader.goToLocation('document.pdf#h1');
    expect(latest().page).toBe(2);
    reader.goToLocation('document.pdf#p1');
    expect(latest().page).toBe(1);
    expect(messages.some(m => m.type === 'openreader:tap')).toBe(false);
  });

  it('retains a single selection across pages and joins only overlapping marks', () => {
    const { reader, layout, messages, latest } = mounted();
    const ranges = [{ page: 2, start: 11, end: 20 }, { page: 3, start: 0, end: 4 }];
    const passage = passageFor(layout, ranges)!;
    expect(passage.text).toBe('continues\nover');
    expect(selectionRanges(passage.cfi)).toEqual(ranges);
    reader.event({ kind: 'selection', ranges, top: 12, bottom: 104 });
    expect(messages.at(-1)).toMatchObject({ type: 'openreader:selection', location: passage });
    const mark = { ...passage, id: 1, colour: 'blue' as const, hasNote: true };
    reader.send({ kind: 'savedHighlights', marks: [mark] });
    expect(latest().marks[0].ranges).toEqual(ranges);
    reader.event({ kind: 'tap', page: 3, offset: 1, x: 2, y: 4 });
    expect(messages.at(-1)).toMatchObject({ tappedMark: 'note', location: { inside: 1 } });
    const extra = passageFor(layout, [{ page: 3, start: 2, end: 6 }])!;
    const union = measurePdfHighlight(layout, extra, [mark])!;
    expect(union.passage.text).toBe('continues\nover a');
    expect(union.members).toEqual([{ id: 1, cfi: passage.cfi }]);
    expect(measurePdfHighlight(layout, extra, [{ ...mark, text: 'changed' }])).toBeNull();
  });
});

it('resumes the right copy on another OpenReader device while carrying reserved PDF records', () => {
  const { layout, utterances } = mounted({ pages: [page('Repeated words.'), page('Repeated words.')], outline: [] });
  const stamp = { at: 100, device: 'iPhone' };
  const entry: LibraryEntry = {
    id: ('sha256:' + 'a'.repeat(64)) as DocumentId, title: 'Paper', format: 'pdf', publicationId: null,
    publicationIdSource: 'none', stamp, position: readingPositionAt(createLocator('pdf', layout.blocks[1].cfi),
      layout.blocks[1].text, 0, layout.blocks[1].text.length, stamp),
  };
  const [row] = itemsOf([entry], 'iPhone');
  expect(row.format).toBe('openreader-pdf-v1');
  const parsed = parsePositionsFile(serializePositionsFile([row]));
  if (!parsed.ok) throw new Error(parsed.reason);
  const adopted = planAdoption([{ ...entry, position: null }], usableItems(parsed.items));
  const place = adopted.entries[0].position!;
  expect(samePlace(place, entry.position!, 'pdf')).toBe(true);
  expect(resolveResume(place, utterances, layout.blocks, { reported: new Set([0]), spine: 1 }))
    .toMatchObject({ outcome: 'resumed', utterance: 1, moved: null });
  for (const unknown of [{ ...row, format: 'pdf' }, { ...row, locator: 'pdf:1:-1:4' }]) {
    const result = parsePositionsFile(serializePositionsFile([unknown]));
    expect(result.ok && isCarried(result.items[0])).toBe(true);
  }
});

it('orders a Saved Highlight by column after a merge and skips running matter between pages', () => {
  const texts = ['Journal', 'The start', 'right side.', 'of the', 'Other words.', '1'];
  function sheet(n: number) {
    const cells = [...texts.slice(0, -1), String(n)];
    const text = cells.join('\n');
    let offset = 0;
    const lines = cells.map((cell, i) => {
      const start = offset;
      offset += cell.length + 1;
      return { start, end: start + cell.length, height: 14, width: 170,
        x: [2, 4].includes(i) ? 280 : 32, y: [12, 150, 150, 171, 171, 580][i] };
    });
    return { ...page(text), lines };
  }
  const source = { pages: [sheet(1), sheet(2)], outline: [] };
  const layout = buildPdfLayout(source);
  const [first, second] = selectionOrder(source);
  const excerpt = (ranges: typeof first) => passageFor(layout, ranges)!;
  expect(excerpt([...first, ...second]).text).toBe('The start\nof the\nright side.\nOther words.\nThe start\nof the\nright side.\nOther words.');
  const saved = { ...excerpt(first.slice(1, 3)), id: 4, colour: 'blue' as const, hasNote: true };
  const union = measurePdfHighlight(layout, excerpt(first.slice(0, 2)), [saved])!;
  expect(union.passage.text).toBe('The start\nof the\nright side.');
  expect(selectionRanges(union.passage.cfi)).toEqual(first.slice(0, 3));
});

it('keeps page-only SDT speech in Download and starts at the complete Utterance on its continuation page', () => {
  const layout = buildPdfLayout({ outline: [], pages: ['Start here', 'and finish. Later.'].map(text => ({
    text, lines: [], label: '', width: 500, height: 600,
  })) });
  const text = 'Start here and finish. Later.';
  layout.blocks = [{ ...layout.blocks[0], id: 'b0', cfi: 'pdf:sdt:0:7', text }];
  layout.pages = [[0, 1]];
  layout.pageSpans = [[{ page: 0, start: 0, end: 10 }, { page: 1, start: 11, end: text.length }]];
  layout.runs = [[]];
  const reader = new PdfReader();
  reader.attach({ command: async () => {} }, layout, 1, () => {}, () => {}, () => {}, () => {});
  expect(reader.firstOnPage(segmentDocument(layout.blocks, 'en'))).toBe(0);
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
    ['Start here and finish.'], ['Start here and finish.', 'Later.'],
  ]);
  reader.detach();
});

it('finds the caption back on an earlier physical page after a cross-page continuation', () => {
  const first = page('The journey continued');
  const title = 'Table of travel times.';
  for (const [text, y] of [[title, 290], ['42 minutes', 308]] as const) {
    const start = first.text.length + 1;
    first.text += '\n' + text;
    first.lines.push({ start, end: start + text.length, x: 50, y, width: 180, height: 16 });
  }
  const source = { outline: [], pages: [first, page('A separate observation.'), page('across the bay.')] };
  const structure = JSON.parse(sdtFixture(source, [[0, 4]]));
  structure.content[1].type = 'caption';
  structure.content[2].type = 'table';
  const layout = buildSdtPdfLayout(source, structure);
  const utterances = segmentDocument(layout.blocks, layout.language);
  expect(utterances.map(u => u.text)).toEqual(['The journey continued across the bay.', title, 'A separate observation.']);
  expect(layout.pages).toEqual([[0], [2], [0], [1]]);
  const offset = first.lines[1].start + 2;
  expect(pdfHit(layout, 0, offset)).toEqual({ block: 2, offset: 2 });
  const reader = new PdfReader(), messages: WebViewMessage[] = [];
  const notice = vi.fn();
  reader.attach({ command: async () => {} }, layout, 0, m => messages.push(m), () => {}, notice, () => {});
  reader.send({ kind: 'contentsPlace', request: 1 });
  reader.event({ kind: 'place', request: 1, page: 0, bounds: { x: 0, y: 285, width: 500, height: 22 } });
  expect(messages.at(-1)).toMatchObject({ place: { sectionIndex: 0, block: 2 } });
  reader.event({ kind: 'tap', page: 0, offset, x: 60, y: 294 });
  expect(messages.at(-1)).toMatchObject({ type: 'openreader:tap', block: layout.blocks[2].id, offset: 2 });
  reader.event({ kind: 'page', page: 1 });
  expect(reader.firstOnPage(utterances)).toBe(2);
  reader.event({ kind: 'page', page: 2 });
  expect(reader.firstOnPage(utterances)).toBe(0);
  reader.send(speakMessage({ utterance: 0, duration: 1, rate: 1, words: null }, utterances,
    layout.blocks.map(b => b.id), { reveal: true, recover: true })!);
  expect(notice).not.toHaveBeenCalled();
  reader.detach();
});
