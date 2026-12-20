import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadedRows, readingChapter } from '../../src/app/download-rows';
import { pdfNavigation } from '../../src/app/pdf-navigation';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { contentsOf } from '../../src/core/document/contents';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import type { SynthesisResult } from '../../src/core/providers/types';
import type { AudioAddress } from '../../src/offline/catalog';
import { audioAddress, documentKey } from '../../src/offline/catalog-keys';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { PDF_REVISION } from '../../src/offline/pdf-plan';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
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
let folder: string;
const payload = (a: AudioAddress) => join(folder, a.key + '.fixture');
const payloads = () => readdirSync(folder).filter(name => name.endsWith('.fixture'));
const write = vi.fn<AudioFiles['write']>(async (document, reader, text) => {
  const address = audioAddress(document, reader, text);
  writeFileSync(payload(address), clip.bytes);
  return true;
});
const files: AudioFiles = {
  write,
  lookup: async a => existsSync(payload(a)) ? { ...a, path: payload(a), format: 'encoded', size: 1 } : null,
  present: async a => existsSync(payload(a)),
  read: async a => existsSync(payload(a)) ? { ...clip, bytes: new Uint8Array(readFileSync(payload(a))) } : null,
  remove: async a => { rmSync(payload(a), { force: true }); },
  cleanTemporary: async () => {},
  removeDocumentFiles: async () => { for (const name of payloads()) rmSync(join(folder, name)); },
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
  if (stop) store.close();
  vi.resetModules();
  store = testCatalog({ path: join(folder, 'catalog.sqlite') });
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
  folder = mkdtempSync(join(tmpdir(), 'pdf-lifecycle-'));
  write.mockClear();
  host.key.mockReset().mockResolvedValue({ outcome: 'found', secret: 'fixture' });
  host.send.mockReset().mockResolvedValue(clip);
  host.load.mockReset().mockResolvedValue(buildPdfLayout({
    outline: [], pages: pages('Start here. The river', 'flows north. We arrive.'),
  }));
  await restart();
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await setImmediate();
  store.close();
  rmSync(folder, { recursive: true, force: true });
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
      expect(payloads()).toEqual([]);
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
    expect(payloads()).toEqual([]);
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
  expect(payloads()).toEqual([]);
  expect(await store.catalog.pendingWrites()).toEqual([]);
});

function outlined(...titles: string[]) {
  return buildPdfLayout({
    outline: titles.map((title, page) => ({ title, page, depth: 0 })),
    pages: pages(...titles),
  });
}

it('retires a now-silent destination without blocking later selected chapters on restart (#669)', async () => {
  // Previously the reference destination pointed into the paper's prose.
  const layout = outlined('Opening', 'Archive', 'Credits', 'Appendix');
  layout.source.outline[1].title = 'References';
  host.load.mockResolvedValue(layout);
  await open();
  await runtime.enqueue(id, voice, ['pdf:h0']);
  await until(() => expect(task().state).toBe('done'));
  await store.catalog.saveTasks([{
    id: 'paper', document: id, voice, state: 'interrupted', error: null, failed: [],
    chapters: ['pdf:h1', 'pdf:h2', 'pdf:h3'], paused: ['pdf:h3'],
    ownedChapters: ['pdf:h0', 'pdf:h1', 'pdf:h2', 'pdf:h3'],
  }]);
  const next = outlined('Opening', 'References', 'Credits', 'Appendix');
  expect(next.silentHeadings?.has('h1')).toBe(true);
  host.load.mockResolvedValue(next);
  await store.catalog.recordSegmentation(0);
  await restart();
  await until(() => expect(['paused', 'blocked']).toContain(task().state));
  expect(task()).toMatchObject({
    state: 'paused', error: null, chapters: ['pdf:h2', 'pdf:h3'],
    paused: ['pdf:h3'], ownedChapters: ['pdf:h0', 'pdf:h2', 'pdf:h3'],
  });
  expect(sent()).toEqual(['Opening', 'Credits']);
  await restart();
  await open();
  expect(task().chapters).toEqual(['pdf:h2', 'pdf:h3']);
  expect(runtime.chapterProgress(id, voice).get('pdf:h0')?.complete).toBe(true);
  expect(await playback('Opening')).toEqual(clip);
  expect(sent()).toEqual(['Opening', 'Credits']);
});

