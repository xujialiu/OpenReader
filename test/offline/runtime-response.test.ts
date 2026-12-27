import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { speechKeying } from '../../src/offline/speech';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { SEGMENTATION } from '../../src/core/segmenter/revision';

/** Real runtime, scheduler, factory, Providers and Reading Clip fetcher. Only
 * native I/O, credentials and the catalogue boundary are doubled. No network. */
const h = vi.hoisted(() => ({
  open: vi.fn<() => Promise<unknown>>(),
  connectivity: (_event: { connected: boolean }) => {},
}));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' } }));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener(event: string, listener: typeof h.connectivity) {
    if (event === 'connectivity') h.connectivity = listener;
    return { remove() {} };
  },
  beginBackground: async () => true, endBackground: async () => {},
  submitContinued: async () => false, updateContinued: async () => {}, finishContinued: async () => {},
} }));
vi.mock('../../src/app/library', () => ({ documentFile: () => { throw new Error('Already prepared'); } }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: async () => ({ outcome: 'found', secret: 'fixture' }), readGatewayHeaders: async () => ({ outcome: 'found', secret: '' }) }));
vi.mock('../../src/offline/database', () => ({ offlineRepository: () => h.open() }));
let stop = () => {};
beforeEach(() => vi.resetModules());
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const VOICE = 'alloy';
const sentence = 'One two three four five.';
const pcm = () => new Response(new Uint8Array([0, 1, 0, 2]), { headers: { 'Content-Type': 'audio/pcm' } });
const broken = () => new Response(new ReadableStream({ start(controller) {
  controller.enqueue(new Uint8Array([123]));
  setTimeout(() => controller.error(new TypeError('connection lost during body')), 10);
} }));

async function fixture(fish = false) {
  const voice = { provider: fish ? 'fish' as const : 'compatible' as const, voice: fish ? `zh/${'a'.repeat(32)}` : VOICE, label: 'Fixture' };
  const settings: AppSettings = { ...DEFAULT_SETTINGS, provider: voice.provider, voice: voice.voice, enabledProviders: [voice.provider],
    compatible: { ...DEFAULT_SETTINGS.compatible, baseURL: 'https://fixture.example', model: 'm' } };
  const chapter = { id: 'a', title: 'A', depth: 0, parent: null, section: 0, prepared: true, texts: [sentence], textCount: 1, textsLoaded: true };
  const added = { ...chapter, id: 'b', title: 'B', texts: ['Added.'] };
  const saved = new Set<string>();
  const saveClip = vi.fn(async (_document: string, _voice: unknown, text: string) => { saved.add(text); return true; });
  h.open.mockResolvedValue({
    tasks: async () => [], catalog: { saveTasks: async () => {}, preparedWalk: async () => BLOCK_WALK, preparedSegmentation: async () => SEGMENTATION, speechKeying: async () => speechKeying(settings) },
    plan: async () => ({ version: 2, chapters: [chapter, added] }),
    chapter: async (_document: string, id: string) => id === 'b' ? added : chapter, progress: async () => [],
    hasClip: async (_document: string, _voice: unknown, text: string) => saved.has(text),
    readClip: async () => ({ clip: null, dropped: false }), saveClip, inventory: async () => [], savedVoices: async () => [],
  });
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  const runtime = await import('../../src/offline/runtime');
  runtime.configureDownloads(settings);
  stop = runtime.startDownloads();
  await vi.waitFor(() => expect(runtime.downloadsReady()).toBe(true));
  // Drain startup before controlling the request and retry clocks.
  await new Promise(resolve => setTimeout(resolve, 0));
  vi.useFakeTimers();
  return { runtime, voice, settings, saveClip };
}

