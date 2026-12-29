import { createElement, type ReactNode, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { Footnote, SettingsGroup, SwitchRow } from '../../src/app/controls';
import { GeneralScreen } from '../../src/app/general-screen';
import type { Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS } from '../../src/app/settings';

const world = vi.hoisted(() => ({ shell: null as Pick<Shell, 'settings' | 'setSettings'> | null, mac: false }));
vi.mock('../../modules/open-reader-window', () => ({ get isIOSAppOnMac() { return world.mac; } }));
vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles }, Text: 'Text', Pressable: 'Pressable',
}));
vi.mock('../../src/app/routes', () => ({ useShell: () => world.shell }));
vi.mock('../../src/app/controls', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => children,
  SettingsGroup: ({ children, footer, ...props }: { children: ReactNode; footer?: ReactNode; title?: string }) =>
    createElement('SettingsGroup', props, children, footer),
  SwitchRow: 'SwitchRow', ValueRow: 'ValueRow', TextRow: 'TextRow', Footnote: 'Footnote',
  useAccent: () => ({ reading: '#000' }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('keeps paused saving available on Mac without offering the touchscreen switch (#555)', async () => {
  world.mac = true;
  world.shell = { settings: DEFAULT_SETTINGS, setSettings: vi.fn() };
  let tree!: ReactTestRenderer;
  try {
    await act(async () => { tree = create(createElement(GeneralScreen)); });
    const group = tree.root.findAllByType(SettingsGroup).find(row => row.props.title === 'Reading position')!;
    expect(group.findAllByType(SwitchRow).map(row => row.props.label)).toEqual(['Save position while paused']);
  } finally {
    world.mac = false;
    await act(async () => { tree.unmount(); });
  }
});

it('defaults double tapping off and paused saving on before Reading aloud with a note only on saving (#367, #555)', async () => {
  function Harness() {
    const [settings, setSettings] = useState(DEFAULT_SETTINGS);
    world.shell = { settings, setSettings };
    return createElement(GeneralScreen);
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Harness)); });
  try {
    const groups = tree.root.findAllByType(SettingsGroup);
    const titles = groups.map((group) => group.props.title);
    expect(titles.indexOf('Reading position')).toBeGreaterThan(-1);
    expect(titles.indexOf('Reading position')).toBeLessThan(titles.indexOf('Reading aloud'));
    const group = groups[titles.indexOf('Reading position')];
    expect(group.findAllByType(Footnote)).toHaveLength(0);
    const [doubleTap, save] = group.findAllByType(SwitchRow);
    expect(doubleTap.props.label).toBe('Double-tap to choose a sentence');
    expect(doubleTap.props.note).toBeUndefined();
    expect(save.props.label).toBe('Save position while paused');
    expect(save.props.note).toBe('Applies to sentence taps and the sentence and paragraph buttons.');
    expect([doubleTap.props.value, save.props.value]).toEqual([false, true]);
    await act(async () => { doubleTap.props.onChange(true); });
    expect(world.shell!.settings).toEqual({ ...DEFAULT_SETTINGS, doubleTapToChooseSentence: true });
    await act(async () => { save.props.onChange(false); });
    expect([doubleTap.props.value, save.props.value]).toEqual([true, false]);
    await act(async () => { doubleTap.props.onChange(false); });
    expect(world.shell!.settings).toEqual({ ...DEFAULT_SETTINGS, savePositionWhilePaused: false });
    await act(async () => { save.props.onChange(true); });
    expect(world.shell!.settings).toEqual(DEFAULT_SETTINGS);
  } finally {
    await act(async () => { tree.unmount(); });
  }
});

it('keeps the selection pause beside the two spoken pauses and preserves lookup choices (#590)', async () => {
  function Harness() {
    const [settings, setSettings] = useState(DEFAULT_SETTINGS);
    world.shell = { settings, setSettings };
    return createElement(GeneralScreen);
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Harness)); });
  try {
    const group = tree.root.findAllByType(SettingsGroup).find(row => row.props.title === 'Reading aloud')!;
    expect(group.findAll(row => typeof row.type === 'string' && !!row.props.label).map(row => row.props.label))
      .toEqual(['Pause between sentences', 'Pause between paragraphs', 'Pause when selecting text']);
    const pause = group.findByType(SwitchRow);
    expect(pause.props.value).toBe(true);
    await act(async () => { pause.props.onChange(false); });
    expect(world.shell!.settings).toEqual({ ...DEFAULT_SETTINGS, lookup: { ...DEFAULT_SETTINGS.lookup, pauseReading: false } });
    expect(pause.props.value).toBe(false);
  } finally {
    await act(async () => { tree.unmount(); });
  }
});

it('checks the last Bracket pairs edit on enable and freezes the accepted list (#958)', async () => {
  function Harness() {
    const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, stripBrackets: false, bracketPairs: '[]' });
    world.shell = { settings, setSettings };
    return createElement(GeneralScreen);
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Harness)); });
  const pairs = () => tree.root.findByProps({ label: 'Bracket pairs' }).props;
  const removal = () => tree.root.findByProps({ label: 'Remove enclosing brackets when reading' }).props;
  try {
    await act(async () => {
      pairs().onChangeText('[');
      removal().onChange(true);
    });
    expect(world.shell!.settings).toMatchObject({ stripBrackets: false, bracketPairs: '[' });
    expect(pairs().editable).toBe(true);
    expect(tree.root.findAllByType(Footnote).some(note => String(note.props.children).includes('“[” is not a pair'))).toBe(true);

    await act(async () => {
      pairs().onChangeText('【】');
      removal().onChange(true);
      pairs().onChangeText('【');
    });
    expect(world.shell!.settings).toMatchObject({ stripBrackets: true, bracketPairs: '【】' });
    expect(pairs().editable).toBe(false);
  } finally {
    await act(async () => tree.unmount());
  }
});
