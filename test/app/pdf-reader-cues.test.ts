import { afterEach, expect, it, vi } from 'vitest';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { pdfNarration } from '../../src/core/document/pdf-narration';
import { buildSdtPdfLayout } from '../../src/core/document/pdf-sdt';
import { speakMessage } from '../../src/renderer/cursor';
import { type SpeakMessage, type WebViewMessage } from '../../src/renderer/messages';
import { PdfReader, skippedPages } from '../../src/renderer/pdf-reader';

afterEach(() => vi.useRealTimers());

it('paints the full wrapped sentence when SDT retains a verified private glyph (#770)', () => {
  vi.useFakeTimers();
  const first = 'Swifts nest. Swifts', second = 'o\ue01cen fly.';
  const text = first + '\n' + second, next = first.length + 1;
  const page = { text, width: 400, height: 600, label: '', expansions: [{ at: next + 1, text: 'ft' }],
    lines: [first, second].map((line, i) => ({
      start: i ? next : 0, end: i ? text.length : first.length, x: 40, y: 90 + 14 * i, width: 140, height: 14,
    })) };
  const layout = buildSdtPdfLayout({ pages: [page], outline: [] }, {
    schemaVersion: '1.2.0', metadata: {}, catalog: { pages: [{ viewRect: [0, 0, 400, 600] }] },
    content: [{ type: 'paragraph', anchor: { pageRects: [[0, 40, 482, 180, 510]] },
      content: [{ text: first + ' ' + second }] }],
  });
  const reader = new PdfReader(), received: WebViewMessage[] = [];
  const command = vi.fn(async (_json: string) => {});
  reader.attach({ command }, layout, 0, m => received.push(m), () => {}, () => {}, () => {});
  const us = pdfNarration(layout.blocks, 'en');
  const opening = first.lastIndexOf('Swifts');
  const range = (start: number, end: number) => ({ page: 0, start, end });
  const sentence = [range(opening, first.length), range(next, text.length)];
  const words = [[0, 6], [7, 12], [13, 16]].map(([charStart, charEnd], i) =>
    ({ start: i / 10, end: (i + 1) / 10, charStart, charEnd }));
  const cue = speakMessage({ utterance: 1, rate: 1, duration: 1, words }, us, ['b0'], { reveal: false })!;
  const paint = () => command.mock.calls.map(([json]) => JSON.parse(json)).filter(m => m.kind === 'paint').at(-1);
  reader.send({ ...cue, words: null });
  expect(paint()).toMatchObject({ sentence, word: [] });
  reader.send(cue);
  reader.send({ kind: 'hold' });
  vi.advanceTimersByTime(250);
  expect(paint()).toMatchObject({ sentence, word: [sentence[0]] });
  reader.send(cue);
  vi.advanceTimersByTime(110);
  expect(paint()).toMatchObject({ sentence, word: [range(next, next + 4)] });
  vi.advanceTimersByTime(100);
  expect(paint()).toMatchObject({ sentence, word: [range(next + 5, text.length - 1)] });
  for (const [offset, expected] of [[0, 0], [opening, opening], [next + 1, next + 1], [next + 5, next + 6]]) {
    reader.event({ kind: 'tap', page: 0, offset, x: 0, y: 0 });
    expect(received.at(-1)).toMatchObject({ block: 'b0', offset: expected });
  }
  reader.detach();
});

function mounted(rows = ['The word begins.']) {
  const reader = new PdfReader();
  const text = rows.join('\n');
  let start = 0;
  const lines = rows.map((row, i) => {
    const end = start + row.length;
    const line = { start, end, x: 40, y: 90 + i * 14, width: 260, height: 14 };
    start = end + 1;
    return line;
  });
  const layout = buildPdfLayout({
    pages: [{ label: '', text, width: 480, height: 800, lines }],
    outline: [],
  });
  const command = vi.fn(async (_json: string) => {});
  const received: WebViewMessage[] = [];
  reader.attach({ command }, layout, 0, m => received.push(m), () => {}, () => {}, () => {});
  const cue: SpeakMessage = {
    kind: 'speak', utterance: 0, reveal: false, recover: true, durationMs: 1000,
    utteranceRanges: [{ block: 'b0', start: 0, end: layout.blocks[0].text.length, text: layout.blocks[0].text }],
    words: [{ atMs: 100, ranges: [{ block: 'b0', start: 0, end: 3 }] }],
  };
  return { reader, cue, received, command, latest: () => JSON.parse(command.mock.calls.at(-1)![0]) };
}

