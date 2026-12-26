import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';

import { sharedFishModels } from '../../src/core/providers/fish-models';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import type { VoiceLists } from '../../src/app/use-voices';
import { VoiceSheet } from '../../src/app/voice-sheet';
import type { ProviderId, VoiceInfo } from '../../src/core/providers/types';

/**
 * #232. The Voice drawer's last row: the Voices of the Language shown, as a
 * menu like Provider and Language above it. The Drawer's parts are doubled as
 * host elements, so what the sheet hands each row is read off its props.
 */
vi.mock('../../src/app/drawer', () => ({
  Drawer: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  DrawerScroll: 'ScrollView', DrawerFooter: 'DrawerFooter', DrawerMenuRow: 'DrawerMenuRow',
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  vi.spyOn(sharedFishModels, 'load').mockResolvedValue([{ id: 'extra', free: false }]);
});
afterEach(() => { vi.restoreAllMocks(); });

const FISH: VoiceInfo[] = [
  { id: 'en/b', label: 'Brian', locale: 'en' },
  { id: 'zh/x', label: '晓晓', locale: 'zh' },
  { id: 'en/a', label: 'Ava', locale: 'en' },
  { id: 'mul/d', label: 'Default', locale: 'mul' },
];
const settings = { ...DEFAULT_SETTINGS, provider: 'fish' as const, voice: 'en/b', enabledProviders: ['fish'] as ProviderId[] };
const lists: VoiceLists = {
  enabled: ['fish'],
  voicesOf: (provider) => (provider === 'fish' ? FISH : null),
  asking: () => false,
  noteOf: () => null,
  ask: () => {},
};

type Row = { label: string; choices: { value: string; label: string }[]; chosen: string; busy?: boolean; onChoose(next: string): void };

function rows(tree: ReactTestRenderer): Record<string, Row> {
  return Object.fromEntries(tree.root.findAll((node) => (node.type as unknown) === 'DrawerMenuRow').map((node) => [node.props.label, node.props as Row]));
}

async function open(pending: { provider: ProviderId; voice: string } | null = null, onChoose = vi.fn()) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(VoiceSheet, { visible: true, onClose() {}, settings, lists, pending, onChoose }));
  });
  return tree;
}

it('puts the Fish Model menu between Provider and Language, opening on the Voice in use with its Language’s Voices by name', async () => {
  const tree = await open();
  expect(Object.keys(rows(tree))).toEqual(['Provider', 'Model', 'Language', 'Voice']);
  expect(rows(tree).Language.choices.map((choice) => choice.label)).toEqual(['Multilingual', 'Chinese', 'English']);
  expect(rows(tree).Language.chosen).toBe('en');
  expect(rows(tree).Voice).toMatchObject({ chosen: 'en/b', busy: false });
  expect(rows(tree).Voice.choices.map((choice) => choice.label)).toEqual(['Ava', 'Brian']);
  await act(async () => { tree.unmount(); });
});

it('reads with a Voice chosen from its menu, for the Provider shown', async () => {
  const onChoose = vi.fn();
  const tree = await open(null, onChoose);
  await act(async () => { rows(tree).Voice.onChoose('en/a'); });
  expect(onChoose).toHaveBeenCalledWith('fish', 'en/a');
  await act(async () => { tree.unmount(); });
});

it('names and checks nothing on a Language the Voice in use is not in, and chooses nothing for the owner', async () => {
  const onChoose = vi.fn();
  const tree = await open(null, onChoose);
  await act(async () => { rows(tree).Language.onChoose('zh'); });
  expect(rows(tree).Voice.choices.map((choice) => choice.value)).toEqual(['zh/x']);
  // What the row names is the chosen one's label among its choices: none here.
  expect(rows(tree).Voice.choices.some((choice) => choice.value === rows(tree).Voice.chosen)).toBe(false);
  expect(onChoose).not.toHaveBeenCalled();
  await act(async () => { tree.unmount(); });
});

