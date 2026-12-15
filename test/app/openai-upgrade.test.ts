import { beforeEach, describe, expect, it, vi } from 'vitest';
import { upgradeOpenAI } from '../../src/app/openai-upgrade';
import { OpenAIUpgradeRequired, readSettings } from '../../src/app/settings-storage';
import { DEFAULT_SETTINGS, enabledProviders, selectSavedVoice, selectVoice } from '../../src/app/settings';
import { recordingProvider, speechProvider } from '../../src/core/providers/recording';
import { providerRecipient } from '../../src/app/consent';

const state = vi.hoisted(() => ({
  bytes: '', failWrite: 0, writes: 0, fail: '', keys: new Map<string, string>(),
}));
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class {
  exists = true;
  textSync() { return state.bytes; }
} }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson(_uri: string, text: string) {
    if (++state.writes === state.failWrite) throw new Error('storage unavailable');
    state.bytes = text;
  },
} }));
vi.mock('../../src/keys/store', () => {
  function read(id: string) {
    if (state.fail === 'read:' + id) return { outcome: 'refused' };
    return state.keys.has(id) ? { outcome: 'found', secret: state.keys.get(id) } : { outcome: 'absent' };
  }
  function remove(id: string) {
    if (state.fail === 'delete:' + id) return { outcome: 'refused' };
    state.keys.delete(id);
    return { outcome: 'done' };
  }
  return {
    readProviderKey: read, forgetProviderKey: remove,
    readGatewayHeaders: (id: string) => read(id + '.headers'),
    forgetGatewayHeaders: (id: string) => remove(id + '.headers'),
    saveProviderKey(id: string, key: string) {
      state.keys.delete(id);
      if (state.fail === 'save') return { outcome: 'refused' };
      state.keys.set(id, key);
      return { outcome: 'done' };
    },
  };
});
const old = 'openai-official';
const target = 'compatible';
const address = 'https://api.openai.com';
const origin = 'provider:compatible@' + address;
const server = { baseURL: 'https://tts.example', model: 'voice-model' };
function seed(enabled: string[], configured = true, provider = old) {
  state.keys.set(old, 'old-secret');
  if (configured) {
    state.keys.set(target, 'existing-secret');
    state.keys.set('compatible.headers', 'existing-headers');
  }
  state.bytes = JSON.stringify({ version: 1, settings: {
    ...DEFAULT_SETTINGS, provider, voice: 'alloy', enabledProviders: ['fish', ...enabled],
    openai: { model: 'tts-1-hd' }, compatible: configured ? server : DEFAULT_SETTINGS.compatible,
    consent: ['provider:fish', 'provider:openai-official', origin],
    sentencesAtOnce: { compatible: 2, [old]: 7 }, theme: 'dark',
  } });
}
beforeEach(() => {
  state.keys.clear();
  state.writes = state.failWrite = 0;
  state.fail = '';
});

describe('retiring official OpenAI (#588)', () => {
  it.each([
    { enabled: [old, target], configured: true, move: false },
    { enabled: [target], configured: true, move: false },
    { enabled: [old], configured: true, move: true },
    { enabled: [old], configured: false, move: true },
    { enabled: [], configured: true, move: false },
    { enabled: [], configured: false, move: true },
  ])('resolves priority for $enabled and configured=$configured', async ({ enabled, configured, move }) => {
    seed(enabled, configured);
    await Promise.all([upgradeOpenAI(), upgradeOpenAI()]);
    const result = readSettings();
    expect(result.theme).toBe('dark');
    expect(result.voice).toBe(move ? 'alloy' : '');
    expect(result.provider).toBe(target);
    expect(enabledProviders(result)).toEqual(enabled.length ? ['fish', target] : ['fish']);
    expect(result.compatible).toEqual(move ? { baseURL: address, model: 'tts-1-hd', migratedOpenAI: true } : server);
    expect(result.sentencesAtOnce.compatible).toBe(move ? 7 : 2);
    expect(state.keys.has(old)).toBe(false);
    expect(state.keys.get(target)).toBe(move ? 'old-secret' : 'existing-secret');
    expect(state.keys.get('compatible.headers')).toBe(move ? undefined : 'existing-headers');
    expect(result.consent).toEqual(move ? ['provider:fish'] : ['provider:fish', origin]);
    if (move) expect(providerRecipient(result, target, true).key).toBe(origin);
    expect(state.bytes).not.toMatch(/secret|existing-headers|openaiUpgrade|"openai":/);
    const writes = state.writes;
    await upgradeOpenAI();
    expect(state.writes).toBe(writes);
  });
  it.each(['compatible', 'compatible.headers'])('preserves a disabled configuration with only %s in Keychain', async id => {
    seed([], false);
    state.keys.set(id, 'existing');
    await upgradeOpenAI();
    expect(state.keys).toEqual(new Map([[id, 'existing']]));
    expect(readSettings().compatible).toEqual(DEFAULT_SETTINGS.compatible);
  });
  it('does not create a Provider from the empty fields present in every older installation', async () => {
    state.bytes = JSON.stringify({ version: 1, settings: { ...DEFAULT_SETTINGS, provider: old, openai: { model: '' } } });
    await upgradeOpenAI();
    expect(readSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it('preserves the chosen Voice of another Provider', async () => {
    seed([old], true, 'fish');
    await upgradeOpenAI();
    expect(readSettings()).toMatchObject({ provider: 'fish', voice: 'alloy' });
  });
  it('separates old third-party recordings from migrated official recordings with the same Voice', async () => {
    seed([old]);
    await upgradeOpenAI();
    const moved = readSettings();
    expect(recordingProvider(moved, moved.provider)).toBe(old);
    expect(speechProvider(moved, old)).toBe(target);
    const archived = selectSavedVoice(moved, target, 'alloy');
    expect(recordingProvider(archived, archived.provider)).toBe(target);
    expect(speechProvider(archived, target)).toBeNull();
    const chosen = selectVoice(archived, target, 'alloy');
    expect(recordingProvider(chosen, chosen.provider)).toBe(old);
    expect(speechProvider({ ...moved, compatible: server }, old)).toBeNull();
  });
  it.each([1, 2, 3, 'read:openai-official', 'save', 'delete:compatible.headers', 'delete:openai-official', 'read:compatible'])(
    'recovers a refused transition at %s without exposing mixed credentials', async failure => {
      seed([old]);
      if (typeof failure === 'number') state.failWrite = failure;
      else state.fail = failure;
      await expect(upgradeOpenAI()).rejects.toThrow();
      expect(readSettings).toThrow(OpenAIUpgradeRequired);
      expect(state.keys.get(old) ?? state.keys.get(target)).toBe('old-secret');
      state.fail = '';
      state.failWrite = 0;
      await upgradeOpenAI();
      expect(state.keys).toEqual(new Map([[target, 'old-secret']]));
      expect(readSettings()).toMatchObject({ provider: target, compatible: { baseURL: address, model: 'tts-1-hd' } });
    });
});
