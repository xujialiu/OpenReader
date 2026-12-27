import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProviderScreen } from '../../src/app/provider-screen';
import { flushProviderEdits } from '../../src/app/provider-edits';
import type { ScreenProps } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import * as openrouter from '../../src/core/providers/openrouter';

const store = vi.hoisted(() => ({
  settings: null as unknown as AppSettings, key: '', refuseHeaders: false, test: vi.fn(), remember: vi.fn(),
}));
vi.mock('../../src/app/reading-host', () => ({ useHeldReading: () => ({ current: null }) }));
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({
  settings: store.settings,
  setSettings: (next: (previous: AppSettings) => AppSettings) => { store.settings = next(store.settings); },
}) }));
vi.mock('../../src/app/provider-connection', () => ({ testProviderConnection: store.test }));
vi.mock('../../src/app/use-voices', () => ({ voiceLists: { cancel() {} } }));
vi.mock('../../src/app/voice-catalog', () => ({ rememberVoices: store.remember }));
vi.mock('../../src/app/use-provider-secrets', () => {
  const key = {
    with: async (read: (value: string) => unknown) => read(store.key),
    save: async (next: string) => { store.key = next; return null; },
  };
  const headers = {
    with: async (read: (value: string) => unknown) => read(''),
    save: async () => store.refuseHeaders ? 'refused' : null,
  };
  return { useProviderKey: () => key, useGatewayHeaders: () => headers };
});
vi.mock('../../src/app/controls', async () => {
  const { createElement } = await import('react');
  const controls = ['ActionRow', 'DetailRow', 'FieldRow', 'Footnote', 'HeaderButton', 'SettingsGroup', 'SettingsPage', 'SwitchRow', 'TextRow', 'ValueRow'];
  return Object.fromEntries(controls.map((name) => [
    name, ({ children, footer, ...props }: Record<string, unknown> & { children?: ReactNode; footer?: ReactNode }) =>
      createElement(name, props, children, footer),
  ]));
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let tree: ReactTestRenderer | undefined;
const screen = (id: 'compatible' | 'openrouter') => createElement(ProviderScreen, {
  route: { params: { id } }, navigation: { setOptions() {} },
} as unknown as ScreenProps<'Provider'>);
async function show(id: 'compatible' | 'openrouter' = 'compatible') {
  await act(async () => {
    if (tree) tree.update(screen(id));
    else tree = create(screen(id));
  });
}
async function close() { await act(async () => tree?.unmount()); tree = undefined; }
const row = (label: string) => tree!.root.find((node) => typeof node.type === 'string' && node.props.label === label);
const notes = () => tree!.root.findAll((node) => String(node.type) === 'Footnote')
  .map((node) => [node.props.children].flat().join(''));
const testConnection = () => act(async () => row('Test connection').props.onPress());
async function edit(label: string, value: string) {
  await act(async () => {
    row(label).props.onChangeText(value);
    await flushProviderEdits('compatible').catch(() => {});
  });
  await show();
}
beforeEach(async () => {
  store.settings = { ...DEFAULT_SETTINGS, compatible: { baseURL: 'https://a.invalid', model: 'A' } };
  store.key = '';
  store.refuseHeaders = false;
  store.test.mockReset().mockResolvedValue([]);
  store.remember.mockClear();
  await show();
});
afterEach(close);

it('tests and enables OpenRouter without waiting for Models, publishing a list or applying a stale key check (#899)', async () => {
  const models = Promise.withResolvers<{ id: string; label: string }[]>();
  const lookup = vi.spyOn(openrouter, 'loadOpenRouterModels').mockReturnValueOnce(models.promise);
  try {
    await show('openrouter');
    await testConnection();
    expect(store.settings.enabledProviders).toEqual([]);
    expect(notes()).toContain('Connection successful');
    const pending = Promise.withResolvers<never[]>();
    store.test.mockReturnValueOnce(pending.promise);
    const lateEdit = row('API key').props.onChangeText;
    await act(async () => row('Enabled').props.onChange(true));
    await act(async () => { lateEdit('replacement'); await flushProviderEdits('openrouter'); });
    await act(async () => pending.resolve([]));
    expect(store.settings.enabledProviders).toEqual([]);
    await act(async () => row('Enabled').props.onChange(true));
    await show('openrouter');
    expect(store.settings.enabledProviders).toEqual(['openrouter']);
    expect(row('API key').props.editable).toBe(false);
    await act(async () => models.reject(new Error('offline')));
    expect(notes()).toEqual(['Connection successful', 'OpenRouter Models could not be loaded.']);
    await testConnection();
    expect(store.settings.enabledProviders).toEqual(['openrouter']);
    expect(store.settings.voice).toBe('');
    expect(store.remember).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally { lookup.mockRestore(); }
});

it.each(['Address', 'Model', 'API key', 'Extra headers'])('retires the tested result when %s changes', async (label) => {
  await testConnection();
  expect(notes()).toEqual(['Connection successful']);
  await act(async () => row('Sentences at once').props.onChoose(2));
  await show();
  expect(notes()).toEqual(['Connection successful']);
  await edit(label, 'changed');
  expect(notes()).toEqual([]);
  expect(store.test).toHaveBeenCalledTimes(1);
});

it.each(['API key', 'Extra headers'])('does not start Enable on an edit overtaken by the final %s event (#848)', async label => {
  store.refuseHeaders = label === 'Extra headers';
  try {
    await act(async () => {
      row('Enabled').props.onChange(true);
      row(label).props.onChangeText('revision');
      await flushProviderEdits('compatible').catch(() => {});
    });
    expect(store.settings.enabledProviders).toEqual([]);
    expect(store.test).not.toHaveBeenCalled();
    expect(store.remember).not.toHaveBeenCalled();
    expect(row('Enabled').props.disabled).toBe(false);
  } finally {
    store.refuseHeaders = false;
    store.settings = { ...store.settings, enabledProviders: [] };
    await show();
    await edit(label, 'repaired');
  }
  await act(async () => row('Enabled').props.onChange(true));
  expect(store.settings.enabledProviders).toEqual(['compatible']);
  expect(store.remember).toHaveBeenCalledTimes(1);
});

it('discards the previous account’s checked Voices and Enable result after a queued API key edit (#848)', async () => {
  const check = Promise.withResolvers<unknown[]>();
  store.test.mockReturnValueOnce(check.promise);
  const lastInput = row('API key').props.onChangeText;
  await act(async () => row('Enabled').props.onChange(true));
  expect(store.test).toHaveBeenCalledTimes(1);
  await act(async () => { lastInput('replacement'); await flushProviderEdits('compatible'); });
  expect(store.key).toBe('replacement');
  await act(async () => check.resolve([{ id: 'previous', label: 'Previous', locale: 'en' }]));
  expect(store.settings.enabledProviders).toEqual([]);
  expect(store.remember).not.toHaveBeenCalled();
  expect(notes()).toEqual([]);
  await act(async () => row('Enabled').props.onChange(true));
  expect(store.settings.enabledProviders).toEqual(['compatible']);
  expect(store.remember).toHaveBeenCalledTimes(1);
});

it('opens a fresh detail after a failed check', async () => {
  store.test.mockRejectedValueOnce(new Error('offline'));
  await testConnection();
  expect(notes()).toEqual(['offline']);
  await close();
  await show();
  expect(notes()).toEqual([]);
});

it('shares a pending check across visits and displays its answer only on the visit that started it', async () => {
  let release!: () => void;
  store.test.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  await testConnection();
  await close();
  await show();
  expect(row('Test connection').props.disabled).toBe(true);
  await testConnection();
  expect(store.test).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(row('Test connection').props.disabled).toBe(false);
  expect(notes()).toEqual([]);
  await testConnection();
  expect(notes()).toEqual(['Connection successful']);
});

it('reports a refused headers save on that field and blocks testing until it is repaired', async () => {
  store.refuseHeaders = true;
  try {
    await edit('Extra headers', 'first');
    await edit('API key', 'saved');
    expect(store.key).toBe('saved');
    expect(notes()).toEqual(['Extra headers: Could not save. Try again.']);
    await close();
    await show();
    expect(notes()).toEqual(['Extra headers: The previous edit could not be saved.']);
    await testConnection();
    expect(store.test).not.toHaveBeenCalled();
    store.refuseHeaders = false;
    await edit('Extra headers', 'second');
    await testConnection();
    expect(notes()).toEqual(['Connection successful']);
  } finally {
    store.refuseHeaders = false;
    await edit('Extra headers', 'cleared');
  }
});

it.each(['Address', 'Model'])('keeps a recovered Enabled Provider’s %s locked (#558)', async (label) => {
  // A failed startup read can show a disabled Provider until the first edit reloads the file.
  expect(row(label).props.editable).toBe(true);
  const recovered = { ...store.settings, enabledProviders: ['compatible'] as const };
  store.settings = recovered;
  await edit(label, 'changed');
  expect(store.settings).toEqual(recovered);
  expect(row(label).props.editable).toBe(false);
  await act(async () => row('Sentences at once').props.onChoose(2));
  expect(store.settings.sentencesAtOnce.compatible).toBe(2);
});

it.each(['Address', 'Model', 'neither'])('enables only the configuration that passed when recovery changes %s (#558)', async (change) => {
  const checked = store.settings;
  store.settings = { ...checked, theme: 'dark', compatible: {
    model: change === 'Model' ? 'B' : checked.compatible.model,
    baseURL: change === 'Address' ? 'https://b.invalid' : checked.compatible.baseURL,
  } };
  await act(async () => row('Enabled').props.onChange(true));
  expect(store.test).toHaveBeenCalledWith(checked, 'compatible');
  expect(store.settings.enabledProviders).toEqual(change === 'neither' ? ['compatible'] : []);
  expect(store.settings.theme).toBe('dark');
});