it.each(['key', 'storage', 'consent'] as const)('rechecks demand after a delayed %s before sending speech (#576)', async wait => {
  const { runtime, voice, settings } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  const gate = Promise.withResolvers<void>();
  const keys = await import('../../src/keys/store');
  const read = vi.spyOn(keys, 'readProviderKey');
  const storage = await h.open() as { readClip(): Promise<{ clip: null; dropped: false }> };
  let asked = false;
  if (wait === 'key') read.mockImplementationOnce(async () => {
    asked = true; await gate.promise; return { outcome: 'found', secret: 'fixture' };
  });
  if (wait === 'storage') storage.readClip = async () => {
    asked = true; await gate.promise; return { clip: null, dropped: false };
  };
  if (wait === 'consent') (await import('../../src/app/consent')).configureConsent({
    kept: () => false, keep: () => {}, ask: async () => { asked = true; await gate.promise; return true; },
  });
  try {
    let wanted = true;
    const provider = runtime.offlineProvider('book', settings);
    const pending = provider.synthesize(sentence, {
      voice: voice.voice, signal: new AbortController().signal, wanted: () => wanted,
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(asked).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    wanted = false;
    gate.resolve();
    await expect(pending).rejects.toMatchObject({ name: 'SupersededClip' });
    expect(fetch).not.toHaveBeenCalled();
  } finally { gate.resolve(); read.mockRestore(); }
});

it('a paused Reading cannot cancel a Download sharing the same pending request (#576)', async () => {
  const { runtime, voice, settings, saveClip } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  const keys = await import('../../src/keys/store');
  const gate = Promise.withResolvers<void>();
  const read = vi.spyOn(keys, 'readProviderKey').mockImplementationOnce(async () => {
    await gate.promise; return { outcome: 'found', secret: 'fixture' };
  });
  try {
    let wanted = true;
    const pending = runtime.offlineProvider('book', settings).synthesize(sentence, {
      voice: voice.voice, signal: new AbortController().signal, wanted: () => wanted,
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(read).toHaveBeenCalledTimes(1);
    await runtime.startDownload('book', voice, ['a']);
    await vi.advanceTimersByTimeAsync(10);
    expect(fetch).not.toHaveBeenCalled();
    wanted = false;
    gate.resolve();
    await vi.advanceTimersByTimeAsync(20);
    await expect(pending).resolves.toMatchObject({ audio: 'pcm' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(saveClip).toHaveBeenCalledTimes(1);
  } finally { gate.resolve(); read.mockRestore(); }
});

it('the Reading reports a Fish body failure immediately rather than at its 60-second deadline', async () => {
  const { runtime, voice, settings } = await fixture(true);
  vi.stubGlobal('fetch', vi.fn(async () => broken()));
  const { createClipFetcher } = await import('../../src/playback/clips');
  const fetcher = createClipFetcher({ provider: runtime.offlineProvider('book', settings), voice: voice.voice });
  let result: unknown = 'pending';
  void fetcher.fetch(0, sentence, true).catch(error => { result = error; });
  await vi.advanceTimersByTimeAsync(20);
  expect(result).toMatchObject({ kind: 'network', retriable: true, message: expect.stringContaining('connection lost during body') });
});

it.each([false, true])('recovers a dropped request when connectivity returns before the other reply, paused=%s (#523)', async (pause) => {
  const { runtime, settings, voice, saveClip } = await fixture();
  runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, compatible: 2 } });
  const lost = Promise.withResolvers<Response>();
  const saved = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(lost.promise)
    .mockReturnValueOnce(saved.promise).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(1);
  const task = runtime.downloadTasks('book')[0];
  expect(fetch).toHaveBeenCalledTimes(2);
  h.connectivity({ connected: false });
  lost.reject(new TypeError('Connection lost'));
  await vi.advanceTimersByTimeAsync(1);
  if (pause) runtime.toggleTask(task);
  h.connectivity({ connected: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  saved.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  if (pause) {
    expect(task.state).toBe('paused');
    expect(fetch).toHaveBeenCalledTimes(2);
    runtime.toggleTask(task);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).input)).toEqual([sentence, 'Added.', sentence]);
  expect(saveClip.mock.calls.map(([, , text]) => text)).toEqual(['Added.', sentence]);
  expect(task).toMatchObject({ state: 'done', failed: [], error: null });
});

it('a Download retries a failed body under the existing retry policy and saves only the completed Clip', async () => {
  const { runtime, voice, saveClip } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => broken()).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  runtime.enqueue('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(20);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(saveClip).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(saveClip).toHaveBeenCalledTimes(1);
  expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'done', failed: [] });
});

it('neither caches nor saves a non-audio response; a later Reading can ask again after recovery', async () => {
  const { runtime, voice, settings, saveClip } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: { message: 'Insufficient balance' } }));
  vi.stubGlobal('fetch', fetch);
  runtime.enqueue('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(20);
  expect(saveClip).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1); // Not retried as a lost connection.
  expect(runtime.downloadTasks('book')[0].failed).toEqual(['a']);
  const provider = runtime.offlineProvider('book', settings);
  const options = { voice: voice.voice, signal: new AbortController().signal };
  await expect(provider.synthesize(sentence, options)).rejects.toThrow('Insufficient balance');
  expect(fetch).toHaveBeenCalledTimes(2); // Not cached by the Download.
  fetch.mockImplementation(async () => pcm());
  await expect(provider.synthesize(sentence, options)).resolves.toMatchObject({ audio: 'pcm' });
  expect(fetch).toHaveBeenCalledTimes(3); // Not cached by the failed Reading either.
});

