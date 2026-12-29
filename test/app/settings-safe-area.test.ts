import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { columnFrame } from './safe-width';
import { FieldRow, SchemeContext, SettingsGroup, SettingsPage, ValueRow } from '../../src/app/controls';
import { DrawerMenuRow } from '../../src/app/drawer';

const dimensions = vi.hoisted(() => ({ fontScale: 1 }));
const insets = vi.hoisted(() => ({ top: 0, bottom: 34, left: 0, right: 0 }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, DynamicColorIOS: (colours: { light: string }) => colours.light,
  StyleSheet: { create: <T,>(styles: T) => styles }, ScrollView: 'ScrollView',
  Text: 'Text', TextInput: 'TextInput', View: 'View', ActivityIndicator: 'ActivityIndicator', useWindowDimensions: () => dimensions,
}));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => insets }));
vi.mock('@expo/ui/swift-ui', () => ({ Host: 'Host', Menu: 'Menu', Toggle: 'Toggle', RNHostView: 'RNHostView' }));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  disabled: Boolean, menuOrder: String, accessibilityElement: String, accessibilityLabel: String,
  accessibilityAddTraits: (traits: string[]) => traits,
  accessibilityValue: (value: string) => ({ value }),
}));
vi.mock('../../src/app/routes', () => ({ useShell: vi.fn() }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/name-text', () => ({ NameText: 'NameText' }));
vi.mock('../../src/app/folder-artwork', () => ({ FolderArtwork: 'FolderArtwork' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('Settings stays inside the usable horizontal window (#346)', () => {
  it('updates side space without remounting its content or changing keyboard policy', async () => {
    let view!: ReactTestRenderer;
    Object.assign(insets, { left: 0, right: 0 });
    const page = () => createElement(SettingsPage, null, createElement('FieldProbe'));
    await act(async () => { view = create(page()); });
    try {
      const field = view.root.find((node) => String(node.type) === 'FieldProbe');
      const original = view.root.find(node => String(node.type) === 'ScrollView');
      for (const [width, left, right] of [[874, 62, 62], [402, 0, 0], [466, 0, 84], [466, 84, 0], [375, 20, 44], [402, 0, 0]]) {
        // The first native layout precedes React's inset update (#759).
        expect(columnFrame(original, width, left, right)).toEqual({ x: left, width: width - left - right });
        Object.assign(insets, { left, right });
        await act(async () => view.update(page()));
        const scroll = view.root.find((node) => String(node.type) === 'ScrollView');
        expect(scroll).toBe(original);
        expect(columnFrame(scroll, width, left, right)).toEqual({ x: left, width: width - left - right });
        expect(scroll.props).toMatchObject({ keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'interactive', automaticallyAdjustKeyboardInsets: true });
        expect(scroll.props.contentContainerStyle).toMatchObject({ maxWidth: 680, paddingHorizontal: 20 });
        expect(view.root.find((node) => String(node.type) === 'FieldProbe')).toBe(field);
      }
    } finally { await act(async () => view.unmount()); }
  });
});

// Native pixels and hit regions are checked separately by GeneralFontsProbe.
// This checks the actual inset and layout props crossing the SwiftUI bridge.
it('leaves menu-row geometry to the scroll container at ordinary and wrapped heights (#563)', async () => {
  let view!: ReactTestRenderer;
  const onChoose = vi.fn();
  const row = (label: string, chosen: string) => createElement(ValueRow<string>, {
    label, chosen, choices: [{ label: chosen, value: chosen }], onChoose,
  });
  await act(async () => {
    view = create(createElement(SettingsGroup, null, row('Theme', 'Dark'), row('Drawer height', '50%')));
  });
  try {
    const measures = view.root.findAll(node => String(node.type) === 'View' && node.props.pointerEvents === 'none' && node.props.onLayout);
    expect(measures).toHaveLength(2);
    const hosts = () => view.root.findAll(node => String(node.type) === 'Host');
    expect(hosts()).toHaveLength(2);
    for (const heights of [[53, 53], [101, 79], [53, 53]]) {
      await act(async () => {
        measures.forEach((node, index) => {
          node.props.onLayout({ nativeEvent: { layout: { height: heights[index] } } });
        });
      });
      expect(hosts().map(node => Object.assign({}, ...node.props.style).height)).toEqual(heights);
      expect(hosts().map(node => node.props.ignoreSafeArea)).toEqual(['all', 'all']);
    }
    expect(onChoose).not.toHaveBeenCalled();
  } finally { await act(async () => view.unmount()); }
});

it.each([['Voice', 'Ava'], ['Model', 'S2']])('exposes the pending choice on the accessible %s menu (#1002)', async (label, choice) => {
  const row = (busy: boolean) => createElement(SchemeContext, { value: 'light' },
    createElement(DrawerMenuRow<string>, {
      label, choices: [{ value: 'target', label: choice }], chosen: 'target', onChoose: vi.fn(), busy,
    }));
  let view!: ReactTestRenderer;
  await act(async () => { view = create(row(true)); });
  try {
    const modifiers = () => view.root.findByType('Menu' as never).props.modifiers;
    const identity = [`${label}, ${choice}`, ['isButton']];
    expect(modifiers()).toEqual(expect.arrayContaining([...identity, { value: 'Pending' }]));
    await act(async () => view.update(row(false)));
    expect(modifiers()).toEqual(expect.arrayContaining(identity));
    expect(modifiers()).not.toContainEqual({ value: 'Pending' });
    expect(view.root.findByType('Toggle' as never).props.isOn).toBe(true);
  } finally { await act(async () => view.unmount()); }
});

it('keeps a secure field and its accessory together across live text and width changes (#572)', async () => {
  const props = { value: '', onChangeText: vi.fn() };
  const group = () => createElement(SettingsGroup, null,
    createElement(FieldRow, { ...props, label: 'Address', keyboard: 'url' }),
    createElement(FieldRow, { ...props, label: 'Extra headers', secure: true, accessory: createElement('Reveal') }));
  let view!: ReactTestRenderer;
  const labels = () => view.root.findAll(node => String(node.type) === 'Text');
  const rows = () => labels().map(label => Object.assign({}, ...label.parent!.props.style).flexDirection);
  const measure = (width: number) => act(async () => { labels()[1].props.onLayout({ nativeEvent: { layout: { width } } }); });
  await act(async () => { view = create(group()); });
  try {
    const inputs = view.root.findAll(node => String(node.type) === 'TextInput');
    const reveal = view.root.find(node => String(node.type) === 'Reveal');
    const card = view.root.find(node => String(node.type) === 'View' && node.props.onLayout);
    const resize = (width: number) => act(async () => { card.props.onLayout({ nativeEvent: { layout: { width } } }); });
    expect(inputs[1].props).toMatchObject({ secureTextEntry: true, clearButtonMode: 'while-editing' });
    await resize(362);
    await measure(104);
    expect(rows()).toEqual(['row', 'row']);
    expect(Object.assign({}, ...labels()[0].props.style).minWidth).toBe(104);
    // At large text sizes, a wider window can still fit both columns.
    await resize(640);
    await act(async () => { dimensions.fontScale = 2; view.update(group()); });
    expect(rows()).toEqual(['row', 'row']);
    await measure(210);
    await resize(362);
    expect(rows()).toEqual(['column', 'column']);
    await resize(640);
    expect(rows()).toEqual(['row', 'row']);
    await act(async () => { dimensions.fontScale = 3.53; view.update(group()); });
    await measure(364);
    expect(rows()).toEqual(['column', 'column']);
    expect(labels()[1].props.numberOfLines).toBeUndefined();
    expect(inputs[1].parent).toBe(reveal.parent);
    expect(inputs[1].parent!.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ flexDirection: 'row' })]));
    await act(async () => { dimensions.fontScale = 1; view.update(group()); });
    await measure(101);
    expect(Object.assign({}, ...labels()[0].props.style).minWidth).toBe(101);
    for (const [width, direction] of [[230, 'column'], [362, 'row']] as const) {
      await resize(width);
      expect(rows()).toEqual([direction, direction]);
    }
    expect(view.root.find(node => String(node.type) === 'Reveal')).toBe(reveal);
    expect(view.root.findAll(node => String(node.type) === 'TextInput')[1]).toBe(inputs[1]);
    expect(props.onChangeText).not.toHaveBeenCalled();
  } finally {
    dimensions.fontScale = 1;
    await act(async () => view.unmount());
  }
});

it.each([false, true])('reserves reveal space only in a card that uses it (accessory %s, #572)', async accessory => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(createElement(SettingsGroup, null, createElement(FieldRow, {
      label: 'Password', value: '', onChangeText: vi.fn(), editable: false, secure: true,
      accessory: accessory ? createElement('Reveal') : undefined,
    })));
  });
  try {
    const card = view.root.find(node => String(node.type) === 'View' && node.props.onLayout);
    const name = view.root.find(node => String(node.type) === 'Text');
    await act(async () => {
      card.props.onLayout({ nativeEvent: { layout: { width: 256 } } });
      name.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
    });
    expect(Object.assign({}, ...name.parent!.props.style).flexDirection).toBe(accessory ? 'column' : 'row');
    const input = view.root.find(node => String(node.type) === 'TextInput');
    expect(input.props).toMatchObject({ editable: false, accessibilityLabel: 'Password', secureTextEntry: true });
  } finally { await act(async () => view.unmount()); }
});
