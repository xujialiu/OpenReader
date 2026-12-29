import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { marker } from '../../src/app/download-rows';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { buildPdfLayout, pdfRanges } from '../../src/core/document/pdf-layout';
import type { SynthesisResult } from '../../src/core/providers/types';
import { audioAddress } from '../../src/offline/catalog-keys';
import { pdfPlan } from '../../src/offline/pdf-plan';
import { type AudioFiles, OfflineRepository } from '../../src/offline/repository';
import { testCatalog } from './sqlite';

const host = vi.hoisted(() => ({
  expired: () => {},
  connectivity: (_event: { connected: boolean }) => {},
  repo: null as OfflineRepository | null,
  send: vi.fn<(text: string) => Promise<SynthesisResult>>(),
  plan: vi.fn<typeof import('../../src/offline/pdf-plan').readPdfPlan>(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener(name: string, listener: typeof host.connectivity & typeof host.expired) {
    if (name === 'expired') host.expired = listener;
    if (name === 'connectivity') host.connectivity = listener;
    return { remove() {} };
  },
  endBackground: async () => {}, submitContinued: async () => false,
} }));
vi.mock('../../src/app/library', () => ({ documentFile: () => { throw new Error('Unexpected EPUB'); } }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'found', secret: 'fixture' }),
  readGatewayHeaders: async () => ({ outcome: 'absent' }),
}));
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: () => ({ id: 'speechify', capabilities: { wordTimestamps: false }, synthesize: host.send }),
}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => host.repo }));
vi.mock('../../src/offline/pdf-plan', async original => ({
  ...await original<typeof import('../../src/offline/pdf-plan')>(), readPdfPlan: host.plan,
}));

const id = 'sha256:' + 'a'.repeat(64);
const voice = { provider: 'speechify' as const, voice: 'narrator', label: 'Narrator' };
const clip: SynthesisResult = { audio: 'encoded', bytes: Uint8Array.of(1), mediaType: 'audio/mp4' };
const payloads = new Set<string>();
const write = vi.fn<AudioFiles['write']>(async (document, voice, text) => {
  payloads.add(audioAddress(document, voice, text).key);
  return true;
});
const files: AudioFiles = {
  write, present: async a => payloads.has(a.key),
  lookup: async a => payloads.has(a.key) ? { ...a, path: a.key, format: 'encoded', size: 1 } : null,
  read: async a => payloads.has(a.key) ? clip : null,
  remove: async a => { payloads.delete(a.key); },
  cleanTemporary: async () => {}, removeDocumentFiles: async () => payloads.clear(),
};

const first = 'pdf:p0', second = 'pdf:p1';
const missing = 'I knew—Mr. Vale had arrived.';
const current = () => pdfPlan(buildPdfLayout({
  outline: [], language: 'en',
  pages: ['It was calm. ' + missing, 'We left.', 'Never selected.'].map(text => ({
    text, width: 500, height: 700, label: '',
    lines: [{ x: 60, y: 100, height: 12, width: 300, start: 0, end: text.length }],
  })),
}), pdfRanges);
function earlierPlan() {
  const prior = current();
  prior.sections![0]!.pdfRevision = 6;
  prior.chapters[0].texts = ['It was calm.', 'I knew—Mr.', 'Vale had arrived.'];
  return prior;
}
let folder: string;
let store: ReturnType<typeof testCatalog>;
let runtime: typeof import('../../src/offline/runtime');
let stop: (() => void) | undefined;
const task = () => runtime.downloadTasks(id)[0];
const sent = () => host.send.mock.calls.map(([text]) => text);
const until = (check: () => void) => vi.waitFor(check, { interval: 2 });
async function close() {
  stop?.();
  stop = undefined;
  await setImmediate();
  store.close();
}
async function restore(width: number, offline: boolean) {
  if (stop) await close();
  vi.resetModules();
  store = testCatalog({ path: join(folder, 'catalog.sqlite') });
  await store.catalog.initialize();
  host.repo = new OfflineRepository(store.catalog, files);
  await host.repo.recover();
  runtime = await import('../../src/offline/runtime');
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  runtime.configureDownloads({
    ...DEFAULT_SETTINGS, provider: voice.provider, enabledProviders: [voice.provider], voice: voice.voice,
    sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: width },
  });
  stop = runtime.startDownloads();
  if (offline) host.connectivity({ connected: false });
  await until(() => expect(runtime.downloadsReady()).toBe(true));
  runtime.nameDocuments([{ id, title: 'Journey', format: 'pdf' }]);
}
async function open(width = 1, offline = false) {
  await restore(width, offline);
  runtime.requestPlan(id, 'Journey');
  await until(() => expect(runtime.indexingState(id)).toBeUndefined());
  runtime.requestProgress(id, voice);
  await until(() => expect(runtime.chapterProgress(id, voice).size).toBe(3));
}
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'blocked-selection-'));
  payloads.clear();
  host.send.mockReset().mockResolvedValue(clip);
  host.plan.mockReset().mockImplementation(async () => current());
});
afterEach(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
});

