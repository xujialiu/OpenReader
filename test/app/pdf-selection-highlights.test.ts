import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import type { HighlightTab } from '../../src/app/lookup-drawer';
import { exportPdf } from '../../src/app/pdf';
import { SavedHighlights } from '../../src/app/saved-highlights';
import { colourHighlight, joinHighlights, readHighlights, removeHighlights, restoreHighlight,
  saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import { useLookup, type LookupHandle } from '../../src/app/use-lookup';
import { DEFAULT_LOOKUP } from '../../src/translation/settings';
import { EMPTY_CONTENTS } from '../../src/core/document/contents';
import type { PdfRange, PdfSource } from '../../src/core/document/pdf';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { measurePdfHighlight, passageFor, selectionOrder, selectionRanges } from '../../src/core/document/pdf-passage';
import { highlightPaintMark, type Passage } from '../../src/core/document/saved-highlight';
import { SELECTION_MESSAGE, type SelectionMessage } from '../../src/renderer/messages';
import { PdfReader } from '../../src/renderer/pdf-reader';
import { useReaderBridge, type ReaderBridge } from '../../src/renderer/reader-bridge';

const native = vi.hoisted(() => ({ extract: vi.fn(), annotate: vi.fn() }));
vi.mock('expo', () => ({ requireNativeModule: () => native }));
vi.mock('@epubjs-react-native/core', () => ({ useReader: () => ({ changeTheme() {} }) }));
vi.mock('expo-file-system', () => ({}));
vi.mock('../../modules/open-reader-offline', () => ({}));
vi.mock('../../src/app/library', () => ({}));
vi.mock('react-native', () => ({ Alert: { alert: vi.fn() }, Pressable: 'Pressable', View: 'View', ScrollView: 'ScrollView', Text: 'Text',
  AppState: { addEventListener: () => ({ remove() {} }) },
  StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('../../src/app/consent', () => ({
  consent: { again() {}, ensure: async () => true }, lookupRecipient: () => ({ key: 'test' }),
}));
vi.mock('../../src/keys/store', () => ({}));
vi.mock('../../src/translation/services', () => ({ lookup: async () => ({ source: 'test', text: 'result' }) }));
vi.mock('../../src/translation/pronunciation-audio', () => ({}));
vi.mock('react-native-gesture-handler', () => ({}));
vi.mock('../../src/app/use-sweep', () => ({}));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/controls', () => ({ INK: {} }));
vi.mock('../../src/app/drawer', () => ({ DrawerFooter: 'DrawerFooter' }));
vi.mock('../../src/app/selection-button', () => ({}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function sheet(rows: string[]) {
  let next = 0;
  return { text: rows.join('\n'), label: '', width: 500, height: 700, lines: rows.map((row, i) => {
    const start = next;
    next += row.length + 1;
    return { start, end: next - 1, x: 40, y: 120 + 55 * i, width: 200, height: 13 };
  }) };
}

const source: PdfSource = { outline: [], pages: [
  sheet(['Opening line.', 'Later prose ends.', 'More words here.', 'References',
    '[1] North. Example journal. 2020.', '[2] South. Example journal. 2021.']),
] };
const layout = buildPdfLayout(source);
const [order] = selectionOrder(source);
const at = (...ranges: PdfRange[]) => passageFor(layout, ranges)!;

it.each([true, false])('keeps both PDF Notes after a fresh press with Highlight open (lookup=%s) (#884)', async enabled => {
  const document = 'fresh-press-' + enabled;
  const first = saveHighlight(document, at(order[0]), 'Page 1', 'pdf-page-0');
  const second = saveHighlight(document, at(order[1]), 'Page 1', 'pdf-page-0');
  saveHighlightNote(document, first, 'First note', 1);
  saveHighlightNote(document, second, 'Second note', 2);
  const reader = new PdfReader();
  let bridge!: ReaderBridge;
  let lookup!: LookupHandle, tab!: HighlightTab, tree!: ReactTestRenderer;
  function Probe() {
    bridge = useReaderBridge({ pdf: reader });
    lookup = useLookup({ ...DEFAULT_LOOKUP, enabled }, {
      bridge, pause() {}, play() {}, carryOn() {}, status: { playing: false },
    }, true, () => {}, () => {});
    return createElement(SavedHighlights, {
      document, bridge, lookup, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen: false,
      renderLookup: value => { tab = value; return null; },
    });
  }
  const release = (range: PdfRange, adjusted = false) => act(async () => {
    const event = { kind: 'selection' as const, ranges: [range], top: 0, bottom: 20, adjusted };
    reader.event(event);
  });
  await act(async () => { tree = create(createElement(Probe)); });
  try {
    reader.attach({ command: async () => {} }, layout, 0, bridge.readerProps.onWebViewMessage,
      () => {}, () => {}, error => { throw new Error(error); });
    await release({ ...order[0], end: 7 });
    if (enabled) await act(async () => tab.onHighlight());
    expect(lookup.selection?.highlight?.id).toBe(first);
    expect(lookup.selection?.text).toBe('Opening line.');
    const session = lookup.selection?.session;
    await release({ ...order[0], end: 7 }, true);
    expect(lookup.selection?.session).toBe(session);
    const before = readHighlights(document);
    expect(before).toMatchObject([{ id: first, text: 'Opening', note: 'First note' }, { id: second, note: 'Second note' }]);
    await release({ ...order[1], end: order[1].start + 5 });
    expect(readHighlights(document)).toEqual(before);
    expect(lookup.selection?.session).not.toBe(session);
    expect(lookup.selection?.highlight?.id).toBe(enabled ? undefined : second);
  } finally {
    await act(async () => tree.unmount());
    reader.detach();
  }
});

it('orders legacy speech Blocks with new marks by page, even before extraction (#705)', () => {
  const id = 'mixed-pages';
  const book = buildPdfLayout({ outline: [], pages: [source.pages[0], sheet(['The next page.'])] });
  const legacy = saveHighlight(id, { ...at(order[2]), block: 2, endBlock: 2 }, 'Page 1', 'pdf-page-0');
  saveHighlightNote(id, legacy, 'Earlier.', 1);
  const later = saveHighlight(id, passageFor(book, selectionOrder(book.source)[1])!, 'Page 2', 'pdf-page-1');
  for (const data of [undefined, book.source]) {
    expect(readHighlights(id, data)).toMatchObject([{ id: legacy, note: 'Earlier.', block: 2 }, { id: later }]);
  }
});

it('orders independent old and new marks within a page by column and then offset (#705)', () => {
  const id = 'mixed-columns';
  const page = sheet(['Right one.', 'Left one.', 'Right two.', 'Left two.', 'Right three.', 'Left three.']);
  page.lines.forEach((line, i) => {
    line.x = i % 2 ? 30 : 270;
    line.y = 100 + Math.floor(i / 2) * 16;
  });
  const book = buildPdfLayout({ outline: [], pages: [page] });
  const range = (i: number) => ({ page: 0, start: page.lines[i].start, end: page.lines[i].end });
  const left = range(5), right = range(0);
  const first = { ...passageFor(book, [{ ...left, end: left.start + 4 }])!, block: 8, endBlock: 8 };
  const a = saveHighlight(id, first, 'Page 1', 'pdf-page-0');
  const b = saveHighlight(id, passageFor(book, [{ ...left, start: left.start + 4 }])!, 'Page 1', 'pdf-page-0');
  const c = saveHighlight(id, passageFor(book, [right])!, 'Page 1', 'pdf-page-0');
  const marks = readHighlights(id, book.source);
  expect(marks.map(mark => mark.id)).toEqual([a, b, c]);
  removeHighlights(id, [marks[0]]);
  restoreHighlight(id, marks[0]);
  expect(readHighlights(id, book.source)).toEqual(marks);
});

async function saveSelection(document: string, selection: Passage, book = layout,
  fresh?: { inside: number | null; highlightOnly: boolean }) {
  let tab!: HighlightTab;
  let tree!: ReactTestRenderer;
  const bridge = {
    setSavedHighlights: vi.fn(),
    measureHighlight(passage, marks, receive) {
      receive(measurePdfHighlight(book, passage, marks));
      return () => {};
    },
  } as Pick<ReaderBridge, 'setSavedHighlights' | 'measureHighlight'>;
  const editHighlight = vi.fn();
  const render = (selected: boolean) => createElement(SavedHighlights, {
    document, bridge: bridge as ReaderBridge, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen: false,
    lookup: { editHighlight, highlightOnly: fresh?.highlightOnly,
      selection: selected ? { location: { ...selection, inside: fresh?.inside ?? null }, adjusted: !fresh } : null } as unknown as LookupHandle,
    renderLookup: value => { tab = value; return selected && fresh?.highlightOnly ? value.highlightContent : null; },
  });
  await act(async () => { tree = create(render(false)); });
  try {
    await act(async () => tree.update(render(true)));
    if (fresh?.highlightOnly) {
      expect(editHighlight).toHaveBeenCalledWith(null, undefined);
      await act(async () => tree.root.findByProps({ accessibilityLabel: 'blue' }).props.onPress());
    } else await act(async () => tab.onHighlight());
  } finally { await act(async () => tree.unmount()); }
}

it('joins older PDF marks using original overlaps even when speech skips the final line (#705)', async () => {
  const id = 'paper-overlap';
  const reference = { ...at(order[4]), block: 0, endBlock: 0, offset: order[4].start };
  const note = saveHighlight(id, reference, 'Page 1', 'pdf-page-0', 'blue');
  saveHighlightNote(id, note, 'Read the paper.', 100);
  await saveSelection(id, at(...order.slice(2, 5)));
  expect(readHighlights(id)).toMatchObject([{ id: note, note: 'Read the paper.', text: at(...order.slice(2, 5)).text }]);
});

it('checks the page ranges even when a saved speech Block belongs to an earlier layout (#705)', async () => {
  const id = 'older-layout';
  const old = { ...at(order[2]), block: 2, endBlock: 2 };
  const saved = saveHighlight(id, old, 'Page 1', 'pdf-page-0');
  saveHighlightNote(id, saved, 'Remember.', 120);
  await saveSelection(id, at(order[1], order[2]));
  expect(readHighlights(id)).toMatchObject([{ id: saved, note: 'Remember.', text: at(order[1], order[2]).text }]);
});

it('keeps Notes in physical order through overlap, edits, removal and Undo (#705)', () => {
  const id = 'paper-notes';
  const reference = saveHighlight(id, at(order[4]), 'Page 1', 'pdf-page-0', 'blue');
  const prose = saveHighlight(id, at(order[1]), 'Page 1', 'pdf-page-0', 'green');
  saveHighlightNote(id, reference, 'Second.', 100);
  saveHighlightNote(id, prose, 'First.', 200);
  expect(readHighlights(id).map(m => m.id)).toEqual([prose, reference]);
  const selection = at(...order.slice(1, 5));
  const marks = readHighlights(id);
  const group = measurePdfHighlight(layout, selection, marks.map(highlightPaintMark))!;
  const joined = joinHighlights(id, group, { kind: 'save', chapter: 'Page 1', chapterKey: 'pdf-page-0' }, marks)!.id;
  expect(readHighlights(id)).toMatchObject([{ id: joined, note: 'First.\n\nSecond.', text: selection.text }]);
  saveHighlightNote(id, joined, 'Edited.', 300);
  colourHighlight(id, joined, 'pink');
  const [saved] = readHighlights(id);
  removeHighlights(id, [saved]);
  expect(readHighlights(id)).toEqual([]);
  restoreHighlight(id, saved);
  expect(readHighlights(id)).toEqual([saved]);
  expect(saved).toMatchObject({ colour: 'pink', note: 'Edited.' });
  const reader = new PdfReader();
  const events: unknown[] = [];
  reader.attach({ command: async () => {} }, layout, 0, event => events.push(event), () => {}, () => {}, () => {});
  reader.send({ kind: 'savedHighlights', marks: readHighlights(id).map(highlightPaintMark) });
  reader.event({ kind: 'tap', page: 0, offset: order[4].start + 3, x: 20, y: 20 });
  expect(events.at(-1)).toMatchObject({ tappedMark: 'note', location: { inside: joined, cfi: selection.cfi } });
  reader.detach();
});

it('joins pre-existing Notes by printed position when the stored speech order is reversed (#705)', async () => {
  const id = 'older-notes';
  const reference = saveHighlight(id, { ...at(order[4]), block: 0, endBlock: 0 }, 'Page 1', 'pdf-page-0');
  const prose = saveHighlight(id, { ...at(order[1]), block: 1, endBlock: 1 }, 'Page 1', 'pdf-page-0');
  saveHighlightNote(id, reference, 'Reference.', 100);
  saveHighlightNote(id, prose, 'Prose.', 200);
  await saveSelection(id, at(...order.slice(1, 5)));
  expect(readHighlights(id)).toMatchObject([{ id: prose, note: 'Prose.\n\nReference.', noteCreatedAt: 200 }]);
});

it('keeps a cross-page merge on the first page and an adjacent occurrence independent (#705)', async () => {
  const id = 'paper-pages';
  const pages = buildPdfLayout({ outline: [], pages: [sheet(['Repeat often.']), sheet(['Repeat often.'])] });
  const a = { page: 0, start: 7, end: 12 }, b = { page: 1, start: 0, end: 6 };
  const first = saveHighlight(id, passageFor(pages, [a, b])!, 'Page 1', 'pdf-page-0');
  const adjacent = { page: 1, start: 8, end: 12 };
  saveHighlight(id, passageFor(pages, [adjacent])!, 'Page 2', 'pdf-page-1');
  await saveSelection(id, passageFor(pages, [{ ...b, start: 3, end: 8 }])!, pages);
  const rows = readHighlights(id);
  expect(rows.map(m => m.chapter)).toEqual(['Page 1', 'Page 2']);
  expect(rows[0].id).toBe(first);
  expect(selectionRanges(rows[0].cfi)).toEqual([a, { ...b, end: 8 }]);
  expect(selectionRanges(rows[1].cfi)).toEqual([adjacent]);
});

it('passes original slices of edited and restored PDF marks to Share and rejects stale text (#639, #696)', async () => {
  const id = 'paper-share';
  const page = sheet(['A proﬁle.', 'A proﬁle.']);
  const data = { outline: [], pages: [{ ...page, originalText: 'A pro le.\nA pro le.' }] };
  const book = buildPdfLayout(data);
  const ranges = [2, 12].map(start => ({ page: 0, start, end: start + 6 }));
  const ids = ranges.map(r => saveHighlight(id, passageFor(book, [r])!, 'Page 1', 'pdf-page-0', 'pink'));
  saveHighlightNote(id, ids[1], 'First draft.', 100);
  saveHighlightNote(id, ids[1], 'Edited note.', 200);
  const [, second] = readHighlights(id);
  removeHighlights(id, [second]);
  restoreHighlight(id, second);
  native.extract.mockResolvedValue(JSON.stringify(data));
  const marks = readHighlights(id);
  await exportPdf('original.pdf', 'copy.pdf', marks);
  expect(native.annotate).toHaveBeenCalledTimes(1);
  const [original, copy, payload] = native.annotate.mock.calls[0];
  expect([original, copy]).toEqual(['original.pdf', 'copy.pdf']);
  expect(JSON.parse(payload)).toEqual(ranges.map((r, i) => ({
    ranges: [r], text: 'pro le', colour: '#f58acb', note: i ? 'Edited note.' : null,
  })));
  await expect(exportPdf('original.pdf', 'other.pdf', [marks[0], { ...marks[1], text: 'wrong' }]))
    .rejects.toThrow('could not be located');
  expect(native.annotate).toHaveBeenCalledTimes(1);
  expect(readHighlights(id)).toEqual(marks);
});

it('keeps an older Note spanning direct and newly recovered Form text in the Reader and Share (#720)', async () => {
  const page = sheet(['Clearwintersky.', 'Cloudsmoveeast.']);
  const gaps = [5, 11, 22, 26].map(at => ({ at, text: ' ' }));
  const book = buildPdfLayout({ outline: [], pages: [{ ...page, insertions: gaps }] });
  const [ranges] = selectionOrder(book.source);
  const prior = buildPdfLayout({ outline: [], pages: [{ ...page, insertions: gaps.slice(0, 2) }] });
  const earlier = passageFor(prior, ranges)!;
  expect(earlier.text).toBe('Clear winter sky.\nCloudsmoveeast.');
  const document = 'older-gaps';
  const id = saveHighlight(document, earlier, 'Page 1', 'pdf-page-0');
  saveHighlightNote(document, id, 'Weather.', 1);
  const marks = readHighlights(document);
  const reader = new PdfReader();
  const commands: { kind: string; marks?: { id: number }[] }[] = [];
  reader.attach({ command: async json => { commands.push(JSON.parse(json)); } }, book, 0,
    () => {}, () => {}, () => {}, error => { throw new Error(error); });
  reader.send({ kind: 'savedHighlights', marks: marks.map(highlightPaintMark) });
  expect(commands.at(-1)).toMatchObject({ kind: 'marks', marks: [{ id, hasNote: true, ranges }] });
  reader.detach();
  for (const range of ranges) {
    const overlap = passageFor(book, [{ ...range, start: range.start + 2, end: range.end - 1 }])!;
    const joined = measurePdfHighlight(book, overlap, marks.map(highlightPaintMark));
    expect(joined?.passage.text).toBe('Clear winter sky.\nClouds move east.');
  }
  native.extract.mockResolvedValue(JSON.stringify(book.source));
  native.annotate.mockClear();
  await exportPdf('original.pdf', 'copy.pdf', marks);
  expect(JSON.parse(native.annotate.mock.calls[0][2])).toMatchObject([{ ranges, text: page.text, note: 'Weather.' }]);
  await expect(exportPdf('original.pdf', 'copy.pdf', [{ ...marks[0], text: earlier.text.replace('east', 'west') }]))
    .rejects.toThrow('could not be located');
  expect(native.annotate).toHaveBeenCalledOnce();
});

it('keeps the moving mark and its Note, and rejects an old handle measurement after removal (#705)', () => {
  const id = 'paper-move';
  const moving = saveHighlight(id, at(order[1]), 'Page 1', 'pdf-page-0', 'purple');
  const right = saveHighlight(id, at(order[4]), 'Page 1', 'pdf-page-0', 'yellow');
  saveHighlightNote(id, moving, 'A thought.', 100);
  saveHighlightNote(id, right, 'The source.', 200);
  const snapshot = readHighlights(id);
  const selection = at(...order.slice(1, 5));
  const group = measurePdfHighlight(layout, selection, [highlightPaintMark(snapshot[1])])!;
  const action = { kind: 'move' as const, mark: snapshot[0], chapter: 'Page 1', chapterKey: 'pdf-page-0' };
  removeHighlights(id, [snapshot[1]]);
  expect(joinHighlights(id, group, action, snapshot)).toBeNull();
  expect(readHighlights(id)).toEqual([snapshot[0]]);
  restoreHighlight(id, snapshot[1]);
  expect(joinHighlights(id, group, action, snapshot)?.id).toBe(moving);
  expect(readHighlights(id)).toMatchObject([{ id: moving, colour: 'purple', text: selection.text,
    note: 'A thought.\n\nThe source.', noteCreatedAt: 100 }]);
});

it.each([false, true])('keeps a Note from before PDF glyph expansion across pages (spacing=%s) (#811)', async spacing => {
  const first = { ...sheet(['A proﬁle.']), originalText: 'A pro le.' };
  const last = { ...sheet(['The\ue01feld.']), insertions: spacing ? [{ at: 3, text: ' ' }] : undefined };
  const older = buildPdfLayout({ pages: [first, last], outline: [] });
  const ranges = selectionOrder(older.source).flat();
  const passage = passageFor(older, ranges)!;
  const gap = spacing ? ' ' : '';
  expect(passage.text).toBe('A proﬁle.\nThe' + gap + '\ue01feld.');
  const document = 'mixed-glyphs-' + spacing;
  const id = saveHighlight(document, passage, 'Page 1', 'pdf-page-0');
  saveHighlightNote(document, id, 'Keep this.', 1);
  const marks = readHighlights(document);
  const current = buildPdfLayout({ pages: [first, { ...last, expansions: [{ at: 3, text: 'fi' }] }], outline: [] });
  const reader = new PdfReader();
  const commands: unknown[] = [];
  reader.attach({ command: async json => { commands.push(JSON.parse(json)); } }, current, 0,
    () => {}, () => {}, () => {}, error => { throw new Error(error); });
  reader.send({ kind: 'savedHighlights', marks: marks.map(highlightPaintMark) });
  reader.detach();
  expect.soft(commands.at(-1)).toMatchObject({ kind: 'marks', marks: [{ id, hasNote: true, ranges }] });
  const overlap = passageFor(current, [ranges[1]])!;
  expect.soft(measurePdfHighlight(current, overlap, marks.map(highlightPaintMark))?.passage.text)
    .toBe('A proﬁle.\nThe' + gap + 'field.');
  native.extract.mockResolvedValue(JSON.stringify(current.source));
  native.annotate.mockClear();
  await exportPdf('original.pdf', 'copy.pdf', marks);
  expect(JSON.parse(native.annotate.mock.calls[0][2])).toMatchObject([
    { ranges, text: first.originalText + '\n' + last.text, note: 'Keep this.' },
  ]);
  for (const text of [passage.text.replace('ﬁ', 'fi'), passage.text.replace('\n', ''), passage.text.replace('eld', 'end')]) {
    await expect(exportPdf('original.pdf', 'copy.pdf', [{ ...marks[0], text }])).rejects.toThrow('could not be located');
  }
  expect(native.annotate).toHaveBeenCalledOnce();
  expect(readHighlights(document)).toEqual(marks);
});

it.each([true, false])('joins both Notes on the first drag across PDF pages (Highlight only=%s) (#816)', async highlightOnly => {
  const document = 'initial-drag-' + highlightOnly;
  const book = buildPdfLayout({ outline: [], pages: [sheet(['White cloud']), sheet(['over green soil.'])] });
  const first = { page: 0, start: 6, end: 11 };
  const last = { page: 1, start: 5, end: 10 };
  for (const [index, word] of [first, last].entries()) {
    const id = saveHighlight(document, passageFor(book, [word])!, 'Page ' + (index + 1), 'pdf-page-' + index, 'yellow');
    saveHighlightNote(document, id, index ? 'Second' : 'First', index);
  }
  const reader = new PdfReader();
  const messages: SelectionMessage[] = [];
  reader.attach({ command: async () => {} }, book, 0, m => {
    if (m.type === SELECTION_MESSAGE) messages.push(m);
  }, () => {}, () => {}, error => { throw new Error(error); });
  const before = readHighlights(document);
  reader.send({ kind: 'savedHighlights', marks: before.map(highlightPaintMark) });
  const release = (...ranges: PdfRange[]) => {
    reader.event({ kind: 'selection', ranges, top: 0, bottom: 20 });
    return messages.at(-1)!.location!;
  };
  expect(release({ ...first, start: 7 }).inside).toBe(before[0].id);
  expect.soft(release({ ...first, start: 0 }).inside).toBeNull();
  expect.soft(release({ ...last, end: 15 }).inside).toBeNull();
  expect(release(first, { ...last, start: 0 }).inside).toBeNull();
  const location = release({ ...first, start: 0 }, { ...last, start: 0, end: 15 });
  await saveSelection(document, location, book, { inside: location.inside, highlightOnly });
  expect(readHighlights(document)).toMatchObject([{ text: 'White cloud\nover green soil', cfi: location.cfi,
    note: 'First\n\nSecond', colour: highlightOnly ? 'blue' : 'yellow' }]);
  const joined = readHighlights(document);
  reader.send({ kind: 'savedHighlights', marks: joined.map(highlightPaintMark) });
  expect(release(first, { ...last, start: 0 }).inside).toBe(joined[0].id);
  reader.detach();
});
