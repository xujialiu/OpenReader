import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import type { SynthesisResult } from '../../src/core/providers/types';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { OfflineCatalog, type SqlDatabase, type SqlSession, type StoredAudio } from '../../src/offline/catalog';
import { audioAddress, audioKey } from '../../src/offline/catalog-keys';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { downloadSpeech, speechKeying } from '../../src/offline/speech';

/**
 * #146: Delete selected in Manage downloads, as the owner sees it afterwards.
 *
 * A deleted chapter looks deleted: it leaves Manage downloads, shows no count
 * of saved sentences and no check. A sentence it shares with a chapter still
 * downloaded keeps its one file for that chapter, and the file goes once every
 * chapter that uses it has been deleted.
 *
 * The real runtime, scheduler, repository and SQLite catalogue; the Provider
 * and the disk are doubles. What the drawer would draw is asked of the same
 * row rules it uses (`download-rows.ts`), over the progress it reads.
 */
const mock = vi.hoisted(() => ({
  repository: null as unknown,
  /** Requests out at the Provider, each answered when its function is called. */
  held: new Map<string, () => void>(),
  hold: false,
  asked: [] as string[],
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: {
    addListener: () => ({ remove() {} }),
    beginBackground: async () => true,
    endBackground: async () => {},
    submitContinued: async () => false,
    updateContinued: async () => {},
    finishContinued: async () => {},
  },
}));
vi.mock('../../src/app/library', () => ({
  documentFile: () => { throw new Error('The document file is not read here.'); },
}));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'found', secret: 'test-key' }),
  readGatewayHeaders: async () => ({ outcome: 'found', secret: '' }),
}));
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: () => ({
    id: 'speechify', capabilities: { wordTimestamps: true }, listVoices: async () => [],
    synthesize: async (text: string): Promise<SynthesisResult> => {
      mock.asked.push(text);
      if (mock.hold) await new Promise<void>((resolve) => mock.held.set(text, resolve));
      return { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' };
    },
  }),
}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => mock.repository }));

const { downloadedChapters, listedInManage, marker } = await import('../../src/app/download-rows');

const settings: AppSettings = {
  ...DEFAULT_SETTINGS, provider: 'speechify', enabledProviders: ['speechify'], voice: 'en-US/george',
  sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: 3 },
};
const voice = { provider: 'speechify' as const, voice: 'en-US/george', label: 'George' };
const lines = (name: string, count: number) => Array.from({ length: count }, (_, i) => `${name} says line ${i}.`);
/**
 * A line repeated from chapter to chapter, as in the owner's book. Not one of
 * its status boxes in angle brackets: the bracket setting leaves those out of
 * the Speech Text (#25), which is not what is tested here.
 */
const SHARED = '"I don\'t have an ability."';

/** The disk: every file the store wrote and has not removed. */
const disk = new Map<string, StoredAudio>();
const at = (a: { document: string; voice: string; key: string }) => `${a.document}/${a.voice}/${a.key}`;
const files: AudioFiles = {
  lookup: async (address) => disk.get(at(address)) ?? null,
  present: async (audio) => disk.has(at(audio)),
  read: async () => null,
  write: async (document, v, text, _clip, wanted) => {
    if (!wanted()) return false;
    const address = audioAddress(document, v, text);
    disk.set(at(address), { ...address, path: `${address.key}.audio`, format: 'encoded', size: 3, mediaType: 'audio/mp4' });
    return true;
  },
  remove: async (address) => { disk.delete(at(address)); },
  cleanTemporary: async () => {},
  removeDocumentFiles: async (document) => { for (const k of [...disk.keys()]) if (k.startsWith(`${document}/`)) disk.delete(k); },
};

let db: DatabaseSync;
let runtime: typeof import('../../src/offline/runtime');
let stop: (() => void) | undefined;

