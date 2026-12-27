import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useVoiceLists } from '../../src/app/use-voices';
import { VoiceSheet } from '../../src/app/voice-sheet';
import * as openrouter from '../../src/core/providers/openrouter';
import type { ProviderSettings } from '../../src/core/providers/factory';
import type { VoiceInfo } from '../../src/core/providers/types';

// Real drawer, listing hook and catalogue. Control the order of public replies
// and observe the exact configuration at the boundary with the adapter (#899).
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class { exists = false; } }));
vi.mock('../../src/app/drawer', () => ({
  Drawer: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? children : null,
  DrawerScroll: 'ScrollView', DrawerFooter: 'DrawerFooter', DrawerMenuRow: 'DrawerMenuRow',
  DrawerRow: 'DrawerRow', DrawerRowText: 'DrawerRowText',
}));
const key = vi.hoisted(() => vi.fn());
vi.mock('../../src/keys/store', () => ({ readProviderKey: key, readGatewayHeaders: key }));
const list = vi.hoisted(() => vi.fn<(config: ProviderSettings['openrouter']) => Promise<VoiceInfo[]>>());
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: (_id: string, settings: ProviderSettings) => ({ listVoices: () => list(settings.openrouter) }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const choose = vi.fn();
let tree: ReactTestRenderer | undefined;
function Host({ settings, visible, pending }: { settings: AppSettings; visible: boolean; pending?: string }) {
  const lists = useVoiceLists(settings);
  return createElement(VoiceSheet, { visible, onClose() {}, settings, lists, onChoose: choose,
    pending: pending ? { provider: 'openrouter', voice: pending } : null });
}
async function show(settings: AppSettings, visible = true, pending?: string) {
  const view = createElement(Host, { settings, visible, pending });
  await act(async () => { if (tree) tree.update(view); else tree = create(view); });
}
const row = (label: string) => tree!.root.find(n => String(n.type) === 'DrawerMenuRow' && n.props.label === label).props;
const rows = () => tree!.root.findAll(n => String(n.type) === 'DrawerMenuRow').map(n => n.props.label);
const notes = () => tree!.root.findAll(n => String(n.type) === 'DrawerFooter').map(n => [n.props.children].flat().join(''));
const pick = (label: string, value: string) => act(async () => row(label).onChoose(value));
const retry = () => act(async () => tree!.root.find(n => String(n.type) === 'DrawerRow').props.onPress());
const models = (...ids: string[]) => ids.map(id => ({ id, label: id + ' label' }));
const sarah = (model: string) => ({ id: openrouter.openRouterVoiceId(model, 'sarah'), label: 'Sarah', locale: 'en' });
const at = (model: string): AppSettings => ({ ...DEFAULT_SETTINGS, enabledProviders: ['openrouter'],
  openrouter: { model, activeModel: '', sources: {} } });

afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  expect(key).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  list.mockReset();
  choose.mockClear();
});

it('preselects no Model, lists a draft without a key, and discards it on dismissal', async () => {
  const model = 'elevenlabs/first';
  vi.spyOn(openrouter, 'loadOpenRouterModels').mockResolvedValue(models(model));
  list.mockResolvedValue([sarah(model)]);
  const settings = at('');
  await show(settings);
  expect(rows()).toEqual(['Provider', 'Model']);
  expect(row('Model')).toMatchObject({ chosen: '', choices: [{ value: model, label: model + ' label' }] });
  expect(notes()).toEqual(['Choose a Model to see its Voices.']);
  expect(list).not.toHaveBeenCalled();
  await pick('Model', model);
  expect(list).toHaveBeenCalledExactlyOnceWith({ model, apiKey: '', includeOfficial: true, includeManual: false, voices: '' });
  expect(rows()).toEqual(['Provider', 'Model', 'Language', 'Voice']);
  expect(row('Voice').chosen).toBe('');
  expect(choose).not.toHaveBeenCalled();
  await show(settings, false);
  await show(settings);
  expect(row('Model').chosen).toBe('');
  expect(settings.openrouter).toEqual(DEFAULT_SETTINGS.openrouter);
});

it('withdraws the Provider and ignores a Model list that arrives after Disable', async () => {
  const result = Promise.withResolvers<ReturnType<typeof models>>();
  const model = 'elevenlabs/disabled';
  vi.spyOn(openrouter, 'loadOpenRouterModels').mockReturnValueOnce(result.promise);
  await show(at(model));
  expect(notes()).toEqual(['Loading Models…']);
  await show({ ...at(model), enabledProviders: [] });
  await act(async () => result.resolve(models(model)));
  expect(rows()).toEqual([]);
  expect(notes()).toEqual(['Enable a provider in Settings to choose a voice.']);
  expect(list).not.toHaveBeenCalled();
});

