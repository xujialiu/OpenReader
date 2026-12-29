import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, selectVoice, type AppSettings } from '../../src/app/settings';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
import { model, MODELS, SPEECH } from '../core/providers/openrouter-fixture';
import { speechKeying } from '../../src/offline/speech';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { SEGMENTATION } from '../../src/core/segmenter/revision';

// Exercise the scheduler, real adapters and the connection warm-up. Nothing
// leaves the controlled transport, including requests issued after a delay.
const host = vi.hoisted(() => ({
  repository: {} as Record<string, unknown>,
  key: vi.fn<typeof import('../../src/keys/store').readProviderKey>(),
  connectivity: (_event: { connected: boolean }) => {},
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener(name: string, listener: typeof host.connectivity) {
    if (name === 'connectivity') host.connectivity = listener;
    return { remove() {} };
  },
  beginBackground: async () => true, endBackground: async () => {}, submitContinued: async () => false,
} }));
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
const read = (text: string, chosen = settings) => runtime.offlineProvider('book', chosen).synthesize(text, {
  voice: chosen.voice, signal: new AbortController().signal,
});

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
      saveTasks: async () => {}, recheckHolds: async () => [], recheckSections: async () => [],
      preparedWalk: async () => BLOCK_WALK, preparedSegmentation: async () => SEGMENTATION,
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

const paid = 'fish-audio/s2-pro';
const free = paid + ':free';
const speaker = 'a'.repeat(32);
const saved = { provider: 'openrouter' as const, voice: openRouterVoiceId(free, speaker), label: 'Sarah' };
const configured: AppSettings = {
  ...settings, provider: 'openrouter', voice: saved.voice, enabledProviders: ['openrouter'],
  openrouter: { activeModel: free, model: paid, sources: {
    [free]: { includeOfficial: false, includeManual: false, voices: '' },
  } },
};
const routes = () => Response.json({ data: [model(free, [], ['mp3'], true), model(paid, [])] });

