import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { useVoiceLists, type VoiceLists } from '../../src/app/use-voices';
import { voiceInList } from '../../src/app/voices';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';

const disk = vi.hoisted(() => new Map<string, string>());
const write = vi.hoisted(() => ({ fault: '' as '' | 'empty' | 'partial' | 'unavailable' }));
vi.mock('../../modules/open-reader-offline', () => ({
  get offlineNative() {
    return write.fault === 'unavailable' ? null : {
      writeJson(uri: string, value: string) {
        if (write.fault) throw new Error('Storage full');
        disk.set(uri, value);
      },
    };
  },
}));
const access = vi.hoisted(() => ({ fault: '' as '' | 'read' | 'hidden' | 'directory', reads: 0 }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class {
  constructor(_directory: string, private name: string) {}
  get uri() { return this.name; }
  get exists() { return access.fault !== 'hidden' && access.fault !== 'directory' && disk.has(this.name); }
  get parentDirectory() { return { list() {
    if (access.fault === 'directory') throw new Error('Listing refused');
    return [...disk.keys()].map((name) => ({ name }));
  } }; }
  textSync() {
    access.reads++;
    if (access.fault === 'read') throw new Error('Read refused');
    return disk.get(this.name);
  }
  writeSync(value: string) {
    if (write.fault) {
      disk.set(this.name, write.fault === 'partial' ? value.slice(0, 12) : '');
      throw new Error('Storage full');
    }
    disk.set(this.name, value);
  }
} }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({ secretsWritten: 0 }) }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'found', secret: 'test-key' }),
  readGatewayHeaders: async () => ({ outcome: 'missing' }),
}));
const listed = vi.hoisted(() => vi.fn(async () => [
  { id: 'zh/example', label: 'Bingbing — Female professional (ZH)', locale: 'zh' },
]));
vi.mock('../../src/core/providers/factory', () => ({ createProvider: () => ({ listVoices: listed }) }));
// No native UI is rendered: this exercises the real hook across Reader lifetimes.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('keeps a known voice name when the reader closes and opens again, without another request', async () => {
  const settings = { ...DEFAULT_SETTINGS, provider: 'fish' as const, enabledProviders: ['fish'] as const, voice: 'zh/example' };
  let lists: VoiceLists;
  function Probe() { lists = useVoiceLists(settings); return null; }
  let tree: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  await act(async () => { lists.ask('fish'); });
  expect(voiceInList(lists!.voicesOf('fish'), settings.voice)?.label).toBe('Bingbing — Female professional (ZH)');
  await act(async () => { tree.unmount(); });
  await act(async () => { tree = create(createElement(Probe)); });
  try {
    expect(voiceInList(lists!.voicesOf('fish'), settings.voice)?.label).toBe('Bingbing — Female professional (ZH)');
    expect(listed).toHaveBeenCalledTimes(1);
  } finally { await act(async () => { tree.unmount(); }); }
});

it('restores caption names after a process restart without treating old names as a current voice list', async () => {
  vi.resetModules();
  const catalog = await import('../../src/app/voice-catalog');
  const settings = { ...DEFAULT_SETTINGS, provider: 'fish' as const, enabledProviders: ['fish'] as const, voice: 'zh/example' };
  expect(catalog.knownVoice(settings)?.label).toBe('Bingbing — Female professional (ZH)');
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), settings, 'fish')).toBeNull();
});

it('keeps self-hosted voice names scoped to the server that supplied them', async () => {
  const catalog = await import('../../src/app/voice-catalog');
  const settings = { ...DEFAULT_SETTINGS, provider: 'compatible' as const, voice: 'same-id',
    compatible: { ...DEFAULT_SETTINGS.compatible, baseURL: 'https://one.example' } };
  catalog.rememberVoices(settings, 'compatible', [{ id: 'same-id', label: 'First server', locale: 'en' }]);
  expect(catalog.knownVoice(settings)?.label).toBe('First server');
  expect(catalog.knownVoice({ ...settings, compatible: { ...settings.compatible, baseURL: 'https://two.example' } })).toBeNull();
});


