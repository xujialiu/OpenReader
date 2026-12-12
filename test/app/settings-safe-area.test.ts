import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { SettingsGroup, SettingsPage, ValueRow } from '../../src/app/controls';

const insets = vi.hoisted(() => ({ top: 0, bottom: 34, left: 0, right: 0 }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, DynamicColorIOS: (colours: { light: string }) => colours.light,
  StyleSheet: { create: <T,>(styles: T) => styles }, ScrollView: 'ScrollView',
  Text: 'Text', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => insets }));
vi.mock('@expo/ui/swift-ui', () => ({ Host: 'Host', Menu: 'Menu', Toggle: 'Toggle', RNHostView: 'RNHostView' }));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  disabled: Boolean, menuOrder: String, accessibilityElement: String, accessibilityLabel: String,
  accessibilityAddTraits: (traits: string[]) => traits,
}));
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
      for (const [left, right] of [[0, 84], [84, 0], [20, 44], [0, 0]]) {
        Object.assign(insets, { left, right });
        await act(async () => view.update(page()));
        const scroll = view.root.find((node) => String(node.type) === 'ScrollView');
        expect(Object.assign({}, ...[scroll.props.style].flat(Infinity))).toMatchObject({ marginLeft: left, marginRight: right });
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
    const measures = view.root.findAll(node => String(node.type) === 'View' && node.props.onLayout);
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
