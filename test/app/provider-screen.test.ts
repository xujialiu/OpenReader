import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { ProviderScreen } from '../../src/app/provider-screen';
import type { ScreenProps } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { sharedFishModels, type FishSpeechModel } from '../../src/core/providers/fish-models';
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
  return Object.fromEntries(['ActionRow', 'FieldRow', 'Footnote', 'HeaderButton', 'SettingsGroup', 'SettingsPage', 'SwitchRow', 'TextRow', 'ValueRow']
    .map((name) => [name, ({ children, footer, ...props }: Record<string, unknown> & { children?: ReactNode; footer?: ReactNode }) =>
      createElement(name, props, children, footer)]));
});
vi.mock('../../src/app/use-provider-connection', () => ({ useProviderConnection: (id: ProviderId) => ({
  enabled: mock.settings.enabledProviders.includes(id), busy: mock.busy, note: null, toggle: () => {}, clearNote: () => {}, test: async () => {},
}) }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: mock.key } }), useGatewayHeaders: () => ({}) }));
vi.mock('../../src/app/use-secret-input', () => ({ useSecretInput: () => ({ value: '', change: () => {}, editable: true, error: null }) }));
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

it('allows a Model edit while enabled, but keeps source controls locked and blocks edits while testing (#587)', async () => {
  await show();
  expect(modelRow().props.disabled).toBe(false);
  mock.busy = true;
  await show();
  expect(modelRow().props.disabled).toBe(true);
  await act(async () => modelRow().props.onChoose('drama-3'));
  expect(mock.settings.fish.model).toBe('saved-model');
  mock.busy = false;
  mock.settings = { ...mock.settings, provider: 'local', enabledProviders: ['fish', 'local'],
    fish: { ...mock.settings.fish, includeManual: true } };
  reading.current = { opened: true };
  await show();
  expect(modelRow().props.disabled).toBe(false);
  const row = (label: string) => view!.root.find((n) => typeof n.type === 'string' && n.props.label === label);
  for (const label of ['Official voices', 'Your voices', 'Manual voices']) expect(row(label).props.disabled).toBe(true);
  expect(row('Voices').props.editable).toBe(false);
  expect(row('Enabled').props.note).toContain('API key or Voice sources');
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

it('keeps Voice sources and manual IDs locked when an edit recovers an Enabled Provider (#558)', async () => {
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