/** A fresh catalogue holding `book`, prepared, and a fresh runtime over it. */
async function open(book: { id: string; texts: string[] }[], beforeLaunch?: (repository: OfflineRepository, catalog: OfflineCatalog) => Promise<void>) {
  disk.clear();
  mock.held.clear();
  mock.hold = false;
  mock.asked = [];
  db = new DatabaseSync(':memory:');
  const session: SqlSession = {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, ...params) => { db.prepare(sql).run(...params); },
    getAllAsync: async <T>(sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as T[],
  };
  const connection: SqlDatabase = {
    ...session,
    withExclusiveTransactionAsync: async (run) => {
      db.exec('BEGIN');
      try { await run(session); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  const catalog = new OfflineCatalog(connection);
  await catalog.initialize();
  const repository = new OfflineRepository(catalog, files);
  await repository.recover();
  await repository.savePlan('book', {
    version: 2, sections: [{ href: '0', path: '0' }], preparedSections: [],
    chapters: book.map(({ id }) => ({ id, title: id, depth: 0, parent: null, section: 0, fragment: id, prepared: false, texts: [] })),
  });
  await repository.saveSection('book', 0, book.map(({ id, texts }) => ({ id, title: id, depth: 0, parent: null, texts })),
    (text) => audioKey(downloadSpeech(text, settings)));
  await catalog.recordSpeechKeying(speechKeying(settings));
  await catalog.recordWalk(BLOCK_WALK);
  await catalog.recordSegmentation(SEGMENTATION);
  mock.repository = repository;
  await beforeLaunch?.(repository, catalog);
  await launch(settings);
}

async function launch(configured: AppSettings) {
  stop?.();
  vi.resetModules();
  runtime = await import('../../src/offline/runtime');
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  runtime.configureDownloads(configured);
  stop = runtime.startDownloads();
  await vi.waitFor(() => expect(runtime.downloadsReady()).toBe(true));
  runtime.requestPlan('book', 'Book');
  await vi.waitFor(() => expect(runtime.planOf('book')).not.toBeNull());
  // The drawer is open: it asks for the progress, and every saved clip reads it again.
  runtime.requestProgress('book', voice);
}
afterEach(() => { stop?.(); stop = undefined; });

/** Lets the runtime's chained saves and progress reads settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

/** What the Download drawer and Manage downloads would draw now, and what is left in the store. */
async function shown() {
  runtime.requestProgress('book', voice);
  await settle();
  const chapters = runtime.planOf('book')!.chapters;
  const progress = runtime.chapterProgress('book', voice);
  const task = runtime.downloadTasks('book').find((t) => runtime.sameVoice(t.voice, voice));
  const managed = new Map(chapters.map((c) => [c.id, marker(c, progress.get(c.id), task, true)]));
  return {
    /** The `k / N` under a row the Download page does not check. */
    counts: Object.fromEntries(chapters.map((c) => [c.id, progress.get(c.id)?.count ?? 0])),
    /** Checked in the Download drawer and in Contents (#134). */
    downloaded: chapters.map((c) => c.id).filter((id) => downloadedChapters(chapters, progress).has(id)),
    manage: [...listedInManage(chapters, managed)],
    files: disk.size,
  };
}
/** Files and rows of one sentence's clip. */
const saved = (text: string) => {
  const key = audioAddress('book', voice, text);
  const rows = (db.prepare('SELECT COUNT(*) AS n FROM clips WHERE document=? AND voice=? AND key=?').get(key.document, key.voice, key.key) as { n: number }).n;
  return { file: disk.has(at(key)), rows };
};
/** Answers the Provider's requests one at a time until `done` holds, then leaves the rest out. */
async function answerUntil(done: () => Promise<boolean>) {
  while (!(await done())) {
    await vi.waitFor(() => expect(mock.held.size).toBeGreaterThan(0));
    const [text, answer] = [...mock.held.entries()][0];
    mock.held.delete(text);
    answer();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await vi.waitFor(() => expect(mock.held.size).toBeGreaterThan(0));
}
const savedOf = async (id: string) =>
  (await (mock.repository as OfflineRepository).progress('book', voice)).find((p) => p.id === id)!.count;
const answerAll = () => { for (const answer of mock.held.values()) answer(); mock.held.clear(); };

it('downloads only the new selection after a bracket change and keeps earlier audio manageable (#402)', async () => {
  await open([
    { id: 'one', texts: ['A [bird] sings.', SHARED] },
    { id: 'two', texts: ['Rain falls.', SHARED] },
  ]);
  const task = () => runtime.downloadTasks('book')[0];
  const done = () => vi.waitFor(() => expect(task()?.state).toBe('done'));
  const bracketsOff = { ...settings, stripBrackets: false };
  const catalog = (mock.repository as OfflineRepository).catalog;
  runtime.configureDownloads(bracketsOff);
  await vi.waitFor(async () => expect(await catalog.speechKeying()).toBe(speechKeying(bracketsOff)));
  expect(await runtime.startDownload('book', voice, ['one'])).toBe(true);
  await done();
  expect((await shown()).downloaded).toEqual(['one']);
  expect(mock.asked).toEqual(['A [bird] sings.', SHARED]);
  mock.asked = [];

  runtime.configureDownloads(settings);
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('one')?.complete).toBe(false));
  expect(mock.asked).toEqual([]);
  expect(await runtime.startDownload('book', voice, ['two'])).toBe(true);
  await done();
  expect(mock.asked).toEqual(['Rain falls.']);
  await launch(settings);
  expect(saved('A [bird] sings.')).toEqual({ file: true, rows: 1 });
  expect(await shown()).toMatchObject({ counts: { one: 1, two: 2 }, downloaded: ['two'], manage: ['one', 'two'] });

  await runtime.deleteDownloaded('book', voice, ['two']);
  expect(await shown()).toMatchObject({ counts: { one: 1, two: 0 }, downloaded: [], manage: ['one'] });
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  expect(await runtime.startDownload('book', voice, ['one'])).toBe(true);
  await done();
  expect(mock.asked).toEqual(['Rain falls.', 'A bird sings.']);
  expect((await shown()).downloaded).toEqual(['one']);
});

it('adding C preserves the halted ring on A after a bracket change in a paused Download (#530)', async () => {
  await open([
    { id: 'a', texts: ['A [bird] sings.'] }, { id: 'b', texts: ['Paused.'] }, { id: 'c', texts: ['Chosen.'] },
  ]);
  const single = { ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, speechify: 1 } };
  runtime.configureDownloads(single);
  mock.hold = true;
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.waitFor(() => expect(mock.held.has('A bird sings.')).toBe(true));
  const task = () => runtime.downloadTasks('book')[0];
  runtime.toggleChapter(task(), 'b');
  mock.hold = false;
  answerAll();
  await vi.waitFor(() => expect(task().state).toBe('paused'));
  expect((await shown()).downloaded).toEqual(['a']);

  const bracketsOff = { ...single, stripBrackets: false };
  runtime.configureDownloads(bracketsOff);
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('a')?.complete).toBe(false));
  const first = runtime.planOf('book')!.chapters[0];
  expect(marker(first, runtime.chapterProgress('book', voice).get('a'), task(), false)).toMatchObject({ kind: 'ring', halted: true });
  await runtime.startDownload('book', voice, ['c']);
  await vi.waitFor(() => expect(task().state).toBe('paused'));
  expect(mock.asked).toEqual(['A bird sings.', 'Chosen.']);
  await launch(bracketsOff);
  expect((await shown()).downloaded).toEqual(['c']);
  expect(task().state).toBe('paused');
  runtime.toggleChapter(task(), 'a');
  await vi.waitFor(() => expect(task().state).toBe('paused'));
  expect(mock.asked).toEqual(['A bird sings.', 'Chosen.', 'A [bird] sings.']);
  expect((await shown()).downloaded).toEqual(['a', 'c']);
  expect(saved('A bird sings.')).toEqual({ file: true, rows: 1 });
});

it('adds chapters to an unfinished selection and resumes only its work after relaunch (#402)', async () => {
  await open([
    { id: 'old', texts: ['Old [line].'] },
    { id: 'one', texts: lines('One', 5) },
    { id: 'two', texts: ['Two.'] },
  ]);
  const task = () => runtime.downloadTasks('book')[0];
  expect(await runtime.startDownload('book', voice, ['old'])).toBe(true);
  await vi.waitFor(() => expect(task().state).toBe('done'));
  expect((await shown()).downloaded).toEqual(['old']);
  mock.asked = [];
  mock.hold = true;
  expect(await runtime.startDownload('book', voice, ['one'])).toBe(true);
  await vi.waitFor(() => expect(mock.held.size).toBe(3));
  expect(await runtime.startDownload('book', voice, ['two'])).toBe(true);
  runtime.toggleTask(task());
  mock.hold = false;
  answerAll();
  await vi.waitFor(() => expect(task()).toMatchObject({ state: 'paused', writing: [] }));

  await launch({ ...settings, stripBrackets: false });
  expect(task().state).toBe('paused');
  runtime.toggleTask(task());
  await vi.waitFor(() => expect(task().state).toBe('done'));
  expect(mock.asked).toEqual([...lines('One', 5), 'Two.']);
  expect((await shown()).downloaded).toEqual(['one', 'two']);
});

it.each(['delete', 'bracket change'])('accepts a fresh selection after a %s removes coverage during a pass (#926)', async action => {
  await open([
    { id: 'old', texts: ['A [bird] sings.'] }, { id: 'next', texts: ['In flight.'] },
  ], async (repository, catalog) => {
    await repository.saveClip('book', voice, 'A bird sings.',
      { audio: 'encoded', bytes: Uint8Array.of(1, 2, 3), mediaType: 'audio/mp4' }, () => true);
    await catalog.saveTasks([{ id: 'saved', document: 'book', voice, state: 'done', chapters: ['old'], failed: [], error: null }]);
  });
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('old')?.complete).toBe(true));
  mock.hold = true;
  await runtime.startDownload('book', voice, ['next']);
  await vi.waitFor(() => expect(mock.held.has('In flight.')).toBe(true));
  const current = action === 'delete' ? settings : { ...settings, stripBrackets: false };
  if (action === 'delete') await runtime.deleteDownloaded('book', voice, ['old']);
  else runtime.configureDownloads(current);
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('old')?.complete).toBe(false));
  mock.hold = false;
  expect(await runtime.startDownload('book', voice, ['old'])).toBe(true);
  answerAll();
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  const speech = action === 'delete' ? 'A bird sings.' : 'A [bird] sings.';
  expect(mock.asked).toEqual(['In flight.', speech]);
  expect(saved(speech)).toEqual({ file: true, rows: 1 });
  await launch(current);
  expect((await shown()).downloaded).toEqual(['old', 'next']);
});

