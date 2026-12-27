import { expect, it, vi } from 'vitest';
import { createCloudflareProvider, CLOUDFLARE_URL } from '../../../src/core/providers/cloudflare';
import { kokoroAdapter } from '../../../src/core/providers/local/kokoro';
import { createFishProvider } from '../../../src/core/providers/fish';
import { createSpeechifyProvider } from '../../../src/core/providers/speechify';
import { createWarmConnections, QUIET_MS } from '../../../src/core/warm-connections';

it.each([
  ['fish', 503], ['fish', 429], ['speechify', 503], ['speechify', 429],
] as const)('%s cancels a pending HTTP %i retry before starting a warm-up (#533)', async (id, status) => {
  const controller = new AbortController();
  let now = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.signal?.aborted) throw new Error('aborted');
    const response = new Response(null, { status });
    // Headers arrived immediately, but the body took nearly the whole deadline.
    vi.spyOn(response, 'text').mockImplementation(async () => {
      now += 59500;
      return '';
    });
    return response;
  });
  const warm = createWarmConnections({ fetch, now: () => now });
  const wait = vi.fn(async (ms: number) => {
    now += ms;
    controller.abort();
  });
  const deps = { fetch: warm.fetch, wait };
  const provider = id === 'fish'
    ? createFishProvider({ apiKey: 'fixture', model: 's2.1-pro-free', voices: '' }, deps)
    : createSpeechifyProvider({ apiKey: 'fixture' }, deps);
  const voice = id === 'fish' ? `zh/${'a'.repeat(32)}` : 'en-US/george';
  await expect(provider.synthesize('Go', { voice, signal: controller.signal })).rejects.toMatchObject({
    retriable: false, message: expect.stringMatching(/aborted/),
  });
  expect(wait).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST']);
});

it.each(['local', 'cloudflare'])('%s starts no warm-up for already cancelled speech (#609)', async id => {
  let now = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.signal?.aborted) throw new Error('aborted');
    return new Response(null);
  });
  const warm = createWarmConnections({ fetch, now: () => now });
  const origin = id === 'local' ? 'https://fixture.invalid' : CLOUDFLARE_URL;
  await warm.fetch(origin + '/');
  fetch.mockClear();
  now += QUIET_MS;
  const provider = id === 'local'
    ? kokoroAdapter.create(origin, warm)
    : createCloudflareProvider({ accountId: 'a'.repeat(32), apiToken: 'fixture' }, warm);
  const voice = id === 'local' ? 'af_bella' : '@cf/deepgram/aura-1/luna';
  const controller = new AbortController();
  controller.abort();
  await expect(provider.synthesize('Go', { voice, signal: controller.signal })).rejects.toMatchObject({
    retriable: false, message: expect.stringMatching(/aborted/),
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([404, 401])('Kokoro cancellation takes precedence over a late HTTP %i (#609)', async status => {
  const controller = new AbortController();
  const fetch = vi.fn(async () => {
    controller.abort();
    return new Response(null, { status });
  });
  const provider = kokoroAdapter.create('https://fixture.invalid', { fetch });
  const result = provider.synthesize('Go', { voice: 'af_bella', signal: controller.signal });
  await expect(result).rejects.toMatchObject({ retriable: false, message: expect.stringMatching(/aborted/) });
  expect(fetch).toHaveBeenCalledOnce();
});
