import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { speechKeying } from '../../src/offline/speech';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { SEGMENTATION } from '../../src/core/segmenter/revision';

// Exercise the scheduler, real adapters and the connection warm-up. Nothing
// leaves the controlled transport, including requests issued after a delay.
const host = vi.hoisted(() => ({
  repository: {} as Record<string, unknown>,
  key: vi.fn<typeof import('../../src/keys/store').readProviderKey>(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('../../src/app/library', () => ({ documentFile: () => { throw new Error('Already prepared'); } }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: host.key, readGatewayHeaders: async () => ({ outcome: 'absent' }) }));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => host.repository }));

const voice = { provider: 'compatible' as const, voice: 'alloy', label: 'Fixture' };
const settings: AppSettings = {
  ...DEFAULT_SETTINGS, provider: voice.provider, voice: voice.voice, enabledProviders: ['compatible', 'fish'],
  compatible: { ...DEFAULT_SETTINGS.compatible, baseURL: 'https://fixture.example', model: 'first' },
};
const disabled: AppSettings = { ...settings, enabledProviders: ['fish'] };
const pcm = () => new Response(new Uint8Array([0, 1, 0, 2]), { headers: { 'Content-Type': 'audio/pcm' } });
const transport = vi.fn<typeof globalThis.fetch>();
const save = vi.fn(async (_document: string, _voice: unknown, _text: string) => true);
let runtime: typeof import('../../src/offline/runtime');
let stop = () => {};
const task = () => runtime.downloadTasks('book')[0];

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('fetch', transport.mockReset().mockImplementation(async () => pcm()));
  host.key.mockReset().mockResolvedValue({ outcome: 'found', secret: 'fixture' });
  save.mockClear();
  const chapters = ['a', 'b'].map(id => ({
    id, title: id, parent: null, depth: 0, section: 0, prepared: true, textsLoaded: true, textCount: 1, texts: [id + '.'],
  }));
  host.repository = {
    tasks: async () => [], catalog: {
      saveTasks: async () => {}, preparedWalk: async () => BLOCK_WALK, preparedSegmentation: async () => SEGMENTATION,
      speechKeying: async () => speechKeying(settings),
    },
    plan: async () => ({ version: 2, chapters }),
    chapter: async (_document: string, id: string) => chapters.find(c => c.id === id),
    progress: async () => [], inventory: async () => [], savedVoices: async () => [],
    readClip: async () => ({ clip: null, dropped: false }), hasClip: async () => false, saveClip: save,
  };
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  runtime = await import('../../src/offline/runtime');
  runtime.configureDownloads(settings);
  stop = runtime.startDownloads();
  await vi.waitFor(() => expect(runtime.downloadsReady()).toBe(true));
  vi.useFakeTimers();
});
afterEach(() => { stop(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each(['off', 'new Address', 'new Model', 'other Provider'])('checks a pending key read after %s (#799)', async change => {
  const key = Promise.withResolvers<void>();
  host.key.mockImplementationOnce(async () => {
    await key.promise;
    return { outcome: 'found', secret: 'fixture' };
  });
  await runtime.enqueue('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  expect(host.key).toHaveBeenCalledOnce();
  expect(transport).not.toHaveBeenCalled();
  const next = { ...settings, compatible: {
    ...settings.compatible, ...(change === 'new Address' ? { baseURL: 'https://second.example' } : {}),
    ...(change === 'new Model' ? { model: 'second' } : {}),
  } };
  if (change === 'other Provider') runtime.configureDownloads({ ...settings, enabledProviders: ['compatible'] });
  else {
    runtime.configureDownloads(disabled);
    if (change !== 'off') runtime.configureDownloads(next);
  }
  key.resolve();
  await vi.advanceTimersByTimeAsync(5000);
  if (change !== 'other Provider') {
    expect(transport).not.toHaveBeenCalled();
    expect(task().state).toBe('paused');
    runtime.configureDownloads(next);
    runtime.toggleTask(task());
    await vi.advanceTimersByTimeAsync(10);
  }
  expect(transport).toHaveBeenCalledOnce();
  const [url, init] = transport.mock.calls[0];
  expect(String(url)).toContain(next.compatible.baseURL);
  expect(JSON.parse(String(init?.body)).model).toBe(next.compatible.model);
  expect(save).toHaveBeenCalledOnce();
  expect(task().state).toBe('done');
});

it('stops a 503 retry after disablement (#799)', async () => {
  transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(10);
  expect(transport).toHaveBeenCalledOnce();
  runtime.configureDownloads(disabled);
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(task().state).toBe('paused');
});

it('withdraws a Download before its warm-up finishes (#799)', async () => {
  const gate = Promise.withResolvers<Response>();
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(31_000);
  transport.mockReturnValueOnce(gate.promise);
  await runtime.startDownload('book', voice, ['b']);
  await vi.advanceTimersByTimeAsync(5);
  const methods = () => transport.mock.calls.map(([, init]) => init?.method);
  expect(methods()).toEqual(['POST', 'GET']);
  runtime.configureDownloads(disabled);
  await vi.advanceTimersByTimeAsync(5);
  gate.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  expect(methods()).toEqual(['POST', 'GET']);
  expect(task().state).toBe('paused');
  expect(save).toHaveBeenCalledOnce();
});

it('keeps the reply already sent and leaves the next sentence paused (#799)', async () => {
  const reply = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(reply.promise);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(5);
  expect(transport).toHaveBeenCalledOnce();
  runtime.configureDownloads(disabled);
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(false);
  reply.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledOnce();
  expect(save.mock.calls.map(([, , text]) => text)).toEqual(['a.']);
  expect(task().state).toBe('paused');
});

it.each([false, true])('disables Azure with speech already sent=%s (#799)', async sent => {
  class Socket {
    static latest: Socket;
    onopen?: () => void;
    onmessage?: (event: { data: string | ArrayBuffer }) => void;
    send = vi.fn();
    close = vi.fn();
    constructor() { Socket.latest = this; }
  }
  vi.stubGlobal('WebSocket', Socket);
  const azure = { ...voice, provider: 'azure' as const, voice: 'en-US-AvaNeural' };
  runtime.configureDownloads({ ...settings, enabledProviders: ['azure'], azure: { region: 'eastasia' } });
  await runtime.startDownload('book', azure, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(5);
  const socket = Socket.latest;
  expect(socket).toBeDefined();
  if (sent) socket.onopen!();
  runtime.configureDownloads(disabled);
  if (!sent) socket.onopen!(); // Even an open that was already queued.
  else {
    const headers = new TextEncoder().encode('Path: audio\r\n');
    const bytes = new Uint8Array(2 + headers.length + 4);
    bytes[1] = headers.length;
    bytes.set(headers, 2);
    socket.onmessage!({ data: bytes.buffer });
    socket.onmessage!({ data: 'Path: turn.end\r\n\r\n{}' });
  }
  await vi.advanceTimersByTimeAsync(5000);
  expect(socket.send).toHaveBeenCalledTimes(sent ? 3 : 0);
  expect(save).toHaveBeenCalledTimes(sent ? 1 : 0);
  expect(task().state).toBe('paused');
});
