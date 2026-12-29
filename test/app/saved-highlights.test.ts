import { cloneElement, createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import * as store from '../../src/app/saved-highlight-store';
import { SavedHighlights } from '../../src/app/saved-highlights';
import { useLookup, type LookupHandle } from '../../src/app/use-lookup';
import type { HighlightTab } from '../../src/app/lookup-drawer';
import { EMPTY_CONTENTS } from '../../src/core/document/contents';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';
import { useReaderBridge, type ReaderBridge } from '../../src/renderer/reader-bridge';
import { DOCUMENT_MESSAGE, SELECTION_MESSAGE } from '../../src/renderer/messages';
import { DEFAULT_LOOKUP } from '../../src/translation/settings';

const inject = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn(async () => ({ source: 'test', text: 'result' })));
const alert = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ Alert: { alert }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View',
  AppState: { addEventListener: () => ({ remove() {} }) },
  StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('@epubjs-react-native/core', () => ({ useReader: () => ({ injectJavascript: inject, goToLocation() {}, changeTheme() {} }) }));
vi.mock('../../src/app/consent', () => ({
  consent: { again() {}, ensure: async () => true }, lookupRecipient: () => ({ key: 'test' }),
}));
vi.mock('../../src/keys/store', () => ({}));
vi.mock('../../src/translation/services', () => ({ lookup: request }));
vi.mock('../../src/translation/pronunciation-audio', () => ({}));
vi.mock('react-native-gesture-handler', () => ({ GestureDetector: 'GestureDetector' }));
vi.mock('../../src/app/use-sweep', () => ({ useRowSweep: () => ({ list: {}, guard: (press: () => void) => press }) }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/controls', () => ({ INK: {}, useBorders: () => ({}) }));
vi.mock('../../src/app/drawer', () => ({
  Drawer: 'Drawer', DrawerFooter: 'DrawerFooter', useDrawerColours: () => ({}),
  DrawerList: ({ data, renderItem }: { data: SavedHighlight[]; renderItem(row: { item: SavedHighlight; index: number }): ReactElement }) =>
    data.map((item, index) => cloneElement(renderItem({ item, index }), { key: item.id })),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let tree: ReactTestRenderer;
afterEach(async () => { await act(async () => tree.unmount()); alert.mockClear(); vi.useRealTimers(); });

it.each([true, false])('a new EPUB page cannot move the previous page’s Note (lookup=%s) (#1105)', async enabled => {
  const document = 'restart-' + enabled;
  const old = { section: 0, cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)', text: 'cloud', block: 0, offset: 0, endBlock: 0 };
  const fresh = { ...old, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'soil', block: 1, endBlock: 1 };
  const id = saveHighlight(document, old, 'One', 'one', 'green');
  saveHighlightNote(document, id, 'First thought', 100);
  let bridge!: ReaderBridge, lookup!: LookupHandle, tab!: HighlightTab;
  function Reader() {
    bridge = useReaderBridge();
    lookup = useLookup({ ...DEFAULT_LOOKUP, enabled }, {
      bridge, pause() {}, play() {}, carryOn() {}, status: { playing: false },
    }, true, () => {}, () => {});
    return createElement(SavedHighlights, { document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(),
      listOpen: false, renderLookup: value => { tab = value; return null; } });
  }
  await act(async () => { tree = create(createElement(Reader)); });
  const install = () => bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['chapter.xhtml'] });
  const press = async (generation: number, passage: typeof old, inside: number | null) => {
    for (const selecting of [true, false]) await act(async () => {
      bridge.readerProps.onWebViewMessage({ type: SELECTION_MESSAGE, generation, session: 1, selecting,
        text: passage.text, multipleWords: false, location: { ...passage, inside, top: 40, bottom: 60 } });
    });
  };
  install();
  await press(0, old, id);
  if (enabled) await act(async () => tab.onHighlight());
  expect(lookup.selection?.highlight?.id).toBe(id);
  const session = lookup.selection?.session;
  const before = readHighlights(document);
  bridge.restart();
  install();
  await press(1, fresh, null);
  expect(readHighlights(document)).toEqual(before);
  expect(lookup.selection?.session).not.toBe(session);
  expect(lookup.selection?.highlight?.id).toBe(enabled ? undefined : null);
  expect(lookup.selection?.text).toBe('soil');
});

it.each(['trim', 'before restart', 'after restart', 'lookup off', 'live'] as const)(
  'opens the full mark when expanding a word inside it (%s, #1117)', async when => {
    const document = 'expand-' + when;
    const whole = { section: 0, cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:11)', text: 'white cloud', block: 0, offset: 0, endBlock: 0 };
    const word = { ...whole, cfi: 'epubcfi(/6/2!/4/2,/1:6,/1:11)', text: 'cloud', offset: 6 };
    const id = saveHighlight(document, whole, 'One', 'one', 'green');
    saveHighlightNote(document, id, 'First thought', 100);
    const before = readHighlights(document);
    const enabled = when !== 'lookup off';
    let bridge!: ReaderBridge, lookup!: LookupHandle, tab!: HighlightTab;
    function Reader() {
      bridge = useReaderBridge();
      lookup = useLookup({ ...DEFAULT_LOOKUP, enabled, preferredMode: 'translation' }, {
        bridge, pause() {}, play() {}, carryOn() {}, status: { playing: false },
      }, true, () => {}, () => {});
      return createElement(SavedHighlights, { document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(),
        listOpen: false, renderLookup: value => { tab = value; return null; } });
    }
    request.mockClear();
    inject.mockClear();
    await act(async () => { tree = create(createElement(Reader)); });
    const post = bridge.readerProps.onWebViewMessage;
    let generation = 0;
    const install = () => post({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['chapter.xhtml'] });
    const restart = () => act(async () => { bridge.restart(); generation++; install(); });
    const select = (passage: typeof word, session = 1, inside: number | null = id) => act(async () => {
      post({ type: SELECTION_MESSAGE, generation, session, selecting: false, text: passage.text,
        multipleWords: passage.text.includes(' '), location: { ...passage, inside, top: 40, bottom: 60 } });
    });
    install();
    await select(word);
    if (when === 'after restart') await restart();
    if (enabled) await act(async () => tab.onHighlight());
    if (when !== 'after restart') {
      expect(lookup.selection?.highlight?.expandingTo).toBe(whole.cfi);
      if (when === 'before restart') await restart();
      else if (when === 'live') await select(whole);
      else {
        const call = inject.mock.calls.find(([code]) => code.includes('"expand"'))![0];
        const { expand } = JSON.parse(call.slice(call.indexOf('{'), call.lastIndexOf('}') + 1));
        await act(async () => post({ type: 'openreader:expansion-failed', request: expand.request + 1 }));
        expect(lookup.selection?.highlight?.expandingTo).toBe(whole.cfi);
        await act(async () => post({ type: 'openreader:expansion-failed', request: expand.request }));
      }
    }
    expect(lookup.selection?.text).toBe(whole.text);
    expect(lookup.selection?.highlight).toEqual({ id });
    expect(tab.noteTarget?.note).toBe('First thought');
    expect(request).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(readHighlights(document)).toEqual(before);
    if (when === 'live') {
      await select(word);
      expect(readHighlights(document)).toMatchObject([{ ...word, note: 'First thought' }]);
    } else {
      await select({ ...word, cfi: 'other', text: 'soil' }, generation ? 1 : 2, null);
      expect(lookup.selection?.text).toBe('soil');
      expect(readHighlights(document)).toEqual(before);
    }
  },
);

async function highlightsList(document: string) {
  const publish = vi.fn<ReaderBridge['setSavedHighlights']>();
  const bridge = { browse: vi.fn(), setSavedHighlights: publish } as unknown as ReaderBridge;
  const lookup = { selection: null } as LookupHandle;
  await act(async () => { tree = create(createElement(SavedHighlights, {
    document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen: true, renderLookup: () => null,
  })); });
  const press = (label: string) => act(async () => { tree.root.findByProps({ accessibilityLabel: label }).props.onPress(); });
  const choose = (label: string) => {
    const button = alert.mock.lastCall![2].find((one: { text: string }) => one.text === label);
    return act(async () => button.onPress());
  };
  const select = () => act(async () => tree.root.findByProps({ title: 'Highlights' }).props.action.onPress());
  return { press, choose, select, publish, bridge, notes: () => readHighlights(document).map(mark => mark.note) };
}

// Browsing from Highlights leaves the list open. The chapter can finish
// loading and report its old overlaps while a native alert is still up.
async function legacyChapter(document: string, nested = false) {
  const left = { section: 4, cfi: 'left', text: nested ? 'cloud' : 'white cloud', block: 1, offset: nested ? 6 : 0, endBlock: 1 };
  const right = { ...left, cfi: 'right', text: 'cloud soil', offset: 6 };
  const earlier = saveHighlight(document, left, 'One', 'one', 'yellow');
  const later = saveHighlight(document, right, 'One', 'one', 'green');
  saveHighlightNote(document, earlier, 'First note', 100);
  saveHighlightNote(document, later, 'Second note', 200);
  const passage = nested ? right : { ...left, cfi: 'union', text: 'white cloud soil' };
  const list = await highlightsList(document);
  await list.press('cloud soil, has note');
  expect(list.bridge.browse).toHaveBeenCalledWith(4, '', right.cfi);
  const measure = () => {
    const [paint] = list.publish.mock.lastCall!;
    const members = paint.filter(mark => mark.section === passage.section).map(({ id, cfi }) => ({ id, cfi }));
    return () => act(async () => {
      if (members.length > 1) list.publish.mock.lastCall![1]!([{ passage, members }]);
    });
  };
  const load = () => measure()();
  return { ...list, load, measure };
}

it.each(['white cloud', 'cloud soil'])('keeps both Notes when rows join under an open Remove menu for %s (#556)', async text => {
  const { press, load, notes, choose } = await legacyChapter('remove-' + text);
  await press('Actions for ' + text);
  await load();
  expect(notes()).toEqual(['First note\n\nSecond note']);
  await choose('Remove');
  expect(notes()).toEqual(['First note\n\nSecond note']);
  expect(tree.root.findAllByProps({ children: 'Undo remove' })).toHaveLength(0);
  expect(alert).toHaveBeenLastCalledWith('Could not change highlights', expect.stringContaining('changed'));

  await press('Actions for white cloud soil');
  await choose('Remove');
  expect(notes()).toEqual([]);
  const undo = tree.root.findByProps({ children: 'Undo remove' });
  await act(async () => undo.parent!.props.onPress());
  expect(notes()).toEqual(['First note\n\nSecond note']);
});

it.each(['white cloud', 'cloud soil'])('does not carry the old %s selection over to a joined passage', async text => {
  const { press, load, select } = await legacyChapter('selection-' + text);
  await select();
  await press(text + ', has note');
  await load();
  expect(tree.root.findAllByProps({ accessibilityLabel: 'Delete selected (0)' })).toHaveLength(1);
});

it('keeps the unselected Note when the chapter joins two rows during Delete selected confirmation (#556)', async () => {
  const { press, load, notes, choose, select } = await legacyChapter('pending');
  await select();
  await press('cloud soil, has note');
  await press('Delete selected (1)');
  await load();
  await choose('Delete');
  expect(notes()).toEqual(['First note\n\nSecond note']);
});

it('refuses the whole pending batch when a nested Note joins the selected range (#556)', async () => {
  const other = saveHighlight('delete', { section: 0, cfi: 'other', text: 'river', block: 0, offset: 0, endBlock: 0 }, 'Intro', 'intro');
  saveHighlightNote('delete', other, 'Other note', 50);
  const { press, load, notes, choose, select } = await legacyChapter('delete', true);
  await select();
  await press('river, has note');
  await press('cloud soil, has note');
  await press('Delete selected (2)');
  await load();
  await choose('Delete');
  expect(notes()).toEqual(['Other note', 'First note\n\nSecond note']);
  expect(tree.root.findByProps({ accessibilityLabel: 'river, has note' }).props.accessibilityState.checked).toBe(true);
  expect(tree.root.findByProps({ accessibilityLabel: 'cloud soil, has note' }).props.accessibilityState.checked).toBe(false);
  await press('Delete selected (1)');
  await choose('Delete');
  expect(notes()).toEqual(['First note\n\nSecond note']);
});

it.each([true, false])('keeps a chapter join reversible before Undo remove expires (undo=%s) (#556)', async undo => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const document = 'undo overlap' + undo;
  const whole = { section: 4, cfi: 'union', text: 'white cloud soil', block: 1, offset: 0, endBlock: 1 };
  const original = saveHighlight(document, whole, 'One', 'one', 'pink');
  saveHighlightNote(document, original, 'Whole note', 50);
  const { press, load, choose, notes, publish } = await legacyChapter(document);
  await press('Actions for ' + whole.text);
  await choose('Remove');
  expect(notes()).toEqual(['First note', 'Second note']);
  await load();
  const reports = publish.mock.calls.length;
  if (undo) {
    const button = tree.root.findByProps({ children: 'Undo remove' });
    await act(async () => button.parent!.props.onPress());
    expect(notes().join('\n\n')).toContain('Whole note');
  } else {
    await act(async () => { vi.advanceTimersByTime(6000); });
  }
  expect(tree.root.findAllByProps({ children: 'Undo remove' })).toHaveLength(0);
  expect(publish.mock.calls.length).toBeGreaterThan(reports);
  await load();
  expect(notes()).toEqual([undo ? 'Whole note\n\nFirst note\n\nSecond note' : 'First note\n\nSecond note']);
  expect(readHighlights(document)[0].colour).toBe('green');
});

it.each([false, true])('keeps the restored Note in excerpt order inside a longer chapter join (late=%s) (#556)', async late => {
  const document = 'middle' + late;
  const middle = { section: 4, cfi: 'middle', text: 'e cloud', block: 1, offset: 4, endBlock: 1 };
  const original = saveHighlight(document, middle, 'One', 'one', 'pink');
  saveHighlightNote(document, original, 'Middle note', 50);
  const { press, load, choose, notes, measure } = await legacyChapter(document);
  await press('Actions for e cloud');
  await choose('Remove');
  const pending = measure();
  if (!late) await pending();
  const undo = tree.root.findByProps({ children: 'Undo remove' });
  await act(async () => undo.parent!.props.onPress());
  if (late) await pending();
  expect(notes()).toEqual(['First note', 'Middle note', 'Second note']);
  await load();
  expect(notes()).toEqual(['First note\n\nMiddle note\n\nSecond note']);
});

it('ignores the chapter report for a range that Undo has already restored (#556)', async () => {
  const document = 'late-exact';
  const whole = { section: 4, cfi: 'union', text: 'white cloud soil', block: 1, offset: 0, endBlock: 1 };
  const id = saveHighlight(document, whole, 'One', 'one', 'pink');
  saveHighlightNote(document, id, 'Whole note', 50);
  const { press, measure, load, choose, notes } = await legacyChapter(document);
  await press('Actions for white cloud soil');
  await choose('Remove');
  const pending = measure();
  const undo = tree.root.findByProps({ children: 'Undo remove' });
  await act(async () => undo.parent!.props.onPress());
  await pending();
  expect(alert).toHaveBeenCalledTimes(1);
  await load();
  expect(notes()).toEqual(['Whole note\n\nFirst note\n\nSecond note']);
});

it('still joins a different Block while Undo is available (#556)', async () => {
  const document = 'separate';
  const river = { section: 4, cfi: 'river', text: 'river', block: 3, offset: 0, endBlock: 3 };
  const id = saveHighlight(document, river, 'One', 'one', 'blue');
  saveHighlightNote(document, id, 'River note', 50);
  const { press, load, choose, notes } = await legacyChapter(document);
  await press('Actions for river');
  await choose('Remove');
  await load();
  expect(notes()).toEqual(['First note\n\nSecond note']);
  const undo = tree.root.findByProps({ children: 'Undo remove' });
  await act(async () => undo.parent!.props.onPress());
  expect(notes()).toEqual(['First note\n\nSecond note', 'River note']);
});

it.each(['read', 'write'] as const)('shows the committed removal and Undo state when the next list %s fails (#567)', async failure => {
  const document = 'failure-' + failure;
  const id = saveHighlight(document, { section: 0, cfi: 'one', text: 'cloud', block: 0, offset: 0, endBlock: 0 }, 'One', 'one');
  saveHighlightNote(document, id, 'Thought', 100);
  const { press, choose, notes } = await highlightsList(document);
  await press('Actions for cloud');
  const refuse = () => { throw new Error('disk I/O error'); };
  const fault = failure === 'read' ? vi.spyOn(store, 'readHighlights').mockImplementationOnce(refuse)
    : vi.spyOn(store, 'removeHighlights').mockImplementationOnce(refuse);
  try { await choose('Remove'); } finally { fault.mockRestore(); }
  const undo = tree.root.findAllByProps({ children: 'Undo remove' });
  const rows = () => tree.root.findAllByProps({ accessibilityLabel: 'cloud, has note' });
  if (failure === 'write') {
    expect(notes()).toEqual(['Thought']);
    expect(rows()).toHaveLength(1);
    expect(undo).toHaveLength(0);
    expect(alert).toHaveBeenLastCalledWith('Could not change highlights', expect.stringContaining('disk I/O error'));
    return;
  }
  expect(notes()).toEqual([]);
  expect(undo).toHaveLength(1);
  expect(rows()).toHaveLength(0);
  await act(async () => undo[0].parent!.props.onPress());
  expect(notes()).toEqual(['Thought']);
  expect(rows()).toHaveLength(1);
});

it.each(['read', 'write'] as const)('reflects the committed Undo when a list %s fails (#615)', async failure => {
  const document = 'undo-' + failure;
  const add = (text: string, offset: number) =>
    saveHighlight(document, { section: 0, cfi: text, text, block: 0, endBlock: 0, offset }, 'One', 'one');
  const id = add('cloud', 6);
  saveHighlightNote(document, id, 'Keep', 10);
  add('soil', 12);
  add('white', 0);
  const { press, choose, publish, notes } = await highlightsList(document);
  await press('Actions for cloud');
  await choose('Remove');
  const undo = () => act(async () => tree.root.findByProps({ children: 'Undo remove' }).parent!.props.onPress());
  const refuse = () => { throw new Error('disk I/O error'); };
  const fault = failure === 'read' ? vi.spyOn(store, 'readHighlights').mockImplementationOnce(refuse)
    : vi.spyOn(store, 'restoreHighlight').mockImplementationOnce(refuse);
  try { await undo(); } finally { fault.mockRestore(); }
  if (failure === 'write') {
    expect(alert).toHaveBeenLastCalledWith('Could not change highlights', expect.stringContaining('disk I/O error'));
    expect(notes()).toEqual([null, null]);
    expect(publish.mock.lastCall![0].map(mark => mark.text)).toEqual(['white', 'soil']);
    await undo();
  }
  expect(notes()).toEqual([null, 'Keep', null]);
  expect(tree.root.findAllByProps({ accessibilityLabel: 'cloud, has note' })).toHaveLength(1);
  expect(tree.root.findAllByProps({ children: 'Undo remove' })).toHaveLength(0);
  expect(publish.mock.lastCall![0].map(mark => mark.text)).toEqual(['white', 'cloud', 'soil']);
});

it('restores a legacy PDF mark in page order even before extraction (#615, #705)', async () => {
  const document = 'undo-legacy-pdf';
  for (const [page, block] of [[0, 8], [1, 1]]) {
    const text = 'Page ' + (page + 1);
    saveHighlight(document, { section: 0, cfi: 'pdf-selection:1:' + page + '.0.6', text,
      block, endBlock: block, offset: 0 }, text, 'pdf-page-' + page);
  }
  const { press, choose, publish } = await highlightsList(document);
  await press('Actions for Page 1');
  await choose('Remove');
  await act(async () => tree.root.findByProps({ children: 'Undo remove' }).parent!.props.onPress());
  expect(publish.mock.lastCall![0].map(mark => mark.text)).toEqual(['Page 1', 'Page 2']);
});

it('publishes the first joined Note if the next group fails to commit (#800)', async () => {
  const document = 'partial-join';
  const groups = [0, 1].map(block => {
    const passage = { section: 0, block, endBlock: block, offset: 0, cfi: 'outer' + block, text: 'white cloud' + block };
    const part = { ...passage, cfi: 'inner' + block, text: 'cloud', offset: 6 };
    const members = [part, passage].map(row => {
      const id = saveHighlight(document, row, 'One', 'one');
      saveHighlightNote(document, id, row.cfi, 1);
      return { id, cfi: row.cfi };
    });
    return { passage, members };
  });
  const { publish, notes } = await highlightsList(document);
  const join = store.joinHighlights;
  const fault = vi.spyOn(store, 'joinHighlights').mockImplementationOnce(join)
    .mockImplementationOnce(() => { throw new Error('disk I/O error'); });
  try { await act(async () => publish.mock.lastCall![1]!(groups)); }
  finally { fault.mockRestore(); }
  expect(notes()).toEqual(['outer0\n\ninner0', 'outer1', 'inner1']);
  expect(publish.mock.lastCall![0].map(mark => mark.cfi)).toEqual(['outer0', 'outer1', 'inner1']);
  expect(alert).toHaveBeenCalledWith('Could not change highlights', expect.stringContaining('disk I/O error'));
});

it('shows the committed colour if the next list read fails (#822)', async () => {
  const document = 'colour-read';
  const mark = { section: 0, cfi: 'first', text: 'cloud', block: 0, offset: 0, endBlock: 0 };
  const id = saveHighlight(document, mark, 'One', '1', 'yellow');
  const { press, choose, publish } = await highlightsList(document);
  await press('Actions for cloud');
  await choose('Recolour');
  const fault = vi.spyOn(store, 'readHighlights').mockImplementationOnce(() => { throw new Error('disk I/O error'); });
  try { await press('pink'); } finally { fault.mockRestore(); }
  expect(readHighlights(document)).toMatchObject([{ id, colour: 'pink' }]);
  expect(publish.mock.lastCall![0]).toMatchObject([{ id, colour: 'pink' }]);
  expect(tree.root.findAllByProps({ accessibilityLabel: 'Close colours' })).toHaveLength(0);
});