it.each(['credential refusal', 'write failure', 'credential refusal before Recheck'])(
  'adding a page after a %s leaves the blocked page stopped until explicit resume (#711)', async reason => {
    if (reason === 'credential refusal before Recheck') {
      // Return the earlier PDF plan on first preparation. Reopening SQLite
      // will Recheck it with the current layout and English boundaries.
      host.plan.mockResolvedValueOnce(earlierPlan());
    }
    await open();
    if (reason === 'write failure') {
      write.mockImplementationOnce(write.getMockImplementation()!).mockRejectedValueOnce(new Error('Write refused'));
    } else {
      const { SynthesisError } = await import('../../src/core/providers/errors');
      host.send.mockResolvedValueOnce(clip).mockRejectedValueOnce(new SynthesisError('auth', 'Key refused'));
    }
    await runtime.startDownload(id, voice, [first]);
    await until(() => expect(task().state).toBe('blocked'));
    expect(sent()).toEqual(['It was calm.', reason.endsWith('Recheck') ? 'I knew—Mr.' : missing]);
    host.send.mockClear();
    await open();
    const [one, two] = runtime.planOf(id)!.chapters;
    const progress = runtime.chapterProgress(id, voice);
    expect(marker(one, progress.get(first), task(), false)).toMatchObject({ kind: 'ring', halted: true });
    expect(marker(two, progress.get(second), task(), false)).toEqual({ kind: 'checkbox' });
    expect(sent()).toEqual([]);
    await runtime.startDownload(id, voice, [second]);
    await until(() => expect(['paused', 'done']).toContain(task().state));
    expect(sent()).toEqual(['We left.']);
    await open();
    expect(task()).toMatchObject({ state: 'paused', paused: [first] });
    expect(runtime.chapterProgress(id, voice).get(second)?.complete).toBe(true);
    runtime.toggleTask(task());
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual(['We left.', missing]);
  },
);

