import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import type { SynthesisResult } from '../../src/core/providers/types';
import type { StoredAudio } from '../../src/offline/catalog';
import { audioAddress } from '../../src/offline/catalog-keys';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { testCatalog } from './sqlite';

// Keep SQLite and the payloads across a cold runtime restart. All external
// work stops at these boundaries, including the request to read credentials.
const host = vi.hoisted(() => ({
  repository: null as OfflineRepository | null,
  load: vi.fn<typeof import('../../src/app/pdf').loadPdf>(),
  key: vi.fn<typeof import('../../src/keys/store').readProviderKey>(),
  send: vi.fn<(text: string) => Promise<SynthesisResult>>(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('../../src/app/library', () => ({ documentFile: () => { throw new Error('Unexpected EPUB'); } }));
vi.mock('../../src/app/pdf', () => ({ loadPdf: host.load }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: host.key, readGatewayHeaders: async () => ({ outcome: 'absent' }),
}));
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: () => ({ id: 'speechify', capabilities: { wordTimestamps: false }, synthesize: host.send }),
}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => host.repository }));

const id = 'sha256:' + 'c'.repeat(64);
const voice = { provider: 'speechify' as const, voice: 'narrator', label: 'Narrator' };
const settings: AppSettings = {
  ...DEFAULT_SETTINGS, provider: voice.provider, enabledProviders: [voice.provider], voice: voice.voice,
  sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: 1 },
};
const clip: SynthesisResult = { audio: 'encoded', bytes: Uint8Array.of(7), mediaType: 'audio/mp4' };
const disk = new Map<string, StoredAudio>();
const write = vi.fn<AudioFiles['write']>(async (document, reader, text) => {
  const address = audioAddress(document, reader, text);
  disk.set(address.key, { ...address, path: address.key, format: 'encoded', size: 1 });
  return true;
});
const files: AudioFiles = {
  write, lookup: async a => disk.get(a.key) ?? null, present: async a => disk.has(a.key),
  read: async a => disk.has(a.key) ? clip : null, remove: async a => { disk.delete(a.key); },
  cleanTemporary: async () => {}, removeDocumentFiles: async () => { disk.clear(); },
};
function pages(...texts: string[]) {
  return texts.map(text => ({
    text, label: '', width: 500, height: 700,
    lines: [{ start: 0, end: text.length, x: 60, y: 100, height: 12, width: 220 }],
  }));
}
const first = 'pdf:p0', second = 'pdf:p1';
const until = (check: () => void) => vi.waitFor(check, { interval: 2 });
let store: ReturnType<typeof testCatalog>;
let runtime: typeof import('../../src/offline/runtime');
let stop: (() => void) | undefined;
const task = () => runtime.downloadTasks(id)[0];
const sent = () => host.send.mock.calls.map(([text]) => text);
const playback = (text: string) => runtime.offlineProvider(id, settings).synthesize(text, {
  voice: voice.voice, signal: new AbortController().signal,
});

async function restart() {
  stop?.();
  await setImmediate();
  vi.resetModules();
  await store.catalog.initialize();
  host.repository = new OfflineRepository(store.catalog, files);
  await host.repository.recover();
  runtime = await import('../../src/offline/runtime');
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  runtime.configureDownloads(settings);
  stop = runtime.startDownloads();
  await until(() => expect(runtime.downloadsReady()).toBe(true));
}
async function open() {
  runtime.nameDocuments([{ id, title: 'Journey', format: 'pdf' }]);
  runtime.requestPlan(id, 'Journey');
  await until(() => expect(runtime.indexingState(id)).toBeUndefined());
  runtime.requestProgress(id, voice);
  await until(() => expect(runtime.chapterProgress(id, voice).size).toBeGreaterThan(0));
}
beforeEach(async () => {
  disk.clear();
  write.mockClear();
  host.key.mockReset().mockResolvedValue({ outcome: 'found', secret: 'fixture' });
  host.send.mockReset().mockResolvedValue(clip);
  host.load.mockReset().mockResolvedValue(buildPdfLayout({
    outline: [], pages: pages('Start here. The river', 'flows north. We arrive.'),
  }));
  store = testCatalog();
  await restart();
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await setImmediate();
  store.close();
});

