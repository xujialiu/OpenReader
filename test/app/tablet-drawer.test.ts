import { cloneElement, createContext, createElement, useEffect, useState, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PhoneLandscape } from '../../src/app/reader-landscape';
import { HighlightPage } from '../../src/app/highlight-section';
import { DEFAULT_APPEARANCE } from '../../src/renderer/highlighter';
import { Drawer, DrawerRow } from '../../src/app/drawer';
import { chooseManuscripts, currentChoice } from '../../src/app/markdown-choice';
import { MarkdownSelection } from '../../src/app/markdown-selection';
import { drawerDetentHeight } from '../../src/app/drawer-height';
import { LookupDrawer } from '../../src/app/lookup-drawer';
import { useLookup, type LookupHandle } from '../../src/app/use-lookup';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';
import { SavedHighlights } from '../../src/app/saved-highlights';
import * as store from '../../src/app/saved-highlight-store';
import { readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import { ContentsSheet } from '../../src/app/contents-sheet';
import { contentsOf, EMPTY_CONTENTS } from '../../src/core/document/contents';
import { SELECTION_MESSAGE, type SelectionMessage } from '../../src/renderer/messages';
import type { ReaderBridge } from '../../src/renderer/reader-bridge';
import { DEFAULT_LOOKUP } from '../../src/translation/settings';

const screen = vi.hoisted(() => ({ width: 820, height: 1180, fontScale: 1, scale: 2 }));
const platform = vi.hoisted(() => ({ OS: 'ios', isPad: true, isMacCatalyst: false, constants: { interfaceIdiom: 'pad' } }));
const safeArea = vi.hoisted(() => ({ top: 24, bottom: 20, left: 0, right: 0 }));
const settings = vi.hoisted(() => ({ drawerHeight: 50 }));
const app = vi.hoisted(() => ({ change: (_state: string) => {}, alert: vi.fn() }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: (_type: string, callback: typeof app.change) => { app.change = callback; return { remove() {} }; } },
  Alert: { alert: app.alert },
  Platform: platform,
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  FlatList: ({ data, renderItem }: { data: (SavedHighlight | string)[]; renderItem(row: { item: SavedHighlight | string; index: number }): ReactElement }) =>
    data.map((item, index) => cloneElement(renderItem({ item, index }), { key: typeof item === 'string' ? item : item.id })),
  Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
  useWindowDimensions: () => screen,
}));
vi.mock('../../modules/open-reader-window', () => ({ revealNoteCaret: vi.fn() }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => safeArea }));
vi.mock('@expo/ui/swift-ui', () => ({ Picker: 'Picker', Text: 'SwiftText', BottomSheet: 'BottomSheet', Group: 'Group', Host: 'Host', RNHostView: 'RNHostView' }));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  pickerStyle: String, tag: String,
  createModifier: (type: string) => ({ $type: type }),
  onAppear: (appear: () => void) => ({ appear }), onDisappear: (disappear: () => void) => ({ disappear }),
  environment: () => ({}), ignoreSafeArea: (safeArea: unknown) => ({ safeArea }), presentationBackground: () => ({}), presentationDragIndicator: () => ({}),
  frame: (value: unknown) => ({ frame: value }),
  presentationSizing: (sizing: unknown, options: unknown) => ({ sizing, options }),
  interactiveDismissDisabled: (disabled: boolean) => ({ interactiveDismissDisabled: disabled }),
  presentationBackgroundInteraction: (interaction: unknown) => ({ interaction }),
  presentationDetents: (detents: unknown, options: unknown) => ({ detents, options }),
}));
vi.mock('../../src/app/controls', () => ({
  ChoiceMenu: 'ChoiceMenu', RowWords: 'RowWords', Footnote: 'Footnote', INK: {}, PALETTE: { light: { line: '#000' }, dark: { line: '#000' } },
  SchemeContext: createContext('light'), SETTINGS_SURFACE: { light: { page: '#fff', card: '#fff' }, dark: { page: '#000', card: '#000' } },
  useAccent: () => ({ onMark: '#000', reading: '#000' }),
  useBorders: () => ({}),
}));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../modules/open-reader-palette', () => ({ NativePalette: 'Palette' }));
const clipboard = vi.hoisted(() => vi.fn<(text: string) => Promise<boolean>>());
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard }));
vi.mock('../../src/app/translation-screen', () => ({ TRANSLATION_SERVICES: [] }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({ settings }) }));
vi.mock('react-native-gesture-handler', () => ({ GestureDetector: 'GestureDetector' }));
vi.mock('../../src/app/use-sweep', () => ({ useRowSweep: () => ({ list: {}, guard: (press: () => void) => press }) }));
vi.mock('../../src/debug/debug-log', () => ({ debugLog() {} }));
vi.mock('../../src/debug/requests', () => ({ loggedFetch: vi.fn() }));
vi.mock('../../src/keys/store', () => ({ readTranslationKey: vi.fn() }));
vi.mock('../../src/translation/services', () => ({ lookup: vi.fn() }));
vi.mock('../../src/translation/pronunciation-audio', () => ({ playPronunciation: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let mounted: ReactTestRenderer | undefined;
function view() {
  if (!mounted) throw new Error('Drawer is not mounted');
  return mounted;
}
afterEach(async () => { const current = mounted; if (current) await act(async () => current.unmount()); mounted = undefined; vi.useRealTimers(); });
beforeEach(() => {
  Object.assign(platform, { isPad: true, isMacCatalyst: false, constants: { interfaceIdiom: 'pad' } });
  Object.assign(screen, { width: 820, height: 1180 });
  Object.assign(safeArea, { top: 24, bottom: 20, left: 0, right: 0 });
  settings.drawerHeight = 50;
});

// The SwiftUI boundary is explicit: granting the turn and mounting the
// BottomSheet do not simulate an appearance. A failed presentation has none.
async function lookupSheet() {
  Object.assign(platform, { isPad: false, constants: { interfaceIdiom: 'phone' } });
  const onScreenChange = vi.fn();
  const word = { text: 'word', mode: 'dictionary' as const, session: 1, selecting: false, attempt: 0 };
  const lookup: LookupHandle = {
    selection: word, highlightOnly: true, result: null, error: null, audioError: null, loading: false, pronouncing: false,
    writingNote: null, setWritingNote: vi.fn(),
    close: vi.fn(), mode: vi.fn(), editHighlight: vi.fn(), retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(), cancelRequest: vi.fn(),
  };
  const render = () => createElement(LookupDrawer, {
    lookup, service: 'youdao' as const, onService: vi.fn(), onHighlight: vi.fn(), highlightContent: null, onSaveNote: vi.fn(), onScreenChange,
  });
  lookup.close = vi.fn(() => { lookup.selection = null; view().update(render()); });
  await act(async () => { mounted = create(render()); });
  const select = async (session: number, selecting: boolean) => {
    lookup.selection = { ...word, session, selecting };
    await act(async () => { view().update(render()); });
  };
  const sheet = () => view().root.findAll(node => String(node.type) === 'BottomSheet')[0];
  const callbacks = () => {
    const native = sheet();
    const modifiers = native.findAll(node => String(node.type) === 'Group')[0].props.modifiers;
    return {
      appear: () => modifiers.find((m: { appear?: unknown }) => m.appear)?.appear(),
      disappear: () => modifiers.find((m: { disappear?: unknown }) => m.disappear)?.disappear(),
      close: native.props.onIsPresentedChange,
      dismissed: native.props.onDismiss,
    };
  };
  return { sheet, select, callbacks, lookup, onScreenChange };
}

describe('the lookup Drawer on the phone (#578)', () => {
  it.each([1, 2])('retries only an unseen presentation, including the same word (session %i)', async session => {
    const h = await lookupSheet();
    const failed = h.sheet();
    const late = h.callbacks();
    expect(failed.props.isPresented).toBe(true);
    expect(h.onScreenChange).not.toHaveBeenCalledWith(true);
    await h.select(session, true);
    const second = h.sheet();
    expect(second).not.toBe(failed);
    expect(second.props.isPresented).toBe(true);
    await h.select(session, false);
    expect(h.sheet()).toBe(second);
    const active = h.callbacks();
    await act(async () => active.appear());
    expect(h.onScreenChange).toHaveBeenLastCalledWith(true);
    await act(async () => { late.appear(); late.disappear(); late.close(false); late.dismissed(); });
    expect(h.lookup.close).not.toHaveBeenCalled();
    expect(h.onScreenChange).toHaveBeenLastCalledWith(true);
    await h.select(3, true);
    await h.select(3, false);
    expect(h.sheet()).toBe(second);
    await act(async () => active.disappear());
    expect(h.onScreenChange).toHaveBeenLastCalledWith(false);
    await act(async () => active.dismissed());
    expect(h.lookup.close).toHaveBeenCalledOnce();
    await h.select(4, true);
    expect(h.sheet().props.isPresented).toBe(true);
  });

  it('lets a new lookup wait for the previous dismissal without closing the new request', async () => {
    const h = await lookupSheet();
    const first = h.callbacks();
    await act(async () => first.appear());
    await act(async () => first.close(false));
    await h.select(2, true);
    expect(h.sheet().props.isPresented).toBe(false);
    await act(async () => first.dismissed());
    expect(h.lookup.close).toHaveBeenCalledOnce();
    expect(h.sheet().props.isPresented).toBe(true);
    await act(async () => h.callbacks().appear());
    await act(async () => { first.dismissed(); first.close(false); });
    expect(h.lookup.close).toHaveBeenCalledOnce();
    expect(h.onScreenChange).toHaveBeenLastCalledWith(true);
  });

  it('allows reselection when the previous content vanished without a dismissal callback', async () => {
    const h = await lookupSheet();
    const native = h.callbacks();
    const old = h.sheet();
    await act(async () => native.appear());
    await act(async () => native.disappear());
    expect(h.lookup.close).not.toHaveBeenCalled();
    await h.select(2, true);
    expect(h.sheet() === old).toBe(false);
    expect(h.sheet().props.isPresented).toBe(true);
    await act(async () => h.callbacks().appear());
    await act(async () => native.dismissed());
    expect(h.lookup.close).not.toHaveBeenCalled();
    expect(h.onScreenChange).toHaveBeenLastCalledWith(true);
  });

  it('reports an external close before the native sheet finishes going away', async () => {
    const h = await lookupSheet();
    const native = h.callbacks();
    await act(async () => native.appear());
    await act(async () => h.lookup.close(false));
    expect(h.onScreenChange).toHaveBeenLastCalledWith(false);
    await act(async () => native.dismissed());
    expect(h.lookup.close).toHaveBeenCalledOnce();
  });
});

it.each(['Add note', 'Edit note'] as const)('saves from %s and returns to its destination', async action => {
  Object.assign(platform, { isPad: false, constants: { interfaceIdiom: 'phone' } });
  Object.assign(screen, { width: 402, height: 874 });
  const mark: SavedHighlight = { id: 1, section: 0, cfi: 'range', text: 'against', block: 0, offset: 0, endBlock: 0,
    chapter: 'One', chapterKey: '1', colour: 'yellow', note: action === 'Add note' ? null : 'Earlier thought', noteCreatedAt: null };
  const lookup: LookupHandle = {
    selection: { text: mark.text, mode: 'dictionary', selecting: false, attempt: 0, highlight: { id: mark.id } },
    writingNote: null, setWritingNote: next => {
      lookup.writingNote = typeof next === 'function' ? next(lookup.writingNote) : next;
      view().update(render());
    },
    highlightOnly: true, result: null, error: null, audioError: null, loading: false, pronouncing: false,
    close: vi.fn(), mode: vi.fn(), editHighlight: vi.fn(), retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(), cancelRequest: vi.fn(),
  };
  const save = vi.fn(() => true);
  const render = () => createElement(LookupDrawer, {
    lookup, service: 'youdao' as const, onService: vi.fn(), onHighlight: vi.fn(), highlightContent: null, noteTarget: mark, onSaveNote: save,
  });
  lookup.close = vi.fn(() => {
    lookup.selection = null;
    lookup.writingNote = null;
    view().update(render());
  });
  await act(async () => { mounted = create(render()); });
  const sheet = view().root.findAll(node => String(node.type) === 'BottomSheet' && node.props.isPresented)[0];
  // The user can tap Add/Edit only once the sheet's content has appeared.
  const group = sheet.findAll(node => String(node.type) === 'Group')[0];
  await act(async () => group.props.modifiers.find((m: { appear?: unknown }) => m.appear).appear());
  const detents = () => sheet.findAll(node => String(node.type) === 'Group')[0].props.modifiers
    .find((modifier: { detents?: unknown }) => modifier.detents);
  const press = (label: string) => act(async () => {
    view().root.findAll(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label)[0].props.onPress();
  });
  const originalDetents = detents();
  const footer = sheet.findAll(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Copy selected')[0];
  await press(action);
  const editor = sheet.findAll(node => node !== sheet && String(node.type) === 'BottomSheet')[0];
  expect(editor.props.isPresented).toBe(true);
  expect(sheet.props.isPresented).toBe(true);
  expect(detents()).toEqual(originalDetents);
  const input = editor.findAll(node => String(node.type) === 'TextInput')[0];
  expect(input.props.autoFocus).toBe(true);
  await act(async () => input.props.onChangeText('One thought'));
  save.mockReturnValueOnce(false);
  await press('Done');
  expect(editor.props.isPresented).toBe(true);
  expect(lookup.close).not.toHaveBeenCalled();

  await press('Done');
  expect(save).toHaveBeenLastCalledWith(1, 'One thought', expect.any(Number));
  if (action === 'Add note') {
    expect(lookup.close).toHaveBeenCalledOnce();
    expect(sheet.props.isPresented).toBe(false);
    expect(view().root.findAll(node => String(node.type) === 'TextInput')).toHaveLength(0);
  } else {
    expect(editor.props.isPresented).toBe(false);
    await act(async () => editor.props.onDismiss());
    expect(lookup.close).not.toHaveBeenCalled();
    expect(sheet.props.isPresented).toBe(true);
    expect(detents()).toEqual(originalDetents);
    expect(sheet.findAll(node => node === footer)).toHaveLength(1);
  }
});

async function mountHighlights(document: string, listOpen = false) {
  let select: (event: SelectionMessage) => void;
  const publish = vi.fn<ReaderBridge['setSavedHighlights']>();
  const bridge = { setLookupEnabled() {}, setSavedHighlights: publish, browse: vi.fn(), expandSelection: vi.fn(), closeLookup: vi.fn(),
    onSelection(callback: typeof select) { select = callback; return () => {}; } } as unknown as ReaderBridge;
  const reading = { bridge, pause() {}, play() {}, carryOn() {}, status: { playing: false } };
  function Reader({ listOpen }: { listOpen: boolean }) {
    const lookup = useLookup({ ...DEFAULT_LOOKUP, enabled: false }, reading, true, reading.pause, vi.fn());
    return createElement(SavedHighlights, { document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen,
      renderLookup: tab => createElement(LookupDrawer, { ...tab, lookup, service: 'youdao', onService: vi.fn() }) });
  }
  await act(async () => { mounted = create(createElement(Reader, { listOpen })); });
  const openList = () => act(async () => view().update(createElement(Reader, { listOpen: true })));
  const closeList = () => act(async () => view().update(createElement(Reader, { listOpen: false })));
  const selectNew = () => act(async () => {
    select({ type: SELECTION_MESSAGE, session: 1, text: 'soil', multipleWords: false, selecting: false,
      location: { section: 0, cfi: 'next', text: 'soil', block: 1, offset: 0, endBlock: 1, inside: null, top: 40, bottom: 60 } });
  });
  const selectMark = (id: number, direct = false) => act(async () => {
    const passage = readHighlights(document).find(mark => mark.id === id)!;
    select({ type: SELECTION_MESSAGE, session: 1, text: passage.text, multipleWords: passage.text.includes(' '), selecting: false,
      tappedMark: direct ? 'note' : undefined, location: { ...passage, inside: id, top: 0, bottom: 20 } });
  });
  const press = (label: string) => act(async () => {
    view().root.findByProps({ accessibilityLabel: label }).props.onPress();
  });
  return { bridge, publish, openList, closeList, selectMark, selectNew, press, deliver: (event: SelectionMessage) => select(event) };
}

it('returns to the same Highlight after an interrupted Edit note (#553)', async () => {
  const document = 'interrupted';
  const passage = { section: 0, cfi: 'first', text: 'cloud', block: 0, offset: 0, endBlock: 0 };
  const id = saveHighlight(document, passage, 'One', '1', 'green');
  saveHighlightNote(document, id, 'Earlier thought', 1);
  const { bridge, selectMark, press } = await mountHighlights(document);
  await selectMark(id);
  await press('Edit note');
  const editor = view().root.findAll(node => String(node.type) === 'BottomSheet')[1];
  await act(async () => view().root.findByProps({ accessibilityLabel: 'Note text' }).props.onChangeText('New thought'));
  const interrupt = () => act(async () => { app.change('inactive'); app.change('background'); app.change('active'); });
  await interrupt();
  expect(bridge.closeLookup).not.toHaveBeenCalled();
  expect(readHighlights(document)[0].note).toBe('Earlier thought');
  await press('Done');
  await act(async () => editor.props.onDismiss());
  expect(readHighlights(document)[0]).toMatchObject({ id, note: 'New thought' });
  expect(view().root.findAll(node => String(node.type) === 'BottomSheet' && node.props.isPresented)).toHaveLength(1);
  expect(view().root.findByProps({ accessibilityLabel: 'Edit note' }).props.disabled).toBe(false);
  expect(view().root.findByProps({ children: 'New thought' }).props.selectable).toBe(true);
  await interrupt();
  expect(bridge.closeLookup).toHaveBeenCalledWith(false);
  expect(view().root.findAll(node => String(node.type) === 'BottomSheet' && node.props.isPresented)).toHaveLength(0);
});

it.each([true, false])('preserves the open Note when Undo expires during editing (direct=%s) (#556)', async direct => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const document = 'pending-' + direct;
  const whole = { section: 4, cfi: 'whole', text: 'white clouds', block: 1, offset: 0, endBlock: 1 };
  const left = { ...whole, cfi: 'left', text: 'white cloud' };
  const right = { ...whole, cfi: 'right', text: 'clouds', offset: 6 };
  saveHighlight(document, whole, 'One', 'one', 'pink');
  const earlier = saveHighlight(document, left, 'One', 'one', 'yellow');
  const later = saveHighlight(document, right, 'One', 'one', 'green');
  saveHighlightNote(document, earlier, 'First note', 100);
  saveHighlightNote(document, later, 'Second note', 200);
  const { publish, closeList, selectMark, press } = await mountHighlights(document, true);
  await press('Actions for white clouds');
  await act(async () => app.alert.mock.lastCall![2].find((button: { text: string }) => button.text === 'Remove').onPress());
  await press('clouds, has note');
  const report = () => act(async () => {
    const [paint, receive] = publish.mock.lastCall!;
    if (paint.length === 2) receive!([{ passage: whole, members: paint.map(({ id, cfi }) => ({ id, cfi })) }]);
  });
  await report();
  await closeList();
  await selectMark(later, direct);
  if (!direct) await press('Edit note');
  const editor = view().root.findAll(node => String(node.type) === 'BottomSheet').at(-1)!;
  const field = view().root.findByProps({ accessibilityLabel: 'Note text' });
  await act(async () => field.props.onChangeText('Revised second'));
  await act(async () => { vi.advanceTimersByTime(6000); });
  await report();
  expect(view().root.findByProps({ accessibilityLabel: 'Note text' })).toBe(field);
  await press('Done');
  expect(readHighlights(document).map(mark => mark.note)).toEqual(['First note', 'Revised second']);
  await report();
  const reports = publish.mock.calls.length;
  await act(async () => editor.props.onDismiss());
  expect(publish.mock.calls.length).toBeGreaterThan(reports);
  await report();
  expect(readHighlights(document).map(mark => mark.note)).toEqual(['First note\n\nRevised second']);
});

it.each([true, false])('edits the complete joined Note despite a failed list refresh (direct=%s) (#800)', async direct => {
  const document = 'join-refresh-' + direct;
  const whole = { section: 0, cfi: 'whole', text: 'white cloud', block: 1, offset: 0, endBlock: 1 };
  const part = { ...whole, cfi: 'part', text: 'cloud', offset: 6 };
  const inner = saveHighlight(document, part, 'One', 'one');
  const outer = saveHighlight(document, whole, 'One', 'one');
  saveHighlightNote(document, inner, 'Keep', 100);
  saveHighlightNote(document, outer, 'Outer', 200);
  const { publish, selectMark, press } = await mountHighlights(document);
  const [members, receive] = publish.mock.lastCall!;
  const fault = vi.spyOn(store, 'readHighlights').mockImplementationOnce(() => { throw new Error('disk I/O error'); });
  try {
    await act(async () => receive!([{ passage: whole, members: [...members] }]));
  } finally { fault.mockRestore(); }
  expect(readHighlights(document).map(row => row.note)).toEqual(['Outer\n\nKeep']);
  await selectMark(outer, direct);
  if (!direct) await press('Edit note');
  const field = view().root.findByProps({ accessibilityLabel: 'Note text' });
  await act(async () => field.props.onChangeText(field.props.defaultValue + '!'));
  await press('Done');
  expect(readHighlights(document).map(row => row.note)).toEqual(['Outer\n\nKeep!']);
  expect(publish.mock.lastCall![0].map(mark => mark.id)).toEqual([outer]);
});

it.each([
  ['before', 'Edit note', true], ['after', 'Edit note', true],
  ['before', 'Edit note', false], ['after', 'Add note', false],
] as const)('keeps both contributions when a chapter joins just %s %s (survives=%s, #980)', async (order, action, survives) => {
  const document = 'join-opening-' + order + action + survives;
  const whole = { section: 0, cfi: 'whole', text: 'white cloud', block: 1, offset: 0, endBlock: 1 };
  const inner = saveHighlight(document, { ...whole, cfi: 'part', text: 'cloud', offset: 6 }, 'One', 'one');
  const outer = saveHighlight(document, whole, 'One', 'one');
  if (action === 'Edit note') saveHighlightNote(document, inner, 'Keep', 100);
  saveHighlightNote(document, outer, 'Outer', 200);
  const expected = action === 'Edit note' ? 'Outer\n\nKeep' : 'Outer';
  const { publish, selectMark, press } = await mountHighlights(document);
  await selectMark(survives ? outer : inner);
  const [members, receive] = publish.mock.lastCall!;
  const join = () => receive!([{ passage: whole, members: [...members] }]);
  const edit = view().root.findByProps({ accessibilityLabel: action }).props.onPress;
  await act(async () => {
    if (order === 'before') join();
    edit();
    if (order === 'after') join();
  });
  expect(readHighlights(document).map(row => row.note)).toEqual([expected]);
  const field = view().root.findByProps({ accessibilityLabel: 'Note text' });
  expect(field.props.defaultValue).toBe(expected);
  await act(async () => field.props.onChangeText(field.props.defaultValue + '!'));
  await press('Done');
  expect(readHighlights(document)).toMatchObject([{ id: outer, note: expected + '!' }]);
  expect(view().root.findAll(node => String(node.type) === 'BottomSheet' && node.props.isPresented))
    .toHaveLength(action === 'Add note' ? 0 : 1);
});

it.each([
  ['note', true], ['note', false], ['highlight', true], ['highlight', false],
] as const)('keeps the joined range when a stale %s tap arrives (survives=%s, #995)', async (tappedMark, survives) => {
  const document = 'join-tap-' + tappedMark + survives;
  const whole = { section: 0, cfi: 'whole', text: 'white cloud soil', block: 1, offset: 0, endBlock: 1 };
  const left = saveHighlight(document, { ...whole, cfi: 'left', text: 'white cloud' }, 'One', 'one');
  const right = saveHighlight(document, { ...whole, cfi: 'right', text: 'cloud soil', offset: 6 }, 'One', 'one');
  if (tappedMark === 'note') {
    saveHighlightNote(document, left, 'First', 100);
    saveHighlightNote(document, right, 'Second', 200);
  }
  const { bridge, publish, deliver } = await mountHighlights(document);
  const painted = readHighlights(document)[survives ? 1 : 0];
  const [members, receive] = publish.mock.lastCall!;
  await act(async () => receive!([{ passage: whole, members: [...members] }]));
  const joined = readHighlights(document);
  expect(joined).toMatchObject([{ id: right, cfi: whole.cfi }]);
  await act(async () => deliver({ type: SELECTION_MESSAGE, session: 1, text: painted.text, multipleWords: true,
    selecting: false, tappedMark, location: { ...painted, inside: painted.id, top: 0, bottom: 20 } }));
  expect(readHighlights(document)).toEqual(joined);
  if (tappedMark === 'note') {
    expect(view().root.findByProps({ accessibilityLabel: 'Note text' }).props.defaultValue).toBe('First\n\nSecond');
  } else {
    expect(bridge.expandSelection).toHaveBeenCalledWith(painted.cfi, whole.cfi, expect.any(Function));
    await act(async () => deliver({ type: SELECTION_MESSAGE, session: 1, text: whole.text, multipleWords: true,
      selecting: false, location: { ...whole, inside: right, top: 0, bottom: 20 } }));
    expect(view().root.findByProps({ accessibilityLabel: 'Add note' }).props.disabled).toBe(false);
    expect(readHighlights(document)).toEqual(joined);
  }
});

it.each(['Highlights', 'save'])('recovers a failed first read on the next %s (#822)', async action => {
  const document = 'read-recovery-' + action;
  const mark = { section: 0, cfi: 'first', text: 'cloud', block: 0, offset: 0, endBlock: 0 };
  const id = saveHighlight(document, mark, 'One', '1');
  saveHighlightNote(document, id, 'Thought', 1);
  const fault = vi.spyOn(store, 'readHighlights').mockImplementationOnce(() => { throw new Error('disk I/O error'); });
  try {
    const { publish, openList, press, selectNew } = await mountHighlights(document);
    expect(app.alert).toHaveBeenLastCalledWith('Could not read highlights', expect.stringContaining('disk I/O error'));
    if (action === 'save') {
      await selectNew();
      await press('pink');
      expect(publish.mock.lastCall![0]).toMatchObject([{ id, hasNote: true }, { text: 'soil', colour: 'pink' }]);
    } else {
      await openList();
      expect(publish.mock.lastCall![0]).toMatchObject([{ id, hasNote: true }]);
      expect(view().root.findAllByProps({ accessibilityLabel: 'cloud, has note' })).toHaveLength(1);
    }
  } finally { fault.mockRestore(); }
});

it.each(['read', 'write'])('only keeps Done open when the Note write fails (%s refusal, #822)', async failure => {
  const document = 'done-' + failure;
  const mark = { section: 0, cfi: 'first', text: 'cloud', block: 0, offset: 0, endBlock: 0 };
  const id = saveHighlight(document, mark, 'One', '1');
  saveHighlightNote(document, id, 'Earlier', 100);
  const { selectMark, press } = await mountHighlights(document);
  await selectMark(id, true);
  const editor = view().root.findAll(node => String(node.type) === 'BottomSheet').at(-1)!;
  const field = view().root.findByProps({ accessibilityLabel: 'Note text' });
  await act(async () => field.props.onChangeText('Updated'));
  const refuse = () => { throw new Error('disk I/O error'); };
  const fault = failure === 'read' ? vi.spyOn(store, 'readHighlights').mockImplementationOnce(refuse)
    : vi.spyOn(store, 'saveHighlightNote').mockImplementationOnce(refuse);
  try { await press('Done'); } finally { fault.mockRestore(); }
  if (failure === 'write') {
    expect(readHighlights(document)[0].note).toBe('Earlier');
    expect(editor.props.isPresented).toBe(true);
    expect(view().root.findByProps({ accessibilityLabel: 'Note text' })).toBe(field);
    await press('Done');
  }
  expect(readHighlights(document)[0]).toMatchObject({ note: 'Updated', noteCreatedAt: 100 });
  expect(editor.props.isPresented).toBe(false);
});

async function drawer(extra = {}) {
  const close = vi.fn();
  const props = { visible: true, title: 'Appearance', onClose: close, children: null, ...extra };
  await act(async () => { mounted = create(createElement(Drawer, props)); });
  const modifiers = () => view().root.findAll((node) => String(node.type) === 'Group')[0].props.modifiers;
  return {
    close,
    modifiers,
    detents: () => modifiers().find((m: Record<string, unknown>) => m.detents),
    interaction: () => modifiers().find((m: Record<string, unknown>) => m.interaction).interaction,
    frame: () => modifiers().find((m: Record<string, unknown>) => m.frame)?.frame,
    sizing: () => modifiers().find((m: Record<string, unknown>) => m.sizing),
    dismissalGuard: () => modifiers().find((m: Record<string, unknown>) => 'interactiveDismissDisabled' in m)?.interactiveDismissDisabled,
    closers: () => view().root.findAll((node) => String(node.type) === 'Pressable' && /^Close /.test(node.props.accessibilityLabel ?? '')),
    update: async (next = {}) => { Object.assign(props, next); await act(async () => view().update(createElement(Drawer, props))); },
  };
}

// These check the real shared boundary's requests and React lifetime, not
// UIKit geometry. #361's native placement/input loop is a separate gate.
describe('the window-relative native tablet/Mac Drawer contract (#361)', () => {
  it('requests fitted window-relative geometry, an undimmed opening height and no close button', async () => {
    const d = await drawer();
    expect(d.detents().detents).toEqual([{ height: 590 }, 'large']);
    expect(d.interaction()).toEqual({ type: 'enabledUpThrough', detent: { height: 590 } });
    expect(d.frame()).toEqual({ idealWidth: 580, idealHeight: 1180 });
    expect(d.sizing()).toEqual({ sizing: 'fitted', options: { fitted: { horizontal: true, vertical: true } } });
    expect(d.closers()).toHaveLength(0);
    expect(d.dismissalGuard()).toBe(false);
    Object.assign(screen, { width: 390, height: 600 });
    await d.update();
    expect(d.detents().options.selection).toEqual({ height: 300 });
    expect(d.frame()).toEqual({ idealWidth: 390, idealHeight: 600 });
    expect(d.closers()).toHaveLength(0);
  });

  it('requests each chosen height from the app window, not the internal form', async () => {
    const d = await drawer();
    for (const percent of [40, 50, 60, 70, 80, 90]) {
      settings.drawerHeight = percent;
      await d.update();
      expect(d.detents().detents[0]).toEqual({ height: 1180 * percent / 100 });
    }
  });

  it('keeps a dismissal guard in the modifier chain from the first presentation', async () => {
    const d = await drawer();
    const count = d.modifiers().length;
    expect(d.dismissalGuard()).toBe(false);
    await act(async () => d.detents().options.onSelectionChange('large'));
    expect(d.dismissalGuard()).toBe(true);
    expect(d.modifiers()).toHaveLength(count);
    await act(async () => d.detents().options.onSelectionChange({ height: 590 }));
    expect(d.dismissalGuard()).toBe(false);
    expect(d.modifiers()).toHaveLength(count);
  });

  it('accepts native contraction without closing the Drawer or keeping the guard enabled', async () => {
    const d = await drawer();
    await act(async () => d.detents().options.onSelectionChange('large'));
    await act(async () => d.detents().options.onSelectionChange({ height: 590 }));
    expect(d.detents().options.selection).toEqual({ height: 590 });
    expect(d.dismissalGuard()).toBe(false);
    expect(d.close).not.toHaveBeenCalled();
  });

  it('keeps expanded through rotation, then opens at the chosen height next time', async () => {
    const d = await drawer({ onBack: vi.fn(), action: { label: 'Select all', onPress: vi.fn() } });
    await act(async () => d.detents().options.onSelectionChange('large'));
    Object.assign(screen, { width: 1180, height: 820 });
    await d.update();
    expect(d.detents().options.selection).toBe('large');
    expect(d.interaction()).toEqual({ type: 'enabledUpThrough', detent: { height: 410 } });
    expect(d.frame()).toEqual({ idealWidth: 580, idealHeight: 820 });
    expect(d.closers()).toHaveLength(0);
    await d.update({ visible: false });
    const sheet = view().root.findAll((node) => String(node.type) === 'BottomSheet')[0];
    await act(async () => sheet.props.onDismiss());
    settings.drawerHeight = 60;
    await d.update({ visible: true });
    expect(d.detents().options.selection).toEqual({ height: 492 });
    expect(d.dismissalGuard()).toBe(false);
  });

  it('keeps its content mounted through size and height-state changes', async () => {
    const mount = vi.fn();
    const unmount = vi.fn();
    function Content() {
      useEffect(() => { mount(); return unmount; }, []);
      return createElement('NativeList');
    }
    const d = await drawer({ children: createElement(Content) });
    Object.assign(screen, { width: 390, height: 600 });
    await d.update();
    await act(async () => d.detents().options.onSelectionChange('large'));
    expect(mount).toHaveBeenCalledOnce();
    expect(unmount).not.toHaveBeenCalled();
  });

  it('keeps the measured phone geometry and modifier policy unchanged', async () => {
    Object.assign(platform, { isPad: false, constants: { interfaceIdiom: 'phone' } });
    Object.assign(screen, { width: 402, height: 874 });
    const d = await drawer();
    const height = drawerDetentHeight(50, { width: 402, height: 874, bottomInset: 20 });
    expect(d.detents()).toEqual({ detents: [{ height }, 'large'], options: undefined });
    expect(d.frame()).toBeUndefined();
    expect(d.sizing()).toBeUndefined();
    expect(d.dismissalGuard()).toBeUndefined();
    expect(d.closers()).toHaveLength(0);
  });

  it('lets phone sheet content fill its own horizontal bounds without dropping bottom padding (#362)', async () => {
    Object.assign(platform, { isPad: false, constants: { interfaceIdiom: 'phone' } });
    Object.assign(screen, { width: 466, height: 678 });
    Object.assign(safeArea, { right: 84 });
    const d = await drawer();
    const areas = () => d.modifiers().filter((m: Record<string, unknown>) => m.safeArea).map((m: Record<string, unknown>) => m.safeArea);
    expect(areas()).toEqual([
      { regions: 'container', edges: 'bottom' },
      { regions: 'container', edges: 'horizontal' },
    ]);
    const count = d.modifiers().length;
    Object.assign(screen, { width: 951, height: 669 });
    Object.assign(safeArea, { right: 0 });
    await d.update();
    expect(d.modifiers()).toHaveLength(count);
    expect(areas()).toHaveLength(2);
    const body = view().root.findAll((node) => String(node.type) === 'View' && node.props.onAccessibilityEscape)[0];
    expect(body.props.style[1].paddingBottom).toBe(safeArea.bottom + 16);
  });

  it('does not change tablet/Mac horizontal content avoidance (#362)', async () => {
    safeArea.right = 84;
    const d = await drawer();
    expect(d.modifiers().filter((m: Record<string, unknown>) => m.safeArea)).toEqual([
      { safeArea: { regions: 'container', edges: 'bottom' } },
    ]);
    expect(d.frame()).toEqual({ idealWidth: 580, idealHeight: 1180 });
  });

  it('removes the Mac cross without removing Share', async () => {
    Object.assign(platform, { isPad: false, constants: { interfaceIdiom: 'mac' } });
    const share = vi.fn();
    const d = await drawer({ titleLeft: true, action: { icon: 'share', label: 'Share', onPress: share } });
    expect(d.closers()).toHaveLength(0);
    const button = view().root.findAll((node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Share')[0];
    await act(async () => button.props.onPress());
    expect(share).toHaveBeenCalledOnce();
  });

  it('keeps Back and the page action without any close control', async () => {
    const back = vi.fn();
    const action = vi.fn();
    const d = await drawer({ onBack: back, action: { label: 'Select all', onPress: action } });
    expect(d.closers()).toHaveLength(0);
    const buttons = view().root.findAll((node) => String(node.type) === 'Pressable');
    await act(async () => buttons.find((node) => node.props.accessibilityLabel === 'Back from Appearance')?.props.onPress());
    const pageAction = buttons.find((node) => node.findAll((child) => String(child.type) === 'Text' && child.props.children === 'Select all').length > 0);
    if (!pageAction) throw new Error('Select all action is missing');
    await act(async () => pageAction.props.onPress());
    expect(back).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledOnce();
  });
});

it('keeps native sheet detents in compact height only for the ordinary landscape Reader (#748)', async () => {
  const props = { visible: true, onClose: vi.fn(), title: 'Voice', children: null };
  const render = (landscape: boolean) => createElement(PhoneLandscape.Provider, { value: landscape },
    createElement(Drawer, props));
  await act(async () => { mounted = create(render(true)); });
  const modifiers = () => view().root.find(node => String(node.type) === 'Group').props.modifiers;
  expect(modifiers()).toContainEqual({ $type: 'openReaderLandscapeDrawer' });
  await act(async () => view().update(render(false)));
  expect(modifiers()).not.toContainEqual({ $type: 'openReaderLandscapeDrawer' });
});

async function translationDrawer() {
  const cancelRequest = vi.fn(), onService = vi.fn();
  const lookup: LookupHandle = {
    selection: { text: 'tall trees', mode: 'translation', selecting: false, attempt: 0 },
    result: null, highlightOnly: false, error: null, audioError: null, loading: false, pronouncing: false,
    writingNote: null, setWritingNote: vi.fn(), cancelRequest,
    close: vi.fn(), mode: vi.fn(), editHighlight: vi.fn(), retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(),
  };
  const render = () => createElement(LookupDrawer, {
    lookup, service: 'microsoft', onService, onHighlight: vi.fn(), onSaveNote: vi.fn(), highlightContent: null,
  });
  await act(async () => { mounted = create(render()); });
  const result = async (text: string) => {
    lookup.result = { source: 'Microsoft', text, pronunciations: [] };
    await act(async () => view().update(render()));
  };
  return { cancelRequest, onService, result };
}

it('retires a pending translation only when the Service actually changes (#815)', async () => {
  const { cancelRequest, onService } = await translationDrawer();
  const menu = view().root.find(node => String(node.type) === 'ChoiceMenu');
  await act(async () => menu.props.onChoose('microsoft'));
  expect(cancelRequest).not.toHaveBeenCalled();
  await act(async () => menu.props.onChoose('google'));
  expect(cancelRequest).toHaveBeenCalledOnce();
  expect(onService).toHaveBeenLastCalledWith('google');
});

it.each(['success', 'failure'])('ignores a late Copy result %s after the result changes (#835)', async outcome => {
  const { result } = await translationDrawer();
  await result('first translation');
  const pending = Promise.withResolvers<boolean>();
  clipboard.mockReset().mockReturnValueOnce(pending.promise);
  const copy = (label: string) => view().root.find(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label);
  const feedback = () => copy('Copy result').find(node => String(node.type) === 'Text').props.children;
  const errors = () => view().root.findAll(node => String(node.type) === 'Text' && node.props.children === 'Could not copy. Try again.');
  await act(async () => copy('Copy result').props.onPress());
  expect(clipboard).toHaveBeenCalledExactlyOnceWith('first translation');
  await result('second translation');
  await act(async () => {
    if (outcome === 'success') pending.resolve(true);
    else pending.reject(new Error('Clipboard refused'));
  });
  expect(feedback()).toBe('Copy result');
  expect(errors()).toHaveLength(0);
  clipboard.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('Clipboard refused')).mockResolvedValue(true);
  await act(async () => copy('Copy result').props.onPress());
  expect(clipboard).toHaveBeenLastCalledWith('second translation');
  expect(feedback()).toBe('Copied');
  await act(async () => copy('Copy result').props.onPress());
  expect(errors()).toHaveLength(1);
  expect(feedback()).toBe('Copy result');
  await act(async () => copy('Copy result').props.onPress());
  expect(feedback()).toBe('Copied');
  expect(errors()).toHaveLength(0);
  await act(async () => copy('Copy selected').props.onPress());
  expect(clipboard).toHaveBeenLastCalledWith('tall trees');
});

describe('short Drawer content (#752)', () => {
  it('keeps Contents explanations readable without crowding out the list at large text sizes', async () => {
    const contents = contentsOf([{ id: '1', label: 'Chapter', href: 'unknown', subitems: [] }], []);
    const props = { visible: true, onClose: vi.fn(), spineKnown: false, place: null, onGo: vi.fn(), downloaded: new Set<number>() };
    await act(async () => { mounted = create(createElement(ContentsSheet, { ...props, contents: EMPTY_CONTENTS })); });
    const explanation = () => view().root.find(node => String(node.type) === 'ScrollView');
    expect(explanation().findAll(node => String(node.type) === 'Footnote')).toHaveLength(1);
    await act(async () => view().update(createElement(ContentsSheet, { ...props, contents })));
    expect(explanation().props.style).toMatchObject({ maxHeight: '50%' });
    expect(explanation().findAll(node => String(node.type) === 'Footnote')).toHaveLength(1);
    expect(explanation().findAll(node => String(node.type) === 'Pressable')).toHaveLength(0);
  });

  it('gives Translate a scrolling result even at a 40% landscape opening', async () => {
    const lookup: LookupHandle = {
      selection: { text: 'tall trees', mode: 'translation', selecting: false, attempt: 0 },
      result: { source: 'Youdao', text: 'Trees', pronunciations: [] },
      highlightOnly: false, error: null, audioError: null, loading: false, pronouncing: false,
      writingNote: null, setWritingNote: vi.fn(),
      close: vi.fn(), mode: vi.fn(), editHighlight: vi.fn(), retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(), cancelRequest: vi.fn(),
    };
    await act(async () => {
      mounted = create(createElement(LookupDrawer, {
        lookup, service: 'youdao', onService: vi.fn(), onHighlight: vi.fn(), onSaveNote: vi.fn(), highlightContent: null,
      }));
    });
    const body = view().root.find(node => String(node.type) === 'View' && !!node.props.onAccessibilityEscape);
    const scroll = body.find(node => String(node.type) === 'ScrollView');
    const button = body.find(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Copy selected');
    const copy = scroll.find(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Copy result');
    expect(copy.parent!.props.style.flexWrap).toBe('wrap');
    for (const height of [197, 146, 402, 146, 437]) {
      await act(async () => body.props.onLayout({ nativeEvent: { layout: { height } } }));
      const compact = height < 200;
      expect(scroll.findAll(node => String(node.type) === 'ChoiceMenu')).toHaveLength(compact ? 1 : 0);
      const style = Object.assign({}, ...button.props.style({ pressed: false }));
      expect(style.marginTop).toBe(compact ? 0 : 12);
      expect(body.find(node => String(node.type) === 'ScrollView')).toBe(scroll);
    }
  });

  it('fits the pinned preview, presets and target across a short wide Highlight page without restarting the picker', async () => {
    await drawer({ children: createElement(HighlightPage, { appearance: DEFAULT_APPEARANCE, onChange: vi.fn() }) });
    const page = view().root.findByProps({ testID: 'highlight-page' });
    const pinned = page.findByProps({ testID: 'highlight-preview' }).parent!.parent!;
    let palette;
    for (const [width, height, wide] of [[402, 325, false], [874, 84, true], [874, 289, false], [667, 54, true], [402, 325, false]] as const) {
      await act(async () => page.props.onLayout({ nativeEvent: { layout: { width, height } } }));
      expect(Object.assign({}, ...[pinned.props.style].flat()).flexDirection === 'row').toBe(wide);
      const current = page.find(node => String(node.type) === 'Palette');
      palette ??= current;
      expect(current).toBe(palette);
    }
  });
});

it.each([
  ['sentence', true], ['sentence', false], ['word', true], ['word', false],
] as const)('keeps the last %s palette edit when returning to the starting opacity (batched %s, #1013)', async (target, batched) => {
  let saved = DEFAULT_APPEARANCE;
  const edits: number[] = [];
  function Screen() {
    const [appearance, show] = useState(saved);
    return createElement(HighlightPage, { appearance, onChange: edit => {
      saved = edit(saved);
      edits.push(saved.highlight[target].opacity);
      show(saved);
    } });
  }
  await drawer({ children: createElement(Screen) });
  const page = view().root.findByProps({ testID: 'highlight-page' });
  await act(async () => page.props.onLayout({ nativeEvent: { layout: { width: 402, height: 325 } } }));
  if (target === 'word') await act(async () => page.findByType('Picker' as never).props.onSelectionChange('word'));
  const palette = () => page.findByType('Palette' as never).props;
  const initial = palette().selection.color;
  const send = (eventCount: number, color: string) => palette().onSelectionChange({ nativeEvent: { color, eventCount } });
  const change = () => send(1, saved.highlight[target].color + '40'); // 25%
  if (batched) await act(async () => { change(); send(2, initial); });
  else {
    await act(async () => change());
    await act(async () => send(2, initial));
  }
  expect(palette().selection).toEqual({ eventCount: 2, color: initial });
  expect(saved).toEqual(DEFAULT_APPEARANCE);
  // One more alpha byte rounds to the same stored percentage on both Blue marks.
  await act(async () => send(3, saved.highlight[target].color + (target === 'sentence' ? '39' : '62')));
  expect(palette().selection).toEqual({ eventCount: 3, color: initial });
  expect(edits).toEqual([25, DEFAULT_APPEARANCE.highlight[target].opacity]);

  // A preset changes both levels without sending a native picker event.
  await act(async () => page.findByProps({ accessibilityLabel: 'Amber' }).props.onPress());
  const preset = saved.highlight;
  expect(palette().selection.color).not.toBe(initial);
  await act(async () => send(4, initial));
  expect(saved.highlight).toEqual({ ...preset, [target]: DEFAULT_APPEARANCE.highlight[target] });
});

it('finishes a waiting Markdown choice superseded before presentation (#988)', async () => {
  const sheets = () => view().root.findAll(node => String(node.type) === 'BottomSheet');
  const render = (contents: boolean, voice: boolean) => {
    const first = { title: 'Contents', visible: contents, children: null, onClose: () => view().update(render(false, voice)) };
    const second = { title: 'Voice', visible: voice, children: null, onClose: () => view().update(render(contents, false)) };
    return createElement('View', null, createElement(Drawer, first), createElement(Drawer, second), createElement(MarkdownSelection));
  };
  await act(async () => { mounted = create(render(true, false)); });
  const contents = sheets()[0];
  expect(contents.props.isPresented).toBe(true);
  const cancelled = vi.fn();
  await act(async () => { void chooseManuscripts(['a.md', 'b.md']).then(cancelled); });
  expect(contents.props.isPresented).toBe(false);
  expect(sheets()[2].props.isPresented).toBe(false);
  await act(async () => view().update(render(false, true)));
  expect(sheets()[1].props.isPresented).toBe(false);
  await act(async () => contents.props.onDismiss());
  expect(sheets()[1].props.isPresented).toBe(true);
  expect(cancelled).toHaveBeenCalledExactlyOnceWith([]);
  expect(currentChoice()).toBeUndefined();

  const next = vi.fn();
  await act(async () => { void chooseManuscripts(['c.md', 'd.md']).then(next); });
  await act(async () => sheets()[1].props.onDismiss());
  const selection = sheets()[2];
  expect(selection.props.isPresented).toBe(true);
  await act(async () => selection.props.onIsPresentedChange(false));
  expect(next).not.toHaveBeenCalled();
  await act(async () => selection.props.onDismiss());
  expect(next).toHaveBeenCalledExactlyOnceWith([]);
});

it.each(['handoff', 'expansion', 'swipe first'])('keeps repeated dismissal reports in the original Drawer presentation (%s, #851)', async scenario => {
  const complete = vi.fn();
  const sheets = () => view().root.findAll(node => String(node.type) === 'BottomSheet');
  const render = (contents: boolean, voice: boolean) => {
    const first = { title: 'Contents', visible: contents, children: null, onDismiss: complete,
      onClose: () => view().update(render(false, voice)) };
    const second = { title: 'Voice', visible: voice, children: null, onClose: vi.fn() };
    return createElement('View', null, createElement(Drawer, first), createElement(Drawer, second));
  };
  await act(async () => { mounted = create(render(true, false)); });
  const first = sheets()[0];
  if (scenario === 'swipe first') {
    const { onDismiss, onIsPresentedChange } = first.props;
    await act(async () => { onDismiss(); onDismiss(); });
    await act(async () => onIsPresentedChange(false));
    await act(async () => view().update(render(false, true)));
    expect(sheets()[1].props.isPresented).toBe(true);
    expect(complete).toHaveBeenCalledOnce();
    return;
  }
  await act(async () => view().update(render(false, false)));
  const previous = first.props;
  await act(async () => view().update(render(true, false)));
  expect(first.props.isPresented).toBe(false);
  await act(async () => previous.onDismiss());
  const reopened = sheets()[0];
  expect(reopened.props.isPresented).toBe(true);
  const selection = () => reopened.find(node => String(node.type) === 'Group').props.modifiers
    .find((modifier: { detents?: unknown }) => modifier.detents).options;
  await act(async () => selection().onSelectionChange('large'));
  await act(async () => previous.onDismiss());
  if (scenario === 'expansion') {
    expect(selection().selection).toBe('large');
    await act(async () => previous.onIsPresentedChange(false));
    expect(reopened.props.isPresented).toBe(true);
    expect(complete).toHaveBeenCalledOnce();
    expect(first).not.toBe(reopened);
    return;
  }
  await act(async () => view().update(render(true, true)));
  expect(reopened.props.isPresented).toBe(false);
  expect(sheets()[1].props.isPresented).toBe(false);
  await act(async () => reopened.props.onDismiss());
  expect(sheets()[1].props.isPresented).toBe(true);
  expect(complete).toHaveBeenCalledTimes(2);
});

it.each(['Highlights', 'Download'])('keeps the %s actions and title inside a narrow header at large text sizes (#865)', async title => {
  // Local system font reference widths at 17 and 60 points, before padding.
  // The sheet can be narrower than the window and the same buttons stay mounted.
  const select = vi.fn();
  const cancel = vi.fn();
  const all = { label: 'Deselect all', onPress: select };
  const d = await drawer(title === 'Highlights'
    ? { title, leadingAction: all, action: { label: 'Cancel', onPress: cancel } }
    : { title, onBack: cancel, action: all });
  const heading = view().root.find(node => String(node.type) === 'Text' && node.props.accessibilityRole === 'header');
  const actions = view().root.findAll(node => String(node.type) === 'Pressable');
  const style = (styles: unknown) => Object.assign({}, ...[styles].flat());
  try {
    for (const [width, scale] of [[402, 1], [402, 3.53], [375, 3.53], [580, 3.53], [375, 1]]) {
      screen.fontScale = scale;
      await d.update();
      const interior = width - 2 * style(heading.parent!.parent!.props.style).paddingHorizontal;
      const ends = [];
      for (const button of actions) {
        const text = button.findAll(node => String(node.type) === 'Text')[0];
        const target = style(button.props.style({ pressed: false }));
        expect(target.height).toBeGreaterThanOrEqual(44);
        if (!text) { ends.push(target.width); continue; }
        const label = text.props.children;
        const natural = label === 'Cancel' ? (scale === 1 ? 52 : 178) : (scale === 1 ? 88 : 292);
        const end = view().root.find(node => String(node.type) === 'View' && node.props.onLayout &&
          !node.props.onAccessibilityEscape && node.findAll(child => child === button).length > 0);
        const limit = style(end.props.style).maxWidth;
        const ideal = natural + 2 * target.paddingHorizontal + 2 * target.borderWidth;
        const actual = limit?.endsWith('%') ? Math.min(ideal, interior * parseFloat(limit) / 100) : ideal;
        ends.push(actual);
        await act(async () => end.props.onLayout({ nativeEvent: { layout: { width: actual } } }));
        if (scale === 1) expect(actual).toBe(ideal);
        if (actual < ideal || (scale > 1 && target.height < 71)) {
          expect(text.props.adjustsFontSizeToFit).toBe(true);
          expect(button.props.accessibilityLabel).toBe(label);
          expect(target.flexShrink).toBe(1);
        }
      }
      expect(ends[0] + ends[1]).toBeLessThan(interior);
      const clearance = style(heading.parent!.props.style).marginHorizontal;
      expect(clearance).toBeGreaterThanOrEqual(Math.max(...ends));
      expect(interior - 2 * clearance).toBeGreaterThanOrEqual(82);
      if (scale > 1) expect(heading.props.adjustsFontSizeToFit).toBe(true);
    }
    await act(async () => { for (const button of actions) button.props.onPress(); });
    expect(select).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    screen.fontScale = 1;
  }
});

it.each([
  // Column width, nesting level, accessory width, expected room for words.
  [220, 7, 56, 49.5], [220, 5, 88, 33.5], [375, 24, 0, 163],
  [220, 1, 56, 83], [580, 7, 56, 347], [375, 0, 0, 326],
])('keeps chapter words beside their controls at width %i, depth %i, controls %i (#872)', async (width, level, controls, expected) => {
  const press = vi.fn();
  const props = { level, onPress: press, accessibilityLabel: 'Chapter',
    accessory: controls ? createElement('Controls', { style: { width: controls } }) : null,
    children: createElement('Text', null, 'Chapter') };
  await drawer({ children: createElement(DrawerRow, props) });
  const row = view().root.find(node => String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Chapter');
  const style = Object.assign({}, ...row.props.style({ pressed: false }));
  const line = row.find(node => String(node.type) === 'View' && [node.props.style].flat().some(style => style?.flexDirection === 'row' && style.gap));
  const gap = Object.assign({}, ...line.props.style).gap;
  const available = width - style.paddingLeft - style.paddingRight - (controls ? controls + gap : 0);
  const spacer = line.findAll(node => String(node.type) === 'View' && node.props.style?.maxWidth)[0];
  if (level) {
    // Yoga resolves a direct flex child's maximum against the full row
    // during space allocation. Only the inner row knows the words' width.
    expect(spacer?.parent?.props.style.flexDirection).toBe('row');
    expect(spacer?.parent?.parent?.props.style.flex).toBe(1);
  }
  const indent = spacer?.props.style;
  const offset = indent ? Math.min(indent.width, available * parseFloat(indent.maxWidth) / 100) : 0;
  expect(available - offset).toBe(expected);
  expect(row.find(node => String(node.type) === 'Text').props.children).toBe('Chapter');
  await act(async () => row.props.onPress());
  expect(press).toHaveBeenCalledOnce();
});