it('paints discretionary hyphens inside a word and at a wrap while skipping citations (#742)', () => {
  const first = 'The ret\u00adi\u00adnal lay\u00ad';
  const second = 'ers[12] align.';
  const { reader, cue, latest } = mounted([first, second]);
  expect(cue.utteranceRanges[0].text).toBe('The retinal layers align.');
  const range = (start: number, end: number) => ({ page: 0, start, end });
  const nextLine = first.length + 1;
  const sentence = [range(0, first.length), range(nextLine, nextLine + 3),
    range(nextLine + second.indexOf('align'), nextLine + second.length)];
  function paint(word: string) {
    const start = cue.utteranceRanges[0].text.indexOf(word);
    reader.send({ ...cue, words: [{ atMs: 0, ranges: [{ block: 'b0', start, end: start + word.length }] }] });
    return latest();
  }
  expect(paint('retinal')).toMatchObject({ sentence, word: [range(4, first.indexOf(' lay'))] });
  expect(paint('layers')).toMatchObject({ sentence, word: [
    range(first.indexOf('lay'), first.length), range(nextLine, nextLine + 3),
  ] });
  reader.detach();
});

it('counts physical pages and adds distinct PDF labels without duplicating numbers', () => {
  const pages = ['1', 'ii', 'iii', '4', '5', '6', ' 7 ', '1'].map(label =>
    ({ label, text: '', width: 500, height: 600, lines: [] }));
  expect(skippedPages([1], pages)).toBe('Skipped page 2 (ii)');
  expect(skippedPages([0], pages)).toBe('Skipped page 1');
  expect(skippedPages([1, 2, 7], pages)).toBe('Skipped pages 2 (ii)–3 (iii), 8 (1)');
  expect(skippedPages([3, 4, 5, 6], pages)).toBe('Skipped pages 4–7');
});

it('restores the untimed lead-in after an early clock correction and honours a hold', () => {
  vi.useFakeTimers();
  const { reader, cue, latest } = mounted();
  reader.send(cue);
  const initial = latest();
  expect(initial.word).toEqual([]);
  vi.advanceTimersByTime(110);
  expect(latest().word).toEqual([{ page: 0, start: 0, end: 3 }]);
  const correction = { kind: 'correct' as const, elapsedMs: 30, utterance: 0, word: -1, hold: false };
  reader.send({ ...correction, utterance: 1 });
  expect(latest().word).toHaveLength(1);
  reader.send(correction);
  expect(latest()).toEqual(initial);
  vi.advanceTimersByTime(70);
  expect(latest().word).toHaveLength(1);
  reader.send({ ...correction, hold: true });
  vi.advanceTimersByTime(500);
  expect(latest()).toEqual(initial);
  reader.detach();
});

it('returns to the verified Utterance for a timing without a source range', () => {
  vi.useFakeTimers();
  const { reader, cue, latest } = mounted();
  reader.send({ ...cue, words: [...cue.words!, { atMs: 200, ranges: [] }] });
  vi.advanceTimersByTime(220);
  expect(latest()).toMatchObject({ sentence: [{ page: 0, start: 0, end: 16 }], word: [] });
  reader.detach();
});

it('moves an active PDF cue when Line Position changes and leaves Browsing alone', () => {
  const { reader, cue, latest, command } = mounted();
  reader.send({ ...cue, words: null });
  reader.send({ kind: 'following', linePosition: 0.8, scrolling: 'line' });
  expect(latest()).toMatchObject({ kind: 'paint', follow: true, linePosition: 0.8 });
  reader.event({ kind: 'browse' });
  const count = command.mock.calls.length;
  reader.send({ kind: 'following', linePosition: 0.2, scrolling: 'line' });
  expect(command.mock.calls).toHaveLength(count);
  reader.send({ kind: 'return' });
  expect(latest()).toMatchObject({ kind: 'paint', follow: true, linePosition: 0.2 });
  reader.detach();
});