it('changes Fish selectable sources without losing a remembered voice caption', async () => {
  const catalog = await import('../../src/app/voice-catalog');
  const settings = { ...DEFAULT_SETTINGS, provider: 'fish' as const, voice: 'en/own-voice' };
  catalog.rememberVoices(settings, 'fish', [{ id: settings.voice, label: 'My voice', locale: 'en' }]);
  const changed = { ...settings, fish: { ...settings.fish, includeOwn: true } };
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), changed, 'fish')).toBeNull();
  expect(catalog.knownVoice(changed)?.label).toBe('My voice');
});

it('retires selectable Fish Voices from other source combinations when enabling a new account (#899)', async () => {
  const catalog = await import('../../src/app/voice-catalog');
  const previous = { ...DEFAULT_SETTINGS, provider: 'fish' as const, voice: 'en/private',
    fish: { ...DEFAULT_SETTINGS.fish, includeOwn: true } };
  catalog.rememberVoices(previous, 'fish', [{ id: previous.voice, label: 'My voice', locale: 'en' }]);
  catalog.rememberVoices(DEFAULT_SETTINGS, 'fish', [{ id: 'en/official', label: 'Public', locale: 'en' }]);
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), previous, 'fish')).toBeNull();
  expect(catalog.knownVoice(previous)?.label).toBe('My voice');
});

it('remembers the applied OpenRouter caption across Model changes, source edits and restart (#899)', async () => {
  const catalog = await import('../../src/app/voice-catalog');
  const model = 'fish-audio/s2-pro';
  const other = model + ':free';
  const settings = { ...DEFAULT_SETTINGS, provider: 'openrouter' as const, voice: openRouterVoiceId(model, 'sarah'),
    openrouter: { model, activeModel: model, sources: {} } };
  catalog.rememberVoices(settings, 'openrouter', [{ id: settings.voice, label: 'Sarah', locale: 'en' }]);
  const edited = { ...settings, openrouter: { ...settings.openrouter, sources: {
    [model]: { includeOfficial: false, includeManual: false, voices: 'saved' },
  } } };
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), edited, 'openrouter')).toBeNull();
  const configured = { ...edited, openrouter: { ...edited.openrouter, model: other } };
  catalog.rememberVoices(configured, 'openrouter', [{ id: openRouterVoiceId(other, 'sarah'), label: 'Another Sarah', locale: 'en' }]);
  expect(catalog.knownVoice(configured)?.label).toBe('Sarah');
  vi.resetModules();
  const restored = await import('../../src/app/voice-catalog');
  expect(restored.knownVoice(configured)?.label).toBe('Sarah');
  expect(restored.catalogVoices(restored.voiceCatalogSnapshot(), configured, 'openrouter')).toBeNull();
});

it('keeps the checked Voices when a startup listing finishes later at the same Address (#551)', async () => {
  const catalog = await import('../../src/app/voice-catalog');
  const { voiceLists } = await import('../../src/app/use-voices');
  const settings = { ...DEFAULT_SETTINGS, enabledProviders: ['compatible'] as const, provider: 'compatible' as const,
    voice: 'shared', compatible: { baseURL: 'https://checked.invalid', model: 'm' } };
  const other = { ...settings, compatible: { ...settings.compatible, baseURL: 'https://other.invalid' } };
  const old = [{ id: 'shared', label: 'Previous', locale: 'en' }, { id: 'old-only', label: 'Gone', locale: 'en' }];
  const checked = [{ id: 'shared', label: 'New', locale: 'en' }];
  const reply = Promise.withResolvers<typeof old>();
  const started = Promise.withResolvers<void>();
  listed.mockImplementationOnce(() => { started.resolve(); return reply.promise; });
  voiceLists.prefetch(settings);
  const joined = voiceLists.load(settings, 'compatible');
  await started.promise;
  listed.mockReturnValueOnce(reply.promise);
  const independent = voiceLists.load(other, 'compatible');

  // Enable has just listed the new account while startup still awaits the previous account.
  catalog.rememberVoices(settings, 'compatible', checked);
  reply.resolve(old);
  await Promise.all([joined, independent]);
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), other, 'compatible')).toEqual(old);
  expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), settings, 'compatible')).toEqual(checked);
  expect(await joined).toEqual(checked);
  vi.resetModules();
  expect((await import('../../src/app/voice-catalog')).knownVoice(settings)?.label).toBe('New');
});

