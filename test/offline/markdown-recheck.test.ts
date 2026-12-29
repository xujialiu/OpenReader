import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { documentKey, voiceKey } from '../../src/offline/catalog-keys';
import { navigationPlan } from '../../src/offline/model';
import { OfflineRepository } from '../../src/offline/repository';
import { createRechecks } from '../../src/offline/rechecks';
import { testCatalog } from './sqlite';

const mock = vi.hoisted(() => ({ provider: vi.fn(), open: vi.fn() }));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener: () => ({ remove() {} }), beginBackground: async () => true, endBackground: async () => {},
} }));
vi.mock('../../src/app/library', () => ({ documentFile: vi.fn() }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: vi.fn(), readGatewayHeaders: vi.fn() }));
vi.mock('../../src/core/providers/factory', () => ({ createProvider: mock.provider }));
vi.mock('../../src/offline/database', () => ({ offlineRepository: mock.open }));

const document = 'paper';
const key = documentKey(document);
const voice = { provider: 'azure' as const, voice: 'A', label: 'A' };
const speaker = voiceKey(voice);
const chapter = { id: 'nav.0', title: 'Title', section: 0, fragment: '', parent: null, depth: 0 };
const navigation = { sections: [{ path: 'EPUB/part-1.xhtml', href: 'part-1.xhtml' }], chapters: [chapter] };
const plan = navigationPlan(navigation);
const holds = [{ document: key, voice: speaker, chapters: [chapter.id] }];
let store: ReturnType<typeof testCatalog>;
let repository: OfflineRepository;
beforeEach(async () => {
  store = testCatalog();
  const { catalog } = store;
  await catalog.initialize();
  await catalog.prepareAgain(BLOCK_WALK, SEGMENTATION);
  repository = new OfflineRepository(catalog, {
    lookup: vi.fn(), read: vi.fn(), present: async () => true, write: vi.fn(),
    remove: vi.fn(), removeDocumentFiles: vi.fn(), cleanTemporary: vi.fn(),
  });
  mock.open.mockResolvedValue(repository);
  await repository.savePlan(document, plan, true);
  await repository.saveSection(document, 0, [{ ...chapter, texts: ['One.', 'Two.'] }]);
  await repository.savePlan('other', plan);
  await repository.saveSection('other', 0, [{ ...chapter, texts: ['Other.'] }]);
  await catalog.rememberVoice(key, speaker, voice);
  const [membership] = await store.connection.getAllAsync<{ clip_key: string }>(
    'SELECT clip_key FROM memberships WHERE document=? AND ordinal=0', key);
  await catalog.beginWrite(key, speaker, membership.clip_key);
  await catalog.commitWrite({ document: key, voice: speaker, key: membership.clip_key, path: 'audio', format: 'encoded', size: 4 });
});
afterEach(() => {
  store.close();
  vi.useRealTimers();
});