it.each(['commit', 'refuse', 'pause'])('waits for a Recheck grant before filling an extra slot, %s (#1067)', async result => {
  const earlier = current();
  earlier.sections![0]!.pdfRevision = 6;
  const saved = 'The earlier wording.';
  earlier.chapters[0].texts = [saved, missing];
  host.plan.mockResolvedValueOnce(earlier);
  await open();
  await host.repo!.saveClip(id, voice, saved, clip, () => true);
  await store.catalog.saveTasks([{
    id: 'work', document: id, voice, state: 'paused', chapters: [first], paused: [first], failed: [], error: null,
  }]);
  await open();
  expect(task().recheckHeld).toEqual([first]);
  const response = Promise.withResolvers<SynthesisResult>();
  host.send.mockReturnValue(response.promise);
  await runtime.startDownload(id, voice, [second]);
  await until(() => expect(sent()).toEqual(['We left.']));
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const save = store.catalog.saveTasks.bind(store.catalog);
  if (result === 'refuse') await store.connection.execAsync(`CREATE TEMP TRIGGER refuse_grant BEFORE UPDATE ON state
    WHEN NEW.name='tasks' AND NOT EXISTS(SELECT 1 FROM recheck_holds)
    BEGIN SELECT RAISE(ABORT, 'Refused grant'); END`);
  vi.spyOn(store.catalog, 'saveTasks').mockImplementationOnce(async (...args) => {
    writing.resolve();
    await release.promise;
    return save(...args);
  });
  await runtime.startDownload(id, voice, [first]);
  await writing.promise;
  runtime.configureDownloads({
    ...DEFAULT_SETTINGS, provider: voice.provider, enabledProviders: [voice.provider], voice: voice.voice,
    sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: 2 },
  });
  await until(() => expect(task().writing).toContain(first));
  const beforeCommit = sent();
  if (result === 'pause') runtime.toggleTask(task());
  release.resolve();
  if (result === 'refuse') await until(() => expect(runtime.downloadError()).toContain('Refused grant'));
  response.resolve(clip);
  await until(() => expect(task().writing).toEqual([]));
  await until(() => expect(['done', 'blocked', 'paused']).toContain(task().state));
  const beforeRestart = sent();
  await open();
  if (result === 'refuse') {
    expect(task().recheckHeld).toEqual([first]);
    await runtime.startDownload(id, voice, [first]);
  } else if (result === 'pause') runtime.toggleTask(task());
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['We left.', 'It was calm.', missing]);
  expect(beforeCommit).toEqual(['We left.']);
  if (result !== 'commit') expect(beforeRestart).toEqual(['We left.']);
  expect(await host.repo!.hasClip(id, voice, saved)).toBe(true);
  expect(await host.repo!.progress(id, voice)).toMatchObject([{ complete: true }, { complete: true }, { complete: false }]);
});

it('continues an interrupted page without requiring a new selection (#711)', async () => {
  await open();
  await store.catalog.saveTasks([{
    id: 'work', document: id, voice, chapters: [first], state: 'interrupted', failed: [], error: null,
  }]);
  await open();
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['It was calm.', missing]);
});

it.each(['before check', 'after check', 'before a fresh selection', 'interrupted paused', 'interrupted waiting',
  'refused paused', 'refused waiting', 'task write refused'])('preserves Recheck permission across %s (#895)', async timing => {
  const earlier = current();
  earlier.sections![0]!.pdfRevision = 6;
  const saved = 'The earlier wording.';
  earlier.chapters[0].texts = [saved, missing];
  host.plan.mockResolvedValueOnce(earlier);
  await open();
  await host.repo!.saveClip(id, voice, saved, clip, () => true);
  const waiting = timing.endsWith('waiting');
  await store.catalog.saveTasks([{
    id: 'work', document: id, voice, state: waiting ? 'waiting' : 'paused', chapters: [first],
    paused: waiting ? [] : [first], failed: [], error: null,
  }]);
  await open(1, waiting);
  expect(task().state).toBe(waiting ? 'waiting' : 'paused');
  expect(task().recheckHeld).toEqual([first]);
  if (timing === 'task write refused') {
    await store.connection.execAsync(`CREATE TEMP TRIGGER refuse_tasks BEFORE UPDATE ON state
      WHEN NEW.name='tasks' BEGIN SELECT RAISE(ABORT, 'task save refused'); END`);
    // Like any accepted selection, this queues before the task save settles.
    expect(await runtime.startDownload(id, voice, [first])).toBe(true);
    await until(() => expect(runtime.downloadError()).toContain('task save refused'));
    expect(sent()).toEqual([]);
    expect(task().recheckHeld).toEqual([first]);
    await open();
    runtime.toggleTask(task());
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual([]);
    expect(task().recheckHeld).toEqual([first]);
    expect(await runtime.startDownload(id, voice, [first])).toBe(true);
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual(['It was calm.', missing]);
    return;
  }
  const gate = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const read = store.catalog.recheckHolds.bind(store.catalog);
  vi.spyOn(store.catalog, 'recheckHolds').mockImplementationOnce(async (...args) => {
    if (timing === 'before check') { ready.resolve(); await gate.promise; }
    const result = await read(...args);
    if (timing !== 'before check') { ready.resolve(); await gate.promise; }
    return result;
  });
  const start = runtime.startDownload(id, voice, [first]);
  await ready.promise;
  const settings = { ...DEFAULT_SETTINGS, provider: voice.provider, voice: voice.voice };
  runtime.configureDownloads({ ...settings, enabledProviders: [] });
  runtime.configureDownloads({ ...settings, enabledProviders: [voice.provider] });
  // Save only the committed state at withdrawal. Let the old runtime finish
  // and close, then reopen that copy without any subsequent repairs.
  const interrupted = timing.startsWith('interrupted');
  const copy = join(folder, 'withdrawn.sqlite');
  if (interrupted) await store.connection.runAsync('VACUUM INTO ?', copy);
  if (timing.startsWith('refused')) await store.connection.execAsync(`CREATE TEMP TRIGGER refuse_hold
    BEFORE INSERT ON recheck_holds BEGIN SELECT RAISE(ABORT, 'refused restoration'); END`);
  const fresh = timing === 'before a fresh selection' ? runtime.startDownload(id, voice, [first]) : null;
  if (fresh) await setImmediate();
  gate.resolve();
  expect(await start).toBe(false);
  if (!fresh) {
    expect(sent()).toEqual([]);
    if (interrupted) {
      await close();
      renameSync(copy, join(folder, 'catalog.sqlite'));
    }
    await open();
    await until(() => expect(['paused', 'done']).toContain(task().state));
    expect(sent()).toEqual([]);
    runtime.toggleTask(task());
    await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual([]);
    expect(task().recheckHeld).toEqual([first]);
  }
  expect(await host.repo!.hasClip(id, voice, saved)).toBe(true);
  expect(await (fresh ?? runtime.startDownload(id, voice, [first]))).toBe(true);
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['It was calm.', missing]);
  await open();
  expect(task().recheckHeld).toBeUndefined();
  expect(sent()).toEqual(['It was calm.', missing]);
});