it.each([
  { action: 'added', during: 'Clip save' }, { action: 'resumed', during: 'Clip save' },
  { action: 'added', during: 'progress read' }, { action: 'resumed', during: 'progress read' },
])('picks up a chapter $action during the final $during without resuming other work (#492, #603, #936)', async ({ action, during }) => {
  await open([
    { id: 'one', texts: ['First.'] }, { id: 'paused', texts: ['Paused.'] }, { id: 'added', texts: ['Added.'] },
  ], async (_repository, catalog) => {
    mock.hold = true;
    const paused = action === 'resumed' ? ['paused', 'added'] : ['paused'];
    await catalog.saveTasks([{ id: 'active', document: 'book', voice, state: 'queued',
      chapters: ['one', ...paused], paused, failed: [], error: null }]);
  });
  await vi.waitFor(() => expect(mock.held.has('First.')).toBe(true));
  const [task] = runtime.downloadTasks('book');
  const repository = mock.repository as OfflineRepository;
  const atBoundary = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { catalog } = repository;
  const save = catalog.saveTasks.bind(catalog);
  const progress = repository.progress.bind(repository);
  const held = during === 'Clip save'
    ? vi.spyOn(catalog, 'saveTasks').mockImplementationOnce(async (...args) => {
      await save(...args);
      atBoundary.resolve();
      await release.promise;
    })
    : vi.spyOn(repository, 'progress').mockImplementation(async (...args) => {
      const snapshot = await progress(...args);
      if (task.state === 'downloading' && !task.writing?.length) {
        atBoundary.resolve();
        await release.promise;
      }
      return snapshot;
    });
  try {
    mock.hold = false;
    answerAll();
    await atBoundary.promise;
    expect(task.writing).toEqual(during === 'Clip save' ? ['one'] : []);
    if (action === 'resumed') runtime.toggleChapter(task, 'added');
    else expect(await runtime.startDownload('book', voice, ['added'])).toBe(true);
  } finally {
    held.mockRestore();
    release.resolve();
  }
  await vi.waitFor(() => expect(task.state).toBe('paused'));
  expect(mock.asked).toEqual(['First.', 'Added.']);
  expect(task.paused).toEqual(['paused']);
  expect((await shown()).downloaded).toEqual(['one', 'added']);
});

it('adding a chapter to an active download retries only selected failures (#408)', async () => {
  await open([
    { id: 'one', texts: ['Failed.'] }, { id: 'two', texts: ['In flight.'] }, { id: 'three', texts: ['Added.'] },
  ], async (_repository, catalog) => {
    mock.hold = true;
    await catalog.saveTasks([{ id: 'active', document: 'book', voice, state: 'queued',
      chapters: ['one', 'two'], failed: ['one'], error: null }]);
  });
  await vi.waitFor(() => expect(mock.held.has('In flight.')).toBe(true));
  await runtime.startDownload('book', voice, ['three']);
  mock.hold = false;
  answerAll();
  const task = runtime.downloadTasks('book')[0];
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect(mock.asked).toEqual(['In flight.', 'Added.']);
  expect(task.failed).toEqual(['one']);
  await runtime.startDownload('book', voice, ['one']);
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect(mock.asked).toEqual(['In flight.', 'Added.', 'Failed.']);
  expect(task.failed).toEqual([]);
});

it.each([false, true])('preserves earlier failures after another selection unless its Clip covers them, shared=%s (#602)', async shared => {
  await open([{ id: 'a', texts: ['Failed.'] }, { id: 'b', texts: [shared ? 'Failed.' : 'Chosen.'] }], async (_, catalog) => {
    await catalog.saveTasks([{ id: 't', document: 'book', voice, state: 'done', chapters: ['a'], failed: ['a'], error: 'Failed.' }]);
  });
  const task = () => runtime.downloadTasks('book')[0];
  await runtime.startDownload('book', voice, ['b']);
  await vi.waitFor(() => expect(task().state).toBe('done'));
  expect(mock.asked).toEqual([shared ? 'Failed.' : 'Chosen.']);
  await launch(settings);
  expect((await shown()).downloaded).toEqual(shared ? ['a', 'b'] : ['b']);
  expect(task().failed).toEqual(shared ? [] : ['a']);
  if (!shared) {
    runtime.toggleTask(task());
    await vi.waitFor(() => expect(task().state).toBe('done'));
    expect(mock.asked).toEqual(['Chosen.', 'Failed.']);
    expect(task().failed).toEqual([]);
    expect((await shown()).downloaded).toEqual(['a', 'b']);
  }
});

it('Retry failed on a legacy completed task requests only its failed chapters (#402)', async () => {
  await open([{ id: 'one', texts: ['Old line.'] }, { id: 'two', texts: ['Retry me.'] }], async (_repository, catalog) => {
    await catalog.saveTasks([{ id: 'legacy', document: 'book', voice, state: 'done',
      chapters: ['one', 'two'], failed: ['two'], error: 'Chapter failed' }]);
  });
  const task = runtime.downloadTasks('book')[0];
  runtime.toggleTask(task);
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect(mock.asked).toEqual(['Retry me.']);
});

it('deletes every trace of a chapter half downloaded and paused, with requests still out (#146)', async () => {
  await open([{ id: 'one', texts: lines('One', 12) }]);
  mock.hold = true;
  runtime.enqueue('book', voice, ['one']);
  await answerUntil(async () => (await savedOf('one')) >= 6);
  runtime.toggleTask(runtime.downloadTasks('book')[0]);
  expect(runtime.downloadTasks('book')[0].state).toBe('paused');
  await runtime.deleteDownloaded('book', voice, ['one']);
  // What was out when the owner deleted answers afterwards, and is not kept.
  answerAll();
  expect(await shown()).toEqual({ counts: { one: 0 }, downloaded: [], manage: [], files: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM clips').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM writes').get()).toEqual({ n: 0 });
  expect(runtime.downloadTasks('book')).toEqual([]);
});