it('retains Clips and rolls back Recheck and holds on a failed publication', async () => {
  const { catalog } = store;
  await expect(catalog.replaceMarkdownCopy(key, document, plan, holds, () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
  expect(await catalog.recheckSections()).toEqual([]);
  expect(await catalog.recheckHolds(key, speaker)).toEqual([]);
  expect((await catalog.progress(key, speaker))[0].count).toBe(1);
  const publish = vi.fn();
  await expect(catalog.replaceMarkdownCopy(key, document, { ...plan, sections: [] }, holds, publish)).rejects.toThrow(/Contents/);
  expect(publish).not.toHaveBeenCalled();
  expect((await repository.plan(document))?.chapters[0].recheck).toBe(false);
});

it('discards incompatible metadata only when there is no selection or saved audio', async () => {
  const publish = vi.fn();
  await store.catalog.replaceMarkdownCopy(documentKey('other'), 'other', { ...plan, sections: [] }, [], publish);
  expect(publish).toHaveBeenCalledOnce();
  expect(await repository.plan('other')).toBeNull();
  expect(await repository.plan(document)).not.toBeNull();
});

it.each([false, true])('resolves an interrupted SQLite commit from the surviving archive (updated = %s)', async updated => {
  const { catalog, connection } = store;
  const transaction = connection.withExclusiveTransactionAsync.bind(connection);
  const publish = vi.fn();
  vi.spyOn(connection, 'withExclusiveTransactionAsync').mockImplementationOnce(transaction)
    .mockImplementationOnce(run => transaction(async tx => {
      await run(tx);
      throw new Error('interrupted');
    }));
  await expect(catalog.replaceMarkdownCopy(key, document, plan, holds, publish)).rejects.toThrow('interrupted');
  expect(publish).toHaveBeenCalledOnce();
  expect(await catalog.recheckSections()).toEqual([]);
  const current = vi.fn(async () => updated ? plan : null);
  await catalog.recoverMarkdownUpdates(current);
  await catalog.recoverMarkdownUpdates(current);
  expect(current).toHaveBeenCalledExactlyOnceWith(document);
  expect(await catalog.recheckSections()).toEqual(updated ? [{ document: key, section: 0 }] : []);
  expect(await catalog.recheckHolds(key, speaker)).toEqual(updated ? [chapter.id] : []);
  expect((await catalog.progress(key, speaker))[0].count).toBe(1);
});

it('makes a previously silent section selectable without preparing speech', async () => {
  await repository.saveSection('other', 0, [{ ...chapter, texts: [] }]);
  await store.catalog.replaceMarkdownCopy(documentKey('other'), 'other', plan, [], vi.fn());
  expect((await repository.plan('other'))?.chapters[0]).toMatchObject({ prepared: false, recheck: false });
  expect(await store.catalog.recheckSections()).toEqual([]);
});

it('reloads a cached plan and Rechecks a partial Download without requesting speech', async () => {
  const runtime = await import('../../src/offline/runtime');
  const { catalog } = store;
  await catalog.saveTasks([{ document, id: 'task', chapters: [chapter.id], state: 'paused', failed: [], voice, error: null }]);
  runtime.configureDownloads(DEFAULT_SETTINGS);
  runtime.nameDocuments([{ id: document, title: 'Title', format: 'md' }]);
  const stop = runtime.startDownloads();
  try {
    await vi.waitFor(() => expect(runtime.downloadsReady()).toBe(true));
    runtime.requestPlan(document, 'Title');
    await vi.waitFor(() => expect(runtime.planOf(document)).toBeTruthy());
    const publish = vi.fn();
    runtime.prioritizeRecheck(document);
    await expect(runtime.recheckMarkdownCopy(document, navigation, publish)).rejects.toThrow(/leave the Reader/);
    runtime.prioritizeRecheck(null);
    const [task] = runtime.downloadTasks(document);
    task.state = 'waiting';
    await expect(runtime.recheckMarkdownCopy(document, navigation, publish)).rejects.toThrow(/pause the Download/);
    task.state = 'paused';
    expect(publish).not.toHaveBeenCalled();
    await runtime.recheckMarkdownCopy(document, navigation, publish);
    expect(publish).toHaveBeenCalledOnce();
    expect(await catalog.recheckSections()).toEqual([{ document: key, section: 0 }]);
    expect(task.recheckHeld).toEqual([chapter.id]);
    await vi.waitFor(() => expect(runtime.preparationRequest()?.document).toBe(document));
    expect(runtime.planOf(document)?.chapters[0].recheck).toBe(true);
    runtime.finishPreparation(runtime.preparationRequest()!.token, [{ ...chapter, texts: ['One.', 'New.'] }]);
    await vi.waitFor(() => expect(runtime.preparationRequest()).toBeNull());
    expect((await repository.plan(document))?.chapters[0].recheck).toBe(false);
    expect(await catalog.recheckHolds(key, speaker)).toEqual([chapter.id]);
    expect((await catalog.progress(key, speaker))[0]).toMatchObject({ count: 1, complete: false });
    expect(mock.provider).not.toHaveBeenCalled();
  } finally { stop(); }
});

it('does not lose the update when an older Recheck query is still in flight', async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const sections = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([]); }))
    .mockResolvedValue([{ document, section: 0 }]);
  const prepare = vi.fn();
  const runner = createRechecks({ sections, prepare, allowed: () => true, order: () => [], current: () => null, failed: vi.fn() });
  runner.start();
  await vi.advanceTimersByTimeAsync(25);
  runner.retry();
  release();
  await vi.advanceTimersByTimeAsync(30);
  expect(prepare).toHaveBeenCalledWith({ document, section: 0 });
  runner.stop();
});
