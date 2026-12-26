import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { NoteEditor } from '../../src/app/note-editor';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';

const reveal = vi.hoisted(() => vi.fn());
vi.mock('../../modules/open-reader-window', () => ({ revealNoteCaret: reveal }));
const windowSize = vi.hoisted(() => ({ width: 375, height: 667, fontScale: 1 }));
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
  useWindowDimensions: () => windowSize,
}));
vi.mock('@expo/ui/swift-ui', () => ({ Host: 'Host', Group: 'Group', BottomSheet: 'BottomSheet', RNHostView: 'RNHostView' }));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  interactiveDismissDisabled: vi.fn(), presentationBackground: vi.fn(), presentationDetents: vi.fn(), presentationDragIndicator: vi.fn(),
}));
vi.mock('../../src/app/controls', () => ({ INK: {} }));
vi.mock('../../src/app/drawer', () => ({
  DRAWER: { button: { size: 44, side: 16 }, header: { top: 16 } }, useDrawerColours: () => ({ scheme: 'light' }),
}));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mark: SavedHighlight = {
  id: 1, colour: 'yellow', text: 'An excerpt long enough to occupy all three lines. '.repeat(10),
  note: 'Original', noteCreatedAt: 42, chapter: 'One', chapterKey: '1', cfi: 'range', section: 0,
  block: 0, offset: 0, endBlock: 0,
};

it.each([[1, 180], [3.571, 375]])('keeps room for the same Note field as its sheet resizes at scale %s (#755)', async (fontScale, shortHeight) => {
  const onSave = vi.fn(() => true);
  Object.assign(windowSize, { width: 667, height: 375, fontScale });
  let tree!: ReactTestRenderer;
  const render = () => createElement(NoteEditor, { mark, onSave, onDismiss: vi.fn() });
  await act(async () => { tree = create(render()); });
  try {
    const field = () => tree.root.findByProps({ accessibilityLabel: 'Note text' });
    const input = field();
    const resize = async (width: number, height: number, sheetHeight: number) => {
      Object.assign(windowSize, { width, height });
      await act(async () => tree.update(render()));
      const form = field().parent!;
      await act(async () => form.props.onLayout?.({ nativeEvent: { layout: { width, height: sheetHeight } } }));
      expect(field()).toBe(input);
      const style = Object.assign({}, ...[form.props.style].flat());
      return style.flexDirection ?? 'column';
    };
    expect(await resize(667, 375, shortHeight)).toBe('row');
    expect(tree.root.find(node => String(node.type) === 'ScrollView').findByProps({ children: mark.text })).toBeDefined();
    await act(async () => input.props.onChangeText('A draft'));
    expect(await resize(375, 667, 600)).toBe('column');
    // A wrapped heading in a narrow sheet can take a second line.
    const stacked = Object.assign({}, ...input.props.style);
    expect(stacked.minHeight - stacked.paddingTop - stacked.paddingBottom).toBeGreaterThanOrEqual(22 * fontScale);
    expect(await resize(667, 375, shortHeight)).toBe('row');
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => tree.root.findByProps({ accessibilityLabel: 'Done' }).props.onPress());
    expect(onSave).toHaveBeenCalledExactlyOnceWith('A draft', 42);
  } finally {
    await act(async () => tree.unmount());
  }
});

it('reveals the editing caret on a field resize and yields to manual scrolling (#755)', async () => {
  const native = { isFocused: vi.fn(() => true), blur: vi.fn() };
  let tree!: ReactTestRenderer;
  const save = vi.fn(() => true);
  await act(async () => {
    tree = create(createElement(NoteEditor, { mark, onSave: save, onDismiss: vi.fn() }), {
      createNodeMock: node => node.type === 'TextInput' ? native : null,
    });
  });
  try {
    const props = tree.root.findByProps({ accessibilityLabel: 'Note text' }).props;
    const layout = (width: number, height: number) => props.onLayout?.({ nativeEvent: { layout: { width, height } } });
    layout(370, 318);
    expect(reveal).not.toHaveBeenCalled();
    props.onChangeText('Cedar');
    props.onSelectionChange?.({ nativeEvent: { selection: { start: 5, end: 5 } } });
    layout(270, 162);
    expect(reveal).toHaveBeenCalledExactlyOnceWith(native);
    layout(270, 162);
    expect(reveal).toHaveBeenCalledTimes(1);

    props.onScroll({ nativeEvent: { responderIgnoreScroll: false } });
    props.onScroll({ nativeEvent: { responderIgnoreScroll: true } });
    props.onSelectionChange({ nativeEvent: { selection: { start: 5, end: 5 } } });
    layout(370, 318);
    expect(reveal).toHaveBeenCalledTimes(1);
    props.onSelectionChange({ nativeEvent: { selection: { start: 2, end: 2 } } });
    layout(270, 162);
    expect(reveal).toHaveBeenCalledTimes(2);
    props.onScroll({ nativeEvent: { responderIgnoreScroll: false } });
    props.onChangeText('Cedar and Fern');
    layout(370, 318);
    expect(reveal).toHaveBeenCalledTimes(3);
    native.isFocused.mockReturnValue(false);
    layout(270, 162);
    expect(reveal).toHaveBeenCalledTimes(3);
    expect(save).not.toHaveBeenCalled();
    expect(native.blur).not.toHaveBeenCalled();
    await act(async () => tree.root.findByProps({ accessibilityLabel: 'Done' }).props.onPress());
    expect(save).toHaveBeenCalledExactlyOnceWith('Cedar and Fern', 42);
  } finally {
    await act(async () => tree.unmount());
  }
});