it('commits retirement with the PDF replacement and leaves its saved Clip playable (#669)', async () => {
  const old = outlined('Opening', 'Earlier text.', 'Credits');
  old.source.outline[1].title = 'References';
  host.load.mockResolvedValue(old);
  await open();
  await runtime.enqueue(id, voice, ['pdf:h1']);
  await until(() => expect(task().state).toBe('done'));
  host.load.mockResolvedValue(outlined('Opening', 'References', 'Credits'));
  await store.catalog.recordSegmentation(0);
  await restart();
  await until(() => expect(task().chapters).toEqual([]));
  expect((await store.catalog.readTasks())?.[0].chapters).toEqual([]);
  expect(await playback('Earlier text.')).toEqual(clip);
  expect(sent()).toEqual(['Earlier text.']);
  expect(runtime.planOf(id)?.chapters.map(c => c.id)).toEqual(['pdf:h0', 'pdf:h2']);
});

function padded(cleaned: boolean, repeated = false) {
  const layout = buildPdfLayout({
    pages: pages('Cover.', 'We watch the sun rise.', 'We watch the sun set.'),
    outline: [
      { page: 0, depth: 0, title: '\0' },
      { page: 1, depth: 0, title: cleaned ? 'Daylight' : 'Daylight\0' },
      { page: 2, depth: 1, title: repeated ? 'Daylight' : 'Evening' },
    ].slice(cleaned ? 1 : 0),
  });
  return layout;
}

it.each([false, true])('continues only the earlier selected PDF heading after padding removal, duplicate title %s (#670)', async repeated => {
  host.load.mockResolvedValue(padded(false, repeated));
  await open();
  await store.catalog.saveTasks([{
    id: 'journal', document: id, voice, state: 'interrupted', error: null, failed: [], chapters: ['pdf:h1'],
  }]);
  host.load.mockResolvedValue(padded(true, repeated));
  await store.catalog.recordSegmentation(0);
  await restart();
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['We watch the sun rise.']);
  await store.catalog.recordSegmentation(0);
  await restart();
  await open();
  const entries = runtime.planOf(id)!.chapters;
  const day = entries.find(c => c.fragment === 'h0')!;
  const evening = entries.find(c => c.fragment === 'h1')!;
  expect(evening.parent).toBe(day.id);
  expect(runtime.chapterProgress(id, voice).get(day.id)?.complete).toBe(true);
  expect(runtime.chapterProgress(id, voice).get(evening.id)?.complete).toBe(false);
  expect(await playback('We watch the sun rise.')).toEqual(clip);
  expect(sent()).toEqual(['We watch the sun rise.']);
  await runtime.enqueue(id, voice, [evening.id]);
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['We watch the sun rise.', 'We watch the sun set.']);
});

it('retires a padding-only selection without transferring it to the next PDF chapter (#670)', async () => {
  host.load.mockResolvedValue(padded(false));
  await open();
  await store.catalog.saveTasks([{
    id: 'journal', document: id, voice, state: 'interrupted', error: null, failed: [], chapters: ['pdf:h0'],
  }]);
  host.load.mockResolvedValue(padded(true));
  await store.catalog.recordSegmentation(0);
  await restart();
  await until(() => expect(task().state).toBe('done'));
  expect(task().chapters).toEqual([]);
  expect(sent()).toEqual([]);
});

it('keeps saved coverage on the same child when its parent moves to the previous outline ordinal (#670)', async () => {
  host.load.mockResolvedValue(padded(false));
  await open();
  await runtime.enqueue(id, voice, ['pdf:h2']);
  await until(() => expect(task().state).toBe('done'));
  const cleaned = padded(true);
  host.load.mockResolvedValue(cleaned);
  await store.catalog.recordSegmentation(0);
  await restart();
  await open();
  const chapters = runtime.planOf(id)!.chapters;
  const child = chapters.find(c => c.fragment === 'h1')!;
  expect(child.id).toBe('pdf:h2');
  const progress = runtime.chapterProgress(id, voice);
  expect(progress.get(child.id)?.complete).toBe(true);
  // Contents and the current-reading marker use today's fragment. The
  // task and its persisted Clip claims still use the earlier Download ID.
  const { rows } = contentsOf(pdfNavigation(cleaned.source), ['document.pdf']);
  expect(downloadedRows(rows, chapters, progress)).toEqual(new Set([1]));
  expect(readingChapter(chapters, {
    sectionIndex: 0, block: cleaned.anchors.get('h1'), anchors: cleaned.anchors,
  })).toBe(child.id);
  expect(await playback('We watch the sun set.')).toEqual(clip);
  expect(sent()).toEqual(['We watch the sun set.']);
});