it('sends the recorded OpenRouter pair even when hidden, and reuses the Reading Clip for Download (#899)', async () => {
  runtime.configureDownloads(configured);
  transport.mockImplementation(async (url, init) => {
    if (String(url) === MODELS) return routes();
    const { input } = JSON.parse(String(init?.body));
    return Response.json({ audio: 'AQIDBA==', media_type: 'audio/mpeg',
      words: [{ text: input, start: 0.02, end: 0.18 }] });
  });
  const clip = await read('a.', configured);
  expect(clip.timestamps).toEqual([{ charStart: 0, charEnd: 1, start: 0.02, end: 0.18 }]);
  expect(await runtime.startDownload('book', saved, ['a', 'b'])).toBe(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(task().state).toBe('done');
  expect(transport.mock.calls.map(([url]) => url)).toEqual([MODELS, SPEECH, SPEECH]);
  expect(transport.mock.calls[0][1]?.headers).toEqual({});
  expect(transport.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
    ['a.', 'b.'].map(input => ({ input, model: free, voice: speaker, response_format: 'mp3', timestamp_granularities: ['word'] })),
  );
  expect(save).toHaveBeenCalledWith('book', saved, 'a.', clip, expect.any(Function));

  // After this origin has gone quiet, even a keep-warm GET would contact
  // a disabled Provider for a sentence that is completely local.
  const offline = { ...configured, enabledProviders: [] };
  runtime.configureDownloads(offline);
  host.repository.readClip = async () => ({ clip, dropped: false });
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await read('a.', offline)).toBe(clip);
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each(['catalogue', 'retry'])('retires the old OpenRouter Model during a %s wait (#899)', async phase => {
  runtime.configureDownloads(configured);
  const metadata = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(metadata.promise).mockResolvedValueOnce(new Response(null, { status: 503 }));
  if (phase === 'retry') metadata.resolve(routes());
  await runtime.startDownload('book', saved, ['a']);
  await vi.advanceTimersByTimeAsync(50);
  const sent = phase === 'retry' ? [MODELS, SPEECH] : [MODELS];
  expect(transport.mock.calls.map(([url]) => url)).toEqual(sent);
  runtime.configureDownloads(selectVoice(configured, 'openrouter', openRouterVoiceId(paid, speaker)));
  runtime.configureDownloads(configured);
  metadata.resolve(routes());
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport.mock.calls.map(([url]) => url)).toEqual(sent);
  expect(save).not.toHaveBeenCalled();
  expect(task().state).toBe('paused');
});

it('files an OpenRouter reply already in flight with the old Model and sends nothing more (#899)', async () => {
  runtime.configureDownloads(configured);
  const reply = Promise.withResolvers<Response>();
  transport.mockResolvedValueOnce(routes()).mockReturnValueOnce(reply.promise);
  await runtime.startDownload('book', saved, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(50);
  expect(transport.mock.calls.map(([url]) => url)).toEqual([MODELS, SPEECH]);
  runtime.configureDownloads(selectVoice(configured, 'openrouter', openRouterVoiceId(paid, speaker)));
  expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(false);
  reply.resolve(Response.json({ audio: 'AQIDBA==', media_type: 'audio/mpeg' }));
  await vi.advanceTimersByTimeAsync(5000);
  expect(save).toHaveBeenCalledExactlyOnceWith('book', saved, 'a.', expect.objectContaining({ audio: 'encoded' }), expect.any(Function));
  expect(transport).toHaveBeenCalledTimes(2);
  expect(task().state).toBe('paused');
});

it.each(['first key', 'restored', 'loading', 'selection', 'Resume all', 'ring', 'online', 'other Provider'])(
  'keeps a disabled Provider’s earlier work out of a subsequent activation, %s (#897)', async action => {
    stop();
    vi.resetModules();
    const gate = Promise.withResolvers<void>();
    const paused = action === 'Resume all' || action === 'ring';
    const restored = ['restored', 'loading'].includes(action);
    host.repository.tasks = async () => {
      if (action === 'loading') await gate.promise;
      return restored || paused ? [{
        id: 'work', document: 'book', voice, chapters: ['a'], state: paused ? 'paused' : 'queued',
        paused: paused ? ['a'] : [], failed: [], error: null,
      }] : [];
    };
    runtime = await import('../../src/offline/runtime');
    (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
    runtime.configureDownloads(action === 'other Provider' ? { ...settings, enabledProviders: ['compatible'] } : disabled);
    stop = runtime.startDownloads();
    if (action !== 'online') host.connectivity({ connected: false });
    await vi.advanceTimersByTimeAsync(5);
    let start: Promise<boolean> | undefined;
    if (action === 'first key') host.key.mockImplementationOnce(async () => {
      await gate.promise;
      return { outcome: 'found', secret: 'fixture' };
    });
    if (action === 'ring') runtime.toggleChapter(task(), 'a');
    else if (paused) runtime.toggleTask(task());
    else if (!restored) start = runtime.startDownload('book', voice, ['a']);
    await vi.advanceTimersByTimeAsync(10);
    if (action === 'online') expect(task()).toMatchObject({ state: 'blocked', error: expect.stringContaining('disabled') });
    expect(transport).not.toHaveBeenCalled();

    const next = action === 'other Provider' ? settings :
      { ...settings, compatible: { baseURL: 'https://second.example', model: 'second' } };
    runtime.configureDownloads(next);
    gate.resolve();
    host.connectivity({ connected: true });
    await vi.advanceTimersByTimeAsync(5000);
    if (action !== 'other Provider') {
      expect(transport).not.toHaveBeenCalled();
      if (action === 'first key') {
        expect(await start).toBe(false);
        expect(runtime.downloadTasks('book')).toEqual([]);
        expect(await runtime.startDownload('book', voice, ['a'])).toBe(true);
      } else {
        expect(task().state).toBe(action === 'online' ? 'blocked' : 'paused');
        runtime.toggleTask(task());
      }
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(transport).toHaveBeenCalledOnce();
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toContain(next.compatible.baseURL);
    expect(JSON.parse(String(init?.body)).model).toBe(next.compatible.model);
    expect(save).toHaveBeenCalledOnce();
    expect(task().state).toBe('done');
  });

it.each(['first key', 'restored task', 'unrelated key', 'unrelated task'])(
  'remembers disablement before the Download is queued, %s (#895)', async wait => {
    const gate = Promise.withResolvers<void>();
    const loading = wait.endsWith('task');
    const unrelated = wait.startsWith('unrelated');
    let start: Promise<boolean> | undefined;
    if (loading) {
      stop();
      vi.resetModules();
      host.repository.tasks = async () => {
        await gate.promise;
        return [{ id: 'old', document: 'book', voice, chapters: ['a'], state: 'interrupted', failed: [], error: null }];
      };
      runtime = await import('../../src/offline/runtime');
      (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
      runtime.configureDownloads(settings);
      stop = runtime.startDownloads();
    } else {
      host.key.mockImplementationOnce(async () => {
        await gate.promise;
        return { outcome: 'found', secret: 'fixture' };
      });
      start = runtime.startDownload('book', voice, ['a']);
    }
    await vi.advanceTimersByTimeAsync(5);
    expect(runtime.downloadTasks('book')).toEqual([]);
    const next = unrelated ? settings : { ...settings, compatible: { baseURL: 'https://second.example', model: 'second' } };
    runtime.configureDownloads(unrelated ? { ...settings, enabledProviders: ['compatible'] } : disabled);
    runtime.configureDownloads(next);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(runtime.downloadsReady()).toBe(true);
    if (!unrelated) {
      expect(transport).not.toHaveBeenCalled();
      if (loading) {
        expect(task().state).toBe('paused');
        runtime.toggleTask(task());
      } else {
        expect(await start).toBe(false);
        expect(runtime.downloadTasks('book')).toEqual([]);
        expect(await runtime.startDownload('book', voice, ['a'])).toBe(true);
      }
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(transport).toHaveBeenCalledOnce();
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toContain(next.compatible.baseURL);
    expect(JSON.parse(String(init?.body)).model).toBe(next.compatible.model);
    expect(task().state).toBe('done');
  });

it('keeps a Recheck selection from starting on a re-enabled Provider during its hold update (#895)', async () => {
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  expect(task().state).toBe('done');
  task().recheckHeld = ['b'];
  const gate = Promise.withResolvers<void>();
  const read = vi.fn(async () => { await gate.promise; return ['b']; });
  const saveTasks = vi.fn();
  Object.assign(host.repository.catalog as object, { recheckHolds: read, saveTasks });
  const start = runtime.startDownload('book', voice, ['b']);
  await vi.advanceTimersByTimeAsync(5);
  expect(read).toHaveBeenCalledOnce();
  runtime.configureDownloads(disabled);
  runtime.configureDownloads(settings);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledOnce();
  expect(await start).toBe(false);
  expect(saveTasks).not.toHaveBeenCalled();
  expect(task().chapters).toEqual(['a']);
  expect(await runtime.startDownload('book', voice, ['b'])).toBe(true);
  await vi.advanceTimersByTimeAsync(5);
  expect(saveTasks).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ chapters: ['b'] }));
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each(['Resume all', 'ring'])('retires a %s waiting for permission across disablement (#895)', async control => {
  await runtime.enqueue('book', voice, ['a']);
  runtime.toggleTask(task());
  await vi.advanceTimersByTimeAsync(5);
  expect(task().state).toBe('paused');
  const { purchases } = await import('../../src/app/purchase');
  const permission = Promise.withResolvers<boolean>();
  const allowed = vi.spyOn(purchases, 'canStartSpeech').mockReturnValueOnce(false);
  const ask = vi.spyOn(purchases, 'askForSpeech').mockReturnValueOnce(permission.promise);
  const resume = () => control === 'Resume all' ? runtime.toggleTask(task()) : runtime.toggleChapter(task(), 'a');
  try {
    resume();
    expect(ask).toHaveBeenCalledOnce();
    runtime.configureDownloads(disabled);
    runtime.configureDownloads(settings);
    permission.resolve(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(transport).not.toHaveBeenCalled();
    expect(task().state).toBe('paused');
    resume();
    await vi.advanceTimersByTimeAsync(5);
    expect(transport).toHaveBeenCalledOnce();
    expect(task().state).toBe('done');
  } finally {
    allowed.mockRestore();
    ask.mockRestore();
  }
});

it.each(['payment', 'credentials', 'storage', 'shared Reading'])(
  'checks a pending Download key read after a task-wide stop, %s (#1109)', async reason => {
    runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, compatible: 2 } });
    const key = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Response>();
    const sent = () => transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).input);
    host.key.mockResolvedValueOnce({ outcome: 'found', secret: 'fixture' }) // Download selected
      .mockResolvedValueOnce({ outcome: 'found', secret: 'fixture' }) // a.
      .mockImplementationOnce(async () => {
        await key.promise;
        return { outcome: 'found', secret: 'fixture' };
      });
    transport.mockReturnValueOnce(first.promise);
    if (reason === 'storage') save.mockRejectedValueOnce(new Error('Storage unavailable'));
    await runtime.startDownload('book', voice, ['a', 'b']);
    await vi.advanceTimersByTimeAsync(10);
    expect(host.key).toHaveBeenCalledTimes(3);
    expect(sent()).toEqual(['a.']);
    first.resolve(reason === 'storage' ? pcm() : new Response(null, { status: reason === 'credentials' ? 401 : 402 }));
    await vi.advanceTimersByTimeAsync(10);
    const reading = reason === 'shared Reading' ? read('b.') : null;
    await vi.advanceTimersByTimeAsync(10);
    key.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task()).toMatchObject({ state: 'blocked', failed: [] });
    if (reading) {
      await expect(reading).resolves.toMatchObject({ audio: 'pcm' });
      expect(sent()).toEqual(['a.', 'b.']);
      expect(save.mock.calls.map(([, , text]) => text)).toEqual(['b.']);
      return;
    }
    expect(sent()).toEqual(['a.']);
    runtime.toggleTask(task());
    await vi.advanceTimersByTimeAsync(10);
    expect(task().state).toBe('done');
    expect(sent()).toEqual(reason === 'storage' ? ['a.', 'b.'] : ['a.', 'a.', 'b.']);
  });