it.each(['lookup', 'commit'] as const)(
  'does not synthesize a saved sentence again after a refused %s and memory eviction (#573)', async failure => {
    // A three-byte response cannot stay in this cache. Exercise a disk miss
    // without making the test synthesize 96 MiB of unrelated speech.
    vi.doMock('../../src/core/memory-cache', async (original) => {
      const { createMemoryCache } = await original<typeof import('../../src/core/memory-cache')>();
      return { createMemoryCache: () => createMemoryCache({ maxBytes: 2 }) };
    });
    const clip = { audio: 'encoded' as const, bytes: Uint8Array.of(1, 2, 3), mediaType: 'audio/mp4' };
    const read = vi.spyOn(files, 'read').mockImplementation(async audio => disk.has(at(audio)) ? clip : null);
    const lookup = vi.spyOn(files, 'lookup');
    try {
      await open([{ id: 'one', texts: ['Saved.'] }]);
      const repository = mock.repository as OfflineRepository;
      const problem = new Error('Temporary storage failure');
      if (failure === 'lookup') lookup.mockRejectedValueOnce(problem);
      else vi.spyOn(repository.catalog, 'commitWrite').mockRejectedValueOnce(problem);
      await runtime.startDownload('book', voice, ['one']);
      await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('blocked'));
      expect(mock.asked).toEqual(['Saved.']);
      expect(disk.size).toBe(1);
      const answer = await runtime.offlineProvider('book', settings).synthesize('Saved.', {
        voice: voice.voice, signal: new AbortController().signal,
      });
      expect(answer).toEqual(clip);
      expect(mock.asked).toEqual(['Saved.']);
      expect(await repository.catalog.pendingWrites()).toEqual([]);
      expect(await savedOf('one')).toBe(1);
    } finally {
      lookup.mockRestore();
      read.mockRestore();
      vi.doUnmock('../../src/core/memory-cache');
    }
  },
);

it('reuses an interrupted write whose metadata was unreadable at startup without a Provider request (#505)', async () => {
  const lookup = vi.spyOn(files, 'lookup');
  const retry = Promise.withResolvers<void>();
  try {
    await open([{ id: 'one', texts: ['Saved.'] }], async (repository, catalog) => {
      await catalog.saveTasks([{ id: 'active', document: 'book', voice, state: 'downloading',
        chapters: ['one'], failed: [], error: null }]);
      vi.spyOn(catalog, 'commitWrite').mockRejectedValueOnce(new Error('Stopped before commit'));
      const clip = { audio: 'encoded' as const, bytes: Uint8Array.of(1, 2, 3), mediaType: 'audio/mp4' };
      await expect(repository.saveClip('book', voice, 'Saved.', clip, () => true)).rejects.toThrow('Stopped before commit');
      lookup.mockRejectedValueOnce(new Error('Metadata temporarily unavailable'));
      const reopened = new OfflineRepository(catalog, files);
      await reopened.recover();
      await reopened.cleanup;
      lookup.mockImplementationOnce(async (address) => {
        await retry.promise;
        return disk.get(at(address)) ?? null;
      });
      mock.repository = reopened;
    });
    const inventory = runtime.requestInventory('book', voice);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(3));
    retry.resolve();
    await inventory;
    await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
    expect(mock.asked).toEqual([]);
    expect(await shown()).toMatchObject({ downloaded: ['one'], files: 1 });
    expect(runtime.occupied('book', voice)).toBe(3);
  } finally { retry.resolve(); lookup.mockRestore(); }
});