it('shows the Voice being got ready, with the spinner, until it is', async () => {
  const tree = await open({ provider: 'fish', voice: 'en/a' });
  expect(rows(tree).Voice).toMatchObject({ chosen: 'en/a', busy: true });
  await act(async () => { tree.unmount(); });
});

it('switches the active Fish Model with the same Voice and shows pending work on Model (#587)', async () => {
  const onChoose = vi.fn();
  const tree = await open(null, onChoose);
  expect(rows(tree).Model.choices).toContainEqual({ value: 'extra', label: 'extra — paid' });
  await act(async () => rows(tree).Model.onChoose('extra'));
  expect(onChoose).toHaveBeenCalledWith('fish', 'en/b', 'extra');
  await act(async () => tree.update(createElement(VoiceSheet, { visible: true, onClose() {}, settings, lists, onChoose,
    pending: { provider: 'fish', voice: 'en/b', fishModel: 'extra' } })));
  expect(rows(tree).Model).toMatchObject({ chosen: 'extra', busy: true });
  expect(rows(tree).Voice.busy).toBe(false);
  await act(async () => tree.unmount());
});

it('keeps a browsed Model local until a Voice is chosen and drops it on dismissal (#587)', async () => {
  const onChoose = vi.fn();
  const other = { ...settings, provider: 'local' as const, enabledProviders: ['local', 'fish'] as ProviderId[] };
  const render = (visible: boolean) => createElement(VoiceSheet, { visible, onClose() {}, settings: other, onChoose,
    lists: { ...lists, enabled: other.enabledProviders } });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(render(true)); });
  expect(rows(tree).Model).toBeUndefined();
  await act(async () => rows(tree).Provider.onChoose('fish'));
  await act(async () => rows(tree).Model.onChoose('extra'));
  expect(rows(tree).Model.chosen).toBe('extra');
  expect(onChoose).not.toHaveBeenCalled();
  await act(async () => tree.update(render(false)));
  await act(async () => tree.update(render(true)));
  await act(async () => rows(tree).Provider.onChoose('fish'));
  expect(rows(tree).Model.chosen).toBe(settings.fish.model);
  await act(async () => rows(tree).Model.onChoose('drama-3'));
  await act(async () => rows(tree).Voice.onChoose('mul/d'));
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('fish', 'mul/d', 'drama-3');
  await act(async () => tree.unmount());
});

it('retargets a pending Fish Voice when its Model changes (#587)', async () => {
  const onChoose = vi.fn();
  const tree = await open({ provider: 'fish', voice: 'en/a' }, onChoose);
  const model = rows(tree).Model;
  const paid = model.choices.find(choice => choice.label === 's2.1-pro (paid)');
  expect(paid?.value).toBe('s2.1-pro');
  await act(async () => model.onChoose(paid!.value));
  expect(onChoose).toHaveBeenCalledWith('fish', 'en/a', 's2.1-pro');
  await act(async () => tree.unmount());
});

it('retains built-in and saved Models when discovery fails in the drawer (#587)', async () => {
  vi.mocked(sharedFishModels.load).mockRejectedValueOnce(new Error('offline'));
  const at = { ...settings, fish: { ...settings.fish, model: 'unlisted' } };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(VoiceSheet, { visible: true, onClose() {}, settings: at, lists, onChoose() {} }));
  });
  expect(rows(tree).Model.choices.map(({ value }) => value)).toEqual(['s2.1-pro-free', 's2.1-pro', 'drama-3', 's2-pro', 'unlisted']);
  expect(rows(tree).Model.chosen).toBe('unlisted');
  expect(tree.root.find((node) => String(node.type) === 'DrawerFooter').props.children).toContain('Reopen Voice');
  await act(async () => tree.unmount());
});

it('keeps Voice reachable by scrolling beyond Provider and Model in a short Drawer (#752)', async () => {
  const tree = await open();
  try {
    const scroll = tree.root.find(node => String(node.type) === 'ScrollView');
    expect(scroll.findAll(node => String(node.type) === 'DrawerMenuRow').map(node => node.props.label))
      .toEqual(['Provider', 'Model', 'Language', 'Voice']);
  } finally { await act(async () => tree.unmount()); }
});
