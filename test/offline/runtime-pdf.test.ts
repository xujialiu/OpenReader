import { setImmediate } from 'node:timers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import type { SynthesisResult } from '../../src/core/providers/types';
import type { AudioAddress, StoredAudio } from '../../src/offline/catalog';
import { audioAddress, documentKey } from '../../src/offline/catalog-keys';
import type { NarrationPlan } from '../../src/offline/model';
import { pdfPlan } from '../../src/offline/pdf-plan';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { testCatalog } from './sqlite';

// Host boundary around the real scheduler, splitter, repository and SQLite.
const mock = vi.hoisted(() => ({
  repository: null as OfflineRepository | null,
  read: vi.fn<() => Promise<NarrationPlan>>(), epub: vi.fn(),
  send: vi.fn<(text: string) => Promise<SynthesisResult>>(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener: () => ({ remove() {} }), submitContinued: async () => false, endBackground: async () => {},
} }));
vi.mock('../../src/app/library', () => ({ documentFile: mock.epub }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'found', secret: 'test-key' }),
  readGatewayHeaders: async () => ({ outcome: 'found', secret: '' }),
}));
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: () => ({ id: 'speechify', capabilities: { wordTimestamps: false }, synthesize: mock.send }),
}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => mock.repository }));
vi.mock('../../src/offline/pdf-plan', async original => ({
  ...await original<typeof import('../../src/offline/pdf-plan')>(), readPdfPlan: mock.read,
}));

const id = 'sha256:' + 'a'.repeat(64);
const voice = { provider: 'speechify' as const, voice: 'reader', label: 'Reader' };
const clip: SynthesisResult = { audio: 'encoded', bytes: new Uint8Array([1]), mediaType: 'audio/mp4' };
const disk = new Map<string, StoredAudio>();
const key = (a: AudioAddress) => `${a.document}/${a.voice}/${a.key}`;
const write = vi.fn<AudioFiles['write']>(async (document, voice, text) => {
  const address = audioAddress(document, voice, text);
  disk.set(key(address), { ...address, path: address.key, format: 'encoded', size: 1 });
  return true;
});
const files: AudioFiles = {
  write, lookup: async a => disk.get(key(a)) ?? null, present: async a => disk.has(key(a)),
  read: async a => disk.has(key(a)) ? clip : null, remove: async a => { disk.delete(key(a)); },
  cleanTemporary: async () => {}, removeDocumentFiles: async () => {},
};
function plan(texts = ['First. Across', 'pages. Last.', '...']) {
  return pdfPlan({
    runs: texts.map((text, page) => [{ page, start: 0, end: text.length, offset: 0 }]),
    language: 'en', anchors: new Map(), pages: texts.map((_, i) => [i]),
    blocks: texts.map((text, i) => ({
      text, section: 'document.pdf', sectionIndex: 0, role: 'paragraph', id: `b${i}`, cfi: `pdf:1:${i}:0`,
    })),
    source: { outline: [], pages: texts.map(text => ({ text, label: '', width: 500, height: 700, lines: [] })) },
  }, () => { throw new Error('Single-page Block'); });
}
let store: ReturnType<typeof testCatalog>;
let runtime: typeof import('../../src/offline/runtime');
let stop: (() => void) | undefined;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const until = (check: () => void) => vi.waitFor(check, { interval: 2 });
async function launch() {
  stop?.();
  await tick();
  vi.resetModules();
  runtime = await import('../../src/offline/runtime');
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  runtime.configureDownloads({
    ...DEFAULT_SETTINGS, provider: voice.provider, enabledProviders: [voice.provider], voice: voice.voice,
    sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: 4 },
  });
  stop = runtime.startDownloads();
  await until(() => expect(runtime.downloadsReady()).toBe(true));
}
async function open() {
  runtime.nameDocuments([{ id, title: 'Report', format: 'pdf' }]);
  runtime.requestProgress(id, voice);
  runtime.requestPlan(id, 'Report');
  await until(() => expect(runtime.indexingState(id)).toBeUndefined());
  await until(() => expect(runtime.chapterProgress(id, voice).size).toBe(3));
}
const done = () => until(() => expect(runtime.downloadTasks(id)[0]?.state).toBe('done'));
const progress = (page: number) => runtime.chapterProgress(id, voice).get(`pdf:p${page}`);