it('keeps the full timeout for a genuinely stalled transfer that reports no failure', async () => {
  const { runtime, voice, settings } = await fixture(true);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([123])); } }))));
  const { createClipFetcher } = await import('../../src/playback/clips');
  let result: unknown = 'pending';
  void createClipFetcher({ provider: runtime.offlineProvider('book', settings), voice: voice.voice }).fetch(0, sentence, true)
    .catch(error => { result = error; });
  await vi.advanceTimersByTimeAsync(59999);
  expect(result).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toMatchObject({ kind: 'network', message: 'Fish Audio: no audio within 60s' });
});

/** A 5xx is the server's passing failure (#237, ADR 0084): asked again, three tries at most, in a Reading and in a Download alike. */
const gatewayPage = (status: number) => new Response('<!DOCTYPE html><title>Bad Gateway</title>', { status, headers: { 'Content-Type': 'text/html' } });

it.each([1, 501])('adding a chapter at %i ms during 503 retries cannot buy a fourth attempt (#492)', async (delay) => {
  const { runtime, voice, saveClip } = await fixture();
  const sent: string[] = [];
  let failures = 0;
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const text = JSON.parse(String(options.body)).input;
    sent.push(text);
    return text === sentence && ++failures <= 3 ? gatewayPage(503) : pcm();
  });
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(delay);
  expect(sent).toHaveLength(delay === 1 ? 1 : 2);
  await runtime.startDownload('book', voice, ['b']);
  await vi.advanceTimersByTimeAsync(5000);
  const task = runtime.downloadTasks('book')[0];
  expect(sent).toEqual([sentence, sentence, sentence, 'Added.']);
  expect(task).toMatchObject({ state: 'done', failed: ['a'] });
  expect(saveClip.mock.calls.map(([, , text]) => text)).toEqual(['Added.']);

  runtime.toggleTask(task);
  await vi.advanceTimersByTimeAsync(20);
  expect(sent).toEqual([sentence, sentence, sentence, 'Added.', sentence]);
  expect(task).toMatchObject({ state: 'done', failed: [] });
});

it('a key refusal still blocks the whole Download when a chapter was added in flight (#492)', async () => {
  const { runtime, voice, saveClip } = await fixture();
  const response = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(response.promise).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledOnce();
  await runtime.startDownload('book', voice, ['b']);
  response.resolve(new Response(null, { status: 401 }));
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).toHaveBeenCalledOnce();
  expect(saveClip).not.toHaveBeenCalled();
  expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'blocked', failed: [] });
});

it('a Reading speaks on past one 5xx from an OpenAI Compatible server (#237)', async () => {
  const { runtime, voice, settings } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => gatewayPage(503)).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  const { createClipFetcher } = await import('../../src/playback/clips');
  let result: unknown = 'pending';
  void createClipFetcher({ provider: runtime.offlineProvider('book', settings), voice: voice.voice }).fetch(0, sentence, true)
    .then(clip => { result = clip; }, error => { result = error; });
  await vi.advanceTimersByTimeAsync(499);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(20);
  expect(result).not.toBeInstanceOf(Error);
  expect(result).not.toBe('pending');
});

it('a Download finishes a chapter past one 5xx, with nothing failed (#237)', async () => {
  const { runtime, voice, saveClip } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => gatewayPage(502)).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  runtime.enqueue('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(600);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(saveClip).toHaveBeenCalledTimes(1);
  expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'done', failed: [], error: null });
});

it('a 5xx that does not pass is asked three times in all, by a Reading and by a Download, never more (#237)', async () => {
  const { runtime, voice, settings, saveClip } = await fixture();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => gatewayPage(503));
  vi.stubGlobal('fetch', fetch);
  const { createClipFetcher } = await import('../../src/playback/clips');
  let result: unknown = 'pending';
  void createClipFetcher({ provider: runtime.offlineProvider('book', settings), voice: voice.voice }).fetch(0, sentence, true)
    .catch(error => { result = error; });
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject({ kind: 'unknown', message: 'OpenAI Compatible speech: HTTP 503' });
  fetch.mockClear();
  runtime.enqueue('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(saveClip).not.toHaveBeenCalled();
  expect(runtime.downloadTasks('book')[0]).toMatchObject({ failed: ['a'], error: 'OpenAI Compatible speech: HTTP 503' });
});
