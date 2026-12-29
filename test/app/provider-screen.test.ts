import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { ProviderScreen } from '../../src/app/provider-screen';
import type { ScreenProps } from '../../src/app/routes';
import { DEFAULT_SETTINGS, providerSettings, type AppSettings } from '../../src/app/settings';
import { sharedFishModels, type FishSpeechModel } from '../../src/core/providers/fish-models';
import * as openrouter from '../../src/core/providers/openrouter';
import { OPENAI_ADDRESS, recordingProvider, speechProvider } from '../../src/core/providers/recording';
import type { ProviderId } from '../../src/core/providers/types';

const mock = vi.hoisted(() => ({ settings: null as unknown as AppSettings, busy: false, key: 'absent' }));
const reading = vi.hoisted(() => ({
  current: null as null | { opened: boolean; pendingModel?: string; voiceError?: string },
  chooseVoice: vi.fn(),
}));
vi.mock('../../src/app/reading-host', () => ({ useHeldReading: () => reading }));
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({
  settings: mock.settings,
  setSettings: (next: (previous: AppSettings) => AppSettings) => { mock.settings = next(mock.settings); },
}) }));
vi.mock('../../src/app/controls', async () => {
  const { createElement } = await import('react');
  return Object.fromEntries(['ActionRow', 'DetailRow', 'FieldRow', 'Footnote', 'HeaderButton', 'SettingsGroup', 'SettingsPage', 'SwitchRow', 'TextRow', 'ValueRow']
    .map((name) => [name, ({ children, footer, ...props }: Record<string, unknown> & { children?: ReactNode; footer?: ReactNode }) =>
      createElement(name, props, children, footer)]));
});
vi.mock('../../src/app/use-provider-connection', () => ({ useProviderConnection: (id: ProviderId) => ({
  enabled: mock.settings.enabledProviders.includes(id), busy: mock.busy, note: null, toggle: () => {}, clearNote: () => {}, test: async () => {},
}) }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: mock.key } }), useGatewayHeaders: () => ({}) }));
vi.mock('../../src/app/use-secret-input', () => ({
  useSecretInput: (_id: string, _label: string, _secret: unknown, locked: boolean) =>
    ({ value: '', change: () => {}, editable: !locked, error: null }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ERROR = 'Additional Models could not be loaded. Reopen this page to try again.';
let view: ReactTestRenderer | undefined;
let requests: { resolve(models: FishSpeechModel[]): void; reject(error: Error): void }[];
let load: MockInstance<typeof sharedFishModels.load>;
const navigation = { setOptions: () => {} };
const screen = (id: ProviderId) => createElement(ProviderScreen, {
  route: { key: 'provider', name: 'Provider', params: { id } }, navigation,
} as unknown as ScreenProps<'Provider'>);
async function show(id: ProviderId = 'fish') {
  await act(async () => {
    if (view) view.update(screen(id));
    else view = create(screen(id));
  });
}
const modelRow = () => view!.root.find((node) => String(node.type) === 'ValueRow' && node.props.label === 'Model');
const row = (label: string) => view!.root.find((n) => typeof n.type === 'string' && n.props.label === label);
const labels = () => view!.root.findAll((n) => typeof n.type === 'string' && !!n.props.label).map((n) => n.props.label);
const choices = () => modelRow().props.choices.map((choice: { value: string }) => choice.value);
const errors = () => view!.root.findAll((node) => String(node.type) === 'Footnote' && node.props.attention)
  .map((node) => [node.props.children].flat().join(''));

beforeEach(() => {
  mock.settings = { ...DEFAULT_SETTINGS, enabledProviders: [], fish: { ...DEFAULT_SETTINGS.fish, model: 'saved-model' } };
  mock.key = 'absent';
  mock.busy = false;
  reading.current = null;
  reading.chooseVoice.mockClear();
  requests = [];
  load = vi.spyOn(sharedFishModels, 'load').mockImplementation(() => new Promise((resolve, reject) => { requests.push({ resolve, reject }); }));
});
afterEach(async () => {
  if (view) await act(async () => view!.unmount());
  view = undefined;
  vi.restoreAllMocks();
});

it('keeps known and saved choices usable while discovery loads, then adds the answer without changing the selected Model', async () => {
  await show();
  expect(choices()).toEqual(['s2.1-pro-free', 's2.1-pro', 'drama-3', 's2-pro', 'saved-model']);
  expect(modelRow().props.chosen).toBe('saved-model');
  expect(errors()).toEqual([]);
  await act(async () => requests[0].resolve([{ id: 'discovered-model', free: false }]));
  expect(choices()).toContain('discovered-model');
  expect(modelRow().props.chosen).toBe('saved-model');
  await show();
  expect(load).toHaveBeenCalledTimes(1);
});

it.each([
  ['s2.1-pro-free', 's2.1-pro-free — free', false, 's2.1-pro-free — paid'],
  ['s2.1-pro', 's2.1-pro (paid)', true, 's2.1-pro — free'],
] as const)('updates the saved %s label in place when its listed price changes (#547)', async (id, initial, free, updated) => {
  mock.settings = { ...mock.settings, fish: { ...mock.settings.fish, model: id } };
  await show();
  const order = choices();
  const selectedChoice = () => modelRow().props.choices.find((choice: { value: string }) => choice.value === modelRow().props.chosen);
  expect(selectedChoice()).toEqual({ value: id, label: initial });
  await act(async () => requests[0].resolve([{ id, free }]));
  expect(selectedChoice()).toEqual({ value: id, label: updated });
  expect(choices()).toEqual(order);
});

it('keeps choices after failure, clears the error on returning to Fish, and retries', async () => {
  await show();
  await act(async () => requests[0].reject(new Error('offline')));
  expect(errors()).toEqual([ERROR]);
  expect(choices()).toContain('saved-model');
  await show('local');
  expect(errors()).toEqual([]);
  expect(load).toHaveBeenCalledTimes(1);
  await show();
  expect(errors()).toEqual([]);
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => requests[1].resolve([{ id: 'retry-model' }]));
  expect(choices()).toContain('retry-model');
  expect(errors()).toEqual([]);
});

it.each(['success', 'failure'] as const)('ignores a late %s from the previous Fish visit', async (outcome) => {
  await show();
  await show('local');
  await show();
  await act(async () => {
    if (outcome === 'success') requests[0].resolve([{ id: 'stale-model' }]);
    else requests[0].reject(new Error('old request failed'));
  });
  expect(errors()).toEqual([]);
  expect(choices()).not.toContain('stale-model');
  await act(async () => requests[1].resolve([{ id: 'current-model' }]));
  expect(choices()).toContain('current-model');
});

it('starts a fresh retry when the failed screen is closed and reopened', async () => {
  await show();
  await act(async () => requests[0].reject(new Error('offline')));
  expect(errors()).toEqual([ERROR]);
  await act(async () => view!.unmount());
  view = undefined;
  await show();
  expect(errors()).toEqual([]);
  expect(load).toHaveBeenCalledTimes(2);
});

it('allows Model and source edits while enabled, but keeps the key locked and blocks edits while testing (#899)', async () => {
  await show();
  expect(modelRow().props.disabled).toBe(false);
  mock.busy = true;
  await show();
  expect(modelRow().props.disabled).toBe(true);
  expect(row('Official voices').props.disabled).toBe(true);
  await act(async () => modelRow().props.onChoose('drama-3'));
  expect(mock.settings.fish.model).toBe('saved-model');
  mock.busy = false;
  mock.settings = { ...mock.settings, provider: 'local', enabledProviders: ['fish', 'local'],
    fish: { ...mock.settings.fish, includeManual: true } };
  reading.current = { opened: true };
  await show();
  expect(modelRow().props.disabled).toBe(false);
  for (const label of ['Official voices', 'Your voices', 'Manual voices']) expect(row(label).props.disabled).toBe(false);
  expect(row('Voices').props.editable).toBe(true);
  expect(row('Enabled').props.note).toBe('Turn off to edit the API key.');
  expect(row('API key').props.editable).toBe(false);
  await act(async () => {
    row('Official voices').props.onChange(false);
    row('Your voices').props.onChange(true);
    row('Voices').props.onChangeText('saved');
  });
  expect(mock.settings.fish).toMatchObject({ includeOfficial: false, includeOwn: true, voices: 'saved' });
  await act(async () => modelRow().props.onChoose('drama-3'));
  expect(mock.settings.fish.model).toBe('drama-3');
  expect(mock.settings.provider).toBe('local');
  expect(reading.chooseVoice).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
});

it('keeps the selected Voice source on if it was already enabled in the recovered settings (#427)', async () => {
  await show();
  const manual = view!.root.find((node) => String(node.type) === 'SwitchRow' && node.props.label === 'Manual voices');
  expect(manual.props.value).toBe(false);
  const recovered = { ...mock.settings, fish: { ...mock.settings.fish, includeManual: true, voices: 'my voice' } };
  mock.settings = recovered;
  await act(async () => manual.props.onChange(true));
  expect(mock.settings).toEqual(recovered);
});

it('rejects stale source edits when the first edit recovers different enablement (#558)', async () => {
  mock.settings = { ...mock.settings, fish: { ...mock.settings.fish, includeManual: true, voices: 'saved' } };
  await show();
  const manual = view!.root.find((node) => String(node.type) === 'SwitchRow' && node.props.label === 'Manual voices');
  const voices = view!.root.find((node) => String(node.type) === 'TextRow' && node.props.label === 'Voices');
  const recovered = { ...mock.settings, enabledProviders: ['fish'] as const };
  mock.settings = recovered;
  await act(async () => manual.props.onChange(false));
  await act(async () => voices.props.onChangeText('other'));
  expect(mock.settings).toEqual(recovered);
});

const paid = 'fish-audio/s2-pro';
const free = paid + ':free';
const other = 'elevenlabs/eleven-multilingual-v2';
const catalogue = [{ id: free, label: 'S2 Pro :free — free' }, { id: paid, label: 'S2 Pro — paid' }, { id: other, label: 'Eleven' }];

it('sets up OpenRouter while disabled, then edits sources per Fish Model without switching the held Reading (#899)', async () => {
  const lookup = vi.spyOn(openrouter, 'loadOpenRouterModels').mockResolvedValue(catalogue);
  await show('openrouter');
  expect(labels()).toEqual(['Enabled', 'Test connection', 'API key', 'Model', 'Sentences at once']);
  expect(row('API key').props.editable).toBe(true);
  expect(choices()).toEqual([free, paid, other]);
  expect(modelRow().props.chosen).toBe('');
  const choose = async (model: string) => {
    await act(async () => modelRow().props.onChoose(model));
    await show('openrouter');
  };
  await choose(free);
  expect(labels()).not.toContain('Your voices');
  expect(row('Official voices').props.value).toBe(true);
  expect(row('Manual voices').props.value).toBe(false);
  await act(async () => row('Manual voices').props.onChange(true));
  await show('openrouter');
  const link = 'https://fish.audio/m/abcd';
  await act(async () => row('Voices').props.onChangeText(link));
  const stale = row('Voices').props.onChangeText;
  expect(mock.settings).toMatchObject({ provider: 'compatible', voice: '', enabledProviders: [], openrouter: { model: free, activeModel: '' } });
  const voice = openrouter.openRouterVoiceId(other, 'sarah');
  mock.settings = { ...mock.settings, provider: 'openrouter', voice, enabledProviders: ['openrouter'],
    openrouter: { ...mock.settings.openrouter, activeModel: other } };
  reading.current = { opened: true };
  await show('openrouter');
  expect(row('API key').props.editable).toBe(false);
  expect(row('Voices').props.editable).toBe(true);
  mock.busy = true;
  await show('openrouter');
  expect(row('Enabled').props.disabled).toBe(true);
  expect(row('Manual voices').props.disabled).toBe(false);
  expect(modelRow().props.disabled).toBe(false);
  expect(row('Voices').props.editable).toBe(true);
  await act(async () => {
    row('Official voices').props.onChange(false);
    row('Manual voices').props.onChange(false);
  });
  mock.busy = false;
  await choose(paid);
  await act(async () => stale('wrong model'));
  expect(row('Official voices').props.value).toBe(true);
  expect(row('Manual voices').props.value).toBe(false);
  await act(async () => row('Manual voices').props.onChange(true));
  await show('openrouter');
  expect(row('Voices').props.value).toBe('');
  await act(async () => row('Voices').props.onChangeText('id'));
  await choose(other);
  expect(labels()).not.toContain('Official voices');
  expect(labels()).not.toContain('Manual voices');
  await choose(free);
  expect(labels()).not.toContain('Voices');
  expect(mock.settings.openrouter).toEqual({ model: free, activeModel: other, sources: {
    [paid]: { includeOfficial: true, includeManual: true, voices: 'id' },
    [free]: { includeOfficial: false, includeManual: false, voices: link },
  } });
  expect(mock.settings).toMatchObject({ provider: 'openrouter', enabledProviders: ['openrouter'], voice, fish: { voices: '' } });
  expect(reading.chooseVoice).not.toHaveBeenCalled();
  expect(lookup).toHaveBeenCalledTimes(1);
});

it('retries discovery without a connection check and ignores stale and missing Models (#899)', async () => {
  const old = Promise.withResolvers<typeof catalogue>();
  const lookup = vi.spyOn(openrouter, 'loadOpenRouterModels').mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(catalogue.slice(1)).mockResolvedValue(catalogue);
  mock.settings = { ...mock.settings, openrouter: { ...mock.settings.openrouter, model: free } };
  await show('openrouter');
  expect(row('Enabled').props.disabled).toBe(false);
  await show('local');
  await show('openrouter');
  expect(errors()).toEqual(['OpenRouter Models could not be loaded.']);
  expect(row('Test connection').props.disabled).toBe(false);
  await act(async () => old.resolve(catalogue));
  expect(row('Model').props.value).toBe(free);
  expect(row('Model').props.onChoose).toBeUndefined();
  await act(async () => row('Retry').props.onPress());
  expect(errors()).toEqual([`${free} is no longer listed.`]);
  expect(modelRow().props.chosen).toBe(free);
  await act(async () => row('Retry').props.onPress());
  expect(choices()).toEqual([free, paid, other]);
  expect(errors()).toEqual([]);
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(mock.settings.openrouter.model).toBe(free);
});

it('hands a Model to the held Fish Reading and reports a refusal without changing Settings (#587)', async () => {
  mock.settings = { ...mock.settings, provider: 'fish', voice: 'en/ava', enabledProviders: ['fish'] };
  reading.current = { opened: true };
  await show();
  await act(async () => modelRow().props.onChoose('drama-3'));
  expect(reading.chooseVoice).toHaveBeenCalledWith('fish', 'en/ava', 'drama-3');
  reading.current.pendingModel = 'drama-3';
  await show();
  expect(modelRow().props.chosen).toBe('drama-3');
  expect(mock.settings.fish.model).toBe('saved-model');
  reading.current = { opened: true, voiceError: 'No credit' };
  await show();
  expect(modelRow().props.chosen).toBe('saved-model');
  expect(errors()).toEqual(['No credit']);
});

it('binds an upgraded key to the original Address and keeps the old Voice local after an edit (#588)', async () => {
  mock.settings = { ...DEFAULT_SETTINGS, provider: 'compatible', voice: 'nova',
    compatible: { baseURL: 'https://api.openai.com', model: 'tts-1', migratedOpenAI: true } };
  const field = () => view!.root.find(node => String(node.type) === 'FieldRow' && node.props.label === 'Address');
  for (const state of ['held', 'unknown', 'refused']) {
    mock.key = state;
    await show('compatible');
    expect(field().props.editable).toBe(false);
    field().props.onChangeText('https://different.invalid');
    expect(mock.settings.compatible.baseURL).toBe('https://api.openai.com');
  }
  mock.key = 'absent';
  await show('compatible');
  expect(field().props.editable).toBe(true);
  field().props.onChangeText('https://different.invalid');
  expect(mock.settings.compatible).toEqual({ baseURL: 'https://different.invalid', model: 'tts-1' });
  expect(mock.settings.provider).toBe('openai-official');
});

it('keeps the migrated Voice and recordings when pasting the same Address with whitespace (#964)', async () => {
  const migrated: AppSettings = { ...DEFAULT_SETTINGS, provider: 'compatible', voice: 'nova',
    compatible: { baseURL: OPENAI_ADDRESS, model: 'tts-1', migratedOpenAI: true } };
  mock.settings = migrated;
  await show('compatible');
  expect(row('Address').props.editable).toBe(true);
  await act(async () => row('Address').props.onChangeText(' ' + OPENAI_ADDRESS + ' '));
  expect(providerSettings(mock.settings, { key: '', headers: '' }).compatible.baseURL).toBe(OPENAI_ADDRESS);
  expect(speechProvider(mock.settings, 'openai-official')).toBe('compatible');
  expect(recordingProvider(mock.settings, 'compatible')).toBe('openai-official');
  expect(mock.settings).toEqual(migrated);
  await show('compatible');
  await act(async () => row('Address').props.onChangeText('https://different.invalid'));
  expect(speechProvider(mock.settings, 'openai-official')).toBeNull();
  expect(mock.settings).toMatchObject({ provider: 'openai-official', voice: 'nova' });
});