it('removes a pre-fix false Downloaded check without spending, and an explicit download repairs its missing audio (#313)', async () => {
  await open([{ id: 'one', texts: ['Hello.'] }], async (repository, catalog) => {
    await repository.saveClip('book', voice, 'Hello.', { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' }, () => true);
    await catalog.saveTasks([{ id: 'old', document: 'book', voice, chapters: ['one'], state: 'done', failed: [], error: null }]);
    disk.clear(); // One ready row, no audio: precisely the pre-fix state.
  });
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('one')?.complete).toBe(false));
  expect((await shown()).downloaded).toEqual([]);
  expect(mock.asked).toEqual([]);
  expect(runtime.downloadTasks('book')[0].state).toBe('done'); // no automatic paid repair
  runtime.enqueue('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  expect(mock.asked).toEqual(['Hello.']);
  expect((await shown()).downloaded).toEqual(['one']);
  expect(saved('Hello.')).toEqual({ file: true, rows: 1 });
});

it('deletes every trace of a chapter paused by its ring, after what was out has been kept', async () => {
  await open([{ id: 'one', texts: lines('One', 12) }]);
  mock.hold = true;
  runtime.enqueue('book', voice, ['one']);
  await answerUntil(async () => (await savedOf('one')) >= 6);
  await settle();
  runtime.toggleChapter(runtime.downloadTasks('book')[0], 'one');
  // A paused download keeps the results it already paid for.
  answerAll();
  await settle();
  await runtime.deleteDownloaded('book', voice, ['one']);
  expect(await shown()).toEqual({ counts: { one: 0 }, downloaded: [], manage: [], files: 0 });
  expect(runtime.downloadTasks('book')).toEqual([]);
});

it('shows a deleted chapter as deleted, and keeps the line it shares for the chapters still downloaded (#146)', async () => {
  // The owner's case: chapter two is half saved when the download is paused.
  await open([
    { id: 'one', texts: [SHARED, ...lines('One', 4)] },
    { id: 'two', texts: [SHARED, ...lines('Two', 11)] },
    { id: 'three', texts: [SHARED, ...lines('Three', 4)] },
  ]);
  mock.hold = true;
  runtime.enqueue('book', voice, ['one', 'two', 'three']);
  await answerUntil(async () => (await savedOf('two')) >= 6);
  runtime.toggleTask(runtime.downloadTasks('book')[0]);
  answerAll();
  await settle();
  const before = await shown();
  expect(before.downloaded).toEqual(['one']);
  expect(before.manage).toEqual(['one', 'two', 'three']);

  await runtime.deleteDownloaded('book', voice, ['two']);
  const after = await shown();
  // Two is gone from Manage, and its row counts nothing; one is still downloaded.
  expect(after.manage).toEqual(['one', 'three']);
  expect(after.counts).toEqual({ one: 5, two: 0, three: 1 });
  expect(after.downloaded).toEqual(['one']);
  // The shared line is one file, kept for one and three; two's own lines are gone.
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  expect(saved('Two says line 0.')).toEqual({ file: false, rows: 0 });
});

it('does not offer for deletion a chapter that was never downloaded, though it shares a line with one that was (#146)', async () => {
  await open([
    { id: 'one', texts: [SHARED, ...lines('One', 4)] },
    { id: 'two', texts: [SHARED, ...lines('Two', 11)] },
  ]);
  runtime.enqueue('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  expect(await shown()).toEqual({ counts: { one: 5, two: 0 }, downloaded: ['one'], manage: ['one'], files: 5 });
});

it('takes the check from a deleted chapter whose every sentence another downloaded chapter still keeps (#146)', async () => {
  await open([
    { id: 'one', texts: [SHARED, ...lines('One', 4)] },
    { id: 'box', texts: [SHARED] },
  ]);
  runtime.enqueue('book', voice, ['one', 'box']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  expect((await shown()).downloaded).toEqual(['one', 'box']);
  await runtime.deleteDownloaded('book', voice, ['box']);
  // Its one line is still on the phone, for chapter one; the owner deleted the chapter, so it is not checked.
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  expect(await shown()).toEqual({ counts: { one: 5, box: 0 }, downloaded: ['one'], manage: ['one'], files: 5 });
});

it.each([true, false])('keeps an outstanding EPUB reply across restart only for a retained owner, shared=%s (#1034)', async shared => {
  await open([
    { id: 'one', texts: ['Opening.', SHARED] },
    { id: 'two', texts: shared ? [SHARED, 'Only two.'] : ['Only two.'] },
  ]);
  runtime.configureDownloads({ ...settings, sentencesAtOnce: { ...settings.sentencesAtOnce, speechify: 1 } });
  mock.hold = true;
  await runtime.startDownload('book', voice, ['one', 'two']);
  await vi.waitFor(() => expect(mock.held.has('Opening.')).toBe(true));
  mock.held.get('Opening.')!();
  mock.held.delete('Opening.');
  await vi.waitFor(() => expect(mock.held.has(SHARED)).toBe(true));
  const [task] = runtime.downloadTasks('book');
  runtime.toggleTask(task);
  await runtime.deleteDownloaded('book', voice, ['one']);
  mock.hold = false;
  answerAll();
  await vi.waitFor(() => expect(task.writing).toEqual([]));
  expect(task.state).toBe('paused');

  await launch(settings);
  const [restored] = runtime.downloadTasks('book');
  expect(restored.chapters).toEqual(['two']);
  runtime.toggleTask(restored);
  await vi.waitFor(() => expect(restored.state).toBe('done'));
  expect(mock.asked).toEqual(['Opening.', SHARED, 'Only two.']);
  expect(await shown()).toMatchObject({ downloaded: ['two'], manage: ['two'], files: shared ? 2 : 1 });
  await runtime.deleteDownloaded('book', voice, ['two']);
  expect(disk.size).toBe(0);
});

it('deletes a shared line only once every chapter that uses it has been deleted', async () => {
  await open([
    { id: 'one', texts: [SHARED, ...lines('One', 4)] },
    { id: 'two', texts: [SHARED, ...lines('Two', 4)] },
    { id: 'three', texts: [SHARED, ...lines('Three', 4)] },
  ]);
  runtime.enqueue('book', voice, ['one', 'two', 'three']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  await runtime.deleteDownloaded('book', voice, ['two']);
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  await runtime.deleteDownloaded('book', voice, ['one']);
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  await runtime.deleteDownloaded('book', voice, ['three']);
  expect(saved(SHARED)).toEqual({ file: false, rows: 0 });
  expect(await shown()).toEqual({ counts: { one: 0, two: 0, three: 0 }, downloaded: [], manage: [], files: 0 });
});

it('leaves a failed progress read visibly blocked and resumes once without repeating audio (#253)', async () => {
  await open([{ id: 'one', texts: ['Saved after retry.'] }]);
  const repository = mock.repository as OfflineRepository;
  const progress = repository.progress.bind(repository);
  let refuse = true;
  const read = vi.spyOn(repository, 'progress').mockImplementation(async (...args) => {
    if (refuse && runtime.downloadTasks('book')[0]?.state === 'downloading') throw new Error('Transient progress read failure');
    return progress(...args);
  });
  try {
    runtime.enqueue('book', voice, ['one']);
    const task = runtime.downloadTasks('book')[0];
    await vi.waitFor(() => expect(task).toMatchObject({ state: 'blocked', error: 'Transient progress read failure', writing: [] }));
    expect(mock.asked).toEqual([]);
    refuse = false;
    runtime.requestProgress('book', voice);
    await settle();
    expect(task.state).toBe('blocked'); // Store recovery is not a new paid request.
    runtime.toggleTask(task);
    await vi.waitFor(() => expect(task.state).toBe('done'));
    expect(mock.asked).toEqual(['Saved after retry.']);
    expect((await shown()).downloaded).toEqual(['one']);
  } finally { read.mockRestore(); }
});

it.each(['ring', 'all'] as const)('finishes when the final replies complete a Download paused by %s (#171)', async (pause) => {
  await open([{ id: 'one', texts: lines('One', 3) }]);
  mock.hold = true;
  runtime.enqueue('book', voice, ['one']);
  await vi.waitFor(() => expect(mock.held.size).toBe(3));
  const task = runtime.downloadTasks('book')[0];
  if (pause === 'ring') runtime.toggleChapter(task, 'one');
  else runtime.toggleTask(task);
  answerAll();
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect((await shown()).downloaded).toEqual(['one']);
  expect((await (mock.repository as OfflineRepository).tasks())[0].state).toBe('done');
  expect(mock.asked).toHaveLength(3);
});

it('counts already saved shared sentences when a chapter is paused before checking them (#171)', async () => {
  await open([
    { id: 'zero', texts: ['Shared A.', 'Shared B.'] },
    { id: 'one', texts: [...lines('One', 3), 'Shared A.', 'Shared B.'] },
    { id: 'two', texts: ['Last.'] },
  ]);
  runtime.enqueue('book', voice, ['zero']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  mock.hold = true;
  runtime.enqueue('book', voice, ['one', 'two']);
  await vi.waitFor(() => expect(mock.held.size).toBe(3));
  const task = runtime.downloadTasks('book')[0];
  runtime.toggleChapter(task, 'one');
  expect(task.state).toBe('downloading'); // two is not paused
  mock.hold = false;
  answerAll();
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect((await shown()).downloaded).toEqual(['zero', 'one', 'two']);
  expect(mock.asked).toHaveLength(6); // shared sentences were not bought twice
});

it('finishes and saves a Download after deleting its only unfinished, selectable chapter (#277)', async () => {
  await open([{ id: 'one', texts: ['Saved.'] }, { id: 'two', texts: lines('Two', 8) }]);
  runtime.enqueue('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  mock.hold = true;
  runtime.enqueue('book', voice, ['two']);
  await answerUntil(async () => (await savedOf('two')) >= 1);
  const task = runtime.downloadTasks('book')[0];
  runtime.toggleChapter(task, 'two');
  answerAll();
  await settle();
  const before = await shown();
  expect(before.downloaded).toEqual(['one']);
  expect(before.manage).toEqual(['one', 'two']);
  expect(task.state).toBe('paused');
  const asked = [...mock.asked];
  await runtime.deleteDownloaded('book', voice, ['two']);
  expect(task).toMatchObject({ state: 'done', chapters: [], paused: [], error: null });
  expect((await shown()).downloaded).toEqual(['one']);
  expect((await (mock.repository as OfflineRepository).tasks())[0].state).toBe('done');
  expect(mock.asked).toEqual(asked);
});

it.each(['paused', 'blocked'] as const)('repairs a restored %s Download with nothing unfinished, without synthesis (#171, #277)', async (state) => {
  await open([{ id: 'one', texts: ['Saved.'] }], async (repository, catalog) => {
    await repository.saveClip('book', voice, 'Saved.', { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' }, () => true);
    await catalog.saveTasks([{ id: 'old', document: 'book', voice, chapters: ['one'], state, paused: ['one'], failed: [], error: state === 'blocked' ? 'Old failure' : null }]);
  });
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'done', paused: [], error: null }));
  expect((await (mock.repository as OfflineRepository).tasks())[0].state).toBe('done');
  expect(mock.asked).toEqual([]);
});

it.each(['paused', 'blocked'] as const)('keeps restored genuinely incomplete %s work stopped without a request', async (state) => {
  await open([{ id: 'one', texts: ['Saved.', 'Missing.'] }], async (repository, catalog) => {
    await repository.saveClip('book', voice, 'Saved.', { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' }, () => true);
    await catalog.saveTasks([{ id: 'old', document: 'book', voice, chapters: ['one'], state, paused: ['one'], failed: [], error: state === 'blocked' ? 'A real failure' : null }]);
  });
  expect((await shown()).downloaded).toEqual([]);
  expect(runtime.downloadTasks('book')[0].state).toBe(state);
  expect(mock.asked).toEqual([]);
});

it('does not finish a newer selection with a stopped-task read started before it (#277)', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await open([{ id: 'one', texts: ['Saved.'] }, { id: 'two', texts: ['New.'] }], async (repository, catalog) => {
    await repository.saveClip('book', voice, 'Saved.', { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' }, () => true);
    await catalog.saveTasks([{ id: 'old', document: 'book', voice, chapters: ['one'], state: 'paused', paused: ['one'], failed: [], error: null }]);
    const plan = repository.plan.bind(repository);
    // Hold only the startup reconciliation's read. requestPlan still resolves.
    vi.spyOn(repository, 'plan').mockImplementationOnce(async (document) => {
      const snapshot = await plan(document);
      await held;
      return snapshot;
    });
  });
  mock.hold = true;
  await runtime.enqueue('book', voice, ['two']);
  await vi.waitFor(() => expect(mock.held.size).toBe(1));
  const task = runtime.downloadTasks('book')[0];
  runtime.toggleChapter(task, 'two');
  release();
  await settle();
  expect(task.state).toBe('paused');
  expect(task.chapters).toEqual(['one', 'two']);
  answerAll();
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect(mock.asked).toEqual(['New.']);
});

/** The Voice selected in Manage. The original Download belongs to George. */
const other = { provider: 'speechify' as const, voice: 'en-US/kristy', label: 'Kristy' };
/** Rows and files of every clip one Voice has in the book. */
const clipsOf = (v: typeof voice) => {
  const key = audioAddress('book', v, 'any').voice;
  const rows = (db.prepare('SELECT COUNT(*) AS n FROM clips WHERE voice=?').get(key) as { n: number }).n;
  return { rows, files: [...disk.values()].filter((a) => a.voice === key).length };
};

it.each(['chapter', 'mixed', 'voice', 'kept Voice', 'document'])(
  'retires only pending starts affected by a removal, %s (#896)', async scope => {
    const audio: SynthesisResult = { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' };
    await open([{ id: 'one', texts: ['Saved.', 'Missing.'] }, { id: 'two', texts: ['Independent.'] }], async (repository, catalog) => {
      await repository.saveClip('book', voice, 'Saved.', audio, () => true);
      await repository.saveClip('book', other, 'Independent.', audio, () => true);
      await catalog.saveTasks([{
        id: 'partial', document: 'book', voice, chapters: ['one'], state: 'done', failed: ['one'], error: null,
      }]);
    });
    const gate = Promise.withResolvers<void>();
    const read = vi.spyOn(await import('../../src/keys/store'), 'readProviderKey').mockImplementationOnce(async () => {
      await gate.promise;
      return { outcome: 'found', secret: 'fixture' };
    });
    try {
      const start = runtime.startDownload('book', voice, scope === 'mixed' ? ['one', 'two'] : ['one']);
      expect(read).toHaveBeenCalledOnce();
      if (scope === 'document') await runtime.removeDownloads('book');
      else if (scope === 'voice' || scope === 'kept Voice')
        await runtime.removeOtherVoiceDownloads('book', scope === 'voice' ? other : voice);
      else await runtime.deleteDownloaded('book', voice, ['one']);
      expect(mock.asked).toEqual([]);
      gate.resolve();
      const started = await start;
      await settle();
      const kept = scope === 'kept Voice';
      expect(mock.asked).toEqual(kept ? ['Missing.'] : scope === 'mixed' ? ['Independent.'] : []);
      expect(started).toBe(kept || scope === 'mixed');
      expect(saved('Saved.').file).toBe(kept);
      const chapters = kept ? ['one'] : scope === 'mixed' ? ['two'] : [];
      expect(runtime.downloadTasks('book').flatMap(t => t.chapters)).toEqual(chapters);
      expect((await (mock.repository as OfflineRepository).tasks()).flatMap(t => t.chapters)).toEqual(chapters);
      if (scope === 'chapter' || scope === 'voice') {
        expect(await runtime.startDownload('book', voice, ['one'])).toBe(true);
        await vi.waitFor(() => expect(mock.asked).toEqual(['Saved.', 'Missing.']));
      }
    } finally { gate.resolve(); read.mockRestore(); }
  },
);

it.each(['before', 'after while cleaning', 'after'])('orders Download selected by confirmation time around a queued deletion, %s (#896)', async timing => {
  await open([{ id: 'a', texts: ['First.'] }, { id: 'b', texts: ['Saved.', 'Missing.'] }], async (repository, catalog) => {
    const audio: SynthesisResult = { audio: 'encoded', bytes: Uint8Array.of(1, 2, 3), mediaType: 'audio/mp4' };
    for (const text of ['First.', 'Saved.']) await repository.saveClip('book', voice, text, audio, () => true);
    await catalog.saveTasks([{
      id: 'partial', document: 'book', voice, chapters: ['a', 'b'], state: 'done', failed: ['b'], error: null,
    }]);
  });
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('b')?.count).toBe(1));
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const remove = files.remove.bind(files);
  const cleanup = vi.spyOn(files, 'remove').mockImplementationOnce(async address => {
    cleaning.resolve();
    await release.promise;
    await remove(address);
  });
  const gate = Promise.withResolvers<void>();
  const read = vi.spyOn(await import('../../src/keys/store'), 'readProviderKey').mockImplementationOnce(async () => {
    await gate.promise;
    return { outcome: 'found', secret: 'fixture' };
  });
  try {
    const first = runtime.deleteDownloaded('book', voice, ['a']);
    await cleaning.promise;
    const start = () => runtime.startDownload('book', voice, ['b']);
    const earlier = timing === 'before' ? start() : undefined;
    const second = runtime.deleteDownloaded('book', voice, ['b']);
    const selection = earlier ?? start();
    expect(read).toHaveBeenCalledOnce();
    if (timing !== 'after') {
      gate.resolve();
      if (await selection) await vi.waitFor(() => expect(mock.asked).toContain('Missing.'));
    }
    release.resolve();
    await Promise.all([first, second]);
    gate.resolve();
    const accepted = await selection;
    if (accepted) await vi.waitFor(() => expect(runtime.downloadTasks('book').every(t => t.state === 'done')).toBe(true));
    const expected = timing === 'after' ? ['Saved.', 'Missing.'] : ['Missing.'];
    expect(mock.asked).toEqual(earlier ? [] : expected);
    expect(accepted).toBe(!earlier);
    expect(await savedOf('b')).toBe(earlier ? 0 : 2);
    expect((await (mock.repository as OfflineRepository).tasks()).flatMap(t => t.chapters)).toEqual(earlier ? [] : ['b']);
  } finally {
    gate.resolve(); release.resolve();
    cleanup.mockRestore(); read.mockRestore();
  }
});

it('keeps the managed Voice downloading and removes the other Voice including stranded Clips (#586)', async () => {
  await open([{ id: 'one', texts: lines('One', 4) }, { id: 'two', texts: lines('Two', 4) }]);
  // Audio saved under an old bracket setting: no chapter names it, yet it is the Voice's.
  const repository = mock.repository as OfflineRepository;
  await repository.saveClip('book', voice, 'An old <bracketed> line.', { audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp4' }, () => true);
  runtime.enqueue('book', voice, ['one', 'two']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  runtime.enqueue('book', other, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book').find((t) => runtime.sameVoice(t.voice, other))?.state).toBe('done'));
  // The other Voice's next chapter is still out at the Provider.
  mock.hold = true;
  runtime.enqueue('book', other, ['two']);
  await vi.waitFor(() => expect(mock.held.size).toBeGreaterThan(0));
  expect(clipsOf(voice)).toEqual({ rows: 9, files: 9 });
  expect(runtime.occupied('book', voice)).toBe(27);

  await runtime.removeOtherVoiceDownloads('book', other);
  expect(clipsOf(voice)).toEqual({ rows: 0, files: 0 });
  expect(runtime.occupied('book', voice)).toBe(0);
  expect(await shown()).toEqual({ counts: { one: 0, two: 0 }, downloaded: [], manage: [], files: 4 });
  expect(runtime.savedVoices('book')).toEqual([other]);
  // The other Voice keeps its audio, and its Download goes on.
  expect(clipsOf(other)).toEqual({ rows: 4, files: 4 });
  expect(runtime.downloadTasks('book').map((t) => t.voice)).toEqual([other]);
  answerAll();
  mock.hold = false;
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  expect(clipsOf(other)).toEqual({ rows: 8, files: 8 });
  expect(runtime.planOf('book')).not.toBeNull();
});

it('keeps no answer still out at the Provider for a Voice whose audio was all deleted (#306)', async () => {
  await open([{ id: 'one', texts: lines('One', 12) }]);
  mock.hold = true;
  runtime.enqueue('book', voice, ['one']);
  await answerUntil(async () => (await savedOf('one')) >= 6);
  await runtime.removeOtherVoiceDownloads('book', other);
  answerAll();
  expect(await shown()).toEqual({ counts: { one: 0 }, downloaded: [], manage: [], files: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM clips').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM writes').get()).toEqual({ n: 0 });
  expect(runtime.downloadTasks('book')).toEqual([]);
});

it.each(['voice', 'document'] as const)('retains ownership when SQLite refuses a whole %s deletion (#486)', async (scope) => {
  await open([{ id: 'one', texts: ['Saved.'] }]);
  await runtime.startDownload('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const remove = () => scope === 'voice' ? runtime.removeOtherVoiceDownloads('book', other) : runtime.removeDownloads('book');
  db.exec(`CREATE TRIGGER refuse BEFORE UPDATE OF state ON clips WHEN NEW.state='deleting'
    BEGIN SELECT RAISE(ABORT, 'Removal refused'); END`);
  await expect(remove()).rejects.toThrow('Removal refused');
  db.exec('DROP TRIGGER refuse');
  expect((await shown()).manage).toEqual(['one']);
  await launch(settings);
  expect(await shown()).toMatchObject({ downloaded: ['one'], manage: ['one'], files: 1 });
  await remove();
  expect(runtime.downloadTasks('book')).toEqual([]);
  expect(await (mock.repository as OfflineRepository).tasks()).toEqual([]);
  expect(saved('Saved.')).toEqual({ file: false, rows: 0 });
  expect(mock.asked).toEqual(['Saved.']);
});

it('keeps saved Clips and ignores late replies after a refused Voice deletion (#486)', async () => {
  await open([{ id: 'one', texts: lines('One', 6) }]);
  mock.hold = true;
  await runtime.startDownload('book', voice, ['one']);
  await answerUntil(async () => (await savedOf('one')) === 1);
  const { catalog } = mock.repository as OfflineRepository;
  vi.spyOn(catalog, 'beginOtherVoicesRemoval').mockRejectedValueOnce(new Error('Removal refused'));
  await expect(runtime.removeOtherVoiceDownloads('book', other)).rejects.toThrow('Removal refused');
  const sent = [...mock.asked];
  mock.hold = false;
  answerAll();
  expect((await shown()).counts).toEqual({ one: 1 });
  await launch(settings);
  expect(await shown()).toMatchObject({ counts: { one: 1 }, manage: ['one'], files: 1 });
  expect(mock.asked).toEqual(sent);
});

it('drops ownership once deletion is marked even if removing the files fails (#486)', async () => {
  await open([{ id: 'one', texts: ['Saved.'] }]);
  await runtime.startDownload('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const removal = vi.spyOn(files, 'remove').mockRejectedValueOnce(new Error('Cleanup interrupted'));
  try {
    await expect(runtime.removeOtherVoiceDownloads('book', other)).rejects.toThrow('Cleanup interrupted');
    expect(runtime.downloadTasks('book')).toEqual([]);
    expect(await (mock.repository as OfflineRepository).tasks()).toEqual([]);
    expect(await shown()).toMatchObject({ manage: [], files: 1 });
    const reopened = new OfflineRepository((mock.repository as OfflineRepository).catalog, files);
    await reopened.recover();
    await reopened.cleanup;
    expect(saved('Saved.')).toEqual({ file: false, rows: 0 });
    expect(mock.asked).toEqual(['Saved.']);
  } finally { removal.mockRestore(); }
});

it.each(['chapter', 'voice', 'document'] as const)('commits ownership with a %s deletion even if the app stops before cleanup (#540)', async (scope) => {
  await open([{ id: 'a', texts: [SHARED] }, { id: 'b', texts: [SHARED] }]);
  await runtime.startDownload('book', voice, ['a']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const { catalog } = mock.repository as OfflineRepository;
  // Lose the reply to the committed marking transaction. Nothing that would
  // have been written by the runtime afterwards reaches the next launch.
  const interrupt = async (marked: Promise<void>) => {
    await marked;
    throw new Error('Stopped after mark');
  };
  const chapter = catalog.beginDelete.bind(catalog);
  const person = catalog.beginOtherVoicesRemoval.bind(catalog);
  const document = catalog.removeDocument.bind(catalog);
  vi.spyOn(catalog, 'beginDelete').mockImplementationOnce((...args) => interrupt(chapter(...args)));
  vi.spyOn(catalog, 'beginOtherVoicesRemoval').mockImplementationOnce((...args) => interrupt(person(...args)));
  vi.spyOn(catalog, 'removeDocument').mockImplementationOnce((...args) => interrupt(document(...args)));
  const removal = scope === 'chapter' ? runtime.deleteDownloaded('book', voice, ['a'])
    : scope === 'voice' ? runtime.removeOtherVoiceDownloads('book', other) : runtime.removeDownloads('book');
  await expect(removal).rejects.toThrow('Stopped after mark');
  const repository = new OfflineRepository(catalog, files);
  mock.repository = repository;
  await repository.recover();
  await repository.cleanup;
  expect(saved(SHARED)).toEqual({ file: false, rows: 0 });
  expect(await repository.tasks()).toEqual([]);
  if (scope === 'document') return; // The whole plan was removed as well.
  await launch(settings);
  await runtime.startDownload('book', voice, ['b']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  expect(await shown()).toMatchObject({ downloaded: ['b'], manage: ['b'], files: 1 });
});

it('rolls deletion back with a refused ownership change and keeps the shared Clip manageable (#540)', async () => {
  await open([{ id: 'a', texts: [SHARED, 'Only A.'] }, { id: 'b', texts: [SHARED] }]);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  db.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON state WHEN NEW.name='tasks' AND
    NOT EXISTS (SELECT 1 FROM json_each(NEW.value, '$[0].ownedChapters') WHERE value='a')
    BEGIN SELECT RAISE(ABORT, 'Ownership refused'); END`);
  await expect(runtime.deleteDownloaded('book', voice, ['a'])).rejects.toThrow('Ownership refused');
  db.exec('DROP TRIGGER refuse');
  const repository = new OfflineRepository((mock.repository as OfflineRepository).catalog, files);
  mock.repository = repository;
  await repository.recover();
  await repository.cleanup;
  await launch(settings);
  expect(await shown()).toMatchObject({ downloaded: ['a', 'b'], manage: ['a', 'b'], files: 2 });
  await runtime.deleteDownloaded('book', voice, ['a']);
  expect(await shown()).toMatchObject({ downloaded: ['b'], manage: ['b'], files: 1 });
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
});

it('keeps a new chapter chosen while the earlier ownership removal commits (#540)', async () => {
  await open([{ id: 'a', texts: ['First.'] }, { id: 'b', texts: ['New.'] }]);
  await runtime.startDownload('book', voice, ['a']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const { catalog } = mock.repository as OfflineRepository;
  const mark = catalog.beginDelete.bind(catalog);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(catalog, 'beginDelete').mockImplementationOnce(async (...args) => {
    started.resolve();
    await release.promise;
    return mark(...args);
  });
  const removing = runtime.deleteDownloaded('book', voice, ['a']);
  try {
    await started.promise;
    await runtime.startDownload('book', voice, ['b']);
  } finally { release.resolve(); }
  await removing;
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  await launch(settings);
  expect(await shown()).toMatchObject({ downloaded: ['b'], manage: ['b'], files: 1 });
  expect(mock.asked).toEqual(['First.', 'New.']);
});

it('keeps a refused chapter deletion manageable across relaunch, then deletes it on retry (#462)', async () => {
  await open([{ id: 'keep', texts: [SHARED] }, { id: 'remove', texts: [SHARED, 'Only here.'] }]);
  await runtime.startDownload('book', voice, ['keep', 'remove']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const repository = mock.repository as OfflineRepository;
  vi.spyOn(repository.catalog, 'beginDelete').mockRejectedValueOnce(new Error('SQLite busy'));
  await expect(runtime.deleteDownloaded('book', voice, ['remove'])).rejects.toThrow('SQLite busy');
  expect((await shown()).manage).toEqual(['keep', 'remove']);
  await launch(settings);
  expect((await shown()).downloaded).toEqual(['keep', 'remove']);
  await runtime.deleteDownloaded('book', voice, ['remove']);
  expect((await shown()).manage).toEqual(['keep']);
  expect(saved(SHARED)).toEqual({ file: true, rows: 1 });
  expect(saved('Only here.')).toEqual({ file: false, rows: 0 });
});

it('recovers both chapters after an interrupted bracket change and return to the original setting (#463)', async () => {
  await open([{ id: 'a', texts: ['The [first] example.'] }, { id: 'b', texts: ['The [second] example.'] }]);
  await runtime.startDownload('book', voice, ['a', 'b']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  mock.asked = [];
  const { catalog } = mock.repository as OfflineRepository;
  const real = catalog.rekeyChapter.bind(catalog);
  const refuse = vi.spyOn(catalog, 'rekeyChapter').mockImplementation(async (...args) => {
    if (args[1] === 'b') throw new Error('Refused second chapter');
    return real(...args);
  });
  runtime.configureDownloads({ ...settings, stripBrackets: false });
  await vi.waitFor(() => expect(runtime.downloadError()).toContain('Refused second chapter'));
  refuse.mockRestore();
  await launch(settings);
  expect(await shown()).toMatchObject({ downloaded: ['a', 'b'], manage: ['a', 'b'], files: 2 });
  expect(mock.asked).toEqual([]);
});

it('removes a shared clip after both chapters are deleted concurrently (#462)', async () => {
  await open([{ id: 'one', texts: [SHARED] }, { id: 'two', texts: [SHARED] }]);
  await runtime.startDownload('book', voice, ['one', 'two']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  await Promise.all(['one', 'two'].map((id) => runtime.deleteDownloaded('book', voice, [id])));
  await launch(settings);
  expect(await shown()).toMatchObject({ manage: [], files: 0 });
  expect(saved(SHARED)).toEqual({ file: false, rows: 0 });
});

it('repairs a legacy catalogue whose bracket stamp survived a partial rewrite (#463)', async () => {
  const text = 'The [old] example.';
  await open([{ id: 'one', texts: [text] }]);
  await runtime.startDownload('book', voice, ['one']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  const { catalog } = mock.repository as OfflineRepository;
  const document = audioAddress('book', voice, text).document;
  await catalog.rekeyChapter(document, 'one', [text], [audioKey(text)]);
  await catalog.recordSpeechKeying(JSON.stringify([true, settings.bracketPairs]));
  mock.asked = [];
  await launch(settings);
  expect((await shown()).manage).toEqual(['one']);
  expect(mock.asked).toEqual([]);
});