it.each(['lookup', 'extraction', 'save'])(
  'does not restore a removed Document when its first PDF plan finishes the %s (#675)', async phase => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const hold = async () => { started.resolve(); await gate.promise; };
    if (phase === 'lookup') {
      vi.spyOn(host.repository!, 'plan').mockImplementationOnce(async () => { await hold(); return null; });
    } else if (phase === 'extraction') {
      host.load.mockImplementationOnce(async () => { await hold(); return outlined('Removed'); });
    } else {
      const save = store.catalog.saveSection.bind(store.catalog);
      vi.spyOn(store.catalog, 'saveSection').mockImplementationOnce(async (...args) => { await hold(); return save(...args); });
    }
    runtime.nameDocuments([{ id, title: 'Journey', format: 'pdf' }]);
    runtime.requestPlan(id, 'Journey');
    await started.promise;
    await runtime.removeDownloads(id);
    runtime.nameDocuments([]);
    gate.resolve();
    await setImmediate();
    expect(runtime.planOf(id)).toBeNull();
    expect(runtime.indexingState(id)).toBeUndefined();
    await restart();
    expect(await host.repository!.plan(id)).toBeNull();
    expect(await store.catalog.preparedChapters()).toEqual([]);
    expect(sent()).toEqual([]);
  },
);

it('keeps a fresh request after Delete all audio independent of an outstanding Recheck (#675)', async () => {
  await open();
  await store.catalog.recordSegmentation(0);
  await restart();
  runtime.nameDocuments([{ id, title: 'Journey', format: 'pdf' }]);
  const earlier = Promise.withResolvers<void>();
  const later = Promise.withResolvers<void>();
  host.load.mockImplementationOnce(async () => { await earlier.promise; return outlined('Old'); })
    .mockImplementationOnce(async () => { await later.promise; return outlined('New'); });
  runtime.requestPlan(id, 'Journey');
  await until(() => expect(host.load).toHaveBeenCalledTimes(2));
  await runtime.removeDownloads(id);
  runtime.requestPlan(id, 'Journey');
  await setImmediate();
  earlier.resolve();
  await setImmediate();
  expect(runtime.indexingState(id)?.state).toBe('preparing');
  expect(runtime.planOf(id)).toBeNull();
  later.resolve();
  await until(() => expect(runtime.indexingState(id)).toBeUndefined());
  expect(runtime.planOf(id)?.chapters[0].title).toBe('New');
  expect((await host.repository!.chapter(id, 'pdf:h0'))?.texts).toEqual(['New']);
  expect(sent()).toEqual([]);
});

it('still publishes an unrelated PDF while removing the first pending plan (#675)', async () => {
  const other = 'sha256:' + 'd'.repeat(64);
  const gate = Promise.withResolvers<void>();
  host.load.mockImplementation(async document => {
    await gate.promise;
    return outlined(document === id ? 'Removed' : 'Retained');
  });
  runtime.nameDocuments([id, other].map(id => ({ id, title: 'Journey', format: 'pdf' })));
  runtime.requestPlan(id, 'Journey');
  await until(() => expect(host.load).toHaveBeenCalledOnce());
  runtime.requestPlan(other, 'Journey');
  await until(() => expect(host.load).toHaveBeenCalledTimes(2));
  await runtime.removeDownloads(id);
  gate.resolve();
  await until(() => expect(runtime.planOf(other)?.chapters[0].title).toBe('Retained'));
  expect(await host.repository!.plan(id)).toBeNull();
  expect(sent()).toEqual([]);
});

it('keeps Recheck gaps held on the moved ID while resuming only unfinished work (#670)', async () => {
  host.load.mockResolvedValue(padded(false));
  await open();
  await runtime.enqueue(id, voice, ['pdf:h1']);
  await until(() => expect(task().state).toBe('done'));
  await store.catalog.saveTasks([{
    id: 'journal', document: id, voice, state: 'interrupted', error: null, failed: [],
    chapters: ['pdf:h1', 'pdf:h2'],
  }]);
  const next = padded(true);
  host.load.mockResolvedValue(buildPdfLayout({
    ...next.source, pages: pages('Cover.', 'We watch the sun rise. Day begins.', 'We watch the sun set.'),
  }));
  await store.catalog.recordSegmentation(SEGMENTATION - 1);
  await store.connection.runAsync(`UPDATE plans SET sections=json_set(sections,'$[0].pdfRevision',?) WHERE document=?`,
    PDF_REVISION - 1, documentKey(id));
  await restart();
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['We watch the sun rise.', 'We watch the sun set.']);
  await restart();
  await open();
  expect(task().recheckHeld).toEqual(['pdf:h1']);
  expect(runtime.chapterProgress(id, voice).get('pdf:h1')).toMatchObject({ complete: false, count: 1 });
  expect(runtime.chapterProgress(id, voice).get('pdf:h2')?.complete).toBe(true);
  expect(await playback('We watch the sun rise.')).toEqual(clip);
  expect(host.send).toHaveBeenCalledTimes(2);
  await runtime.enqueue(id, voice, ['pdf:h1']);
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['We watch the sun rise.', 'We watch the sun set.', 'Day begins.']);
});

