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
  expired: () => {},
  states: new Set<(value: string) => void>(),
}));
vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_event: string, listener: (value: string) => void) => {
      h.states.add(listener);
      return { remove: () => h.states.delete(listener) };
    },
  },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener(event: string, listener: typeof h.connectivity & typeof h.expired) {
    if (event === 'expired') h.expired = listener;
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
  return { runtime, voice, settings, saveClip, chapter };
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

it.each(['credentials', 'write', 'success'])('preserves a late %s result across background expiration (#1044)', async result => {
  const { runtime, voice, saveClip } = await fixture();
  const reply = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(reply.promise).mockImplementation(async () => pcm());
  vi.stubGlobal('fetch', fetch);
  if (result === 'write') saveClip.mockRejectedValueOnce(new Error('Storage unavailable'));
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledOnce();
  const [task] = runtime.downloadTasks('book');
  h.states.forEach(listener => listener('background'));
  await vi.advanceTimersByTimeAsync(1);
  h.expired();
  expect(task.state).toBe('interrupted');
  reply.resolve(result === 'credentials' ? new Response('Refused', { status: 401 }) : pcm());
  await vi.advanceTimersByTimeAsync(1);
  expect(task.writing).toEqual([]);
  h.states.forEach(listener => listener('active'));
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledOnce();
  expect(saveClip).toHaveBeenCalledTimes(result === 'credentials' ? 0 : 1);
  if (result !== 'success') {
    expect(task.state).toBe('blocked');
    runtime.toggleTask(task);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(task.state).toBe('done');
  expect(fetch).toHaveBeenCalledTimes(result === 'credentials' ? 2 : 1);
  expect(saveClip).toHaveBeenCalledTimes(result === 'write' ? 2 : 1);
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

it('removes only a PDF leader for Reading and restores Word Timings before caching (#900)', async () => {
  const { runtime, settings, voice } = await fixture(true);
  const dots = '\uE020'.repeat(68);
  const line = 'Café ' + dots + ' 430';
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).text);
    return new Response(fishEvent(), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  runtime.nameDocuments([{ id: 'book', title: 'PDF', format: 'pdf' }, { id: 'other', title: 'EPUB' }]);
  const options = { voice: voice.voice, signal: new AbortController().signal };
  const reader = runtime.offlineProvider('book', settings);
  const result = await reader.synthesize(line, options);
  expect(sent[0]).toMatch(/Café 430$/);
  expect(result.timestamps?.map(t => [t.charStart, t.charEnd])).toEqual([[0, 4], [line.length - 3, line.length]]);
  expect((await reader.synthesize(line, options)).timestamps).toEqual(result.timestamps);
  const unchanged = ['Café\uE020430', 'Café' + dots + ' in prose', 'Café\uE021\uE021\uE021\uE021 430',
    'Café' + dots + ' 430 more', '123' + dots + '456', 'A\uE020B' + dots + ' 7'];
  for (const text of unchanged) await reader.synthesize(text, options);
  await runtime.offlineProvider('other', settings).synthesize(line, options);
  expect(sent.slice(1).map(text => text.replace(/^\[Speak in [^\]]+\] /, ''))).toEqual([...unchanged, line]);
});

function fishEvent(audio = '//uQAQ==') {
  return 'data: ' + JSON.stringify({
    audio_base64: audio, content: 'Café 430', chunk_seq: 0, chunk_audio_offset_sec: 0,
    alignment: { audio_duration: 2, segments: [{ text: 'Café', start: 0, end: 1 }, { text: '430', start: 1, end: 2 }] },
  }) + '\r\n\r\n';
}

async function fishDownload() {
  const { runtime, voice, saveClip } = await fixture(true);
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const signals: AbortSignal[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    signals.push(init.signal!);
    return new Response(new ReadableStream<Uint8Array>({ start(c) { streams.push(c); } }),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(0);
  expect(signals).toHaveLength(1);
  return { streams, signals, saveClip, send: (text: string) => streams[0].enqueue(new TextEncoder().encode(text)) };
}

it.each([429, 503])('a Fish Audio balance refusal on HTTP %i blocks new Download work even if details stall (#924)', async status => {
  const { runtime, voice, settings, saveClip } = await fixture(true);
  runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, fish: 1 } });
  const cancel = vi.fn();
  const post = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
    status, headers: { 'x-fish-error-code': 'insufficient_balance' },
  }));
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => init.method === 'POST' ? post() : Promise.resolve(new Response()));
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(1);
  expect(post).toHaveBeenCalledOnce();
  await runtime.startDownload('book', voice, ['b']);
  await vi.advanceTimersByTimeAsync(65_000);
  expect(post).toHaveBeenCalledOnce();
  expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'blocked', failed: [] });
  expect(cancel).toHaveBeenCalledOnce();
  expect(saveClip).not.toHaveBeenCalled();
});