beforeEach(async () => {
  disk.clear();
  write.mockClear();
  mock.epub.mockReset();
  mock.read.mockReset().mockResolvedValue(plan());
  mock.send.mockReset().mockResolvedValue(clip);
  store = testCatalog();
  await store.catalog.initialize();
  mock.repository = new OfflineRepository(store.catalog, files);
  await mock.repository.recover();
  await launch();
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await tick();
  store.close();
  expect(mock.epub).not.toHaveBeenCalled();
  expect(runtime.indexDocument()).toBeNull();
  expect(runtime.preparationRequest()).toBeNull();
});

it('commits a shared Clip once while pages overlap, and retains it until its last page is deleted', async () => {
  await open();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  mock.send.mockImplementation(async text => { if (text === 'Across pages.') await pending; return clip; });
  await runtime.enqueue(id, voice, ['pdf:p1', 'pdf:p0']);
  await until(() => expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['First.', 'Across pages.', 'Last.']));
  release();
  await done();
  expect(write).toHaveBeenCalledTimes(3);
  await until(() => expect([progress(0)?.count, progress(1)?.count, progress(2)?.count]).toEqual([2, 2, 0]));
  expect(progress(2)?.complete).toBe(false);
  await runtime.deleteDownloaded(id, voice, ['pdf:p0']);
  await until(() => expect(progress(0)?.complete).toBe(false));
  expect(progress(1)?.complete).toBe(true);
  expect(disk.size).toBe(2);
  expect(await mock.repository!.hasClip(id, voice, 'Across pages.')).toBe(true);
  await runtime.deleteDownloaded(id, voice, ['pdf:p1']);
  expect(disk.size).toBe(0);
});

it('persists the rest of a PDF chapter after a refusal and fills just the gap after relaunch (#901)', async () => {
  const { SynthesisError } = await import('../../src/core/providers/errors');
  const sentences = ['Missing.', 'Second.', 'Third.', 'Fourth.', 'Fifth.', 'Sixth.'];
  mock.read.mockResolvedValue(plan([sentences.join(' '), 'Next page.', '...']));
  await open();
  mock.send.mockRejectedValueOnce(new SynthesisError('unknown', 'Refused.'));
  await runtime.enqueue(id, voice, ['pdf:p0', 'pdf:p1']);
  await done();
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual([...sentences, 'Next page.']);
  await launch();
  await open();
  expect(progress(0)).toMatchObject({ count: 5, complete: false });
  expect(progress(1)).toMatchObject({ count: 1, complete: true });
  const [task] = runtime.downloadTasks(id);
  expect(task.failed).toEqual(['pdf:p0']);
  mock.send.mockClear();
  runtime.toggleTask(task);
  await done();
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['Missing.']);
  await until(() => expect(progress(0)).toMatchObject({ count: 6, complete: true }));
  expect(task.failed).toEqual([]);
});

it('resumes a page-only selection from the saved PDF plan before Library metadata arrives', async () => {
  await open();
  await store.catalog.saveTasks([{
    id: 'paper', document: id, voice, chapters: ['pdf:p1'], state: 'interrupted', failed: [], error: null,
  }]);
  await launch();
  await done();
  expect(mock.read).toHaveBeenCalledTimes(1);
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['Across pages.', 'Last.']);
  await open();
  expect(progress(0)?.count).toBe(0);
  expect(progress(1)?.complete).toBe(true);
});

it('Rechecks a saved PDF before the Library loads, preserving holds through another restart', async () => {
  await open();
  await runtime.enqueue(id, voice, ['pdf:p0']);
  await done();
  mock.send.mockClear();
  mock.read.mockResolvedValue(plan(['Changed. Across', 'pages. Last.', '...']));
  await store.catalog.recordSegmentation(SEGMENTATION - 1);
  await launch();
  await until(() => expect(runtime.downloadTasks(id)[0].recheckHeld).toEqual(['pdf:p0']));
  expect(mock.read).toHaveBeenCalledTimes(2);
  await launch();
  await open();
  expect(progress(0)).toMatchObject({ complete: false, count: 1 });
  expect(runtime.downloadTasks(id)[0].recheckHeld).toEqual(['pdf:p0']);
  expect(mock.send).not.toHaveBeenCalled();
  await runtime.enqueue(id, voice, ['pdf:p0']);
  await done();
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['Changed.']);
});