it.each([
  { width: 1, failure: 'auth' },
  { width: 2, failure: 'auth' },
  { width: 2, failure: 'early reconnect' },
  { width: 1, failure: 'write' },
  { width: 1, failure: 'network' },
  { width: 2, failure: 'paused' },
  { width: 2, failure: 'removed' },
])('handles $failure during a connectivity change with $width at once after PDF Recheck (#617)', async ({ width, failure }) => {
  host.plan.mockResolvedValueOnce(earlierPlan());
  await open();
  await host.repo!.saveClip(id, voice, 'It was calm.', clip, () => true);
  await store.catalog.recordSegmentation(11);
  await store.catalog.saveTasks([{
    id: 'work', document: id, voice, chapters: [first], state: 'interrupted', failed: [], error: null,
  }]);
  const reply = Promise.withResolvers<never>();
  write.mockClear();
  if (failure === 'write') write.mockReturnValueOnce(reply.promise);
  else host.send.mockReturnValueOnce(reply.promise);
  await open(width);
  const { SynthesisError } = await import('../../src/core/providers/errors');
  await until(() => expect(failure === 'write' ? write : host.send).toHaveBeenCalledOnce());
  expect(sent()).toEqual([missing]);
  const active = task();
  host.connectivity({ connected: false });
  if (width === 2) await until(() => expect(active.state).toBe('waiting'));
  if (failure === 'early reconnect') host.connectivity({ connected: true });
  if (failure === 'paused') runtime.toggleTask(active);
  if (failure === 'removed') await runtime.deleteDownloaded(id, voice, [first]);
  reply.reject(failure === 'write' ? new Error('Write refused') : new SynthesisError(failure === 'network' ? 'network' : 'auth'));
  if (failure !== 'early reconnect') {
    await until(() => expect(active.writing).toEqual([]));
    host.connectivity({ connected: true });
  }
  if (failure === 'removed') {
    expect(runtime.downloadTasks(id)).toEqual([]);
    expect(sent()).toEqual([missing]);
    return;
  }
  await until(() => expect(['done', 'blocked', 'paused']).toContain(task().state));
  if (failure !== 'network') {
    expect(sent()).toEqual([missing]);
    expect(task().state).toBe(failure === 'paused' ? 'paused' : 'blocked');
    expect(write).toHaveBeenCalledTimes(failure === 'write' ? 1 : 0);
    runtime.toggleTask(task());
    await until(() => expect(task().state).toBe('done'));
  }
  expect(sent()).toEqual(failure === 'write' ? [missing] : [missing, missing]);
  expect((await host.repo!.progress(id, voice))[0].complete).toBe(true);
});