it('moves past a full window of Fish Audio timeouts and retries only the gaps (#901)', async () => {
  const { runtime, voice, settings, saveClip, chapter } = await fixture(true);
  const lines = ['Already saved.', 'Still missing.', 'Also missing.', 'Next sentence.'];
  chapter.texts = [lines[0], lines[0], ...lines.slice(1)];
  chapter.textCount = chapter.texts.length;
  await saveClip('book', voice, lines[0]);
  saveClip.mockClear();
  runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, fish: 2 } });
  let stalled = true;
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const text = JSON.parse(String(init.body)).text.replace(/^\[Speak in [^\]]+\] /, '');
    sent.push(text);
    return new Response(stalled && text !== lines[3] ? new ReadableStream() : fishEvent(),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(60_010);
  expect(sent).toEqual(lines.slice(1));
  expect(saveClip.mock.calls.map(([, , text]) => text)).toEqual([lines[3]]);
  await vi.advanceTimersByTimeAsync(125_000);
  expect(sent).toHaveLength(7);
  const task = runtime.downloadTasks('book')[0];
  expect(task).toMatchObject({ state: 'done', failed: ['a'] });
  stalled = false;
  runtime.toggleTask(task);
  await vi.advanceTimersByTimeAsync(100);
  expect(sent.slice(7).sort()).toEqual(lines.slice(1, 3).sort());
  expect(task).toMatchObject({ state: 'done', failed: [], error: null });
});

it('finishes a slow Fish Audio Download after audio arrives before the initial deadline (#900)', async () => {
  const { streams, signals, saveClip } = await fishDownload();
  await vi.advanceTimersByTimeAsync(49_504);
  const bytes = new TextEncoder().encode(fishEvent());
  const split = bytes.indexOf(0xc3) + 1;
  streams[0].enqueue(bytes.slice(0, split));
  streams[0].enqueue(bytes.slice(split));
  await vi.advanceTimersByTimeAsync(39_108);
  expect(signals).toHaveLength(1);
  expect(signals[0].aborted).toBe(false);
  expect(saveClip).not.toHaveBeenCalled();
  streams[0].close();
  await vi.advanceTimersByTimeAsync(10);
  expect(saveClip).toHaveBeenCalledOnce();
});

it('keeps a silent Fish Audio Download at 60s despite headers, comments and metadata (#900)', async () => {
  const { signals, saveClip, send } = await fishDownload();
  await vi.advanceTimersByTimeAsync(49_000);
  send(': heartbeat\n\ndata: {}\n\n' + fishEvent(''));
  await vi.advanceTimersByTimeAsync(10_999);
  expect(signals[0].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signals[0].aborted).toBe(true);
  expect(saveClip).not.toHaveBeenCalled();
});

it.each([false, true])('bounds a slow Fish Audio Download by idle time and total time, ongoing=%s (#900)', async ongoing => {
  const { signals, saveClip, send } = await fishDownload();
  await vi.advanceTimersByTimeAsync(40_000);
  send(fishEvent());
  await vi.advanceTimersByTimeAsync(40_000);
  if (ongoing) send(fishEvent());
  await vi.advanceTimersByTimeAsync(ongoing ? 39_999 : 19_999);
  expect(signals).toHaveLength(1);
  expect(signals[0].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signals[0].aborted).toBe(true);
  expect(saveClip).not.toHaveBeenCalled();
});

it('retries a lost Fish Audio stream immediately under the existing retry policy and never saves partial audio (#900)', async () => {
  const { streams, signals, saveClip, send } = await fishDownload();
  send(fishEvent());
  await vi.advanceTimersByTimeAsync(5);
  streams[0].error(new Error('lost body'));
  await vi.advanceTimersByTimeAsync(1001);
  expect(signals).toHaveLength(2);
  expect(saveClip).not.toHaveBeenCalled();
  streams[1].enqueue(new TextEncoder().encode(fishEvent()));
  streams[1].close();
  await vi.advanceTimersByTimeAsync(10);
  expect(saveClip).toHaveBeenCalledOnce();
});
