import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { testProviderConnection } from '../../src/app/provider-connection';
const mock = vi.hoisted(() => ({
  check: vi.fn(async () => {}), list: vi.fn(async () => [{ id: 'a', label: 'A', locale: 'en' }]),
  create: vi.fn(), key: vi.fn(async () => ({ outcome: 'found', secret: 'test-key' })),
}));
vi.mock('../../src/keys/store', () => ({ readProviderKey: mock.key, readGatewayHeaders: async () => ({ outcome: 'found', secret: 'test-headers' }) }));
vi.mock('../../src/core/providers/factory', () => ({ createProvider: (...args: unknown[]) => {
  mock.create(...args); return { checkConnection: mock.check, listVoices: mock.list };
} }));
beforeEach(() => { vi.clearAllMocks(); mock.check.mockResolvedValue(undefined); });
describe('connection test', () => {
  it('checks only the OpenRouter key without a Model or a Voice list (#899)', async () => {
    await expect(testProviderConnection(DEFAULT_SETTINGS, 'openrouter')).resolves.toEqual([]);
    expect(mock.key).toHaveBeenCalledExactlyOnceWith('openrouter');
    expect(mock.create.mock.calls[0][1]).toMatchObject({
      openrouter: { model: '', apiKey: 'test-key' }, compatible: { apiKey: '' }, fish: { apiKey: '' },
    });
    expect(mock.check).toHaveBeenCalledTimes(1);
    mock.check.mockRejectedValueOnce(new Error('Invalid key'));
    await expect(testProviderConnection(DEFAULT_SETTINGS, 'openrouter')).rejects.toThrow('Invalid key');
    mock.key.mockResolvedValueOnce({ outcome: 'absent', secret: '' });
    await expect(testProviderConnection(DEFAULT_SETTINGS, 'openrouter')).rejects.toThrow('OpenRouter needs an API key.');
    expect(mock.check).toHaveBeenCalledTimes(2);
    expect(mock.list).not.toHaveBeenCalled();
  });

  it('still requires a nonempty Voice list for standalone Fish Audio (#899)', async () => {
    mock.list.mockResolvedValueOnce([]);
    await expect(testProviderConnection({ ...DEFAULT_SETTINGS, fish: { ...DEFAULT_SETTINGS.fish, includeOfficial: false } }, 'fish'))
      .rejects.toThrow('No voices returned.');
    expect(mock.check).toHaveBeenCalledTimes(1);
  });

  it('tests a disabled provider with its own credentials without selecting or enabling it', async () => {
    const settings = { ...DEFAULT_SETTINGS, compatible: { baseURL: 'https://example.invalid', model: 'tts-1' } };
    await testProviderConnection(settings, 'compatible');
    expect(mock.create.mock.calls[0][0]).toBe('compatible');
    expect(mock.create.mock.calls[0][1]).toMatchObject({ compatible: { apiKey: 'test-key', headers: 'test-headers' }, speechify: { apiKey: '' } });
    expect(settings.enabledProviders).toEqual([]);
    expect(settings.provider).toBe('compatible');
  });
  it('uses only the credentials for the new Provider being checked', async () => {
    const accountId = 'a'.repeat(32);
    const settings = { ...DEFAULT_SETTINGS, cloudflare: { accountId } };
    await testProviderConnection(settings, 'cloudflare');
    expect(mock.create.mock.calls[0][1]).toMatchObject({ cloudflare: { accountId, apiToken: 'test-key' }, mimo: { apiKey: '' }, speechify: { apiKey: '' } });
    await testProviderConnection(settings, 'mimo');
    expect(mock.create.mock.calls[1][1]).toMatchObject({ mimo: { apiKey: 'test-key' }, cloudflare: { apiToken: '' }, speechify: { apiKey: '' } });
  });
  it('does not accept a static voice list as a successful connection', async () => {
    mock.check.mockRejectedValueOnce(new Error('invalid key'));
    await expect(testProviderConnection(DEFAULT_SETTINGS, 'mimo')).rejects.toThrow('invalid key');
    expect(mock.list).not.toHaveBeenCalled();
  });
  it('does not send requests when required configuration is missing', async () => {
    await expect(testProviderConnection(DEFAULT_SETTINGS, 'compatible')).rejects.toThrow('needs');
    expect(mock.create).not.toHaveBeenCalled();
  });
});

it.each(['azure', 'fish', 'speechify', 'mimo', 'cloudflare', 'compatible', 'local', 'openrouter'] as const)(
  'gives applicable timeout guidance for %s', async (id) => {
    vi.useFakeTimers();
    try {
      mock.check.mockImplementationOnce(() => new Promise<void>(() => {}));
      const settings = { ...DEFAULT_SETTINGS, azure: { region: 'eastasia' }, cloudflare: { accountId: 'a'.repeat(32) },
        compatible: { baseURL: 'https://example.invalid', model: 'tts-1' },
        local: { ...DEFAULT_SETTINGS.local, baseURL: 'https://example.invalid' } };
      const guidance = id === 'compatible' || id === 'local' ? 'the address' : 'your connection';
      const result = expect(testProviderConnection(settings, id)).rejects.toThrow(
        `Connection timed out. Check ${guidance} and try again.`);
      await vi.advanceTimersByTimeAsync(15_000);
      await result;
    } finally { vi.useRealTimers(); }
  },
);
