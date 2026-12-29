import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFishProvider } from '../../../src/core/providers/fish';
import { createOpenAICompatibleProvider } from '../../../src/core/providers/openai-compatible';
import { createSpeechifyProvider } from '../../../src/core/providers/speechify';
import { kokoroAdapter } from '../../../src/core/providers/local/kokoro';
import type { TTSProvider } from '../../../src/core/providers/types';
import { createCloudflareProvider } from '../../../src/core/providers/cloudflare';
import { requestSpeech } from '../../../src/offline/synthesis';
import { fixture as router, model, options } from './openrouter-fixture';

/** Real Providers; only the transport is controlled. Native terminal states are also checked on iOS. */
const compatible = (fetch: typeof globalThis.fetch, route: 'speech' | 'chat' = 'speech') =>
  createOpenAICompatibleProvider({ id: 'compatible', label: 'Fixture', apiKey: '', baseURL: 'https://fixture.example', model: 'm', keyRequired: false, route }, { fetch });
const cases: { name: string; voice: string; create(fetch: typeof globalThis.fetch): TTSProvider }[] = [
  { name: 'Fish event stream', voice: `zh/${'a'.repeat(32)}`, create: fetch => createFishProvider({ apiKey: 'fixture', model: 's2.1-pro-free', voices: '' }, { fetch }) },
  { name: 'OpenAI/Compatible raw audio', voice: 'alloy', create: fetch => compatible(fetch) },
  { name: 'OpenAI chat JSON', voice: 'alloy', create: fetch => compatible(fetch, 'chat') },
  { name: 'Speechify JSON', voice: 'en-US/george', create: fetch => createSpeechifyProvider({ apiKey: 'fixture' }, { fetch }) },
  { name: 'Kokoro captioned JSON', voice: 'af_bella', create: fetch => kokoroAdapter.create('https://fixture.example', { fetch }) },
  { name: 'Kokoro raw fallback', voice: 'af_bella', create: fetch => kokoroAdapter.create('https://fixture.example', {
    fetch: (url, init) => String(url).endsWith('/dev/captioned_speech') ? Promise.resolve(new Response('', { status: 404 })) : fetch(url, init),
  }) },
];
afterEach(() => vi.useRealTimers());

for (const fixture of cases) describe(fixture.name, () => {
  it('reports a transfer lost after the response arrived as a retriable network error, not bad JSON', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([123]));
      setTimeout(() => controller.error(new TypeError('connection lost during body')), 10);
    } })));
    const result = fixture.create(fetch).synthesize('one two three four five', { voice: fixture.voice, signal: new AbortController().signal });
    const assertion = expect(result).rejects.toMatchObject({ name: 'SynthesisError', kind: 'network', retriable: true, message: expect.stringContaining('connection lost during body') });
    await vi.advanceTimersByTimeAsync(10);
    await assertion;
    expect(fetch).toHaveBeenCalledTimes(1); // No new synthesis retry in the Provider.
  });

  it('also reports a body that failed before consumption began', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({ start(controller) {
      controller.error(new TypeError('already lost'));
    } })));
    await expect(fixture.create(fetch).synthesize('one two three four five', { voice: fixture.voice, signal: new AbortController().signal }))
      .rejects.toMatchObject({ kind: 'network', retriable: true, message: expect.stringContaining('already lost') });
  });

  it('keeps a known authentication refusal even if its error body is lost', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({ start(controller) {
      controller.error(new TypeError('error body lost'));
    } }), { status: 401 }));
    await expect(fixture.create(fetch).synthesize('one two three four five', { voice: fixture.voice, signal: new AbortController().signal }))
      .rejects.toMatchObject({ kind: 'auth', retriable: false });
  });

  it('ends an aborted body read without retrying, even if the platform read ignores abort', async () => {
    const controller = new AbortController();
    let reading!: () => void;
    const started = new Promise<void>(resolve => { reading = resolve; });
    const response = new Response('');
    const held = () => { reading(); return new Promise<never>(() => {}); };
    vi.spyOn(response, 'text').mockImplementation(held);
    vi.spyOn(response, 'arrayBuffer').mockImplementation(held);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
    const result = fixture.create(fetch).synthesize('one two three four five', { voice: fixture.voice, signal: controller.signal });
    const assertion = expect(result).rejects.toMatchObject({ name: 'SynthesisError', retriable: false, message: expect.stringContaining('aborted') });
    await started;
    controller.abort();
    await assertion;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not turn a cancelled request before headers into a retriable failure', async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(fixture.create(fetch).synthesize('one two three four five', { voice: fixture.voice, signal: controller.signal }))
      .rejects.toMatchObject({ retriable: false });
  });
});

const accountCases: typeof cases = [
  ...cases.filter(test => !test.name.startsWith('Kokoro')), // Kokoro already classifies refusals at the headers.
  { name: 'Cloudflare', voice: '@cf/deepgram/aura-1/luna', create: fetch =>
    createCloudflareProvider({ accountId: 'a'.repeat(32), apiToken: 'fixture' }, { fetch }) },
  { name: 'OpenRouter', voice: options().voice, create: fetch => router([model()], fetch).provider() },
];

for (const { name, create, voice } of accountCases) describe(name + ' account refusals', () => {
  it.each([401, 402, 403])('keeps HTTP %i when the optional body stalls past the speech deadline (#947)', async status => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status }));
    const provider = create(fetch);
    const controller = new AbortController();
    const result = requestSpeech('One two three four.', { controller, pdf: false, fishDownload: provider.id === 'fish' },
      (text, onAudioProgress) => provider.synthesize(text, { voice, signal: controller.signal, onAudioProgress }));
    const outcome = result.catch(error => error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toMatchObject({ kind: status === 402 ? 'quota' : 'auth', retriable: false });
    expect(controller.signal.aborted).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });
});

it('cancellation while reading a refused account response still wins (#947)', async () => {
  const cancel = vi.fn();
  const controller = new AbortController();
  const fetch = async () => new Response(new ReadableStream({ cancel }), { status: 401 });
  const result = compatible(fetch).synthesize('Read', { voice: 'alloy', signal: controller.signal });
  const assertion = expect(result).rejects.toMatchObject({ retriable: false, message: expect.stringMatching(/aborted/) });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assertion;
  expect(cancel).toHaveBeenCalledOnce();
});

it('keeps a timely explanation split across response chunks (#947)', async () => {
  vi.useFakeTimers();
  const bytes = new TextEncoder().encode('{"error":{"message":"Crédits"}}');
  const split = bytes.indexOf(0xc3) + 1;
  const fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, split));
      setTimeout(() => { controller.enqueue(bytes.slice(split)); controller.close(); }, 100);
    },
  }), { status: 402 });
  const result = compatible(fetch).synthesize('Read', { voice: 'alloy', signal: new AbortController().signal });
  const outcome = result.catch(error => error);
  await vi.advanceTimersByTimeAsync(100);
  expect(await outcome).toMatchObject({ kind: 'quota', message: expect.stringContaining('Crédits') });
  expect(vi.getTimerCount()).toBe(0);
});