it.each(['Pause all', 'page ring', 'delete', 'shared Reading'])(
  'checks demand before dispatch after a delayed credential read with %s (#594)', async action => {
    await open();
    const gate = Promise.withResolvers<void>();
    host.key.mockImplementationOnce(async () => {
      await gate.promise;
      return { outcome: 'found', secret: 'fixture' };
    });
    await runtime.enqueue(id, voice, [first]);
    await until(() => expect(host.key).toHaveBeenCalledOnce());
    const current = task();
    const reading = action === 'shared Reading' ? playback('Start here.') : null;
    await setImmediate();
    if (action === 'page ring') runtime.toggleChapter(current, first);
    else runtime.toggleTask(current);
    if (action === 'delete') await runtime.deleteDownloaded(id, voice, [first]);
    expect(sent()).toEqual([]);
    gate.resolve();
    if (reading) await expect(reading).resolves.toEqual(clip);
    await until(() => expect(current.writing).toEqual([]));
    expect(sent()).toEqual(reading ? ['Start here.'] : []);
    if (action === 'delete') {
      expect(disk.size).toBe(0);
      return;
    }
    runtime.toggleTask(current);
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual(['Start here.', 'The river flows north.']);
  },
);

it.each(['Provider reply', 'payload write', 'later addition'])(
  'keeps a paid shared Clip when its first page is removed during the %s (#668)', async phase => {
    await open();
    const shared = 'The river flows north.';
    const gate = Promise.withResolvers<void>();
    if (phase !== 'payload write') {
      host.send.mockImplementation(async text => {
        if (text === shared) await gate.promise;
        return clip;
      });
    } else {
      const save = write.getMockImplementation()!;
      write.mockImplementationOnce(save).mockImplementationOnce(async (...args) => {
        await gate.promise;
        return save(...args);
      });
    }
    await runtime.enqueue(id, voice, phase === 'later addition' ? [first] : [first, second]);
    await until(() => expect(phase === 'payload write' ? write : host.send).toHaveBeenCalledTimes(2));
    if (phase === 'later addition') await runtime.enqueue(id, voice, [second]);
    const current = task();
    runtime.toggleTask(current);
    const deleting = runtime.deleteDownloaded(id, voice, [first]);
    // Physical cleanup may itself be waiting on the file queue.
    await until(() => expect(current.ownedChapters).toEqual([second]));
    gate.resolve();
    await deleting;
    await until(() => expect(current.writing).toEqual([]));
    await restart();
    await open();
    expect(task().state).toBe('paused');
    expect(runtime.chapterProgress(id, voice).get(first)?.count).toBe(0);
    expect(runtime.chapterProgress(id, voice).get(second)?.count).toBe(1);
    expect(await playback(shared)).toEqual(clip);
    expect(sent()).toEqual(['Start here.', shared]);
    runtime.toggleTask(task());
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual(['Start here.', shared, 'We arrive.']);
    await runtime.deleteDownloaded(id, voice, [second]);
    expect(disk.size).toBe(0);
    expect(await store.catalog.pendingWrites()).toEqual([]);
  },
);

it.each([false, true])('discards a late reply with no retained owner, unrelated selection %s (#668)', async other => {
  await open();
  const gate = Promise.withResolvers<void>();
  host.send.mockImplementationOnce(async () => { await gate.promise; return clip; });
  await runtime.enqueue(id, voice, other ? [first, second] : [first]);
  await until(() => expect(host.send).toHaveBeenCalledOnce());
  const current = task();
  runtime.toggleTask(current);
  await runtime.deleteDownloaded(id, voice, [first]);
  gate.resolve();
  await until(() => expect(current.writing).toEqual([]));
  expect(sent()).toEqual(['Start here.']);
  expect(disk.size).toBe(0);
  expect(await store.catalog.pendingWrites()).toEqual([]);
});