it.each(['read', 'hidden', 'directory'] as const)('preserves Voice names through a %s failure and the next listing (#561)', async (fault) => {
  const restart = async () => { vi.resetModules(); return import('../../src/app/voice-catalog'); };
  const selected = { ...DEFAULT_SETTINGS, provider: 'speechify' as const, voice: 'en/kept', enabledProviders: ['local'] as const };
  const local = { ...selected, provider: 'local' as const, voice: 'af_bella' };
  const old = { id: local.voice, label: 'Old', locale: 'en-US' };
  const latest = { ...old, label: 'New' };
  const first = await restart();
  first.rememberVoices(selected, 'speechify', [{ id: selected.voice, label: 'Kept', locale: 'en' }]);
  first.rememberVoices(local, 'local', [old, { ...old, id: 'other', label: 'Other' }]);
  const saved = disk.get('voice-names.json');

  const app = await restart();
  access.fault = fault;
  try {
    app.rememberVoices(local, 'local', [latest]);
    expect(app.catalogVoices(app.voiceCatalogSnapshot(), local, 'local')).toEqual([latest]);
    expect(disk.get('voice-names.json')).toBe(saved);
    const reads = access.reads;
    expect(app.knownVoice(selected)).toBeNull();
    expect(access.reads).toBe(reads);
  } finally { access.fault = ''; }

  app.rememberVoices(selected, 'mimo', [{ id: 'm', label: 'Another', locale: 'en' }]);
  expect(app.knownVoice(selected)?.label).toBe('Kept');
  const restored = await restart();
  expect(restored.knownVoice(selected)?.label).toBe('Kept');
  expect(restored.knownVoice(local)?.label).toBe('New');
  expect(restored.knownVoice({ ...local, voice: 'other' })?.label).toBe('Other');
  expect(restored.catalogVoices(restored.voiceCatalogSnapshot(), local, 'local')).toBeNull();
});

it.each(['empty', 'partial', 'unavailable'] as const)('preserves committed captions on write failure (%s) (#853)', async fault => {
  const restart = async () => { vi.resetModules(); return import('../../src/app/voice-catalog'); };
  const disabled = { ...DEFAULT_SETTINGS, provider: 'speechify' as const, voice: 'en/kept', enabledProviders: ['local'] as const };
  const current = { ...disabled, provider: 'local' as const, voice: 'af_bella' };
  const listed = [{ id: current.voice, label: 'Bella', locale: 'en-US' }];
  const catalog = await restart();
  catalog.rememberVoices(disabled, 'speechify', [{ id: disabled.voice, label: 'Kept', locale: 'en' }]);
  const before = disk.get('voice-names.json');
  write.fault = fault;
  try {
    catalog.rememberVoices(current, 'local', listed);
    expect(catalog.catalogVoices(catalog.voiceCatalogSnapshot(), current, 'local')).toEqual(listed);
    expect.soft(disk.get('voice-names.json')).toBe(before);
  } finally { write.fault = ''; }
  const restored = await restart();
  expect(restored.knownVoice(disabled)?.label).toBe('Kept');
  restored.rememberVoices(current, 'local', listed);
  const saved = await restart();
  expect(saved.knownVoice(current)?.label).toBe('Bella');
  expect(saved.knownVoice(disabled)?.label).toBe('Kept');
});
