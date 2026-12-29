import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { EMPTY_CONTENTS } from '../../src/core/document/contents';
import type { ReaderBridge } from '../../src/renderer/reader-bridge';
import type { HighlightTab } from '../../src/app/lookup-drawer';
import { readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import { SavedHighlights } from '../../src/app/saved-highlights';
import type { LookupHandle, LookupSelection } from '../../src/app/use-lookup';
import { HighlightExcerpt } from '../../src/app/highlight-excerpt';
import { HIGHLIGHT_PALETTE } from '../../src/core/document/saved-highlight';

vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View', StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('react-native-gesture-handler', () => ({}));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Path: 'Path' }));
vi.mock('../../src/app/controls', () => ({ INK: { text: '#111' } }));
vi.mock('../../src/app/drawer', () => ({ useDrawerColours: () => ({ page: '#f4f4f6' }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('folds the last coloured line of a noted excerpt after wrapping and removes the fold when cleared', async () => {
  const mark = { text: 'A passage across two lines', colour: 'pink' as const, note: 'Read again' };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(createElement(HighlightExcerpt, { mark })); });
  try {
    const folds = () => view.root.findAll(node => String(node.type) === 'Svg');
    const layout = (lines: { x: number; y: number; width: number; height: number }[]) => act(async () => {
      view.root.find(node => String(node.type) === 'Text' && !!node.props.onTextLayout).props.onTextLayout({ nativeEvent: { lines } });
    });
    await layout([{ x: 0, y: 0, width: 160, height: 20 }, { x: 10, y: 20, width: 36, height: 20 }]);
    expect(folds()).toHaveLength(1);
    expect(folds()[0].props).toMatchObject({ width: 8, height: 8, pointerEvents: 'none', style: { left: 38, top: 20 } });
    expect(folds()[0].findAll(node => String(node.type) === 'Path').map(p => p.props.fill)).toEqual(['#f4f4f6', HIGHLIGHT_PALETTE.pink]);
    await layout([{ x: 0, y: 0, width: 190, height: 20 }]);
    expect(folds()[0].props.style).toMatchObject({ left: 182, top: 0 });
    await act(async () => view.update(createElement(HighlightExcerpt, { mark: { ...mark, note: null } })));
    expect(folds()).toHaveLength(0);
    expect(view.root.findByProps({ children: mark.text }).props.style.backgroundColor).toBe(HIGHLIGHT_PALETTE.pink + '66');
  } finally {
    await act(async () => view.unmount());
  }
});

it.each(['Highlight tab', 'colour swatch'])('keeps the selected excerpt through the %s and a handle edit (#404)', async (entry) => {
  const location = { section: 0, cfi: 'whole', text: 'Red\n\nfox', rangeText: 'Redfox', block: 0, endBlock: 1,
    offset: 0, inside: null, top: 0, bottom: 40 };
  const selection: LookupSelection = { text: location.text, location, mode: 'translation', attempt: 0, selecting: false };
  const lookup: LookupHandle = { selection, highlightOnly: entry === 'colour swatch', result: null, error: null,
    writingNote: null, setWritingNote: vi.fn(),
    audioError: null, loading: false, pronouncing: false, close: vi.fn(), mode: vi.fn(), editHighlight: vi.fn(),
    retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(), cancelRequest: vi.fn() };
  const publish = vi.fn();
  const bridge = { setSavedHighlights: publish } as unknown as ReaderBridge;
  let tab!: HighlightTab;
  const renderLookup = (next: HighlightTab) => { tab = next; return next.highlightContent; };
  const render = (selection: LookupSelection) => createElement(SavedHighlights, {
    document: entry, lookup: { ...lookup, selection }, bridge, contents: EMPTY_CONTENTS, anchors: new Map(), listOpen: false, renderLookup,
  });
  let view!: ReactTestRenderer;
  await act(async () => { view = create(render(selection)); });
  try {
    expect(readHighlights(entry)).toHaveLength(0);
    await act(async () => {
      if (entry === 'colour swatch') view.root.findByProps({ accessibilityLabel: 'green' }).props.onPress();
      else tab.onHighlight();
    });
    const [mark] = readHighlights(entry);
    expect(mark).toMatchObject({ cfi: 'whole', text: 'Red\n\nfox' });
    expect(lookup.editHighlight).toHaveBeenCalledWith(mark.id, mark);
    expect(publish).toHaveBeenLastCalledWith([expect.objectContaining({ cfi: 'whole', text: 'Redfox' })], expect.any(Function));

    const adjusted = { ...location, cfi: 'shorter', text: 'Red\n\nfo', rangeText: 'Redfo' };
    await act(async () => view.update(render({ ...selection, location: adjusted, text: adjusted.text, highlight: { id: mark.id } })));
    expect(tab.noteTarget).toMatchObject({ id: mark.id, cfi: 'shorter', text: 'Red\n\nfo' });
    expect(publish).toHaveBeenLastCalledWith([expect.objectContaining({ id: mark.id, cfi: 'shorter', text: 'Redfo' })], expect.any(Function));
  } finally {
    await act(async () => view.unmount());
  }
});

it.each([true, false])('opens and removes the visible Note before a legacy merge completes (highlightOnly=%s)', async highlightOnly => {
  const document = 'visible-' + highlightOnly;
  const word = { section: 0, cfi: 'word', text: 'cloud', block: 1, offset: 6, endBlock: 1 };
  const passage = { ...word, cfi: 'passage', text: 'cloud soil' };
  const older = saveHighlight(document, word, 'One', 'one', 'yellow');
  const visible = saveHighlight(document, passage, 'One', 'one', 'green');
  saveHighlightNote(document, older, 'First note', 100);
  saveHighlightNote(document, visible, 'Second note', 200);
  const editHighlight = vi.fn();
  const bridge = { setSavedHighlights: vi.fn() } as unknown as ReaderBridge;
  let tab!: HighlightTab;
  const render = (editing: boolean) => {
    const location = { ...(editing ? passage : word), inside: visible, top: 0, bottom: 12 };
    const lookup: LookupHandle = { highlightOnly, editHighlight, result: null, error: null, audioError: null,
      writingNote: null, setWritingNote: vi.fn(),
      loading: false, pronouncing: false, close: vi.fn(), mode: vi.fn(), retry: vi.fn(), pronounce: vi.fn(), cancelAudio: vi.fn(), cancelRequest: vi.fn(),
      selection: { mode: 'dictionary', attempt: 0, location, text: location.text, selecting: false,
        highlight: editing ? { id: visible } : undefined } };
    return createElement(SavedHighlights, { document, lookup, bridge, contents: EMPTY_CONTENTS, anchors: new Map(),
      listOpen: false, renderLookup(next) { tab = next; return next.highlightContent; } });
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(render(false)); });
  try {
    if (!highlightOnly) await act(async () => tab.onHighlight());
    expect(editHighlight).toHaveBeenLastCalledWith(visible, expect.objectContaining(passage));
    await act(async () => view.update(render(true)));
    expect(tab.noteTarget?.note).toBe('Second note');
    await act(async () => view.root.findByProps({ accessibilityLabel: 'Remove green highlight' }).props.onPress());
    expect(readHighlights(document).map(row => row.note)).toEqual(['First note']);
  } finally { await act(async () => view.unmount()); }
});
