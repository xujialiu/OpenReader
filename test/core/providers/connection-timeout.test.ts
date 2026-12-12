import { expect, it, vi } from 'vitest';
import { testProviderConnection } from '../../../src/app/provider-connection';
import { DEFAULT_SETTINGS } from '../../../src/app/settings';

vi.mock('../../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'none' }),
  readGatewayHeaders: async () => ({ outcome: 'none' }),
}));

it('a late models 404 after the connection deadline sends no more requests (#504)', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(new Response(null, { status: 404 })), 16000)))
      .mockImplementation(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const settings = { ...DEFAULT_SETTINGS, compatible: { baseURL: 'https://fixture.invalid', model: 'm' } };
    const timedOut = expect(testProviderConnection(settings, 'compatible')).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(15000);
    await timedOut;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