it('prepares revised sentences before continuing an unfinished Download with no saved Clips', async () => {
  await open();
  await store.catalog.saveTasks([{
    id: 'paper', document: id, voice, chapters: ['pdf:p1'], state: 'downloading', failed: [], error: null,
  }]);
  mock.read.mockResolvedValue(plan(['First. Across', 'pages. Revised.', '...']));
  await store.catalog.recordSegmentation(SEGMENTATION - 1);
  await launch();
  await done();
  expect(mock.read).toHaveBeenCalledTimes(2);
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['Across pages.', 'Revised.']);
  expect((await mock.repository!.chapter(id, 'pdf:p1'))?.recheck).toBe(false);
});

it('retains the last check on failed extraction and retries on reopening Download', async () => {
  await open();
  await runtime.enqueue(id, voice, ['pdf:p0']);
  await done();
  mock.send.mockClear();
  mock.read.mockRejectedValueOnce(new Error('Unavailable PDF'));
  await store.catalog.recordSegmentation(SEGMENTATION - 1);
  await launch();
  await until(() => expect(mock.read).toHaveBeenCalledTimes(2));
  await tick();
  expect((await mock.repository!.chapter(id, 'pdf:p0'))?.recheck).toBe(true);
  expect((await mock.repository!.progress(id, voice))[0].complete).toBe(true);
  await open();
  expect(mock.read).toHaveBeenCalledTimes(3);
  expect(progress(0)?.complete).toBe(true);
  expect(runtime.planOf(id)?.chapters[0].recheck).toBe(false);
  expect(mock.send).not.toHaveBeenCalled();
});

it('replaces a stale layout with no saved audio, including a previously empty page', async () => {
  await open();
  await store.connection.runAsync(`UPDATE plans SET sections=json_set(sections,'$[0].pdfRevision',0) WHERE document=?`, documentKey(id));
  await store.catalog.initialize();
  mock.read.mockResolvedValue(plan(['First. Across', 'pages. Last.', 'More.']));
  await launch();
  await open();
  expect(runtime.planOf(id)?.chapters[2]).toMatchObject({ prepared: true, recheck: false, textCount: 1 });
  expect(mock.send).not.toHaveBeenCalled();
});

it('rolls back a failed initial save and retries without exposing a partial plan', async () => {
  runtime.nameDocuments([{ id, title: 'Report', format: 'pdf' }]);
  await store.connection.execAsync(`CREATE TRIGGER refuse BEFORE INSERT ON memberships BEGIN SELECT RAISE(ABORT,'disk full'); END`);
  runtime.requestPlan(id, 'Report');
  await until(() => expect(runtime.indexingState(id)?.state).toBe('failed'));
  expect(await mock.repository!.plan(id)).toBeNull();
  await store.connection.execAsync('DROP TRIGGER refuse');
  await open();
  expect(runtime.planOf(id)?.preparedSections).toEqual([0]);
});

it('resumes only missing PDF entries, keeping old Clip keys and page-number timings on cold launch (#900)', async () => {
  const dots = '\uE020'.repeat(68);
  const earlier = 'Opening ' + dots + ' 18';
  const missing = 'Classification' + dots + '430';
  const prepared = plan();
  prepared.chapters[0].texts = [earlier, missing];
  mock.read.mockResolvedValue(prepared);
  await open();
  const repository = mock.repository!;
  await repository.saveClip(id, voice, earlier, clip, () => true);
  // A previous spelling of the title cannot count for the corrected one.
  await repository.saveClip(id, voice, missing.replace('fi', '\uE01E'), clip, () => true);
  await store.catalog.saveTasks([{
    id: 'paper', document: id, voice, chapters: ['pdf:p0'], state: 'paused', paused: ['pdf:p0'], failed: [], error: null,
  }]);
  write.mockClear();
  const page = { charStart: 15, charEnd: 18, start: 1, end: 2 };
  mock.send.mockResolvedValue({ ...clip, timestamps: [page] });
  await launch();
  expect(mock.send).not.toHaveBeenCalled();
  runtime.toggleChapter(runtime.downloadTasks(id)[0], 'pdf:p0');
  await done();
  expect(mock.send.mock.calls.map(([text]) => text)).toEqual(['Classification 430']);
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][2]).toBe(missing);
  expect(write.mock.calls[0][3].timestamps).toEqual([{ ...page, charStart: missing.length - 3, charEnd: missing.length }]);
  expect(page.charStart).toBe(15);
  await launch();
  await open();
  expect(progress(0)).toMatchObject({ count: 2, complete: true });
  expect(mock.send).toHaveBeenCalledOnce();
});