it.each(['quota', 'auth after expiration', 'quota before expiration', 'write', 'interruption', 'withdrawn', 'other page deleted'])(
  'restarts from the saved Download while another reply is pending, %s (#1116)', async reason => {
    await open(2);
    const { SynthesisError } = await import('../../src/core/providers/errors');
    const refusal = Promise.withResolvers<never>();
    const pending = Promise.withResolvers<SynthesisResult>();
    const withdrawal = reason === 'withdrawn';
    const blocked = !withdrawal && reason !== 'interruption';
    if (reason === 'other page deleted') {
      await runtime.startDownload(id, voice, ['pdf:p2']);
      await until(() => expect(task().state).toBe('done'));
      host.send.mockClear();
    }
    if (withdrawal) await host.repo!.saveClip(id, voice, 'It was calm.', clip, () => true);
    if (reason === 'write') {
      write.mockReturnValueOnce(refusal.promise);
      host.send.mockResolvedValueOnce(clip);
    } else host.send.mockReturnValueOnce(refusal.promise);
    host.send.mockReturnValueOnce(pending.promise);
    await runtime.startDownload(id, voice, withdrawal ? [first, second] : [first]);
    const original = withdrawal ? [missing, 'We left.'] : ['It was calm.', missing];
    await until(() => expect(sent()).toEqual(original));
    if (reason === 'auth after expiration' || reason === 'interruption') host.expired();
    if (reason === 'write') refusal.reject(new Error('Write refused'));
    else refusal.reject(new SynthesisError(reason === 'interruption' ? 'network' :
      reason === 'auth after expiration' ? 'auth' : 'quota', 'Account refused'));
    await setImmediate();
    if (reason === 'quota before expiration') host.expired();
    if (withdrawal) runtime.toggleChapter(task(), first);
    if (reason === 'other page deleted') await runtime.deleteDownloaded(id, voice, ['pdf:p2']);
    await setImmediate();
    // Freeze the on-disk checkpoint while the other request is outstanding.
    // Drain the original runtime separately so its timers and writes end here.
    const saved = new Set(payloads);
    const copy = join(folder, 'checkpoint.sqlite');
    await store.connection.runAsync('VACUUM INTO ?', copy);
    pending.resolve(clip);
    await until(() => expect(task().writing).toEqual([]));
    await close();
    payloads.clear();
    saved.forEach(key => payloads.add(key));
    renameSync(copy, join(folder, 'catalog.sqlite'));
    await open(2);
    if (blocked) {
      expect(sent()).toEqual(original);
      expect(task()).toMatchObject({ state: 'blocked', error: reason === 'write' ? 'Write refused' : 'Account refused' });
      runtime.toggleTask(task());
    }
    await until(() => expect(task().state).toBe(withdrawal ? 'paused' : 'done'));
    expect(sent()).toEqual([...original, ...(withdrawal ? ['We left.'] : original)]);
  });