it('opens on the configured Model, isolates old answers and applies the same named Voice only on an explicit tap', async () => {
  const active = 'elevenlabs/current', configured = 'elevenlabs/next', draft = active + ':free';
  const settings: AppSettings = { ...at(configured), provider: 'openrouter', voice: sarah(active).id,
    openrouter: { model: configured, activeModel: active, sources: {} } };
  const old = Promise.withResolvers<VoiceInfo[]>();
  const slow = Promise.withResolvers<VoiceInfo[]>();
  vi.spyOn(openrouter, 'loadOpenRouterModels').mockResolvedValue(models(draft, active, configured));
  list.mockReturnValueOnce(old.promise).mockReturnValueOnce(slow.promise).mockResolvedValue([sarah(draft)]);
  await show(settings);
  expect(row('Model').chosen).toBe(configured);
  await pick('Model', active);
  await pick('Model', draft);
  expect(list.mock.calls.map(([selection]) => selection?.model)).toEqual([configured, active, draft]);
  await act(async () => { old.reject(new Error('Stale')); slow.resolve([sarah(active)]); });
  expect(notes()).toEqual([]);
  expect(row('Voice').choices).toEqual([{ value: sarah(draft).id, label: 'Sarah' }]);
  expect(row('Voice').chosen).not.toBe(sarah(draft).id);
  expect(choose).not.toHaveBeenCalled();
  await pick('Voice', sarah(draft).id);
  expect(choose).toHaveBeenCalledExactlyOnceWith('openrouter', sarah(draft).id);
  await show(settings, true, sarah(draft).id);
  expect(row('Model').chosen).toBe(draft);
  expect(row('Voice')).toMatchObject({ chosen: sarah(draft).id, busy: true });
  expect(settings.openrouter).toMatchObject({ model: configured, activeModel: active });
  expect(settings.voice).toBe(sarah(active).id);
});

it('retries Model and Voice discovery independently without replacing an unavailable Model', async () => {
  const model = 'elevenlabs/retry';
  const settings = at(model);
  const lookup = vi.spyOn(openrouter, 'loadOpenRouterModels').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(models('elevenlabs/other')).mockResolvedValue(models(model));
  list.mockRejectedValueOnce(new Error('Connection failed.')).mockResolvedValueOnce([]).mockResolvedValue([sarah(model)]);
  await show(settings);
  expect(notes()).toEqual(['OpenRouter Models could not be loaded.']);
  await retry();
  expect(notes()).toEqual([`${model} is no longer listed.`]);
  expect(list).not.toHaveBeenCalled();
  await retry();
  expect(notes()).toEqual(['Connection failed.']);
  await retry();
  expect(notes()).toEqual(['OpenRouter returned no Voices for this Model.']);
  await retry();
  expect(notes()).toEqual([]);
  expect(row('Voice').choices).toHaveLength(1);
  expect(list).toHaveBeenCalledTimes(3);
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(settings.openrouter.model).toBe(model);
  expect(choose).not.toHaveBeenCalled();
});

it('uses only the draft Fish Model’s sources and explains an intentionally empty list without fetching', async () => {
  const paid = 'fish-audio/s2-pro', free = paid + ':free';
  const paidSources = { includeOfficial: false, includeManual: false, voices: 'paid' };
  const freeSources = { includeOfficial: false, includeManual: true, voices: 'a'.repeat(32) };
  const settings: AppSettings = { ...at(paid), openrouter: {
    model: paid, activeModel: '', sources: { [paid]: paidSources, [free]: freeSources },
  } };
  vi.spyOn(openrouter, 'loadOpenRouterModels').mockResolvedValue(models(free, paid));
  list.mockResolvedValue([sarah(free)]);
  await show(settings);
  expect(notes()).toEqual(['Turn on a Voice source in Settings.']);
  expect(list).not.toHaveBeenCalled();
  await pick('Model', free);
  expect(list).toHaveBeenCalledExactlyOnceWith({ model: free, apiKey: '', ...freeSources });
  expect(row('Voice').choices).toHaveLength(1);
  const pasted = 'https://fish.audio/m/' + 'b'.repeat(32);
  await show({ ...settings, openrouter: { ...settings.openrouter, sources: {
    ...settings.openrouter.sources, [free]: { ...freeSources, voices: pasted },
  } } });
  expect(list).toHaveBeenLastCalledWith({ model: free, apiKey: '', ...freeSources, voices: pasted });
  expect(list).toHaveBeenCalledTimes(2);
  await show({ ...settings, openrouter: { ...settings.openrouter, sources: {
    ...settings.openrouter.sources, [free]: { ...freeSources, voices: 'partial-id' },
  } } });
  expect(notes()).toEqual(['Add a Voice ID or link in Settings.']);
  expect(rows()).toEqual(['Provider', 'Model']);
  await pick('Model', paid);
  expect(notes()).toEqual(['Turn on a Voice source in Settings.']);
  expect(choose).not.toHaveBeenCalled();
});