it.each(['retry', 'reply', 'shared retry'])('keeps only authorized work after a sibling payment refusal, %s (#1109)', async phase => {
  runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, compatible: 2 } });
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(10);
  expect(transport).toHaveBeenCalledTimes(2);
  if (phase !== 'reply') second.resolve(new Response(null, { status: 503 }));
  const reading = phase === 'shared retry' ? read('b.') : null;
  await vi.advanceTimersByTimeAsync(10);
  first.resolve(new Response(null, { status: 402 }));
  await vi.advanceTimersByTimeAsync(10);
  if (phase === 'reply') second.resolve(pcm());
  await vi.advanceTimersByTimeAsync(1000);
  if (reading) await expect(reading).resolves.toMatchObject({ audio: 'pcm' });
  expect(task()).toMatchObject({ state: 'blocked', failed: [] });
  expect(transport).toHaveBeenCalledTimes(reading ? 3 : 2);
  expect(save.mock.calls.map(([, , text]) => text)).toEqual(phase === 'retry' ? [] : ['b.']);
});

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

it.each(['Reading', 'Reading then Download', 'Download then Reading', 'other Provider'])(
  'checks disablement during a shared 503 retry, %s (#881)', async order => {
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
    if (order.startsWith('Download')) {
      await runtime.startDownload('book', voice, ['a']);
      await vi.advanceTimersByTimeAsync(5);
    }
    const pending = read('a.').catch(error => error);
    await vi.advanceTimersByTimeAsync(5);
    if (order.endsWith('Download') || order === 'other Provider') {
      await runtime.startDownload('book', voice, ['a']);
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(transport).toHaveBeenCalledOnce();
    runtime.configureDownloads(order === 'other Provider' ? { ...settings, enabledProviders: ['compatible'] } : disabled);
    await vi.advanceTimersByTimeAsync(5000);
    if (order === 'other Provider') {
      expect(transport).toHaveBeenCalledTimes(2);
      expect(await pending).toMatchObject({ audio: 'pcm' });
      expect(save).toHaveBeenCalledOnce();
      return;
    }
    expect(transport).toHaveBeenCalledOnce();
    expect(await pending).toBeInstanceOf(Error);
    expect(save).not.toHaveBeenCalled();
    if (order !== 'Reading') expect(task().state).toBe('paused');
    runtime.configureDownloads(settings);
    await expect(read('a.')).resolves.toMatchObject({ audio: 'pcm' });
    expect(transport).toHaveBeenCalledTimes(2);
  });

it.each([false, true])('a new Reading can reuse a paid reply across disablement, retry=%s (#881)', async retry => {
  const gate = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(gate.promise);
  const old = read('a.').catch(error => error);
  await vi.advanceTimersByTimeAsync(5);
  runtime.configureDownloads(disabled);
  runtime.configureDownloads(settings);
  const fresh = read('a.');
  await vi.advanceTimersByTimeAsync(5);
  expect(transport).toHaveBeenCalledOnce();
  gate.resolve(retry ? new Response(null, { status: 503 }) : pcm());
  await vi.advanceTimersByTimeAsync(5000);
  await expect(fresh).resolves.toMatchObject({ audio: 'pcm' });
  if (retry) expect(await old).toBeInstanceOf(Error);
  else expect(await old).toMatchObject({ audio: 'pcm' });
  expect(transport).toHaveBeenCalledTimes(retry ? 2 : 1);
  expect(host.key).toHaveBeenCalledTimes(retry ? 2 : 1);
});

it('keeps an old key read out of the re-enabled Reading and its Download (#881)', async () => {
  const gate = Promise.withResolvers<void>();
  host.key.mockImplementationOnce(async () => {
    await gate.promise;
    return { outcome: 'found', secret: 'obsolete' };
  });
  const old = read('a.').catch(error => error);
  await vi.advanceTimersByTimeAsync(5);
  expect(host.key).toHaveBeenCalledOnce();
  runtime.configureDownloads(disabled);
  runtime.configureDownloads(settings);
  const reply = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(reply.promise);
  const fresh = read('a.');
  await vi.advanceTimersByTimeAsync(5);
  expect(transport).toHaveBeenCalledOnce();
  gate.resolve();
  expect(await old).toBeInstanceOf(Error);
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  reply.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledOnce();
  await expect(fresh).resolves.toMatchObject({ audio: 'pcm' });
  expect(save).toHaveBeenCalledOnce();
});

it('withdraws a Reading during a warm-up even after a Download joins (#881)', async () => {
  await read('Prime.');
  await vi.advanceTimersByTimeAsync(31_000);
  const gate = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(gate.promise);
  const pending = read('a.').catch(error => error);
  await vi.advanceTimersByTimeAsync(5);
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  const methods = () => transport.mock.calls.map(([, init]) => init?.method);
  expect(methods()).toEqual(['POST', 'GET']);
  runtime.configureDownloads(disabled);
  gate.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  expect(methods()).toEqual(['POST', 'GET']);
  expect(await pending).toBeInstanceOf(Error);
  expect(task().state).toBe('paused');
  expect(save).not.toHaveBeenCalled();
});

it.each(['both', 'Download', 'Reading', 'Download only'])('checks demand after warming when pausing %s (#886)', async pause => {
  await read('Prime.');
  await vi.advanceTimersByTimeAsync(31_000);
  const gate = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(gate.promise);
  let wanted = true;
  const pending = pause === 'Download only' ? null : runtime.offlineProvider('book', settings).synthesize('a.', {
    voice: voice.voice, signal: new AbortController().signal, wanted: () => wanted,
  }).catch(error => error);
  await vi.advanceTimersByTimeAsync(5);
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  const methods = () => transport.mock.calls.map(([, init]) => init?.method);
  expect(methods()).toEqual(['POST', 'GET']);
  if (pause !== 'Reading') runtime.toggleTask(task());
  wanted = pause === 'Download';
  gate.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  if (pause === 'both' || pause === 'Download only') {
    expect(methods()).toEqual(['POST', 'GET']);
    if (pending) expect(await pending).toMatchObject({ name: 'SupersededClip' });
    expect(save).not.toHaveBeenCalled();
    expect(task().state).toBe('paused');
    runtime.toggleTask(task());
    await vi.advanceTimersByTimeAsync(5);
  } else expect(await pending).toMatchObject({ audio: 'pcm' });
  expect(methods()).toEqual(['POST', 'GET', 'POST']);
  expect(save).toHaveBeenCalledOnce();
});

it('keeps the retry for a sentence already sent before Pause (#886)', async () => {
  transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await runtime.startDownload('book', voice, ['a']);
  await vi.advanceTimersByTimeAsync(5);
  expect(transport).toHaveBeenCalledOnce();
  runtime.toggleTask(task());
  await vi.advanceTimersByTimeAsync(5000);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenCalledOnce();
});

function azureSocket() {
  class Socket {
    static latest: Socket;
    onopen?: () => void;
    onmessage?: (event: { data: string | ArrayBuffer }) => void;
    send = vi.fn();
    close = vi.fn();
    constructor() { Socket.latest = this; }
  }
  vi.stubGlobal('WebSocket', Socket);
  return Socket;
}

it('drops an Azure submission if the Reading ended before the socket opened (#886)', async () => {
  const Socket = azureSocket();
  const chosen: AppSettings = { ...settings, provider: 'azure', voice: 'en-US-AvaNeural', enabledProviders: ['azure'], azure: { region: 'eastasia' } };
  runtime.configureDownloads(chosen);
  let wanted = true;
  const pending = runtime.offlineProvider('book', chosen).synthesize('a.', {
    voice: chosen.voice, signal: new AbortController().signal, wanted: () => wanted,
  }).catch(error => error);
  await vi.advanceTimersByTimeAsync(5);
  wanted = false;
  Socket.latest.onopen!();
  expect(Socket.latest.send).not.toHaveBeenCalled();
  expect(await pending).toMatchObject({ name: 'SupersededClip' });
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

it.each([false, true])('keeps the reply already sent and leaves the next sentence paused, Reading first=%s (#799, #881)', async readingFirst => {
  const reply = Promise.withResolvers<Response>();
  transport.mockReturnValueOnce(reply.promise);
  const pending = readingFirst ? read('a.') : null;
  await vi.advanceTimersByTimeAsync(5);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.advanceTimersByTimeAsync(5);
  expect(transport).toHaveBeenCalledOnce();
  runtime.configureDownloads(disabled);
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(false);
  reply.resolve(pcm());
  await vi.advanceTimersByTimeAsync(5000);
  if (pending) await expect(pending).resolves.toMatchObject({ audio: 'pcm' });
  expect(transport).toHaveBeenCalledOnce();
  expect(save.mock.calls.map(([, , text]) => text)).toEqual(['a.']);
  expect(task().state).toBe('paused');
});

it.each([[false, false], [true, false], [false, true], [true, true]])(
  'disables Azure with speech already sent=%s, Reading first=%s (#799, #881)', async (sent, readingFirst) => {
  const Socket = azureSocket();
  const azure = { ...voice, provider: 'azure' as const, voice: 'en-US-AvaNeural' };
  const chosen: AppSettings = { ...settings, provider: azure.provider, voice: azure.voice, enabledProviders: ['azure'], azure: { region: 'eastasia' } };
  runtime.configureDownloads(chosen);
  const pending = readingFirst ? read('a.', chosen).catch(error => error) : null;
  await vi.advanceTimersByTimeAsync(5);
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
  if (pending) {
    if (sent) expect(await pending).toMatchObject({ audio: 'pcm' });
    else expect(await pending).toBeInstanceOf(Error);
  }
  expect(save).toHaveBeenCalledTimes(sent ? 1 : 0);
  expect(task().state).toBe('paused');
});