it.each(['lookup', 'cleanTemporary', 'still denied', 'absent'] as const)(
  'Recheck accounts for deferred Clip recovery before reconnect, %s (#889)', async failure => {
    const earlier = current();
    earlier.sections![0]!.pdfRevision = 6;
    const saved = 'It was ca\uE001m.';
    earlier.chapters[0].texts = [saved, missing];
    host.plan.mockResolvedValueOnce(earlier);
    await open();
    await store.catalog.saveTasks([{
      id: 'work', document: id, voice, state: 'downloading', chapters: [first], failed: [], error: null,
    }]);
    const address = audioAddress(id, voice, saved);
    await host.repo!.rememberVoice(id, voice);
    await store.catalog.beginWrite(address.document, address.voice, address.key);
    if (failure !== 'absent') payloads.add(address.key);
    const denied = vi.spyOn(files, failure === 'cleanTemporary' ? failure : 'lookup')
      .mockRejectedValueOnce(new Error('Unavailable at launch'))
      .mockRejectedValueOnce(new Error('Still unavailable at Live Activity progress'));
    try {
      if (failure === 'still denied') {
        denied.mockRejectedValue(new Error('Unavailable at Recheck'));
        await restore(1, true);
        runtime.requestPlan(id, 'Journey');
        await until(() => expect(runtime.indexingState(id)?.state).toBe('failed'));
        expect((await host.repo!.chapter(id, first))?.texts).toEqual([saved, missing]);
        expect(await store.catalog.pendingWrites()).toHaveLength(1);
        denied.mockRestore();
        runtime.requestPlan(id, 'Journey');
        await until(() => expect(runtime.indexingState(id)).toBeUndefined());
      } else await open(1, true);
    } finally { denied.mockRestore(); }
    expect(task().state).toBe('waiting');
    expect(await store.catalog.pendingWrites()).toEqual([]);
    expect(await host.repo!.hasClip(id, voice, saved)).toBe(failure !== 'absent');
    expect(sent()).toEqual([]);
    host.connectivity({ connected: true });
    await until(() => expect(task().state).toBe('done'));
    if (failure !== 'absent') {
      expect(sent()).toEqual([]);
      expect(task().recheckHeld).toEqual([first]);
      await open();
      expect(task().recheckHeld).toEqual([first]);
      expect(sent()).toEqual([]);
      await runtime.startDownload(id, voice, [first]);
      await until(() => expect(task().state).toBe('done'));
      expect(payloads.has(address.key)).toBe(true);
    }
    expect(sent()).toEqual(['It was calm.', missing]);
  },
);

it.each(['paused', 'interrupted', 'failed', 'blocked', 'unchanged'] as const)(
  'holds replacement speech in a partial PDF across %s work until Download selected (#783)', async mode => {
    const earlier = current();
    earlier.sections![0]!.pdfRevision = 6;
    const saved = mode === 'unchanged' ? 'It was calm.' : 'It was ca\uE001m.';
    earlier.chapters[0].texts = [saved, missing];
    host.plan.mockResolvedValueOnce(earlier);
    await open();
    await host.repo!.saveClip(id, voice, saved, clip, () => true);
    const third = 'pdf:p2';
    const active = mode === 'interrupted' || mode === 'unchanged';
    await store.catalog.saveTasks([{
      id: 'work', document: id, voice, state: active ? 'interrupted' : mode === 'failed' ? 'done' : mode,
      chapters: active ? [first, second, third] : [first],
      paused: active ? [third] : mode === 'paused' ? [first] : [],
      failed: mode === 'failed' ? [first] : [], error: null,
    }]);
    await open(2);
    if (active) await until(() => expect(task().state).toBe('paused'));
    if (mode === 'unchanged') {
      expect(sent()).toEqual([missing, 'We left.']);
      expect(task().recheckHeld).toBeUndefined();
      expect(task().paused).toEqual([third]);
      return;
    }
    const allowed = active ? ['We left.'] : [];
    expect(sent()).toEqual(allowed);
    expect(task().recheckHeld).toEqual([first]);
    expect(runtime.chapterProgress(id, voice).get(first)).toMatchObject({ count: 0, complete: false });
    expect(marker(runtime.planOf(id)!.chapters[0], undefined, task(), false)).toEqual({ kind: 'checkbox' });
    expect(payloads.has(audioAddress(id, voice, saved).key)).toBe(true);
    await open();
    expect(task().recheckHeld).toEqual([first]);
    host.connectivity({ connected: false });
    runtime.toggleChapter(task(), first);
    if (!active) runtime.toggleTask(task());
    host.connectivity({ connected: true });
    if (!active) await until(() => expect(task().state).toBe('done'));
    expect(sent()).toEqual(allowed);
    if (active) expect(task().paused).toContain(third);

    await runtime.startDownload(id, voice, [first]);
    await until(() => expect(runtime.chapterProgress(id, voice).get(first)?.complete).toBe(true));
    expect(sent()).toEqual([...allowed, 'It was calm.', missing]);
    expect(payloads.has(audioAddress(id, voice, saved).key)).toBe(true);
    expect(task().recheckHeld).toBeUndefined();
    if (active) expect(task().paused).toContain(third);
    await open();
    expect(task().recheckHeld).toBeUndefined();
    expect(sent()).toEqual([...allowed, 'It was calm.', missing]);
  },
);
