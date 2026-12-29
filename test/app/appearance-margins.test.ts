import { createElement, type ReactNode, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceSheet } from '../../src/app/appearance-sheet';
import { type Appearance, DEFAULT_APPEARANCE } from '../../src/renderer/highlighter';

vi.mock('react-native', () => ({
  View: 'View', Text: 'Text', Pressable: 'Pressable',
  Switch: 'Switch',
  useWindowDimensions: () => ({ fontScale: 1 }),
  StyleSheet: { create: (styles: unknown) => styles },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock('../../src/app/controls', () => ({ INK: {}, useAccent: () => ({ reading: 'blue' }) }));
vi.mock('../../src/app/drawer', () => ({
  Drawer: ({ children }: { children: ReactNode }) => children,
  DrawerScroll: 'Scroll', DrawerRowText: 'Label', DrawerRowValue: 'Value', DrawerChevron: 'Chevron', DrawerMenuRow: 'Menu',
  DrawerRow: ({ children, accessory }: { children: ReactNode; accessory: ReactNode }) => createElement('Row', null, children, accessory),
  useDrawerColours: () => ({ button: 'grey' }),
}));
vi.mock('../../src/app/drawer-list', () => ({ drawerRowText: () => ({}) }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/highlight-section', () => ({ HighlightPage: 'HighlightPage' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function panel(initial = 5) {
  const values: number[] = [];
  let tree!: ReactTestRenderer;
  function Screen({ visible }: { visible: boolean }) {
    const [appearance, setAppearance] = useState<Appearance>({ ...DEFAULT_APPEARANCE, margins: initial });
    return createElement(AppearanceSheet, { visible, document: 'Book', onClose() {}, appearance,
      onChange: (edit) => {
        const next = edit(appearance);
        values.push(next.margins);
        setAppearance(next);
      } });
  }
  await act(async () => { tree = create(createElement(Screen, { visible: true })); });
  return {
    values,
    spacingMenu: () => tree.root.find((node) => String(node.type) === 'Menu' && node.props.label === 'Line Spacing'),
    button: (label = 'Increase margins') => tree.root.findAll((node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label)[0],
    text: () => tree.root.findAll((node) => String(node.type) === 'Text').map((node) => node.props.children),
    event: async (name: string, label = 'Increase margins') => {
      await act(async () => {
        const p = tree.root.findAll((node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label)[0].props;
        p[name]?.();
      });
    },
    wait: async (ms: number) => {
      // Commit every repeat just as the native UI does between timer callbacks.
      for (let elapsed = 0; elapsed < ms; elapsed += 25) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(25, ms - elapsed)); });
    },
    hide: async () => act(async () => tree.update(createElement(Screen, { visible: false }))),
    unmount: async () => act(async () => tree.unmount()),
  };
}

it('opens Line Spacing on the current choice and applies a selection in the same drawer', async () => {
  const p = await panel();
  try {
    const menu = p.spacingMenu().props;
    expect(menu.chosen).toBe(1.25);
    expect(menu.choices.map((choice: { label: string }) => choice.label)).toEqual(['Original', '1×', '1.25×', '1.5×', '1.75×', '2×']);
    for (const choice of menu.choices) {
      await act(async () => { p.spacingMenu().props.onChoose(choice.value); });
      expect(p.spacingMenu().props.chosen).toBe(choice.value);
    }
    expect(p.text()).toContain('5%');
  } finally { await p.unmount(); }
});

describe('Margins taps and held buttons (#344)', () => {
  it('shows percent, taps exactly once, and does not add hold behavior to Font Size', async () => {
    const p = await panel();
    try {
      expect(p.text()).toContain('5%');
      await p.event('onPressIn'); await p.wait(100); await p.event('onPressOut'); await p.event('onPress');
      expect(p.values).toEqual([6]);
      await p.event('onPressIn', 'Increase font size'); await p.wait(1800); await p.event('onPressOut', 'Increase font size');
      expect(p.values).toEqual([6]);
    } finally { await p.unmount(); }
  });
  it.each([
    { field: 'margins', second: 'Increase', expected: 7 },
    { field: 'margins', second: 'Decrease', expected: 5 },
    { field: 'font size', second: 'Increase', expected: 28 },
    { field: 'font size', second: 'Decrease', expected: 24 },
  ])('applies a second $second press to the latest $field before rendering (#1076)', async ({ field, second, expected }) => {
    let saved = DEFAULT_APPEARANCE;
    let tree!: ReactTestRenderer;
    function Screen() {
      const [appearance, show] = useState(saved);
      return createElement(AppearanceSheet, { visible: true, document: 'Book', onClose() {}, appearance,
        onChange: edit => { saved = edit(saved); show(saved); } });
    }
    await act(async () => { tree = create(createElement(Screen)); });
    const press = (direction: string) => {
      const button = tree.root.findByProps({ accessibilityLabel: `${direction} ${field}` }).props;
      button.onPressIn?.();
      button.onPressOut?.();
      button.onPress();
    };
    try {
      await act(async () => { press('Increase'); press(second); });
      expect(field === 'margins' ? saved.margins : saved.size).toBe(expected);
      const limit = field === 'margins' ? 25 : 32;
      await act(async () => { for (let i = 0; i < 25; i++) press('Increase'); });
      expect(field === 'margins' ? saved.margins : saved.size).toBe(limit);
      expect(tree.root.findByProps({ accessibilityLabel: `Increase ${field}` }).props.disabled).toBe(true);
    } finally { await act(async () => tree.unmount()); }
  });

  it('keeps repeating when the opposite button finishes a quick tap late (#982)', async () => {
    const p = await panel();
    try {
      // Pressability can delay each button's onPressOut to 130 ms after press-in.
      await p.event('onPressIn');
      await p.wait(50);
      await p.event('onPress');
      expect(p.text()).toContain('6%');
      await p.wait(50);
      await p.event('onPressIn', 'Decrease margins');
      await p.wait(30);
      await p.event('onPressOut');
      await p.wait(600);
      expect(p.values).toEqual([6, 5, 4]);
      await p.event('onPressOut', 'Decrease margins');
      await p.event('onPress', 'Decrease margins');
      await p.wait(500);
      expect(p.values).toEqual([6, 5, 4]);
    } finally { await p.unmount(); }
  });
  it('accelerates repeat frequency while keeping every step at one and stops without a release step', async () => {
    const p = await panel(0);
    try {
      await p.event('onPressIn');
      await p.wait(1000);
      const slow = p.values.length;
      expect(slow).toBeGreaterThan(0);
      await p.wait(1000);
      expect(p.values.length - slow).toBeGreaterThan(slow);
      expect(p.values).toEqual(Array.from({ length: p.values.length }, (_, i) => i + 1));
      await p.event('onPressOut');
      const count = p.values.length;
      await p.event('onPress'); await p.wait(2000);
      expect(p.values).toHaveLength(count);
    } finally { await p.unmount(); }
  });
  it.each([0, 25])('stops at endpoint %i and disables only the outward button', async (initial) => {
    const p = await panel(initial === 0 ? 1 : 24);
    const direction = initial === 0 ? 'Decrease margins' : 'Increase margins';
    try {
      await p.event('onPressIn', direction); await p.wait(1000);
      expect(p.values).toEqual([initial]);
      expect(p.button(direction).props.disabled).toBe(true);
      expect(p.button(initial === 0 ? 'Increase margins' : 'Decrease margins').props.disabled).toBe(false);
      await p.event('onPressOut', direction); await p.event('onPress', direction); await p.wait(1000);
      expect(p.values).toEqual([initial]);
    } finally { await p.unmount(); }
  });
  it('cancels before the first repeat without changing a value', async () => {
    const p = await panel();
    try {
      await p.event('onPressIn'); await p.wait(100); await p.event('onPressOut'); await p.wait(1500);
      expect(p.values).toEqual([]);
    } finally { await p.unmount(); }
  });
  it.each(['hide', 'unmount'] as const)('stops repeating on %s even without a release event', async (end) => {
    const p = await panel();
    await p.event('onPressIn'); await p.wait(600);
    expect(p.values.length).toBeGreaterThan(0);
    await p[end]();
    const count = p.values.length;
    await p.wait(2500);
    expect(p.values).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
    if (end === 'hide') await p.unmount();
  });
});

it('places the live Remove book indents switch directly after Margins', async () => {
  let changed: Appearance | undefined;
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(AppearanceSheet, { visible: true, document: 'Book', onClose() {},
      appearance: DEFAULT_APPEARANCE, onChange: (edit) => { changed = edit(DEFAULT_APPEARANCE); } }));
  });
  try {
    const control = tree.root.findByType('Switch' as never);
    expect(control.props.accessibilityLabel).toBe('Remove book indents');
    expect(control.props.value).toBe(true);
    const labels = tree.root.findAllByType('Label' as never).map(node => node.props.children);
    expect(labels.indexOf('Remove book indents')).toBe(labels.indexOf('Margins') + 1);
    await act(async () => control.props.onValueChange(false));
    expect(changed).toEqual({ ...DEFAULT_APPEARANCE, removeBookIndents: false });
  } finally { await act(async () => tree.unmount()); }
});

it.each(['points', 'percent'] as const)('steps from the displayed Appearance when recovering %s (#427, #1076)', async marginsUnit => {
  const recovered: Appearance = { ...DEFAULT_APPEARANCE, font: 'georgia', size: 32, margins: 24, marginsUnit };
  let applied = recovered;
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(AppearanceSheet, { visible: true, document: 'Book', onClose() {},
      appearance: DEFAULT_APPEARANCE, onChange: (edit) => { applied = edit(applied); } }));
  });
  try {
    const press = (label: string) => tree.root.findByProps({ accessibilityLabel: label }).props.onPress();
    await act(async () => {
      press('Increase margins');
      expect(applied).toEqual({ ...recovered, margins: 6, marginsUnit: 'percent' });
      press('Increase margins');
      press('Increase font size');
      expect(applied).toEqual({ ...recovered, margins: 7, marginsUnit: 'percent', size: 26 });
      press('Decrease font size');
    });
    expect(applied).toEqual({ ...recovered, margins: 7, marginsUnit: 'percent', size: 24 });
  } finally { await act(async () => tree.unmount()); }
});
