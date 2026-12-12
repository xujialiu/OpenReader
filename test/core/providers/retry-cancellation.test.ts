import { expect, it, vi } from 'vitest';
import { createFishProvider } from '../../../src/core/providers/fish';
import { createSpeechifyProvider } from '../../../src/core/providers/speechify';
import { createWarmConnections } from '../../../src/core/warm-connections';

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
