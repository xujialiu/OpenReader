import { cloneElement, createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import { SavedHighlights } from '../../src/app/saved-highlights';
import type { LookupHandle } from '../../src/app/use-lookup';
import { EMPTY_CONTENTS } from '../../src/core/document/contents';
import type { HighlightGroup, SavedHighlight } from '../../src/core/document/saved-highlight';
import type { ReaderBridge } from '../../src/renderer/reader-bridge';

const alert = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ Alert: { alert }, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View',
  StyleSheet: { create: (styles: unknown) => styles } }));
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
afterEach(async () => { await act(async () => tree.unmount()); alert.mockClear(); });

// Browsing from Highlights leaves the list open. The chapter can finish
// loading and report its old overlaps while a native alert is still up.
async function legacyChapter(document: string, nested = false) {
  const left = { section: 4, cfi: 'left', text: nested ? 'cloud' : 'white cloud', block: 1, offset: nested ? 6 : 0, endBlock: 1 };
  const right = { ...left, cfi: 'right', text: 'cloud soil', offset: 6 };
  const earlier = saveHighlight(document, left, 'One', 'one', 'yellow');
  const later = saveHighlight(document, right, 'One', 'one', 'green');
  saveHighlightNote(document, earlier, 'First note', 100);
  saveHighlightNote(document, later, 'Second note', 200);
  const group = { passage: nested ? right : { ...left, cfi: 'union', text: 'white cloud soil' },
    members: [{ id: earlier, cfi: left.cfi }, { id: later, cfi: right.cfi }] };
  let upgrade: (groups: HighlightGroup[]) => void;
  const bridge = { browse: vi.fn(), setSavedHighlights(_marks: unknown, callback: typeof upgrade) { upgrade = callback; } } as unknown as ReaderBridge;
  const lookup = { selection: null } as LookupHandle;
  await act(async () => { tree = create(createElement(SavedHighlights, {
    document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen: true, renderLookup: () => null,
  })); });
  const press = (label: string) => act(async () => { tree.root.findByProps({ accessibilityLabel: label }).props.onPress(); });
  await press('cloud soil, has note');
  expect(bridge.browse).toHaveBeenCalledWith(4, '', right.cfi);
  const load = () => act(async () => upgrade([group]));
  const choose = (label: string) => {
    const button = alert.mock.lastCall![2].find((one: { text: string }) => one.text === label);
    return act(async () => button.onPress());
  };
  const select = () => act(async () => tree.root.findByProps({ title: 'Highlights' }).props.action.onPress());
  return { press, load, choose, select, notes: () => readHighlights(document).map(mark => mark.note) };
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