it.each(['press', 'mark'])('holds Following through a PDF lookup opened by %s and returns to the current word (#891)', kind => {
  vi.useFakeTimers();
  const { reader, cue, latest, command, received } = mounted();
  const select = { kind: 'selection' as const, ranges: [{ page: 0, start: 0, end: 3 }], top: 0, bottom: 10 };
  reader.send({ kind: 'lookup', enabled: true });
  reader.send({ ...cue, words: null });
  if (kind === 'mark') {
    reader.send({ kind: 'savedHighlights', marks: [{ id: 1, section: 0, cfi: 'pdf-selection:1:0.0.3',
      text: 'The', colour: 'yellow', hasNote: false }] });
    reader.event({ kind: 'tap', page: 0, offset: 1, x: 50, y: 95 });
  } else reader.event(select);
  const paints = () => command.mock.calls.map(([json]) => JSON.parse(json)).filter(c => c.kind === 'paint');
  expect(paints().at(-1)).toMatchObject({ follow: false });
  reader.send({ ...cue, utterance: 1, reveal: true });
  reader.event({ ...select, adjusted: true });
  reader.send({ ...cue, utterance: 2 });
  vi.advanceTimersByTime(120);
  expect(paints().slice(1).every(c => !c.follow && c.request === undefined)).toBe(true);
  expect(latest().word).toHaveLength(1);
  reader.send({ kind: 'lookup', close: true, resumeFollow: true });
  expect(received.at(-1)).toMatchObject({ following: true });
  expect(latest()).toMatchObject({ kind: 'paint', follow: true, word: [{ page: 0, start: 0, end: 3 }] });
  reader.detach();
});

it.each(['prior', 'paused drag', 'paused still'])('restores the PDF Browsing state on lookup dismissal (%s) (#891)', action => {
  const { reader, cue, latest, command } = mounted();
  if (action === 'prior') reader.event({ kind: 'browse' });
  reader.send({ ...cue, words: null });
  const request = latest().request;
  reader.event({ kind: 'selection', ranges: [{ page: 0, start: 0, end: 3 }], top: 2, bottom: 5 });
  if (action === 'paused drag') reader.event({ kind: 'browse' });
  if (action === 'prior') {
    expect(request).toEqual(expect.any(Number));
    reader.event({ kind: 'recover', request });
  }
  expect(reader.browsing).toBe(true);
  reader.send({ kind: 'lookup', close: true, resumeFollow: action === 'prior' });
  expect(reader.browsing).toBe(action !== 'paused still');
  expect(command.mock.calls.map(([json]) => JSON.parse(json)).filter(c => c.follow)).toHaveLength(action === 'prior' ? 0 : 1);
  reader.detach();
});

it('asks once at a new sentence and resumes only when its beginning is visible', () => {
  vi.useFakeTimers();
  const { reader, cue, latest, received } = mounted();
  reader.event({ kind: 'browse' });
  reader.send(cue);
  const first = latest();
  expect(first).toMatchObject({ kind: 'paint', follow: false, request: expect.any(Number) });
  vi.advanceTimersByTime(120);
  expect(latest().request).toBeUndefined();
  expect(latest().follow).toBe(false);
  reader.event({ kind: 'recover', request: first.request });
  expect(received.at(-1)).toMatchObject({ following: true });
  expect(latest()).toMatchObject({ follow: true, word: [{ page: 0, start: 0, end: 3 }] });
  reader.event({ kind: 'browse' });
  reader.send(cue); // Speed change within the same sentence.
  expect(latest().request).toBeUndefined();
  reader.detach();
});