it('reuses a played sentence for an explicit Download and reads it after restart with the Provider disabled (#639)', async () => {
  const shared = 'The river flows north.';
  await open();
  expect(await playback(shared)).toEqual(clip);
  expect(payloads()).toEqual([]);
  expect(await host.repository!.hasClip(id, voice, shared)).toBe(false);
  await runtime.enqueue(id, voice, [first, second]);
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual([shared, 'Start here.', 'We arrive.']);
  expect(payloads()).toHaveLength(3);
  await restart();
  host.key.mockClear();
  const disabled = runtime.offlineProvider(id, { ...settings, enabledProviders: [] });
  for (const text of ['Start here.', shared, 'We arrive.']) {
    expect(await disabled.synthesize(text, { voice: voice.voice, signal: new AbortController().signal })).toEqual(clip);
  }
  expect(host.key).not.toHaveBeenCalled();
  expect(host.send).toHaveBeenCalledTimes(3);
});

it('does not resave a shared reply after removing the entire Download (#668)', async () => {
  await open();
  const gate = Promise.withResolvers<void>();
  host.send.mockImplementation(async text => {
    if (text === 'The river flows north.') await gate.promise;
    return clip;
  });
  await runtime.enqueue(id, voice, [first, second]);
  await until(() => expect(host.send).toHaveBeenCalledTimes(2));
  const current = task();
  runtime.toggleTask(current);
  await runtime.removeDownloads(id);
  gate.resolve();
  await until(() => expect(current.writing).toEqual([]));
  await restart();
  expect(runtime.downloadTasks(id)).toEqual([]);
  expect(await host.repository!.plan(id)).toBeNull();
  expect(payloads()).toEqual([]);
  expect(sent()).toEqual(['Start here.', 'The river flows north.']);
});

it.each([true, false])('reuses a paid shared reply for a prior Recheck hold only if retained, kept %s (#668)', async kept => {
  host.load.mockResolvedValue(buildPdfLayout({ outline: [], pages: pages('Start here.', 'We arrive.') }));
  await open();
  await runtime.enqueue(id, voice, [second]);
  await until(() => expect(task().state).toBe('done'));
  host.load.mockResolvedValue(buildPdfLayout({
    outline: [], pages: pages('Start here. The river', 'flows north. We arrive.'),
  }));
  await store.catalog.recordSegmentation(SEGMENTATION - 1);
  await restart();
  await open();
  expect(task().recheckHeld).toEqual([second]);
  expect(sent()).toEqual(['We arrive.']);
  const shared = 'The river flows north.';
  const gate = Promise.withResolvers<void>();
  host.send.mockImplementation(async text => {
    if (text === shared) await gate.promise;
    return clip;
  });
  await runtime.enqueue(id, voice, [first]);
  await until(() => expect(host.send).toHaveBeenCalledTimes(3));
  const current = task();
  expect(current.chapters).toEqual([first]);
  runtime.toggleTask(current);
  await runtime.deleteDownloaded(id, voice, kept ? [first] : [first, second]);
  gate.resolve();
  await until(() => expect(current.writing).toEqual([]));
  await restart();
  await open();
  expect(sent()).toEqual(['We arrive.', 'Start here.', shared]);
  if (kept) {
    expect(task().recheckHeld).toEqual([second]);
    expect(runtime.chapterProgress(id, voice).get(second)).toMatchObject({ count: 2, complete: true });
    expect(await playback(shared)).toEqual(clip);
    expect(host.send).toHaveBeenCalledTimes(3);
  } else {
    expect(runtime.downloadTasks(id)).toEqual([]);
    expect(payloads()).toEqual([]);
  }
});