it.each(['drag', 'hold', 'clear', 'new cue'])('ignores a delayed visible reply after %s', action => {
  const { reader, cue, latest, received } = mounted();
  reader.event({ kind: 'browse' });
  reader.send({ ...cue, words: null });
  const request = latest().request;
  expect(request).toEqual(expect.any(Number));
  if (action === 'drag') reader.event({ kind: 'browse' });
  if (action === 'hold') reader.send({ kind: 'hold' });
  if (action === 'clear') reader.send({ kind: 'clear' });
  if (action === 'new cue') reader.send({ ...cue, utterance: 1, words: null });
  reader.event({ kind: 'recover', request });
  expect(received.at(-1)).toMatchObject({ following: false });
  expect(latest().follow).toBe(false);
  reader.detach();
});

it('measures only a timed word in Continuous and updates live without leaving Browsing', () => {
  const { reader, cue, latest } = mounted();
  const continuous = { kind: 'following', linePosition: 0.5, scrolling: 'continuous' } as const;
  const timed = { ...cue, words: [{ atMs: 0, ranges: [{ block: 'b0', start: 4, end: 8 }] }] };
  reader.send(timed);
  expect(latest().line).toBeUndefined();
  reader.send(continuous);
  expect(latest().line).toEqual({ page: 0, start: 0, end: 16 });
  reader.send({ kind: 'hold' });
  expect(latest()).toEqual({ kind: 'hold' });
  reader.send({ ...cue, words: null });
  expect(latest().line).toBeUndefined();
  reader.send(timed);
  reader.send({ ...continuous, scrolling: 'line' });
  expect(latest().line).toBeUndefined();
  reader.event({ kind: 'browse' });
  reader.send(continuous);
  reader.send(timed);
  expect(latest().line).toBeUndefined();
  expect(latest().follow).toBe(false);
  reader.detach();
});

it.each([
  { on: true, linksAsText: true },
  { on: true, linksAsText: false },
  { on: false, linksAsText: true },
  { on: false, linksAsText: false },
])('separates swipe lock $on from PDF text-link handling $linksAsText', ({ on, linksAsText }) => {
  const { reader, latest } = mounted();
  reader.send({ kind: 'followOnly', on, linksAsText });
  expect(latest()).toEqual({ kind: 'lock', locked: on, linksAsText });
  reader.detach();
});

it.each([true, false])('clears an ambiguous occurrence and resumes on the next verified word, following=%s', following => {
  vi.useFakeTimers();
  const { reader, command, cue } = mounted();
  const pages = ['First', 'Echo Echo', 'Last'].map(text => ({ text, width: 500, height: 600, label: '', lines: [] }));
  const text = 'First Echo Last';
  const block = { text, section: 'document.pdf', sectionIndex: 0, role: 'paragraph' as const, id: 'b0', cfi: 'pdf:sdt:0:0' };
  reader.attach({ command }, {
    blocks: [block], runs: [[{ page: 0, start: 0, end: 5, offset: 0 }, { page: 2, start: 0, end: 4, offset: 11 }]],
    pages: [[0, 1, 2]], pageSpans: [[{ page: 0, start: 0, end: 5 }, { page: 1, start: 6, end: 10 },
      { page: 2, start: 11, end: 15 }]], source: { pages, outline: [] }, anchors: new Map(), language: 'en',
  }, 0, () => {}, () => {}, () => {}, () => {});
  if (!following) reader.event({ kind: 'browse' });
  const range = (start: number, end: number) => ({ block: 'b0', start, end });
  reader.send({ ...cue, utteranceRanges: [{ ...range(0, 15), text }], words: [
    { atMs: 0, ranges: [range(0, 5)] }, { atMs: 100, ranges: [range(6, 10)] }, { atMs: 200, ranges: [range(11, 15)] },
  ] });
  const sent = () => command.mock.calls.map(([json]) => JSON.parse(json));
  const paint = () => sent().filter(c => c.kind === 'paint').at(-1);
  expect(paint()).toMatchObject({ sentence: [], word: [{ page: 0, start: 0, end: 5 }], follow: following });
  vi.advanceTimersByTime(110);
  expect(paint()).toMatchObject({ sentence: [], word: [] });
  expect(sent().filter(c => c.kind === 'go')).toEqual(following ? [{ kind: 'go', page: 1 }] : []);
  vi.advanceTimersByTime(100);
  expect(paint()).toMatchObject({ sentence: [], word: [{ page: 2, start: 0, end: 4 }], follow: following });
  reader.detach();
});
