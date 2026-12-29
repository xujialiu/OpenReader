import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, selectSavedVoice, selectVoice, type AppSettings } from '../../src/app/settings';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
import type { ProviderId, SynthesisResult } from '../../src/core/providers/types';
import { audioAddress, audioKey, voiceKey } from '../../src/offline/catalog-keys';
import type { StoredAudio } from '../../src/offline/catalog';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import type { OfflineVoice } from '../../src/offline/model';
import { narrationIdentity } from '../../src/offline/narration-voice';
import { speechKeying } from '../../src/offline/speech';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { testCatalog } from './sqlite';

const mock = vi.hoisted(() => ({
  repository: null as OfflineRepository | null,
  synthesize: vi.fn<(model: string, text: string) => Promise<SynthesisResult>>(),
}));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' } }));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  addListener: () => ({ remove() {} }), beginBackground: async () => true, endBackground: async () => {},
} }));
vi.mock('../../src/app/library', () => ({ documentFile: () => { throw new Error('Already prepared'); } }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: async () => ({ outcome: 'found', secret: 'test-only' }), readGatewayHeaders: async () => ({ outcome: 'found', secret: '' }) }));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => mock.repository! }));
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: (id: ProviderId, configuration: { fish: { model: string } }) => ({
    id, capabilities: { wordTimestamps: false }, listVoices: async () => [],
    synthesize: (text: string, options: { voice: string }) => mock.synthesize(
      id === 'openrouter' ? options.voice : id === 'fish' ? configuration.fish.model : id, text),
  }),
}));
const FREE = 's2.1-pro-free';
const voice: OfflineVoice = { provider: 'fish', voice: 'en/A', label: 'A long Voice name' };
const paid = { ...voice, model: 'drama-3' };
const settings = (model = FREE): AppSettings => ({ ...DEFAULT_SETTINGS, provider: 'fish', voice: voice.voice,
  enabledProviders: ['fish', 'speechify'], fish: { ...DEFAULT_SETTINGS.fish, model },
  sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, fish: 1 },
});
const clip = (model: string): SynthesisResult => ({ audio: 'encoded', bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mp3', note: model });
const options = { voice: voice.voice, signal: new AbortController().signal };
let close = () => {};
let stop = () => {};
beforeEach(() => { vi.resetModules(); mock.synthesize.mockReset().mockImplementation(async (model) => clip(model)); });
afterEach(() => { stop(); close(); });

async function fixture(initial = settings()) {
  const database = testCatalog();
  close = database.close;
  const { catalog } = database;
  await catalog.initialize();
  await catalog.recordSpeechKeying(speechKeying(settings()));
  await catalog.recordWalk(BLOCK_WALK);
  await catalog.recordSegmentation(SEGMENTATION);
  const audio = new Map<string, { row: StoredAudio; clip: SynthesisResult }>();
  const addressKey = (address: { document: string; voice: string; key: string }) => JSON.stringify([address.document, address.voice, address.key]);
  const files: AudioFiles = {
    lookup: async (address) => audio.get(addressKey(address))?.row ?? null,
    present: async (row) => audio.has(addressKey(row)),
    read: async (row) => audio.get(addressKey(row))?.clip ?? null,
    write: async (document, voice, text, result, wanted) => {
      if (!wanted()) return false;
      const address = audioAddress(document, voice, text);
      audio.set(addressKey(address), { row: { ...address, size: 3, format: 'encoded', path: 'test-audio' }, clip: result });
      return true;
    },
    remove: async (address) => { audio.delete(addressKey(address)); },
    cleanTemporary: async () => {},
    removeDocumentFiles: async (document) => { for (const [key, item] of audio) if (item.row.document === document) audio.delete(key); },
  };
  const repository = new OfflineRepository(catalog, files);
  mock.repository = repository;
  for (const document of ['book', 'other']) {
    const chapter = { id: 'a', title: 'A', depth: 0, parent: null, section: 0, texts: ['One.', 'Two.'], prepared: true };
    await repository.savePlan(document, { version: 2, sections: [{ href: 'a.xhtml', path: 'a.xhtml' }], chapters: [{ ...chapter, texts: [], prepared: false }] });
    await repository.saveSection(document, 0, [chapter], audioKey);
  }
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  const runtime = await import('../../src/offline/runtime');
  runtime.configureDownloads(initial);
  return { ...database, repository, runtime, audio, files };
}
async function start(runtime: typeof import('../../src/offline/runtime')) {
  stop = runtime.startDownloads();
  await vi.waitFor(() => expect(runtime.downloadsReady()).toBe(true));
}

const routerModel = 'fish-audio/s2-pro';
const routerFree = routerModel + ':free';
const speaker = 'b'.repeat(32);
const routerVoice = (model: string, id = speaker): OfflineVoice => ({
  provider: 'openrouter', voice: openRouterVoiceId(model, id), label: 'Sarah',
});
const freeSarah = routerVoice(routerFree);
const paidSarah = routerVoice(routerModel);
const routerSettings = selectVoice({ ...settings(), enabledProviders: ['fish', 'speechify', 'openrouter'] }, 'openrouter', freeSarah.voice);
const paidSettings = selectVoice(routerSettings, 'openrouter', paidSarah.voice);

it('isolates OpenRouter flights and cached Clips by pair, regardless of the configured Model or Voice sources (#899)', async () => {
  const { runtime } = await fixture(routerSettings);
  const edited = { ...routerSettings, openrouter: { ...routerSettings.openrouter, model: routerModel,
    sources: { [routerFree]: { includeOfficial: false, includeManual: false, voices: '' } } } };
  const read = (current: AppSettings) => runtime.offlineProvider('book', current)
    .synthesize('Same words.', { ...options, voice: current.voice });
  const [free, same, other] = await Promise.all([read(routerSettings), read(edited), read(paidSettings)]);
  expect(same).toBe(free);
  expect(free.note).toBe(freeSarah.voice);
  expect(other.note).toBe(paidSarah.voice);
  expect(await read(edited)).toBe(free);
  expect(mock.synthesize).toHaveBeenCalledTimes(2);
});

it('keeps OpenRouter Consent separate from Fish Audio and retires a pending Download on a switch away and back (#899)', async () => {
  const { runtime } = await fixture(routerSettings);
  await start(runtime);
  const answer = Promise.withResolvers<boolean>();
  const ask = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockReturnValueOnce(answer.promise);
  (await import('../../src/app/consent')).configureConsent({ kept: key => key === 'provider:fish', keep: () => {}, ask });
  const provider = runtime.offlineProvider('book', routerSettings);
  await expect(provider.ensureConsent!('One.', { voice: freeSarah.voice })).rejects.toMatchObject({ kind: 'declined' });
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ key: 'provider:openrouter', name: 'OpenRouter', withKey: true }));
  const pending = runtime.startDownload('book', freeSarah, ['a']);
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  runtime.configureDownloads(paidSettings);
  runtime.configureDownloads(routerSettings);
  answer.resolve(true);
  expect(await pending).toBe(false);
  expect(runtime.downloadTasks('book')).toEqual([]);
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it.each(['other Model', 'away and back'])('persists a launch-time OpenRouter pause, %s (#899)', async scenario => {
  const { runtime, catalog, repository } = await fixture(scenario === 'other Model' ? paidSettings : routerSettings);
  await catalog.saveTasks([
    { id: 'old', document: 'book', voice: freeSarah, chapters: ['a'], state: 'downloading', error: null, failed: [] },
    { id: 'blocked', document: 'other', voice: freeSarah, chapters: ['a'], state: 'blocked', error: 'No credit', failed: [] },
  ]);
  const gate = Promise.withResolvers<void>();
  const load = vi.spyOn(repository, 'tasks').mockImplementationOnce(async () => { await gate.promise; return (await catalog.readTasks())!; });
  const ready = start(runtime);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  if (scenario === 'away and back') {
    runtime.configureDownloads(paidSettings);
    runtime.configureDownloads(routerSettings);
  }
  gate.resolve();
  await ready;
  expect(runtime.downloadTasks('book')[0].state).toBe('paused');
  expect(runtime.downloadTasks('other')[0].state).toBe('paused');
  expect((await catalog.readTasks())?.[0]).toMatchObject({ state: 'paused', voice: freeSarah });
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it.each(['pending', 'refused'])('removes earlier Downloads with a %s launch read (#1039)', async phase => {
  const { runtime, catalog, repository } = await fixture();
  const paused = { chapters: ['a'], state: 'paused' as const, paused: ['a'], voice, failed: [], error: null };
  const other = { ...paused, id: 'kept', document: 'other' };
  await catalog.saveTasks([{ ...paused, id: 'removed', document: 'book', state: 'queued', paused: [] }, other]);
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  const gate = Promise.withResolvers<void>();
  const load = vi.spyOn(repository, 'tasks').mockImplementationOnce(async () => {
    const saved = await catalog.readTasks();
    if (phase === 'refused') throw new Error('Read refused');
    await gate.promise;
    return saved!;
  });
  stop = runtime.startDownloads();
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  if (phase === 'refused') await vi.waitFor(() => expect(runtime.downloadError()).toContain('Read refused'));
  await runtime.requestInventory('book');
  const removing = runtime.removeDownloads('book');
  gate.resolve();
  await removing;
  expect(await repository.plan('book')).toBeNull();
  expect(await repository.inventory('book')).toEqual([]);
  expect((await catalog.readTasks())?.map(t => t.id)).toEqual(['kept']);
  expect(runtime.downloadTasks('book')).toEqual([]);
  stop();
  vi.resetModules();
  const reopened = await import('../../src/offline/runtime');
  reopened.configureDownloads(settings());
  await start(reopened);
  expect(reopened.downloadTasks('book')).toEqual([]);
  expect(reopened.downloadTasks('other')).toMatchObject([other]);
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it.each(['pending', 'unreadable', 'cancelled'])('respects a replacement write during an older cleanup, state=%s (#1053)', async phase => {
  const { runtime, catalog, repository, files, audio } = await fixture(settings(paid.model));
  for (const text of ['One.', 'Two.']) await repository.saveClip('book', paid, text, clip('old'), () => true);
  const document = audioAddress('book', paid, 'One.').document;
  await catalog.beginDelete(document, voiceKey(paid), ['a'], []);
  const gate = Promise.withResolvers<void>();
  const sweep = catalog.deletionDocuments.bind(catalog);
  vi.spyOn(catalog, 'deletionDocuments').mockImplementationOnce(async () => {
    await gate.promise;
    return sweep();
  });
  await repository.recover();
  try {
    await start(runtime);
    vi.spyOn(catalog, 'commitWrite').mockRejectedValueOnce(new Error('Commit refused'));
    await runtime.startDownload('book', paid, ['a']);
    await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]).toMatchObject({ state: 'blocked', error: 'Commit refused' }));
    expect(mock.synthesize.mock.calls).toEqual([[paid.model, 'One.']]);
    expect(await catalog.pendingWrites()).toMatchObject([{ cancelled: 0 }]);
    if (phase === 'cancelled') await catalog.beginDelete(document, voiceKey(paid), ['a'], []);
  } finally {
    gate.resolve();
    await repository.cleanup;
  }
  stop();
  expect(audio.size).toBe(phase === 'cancelled' ? 0 : 1);
  const reopened = new OfflineRepository(catalog, files);
  if (phase === 'unreadable') vi.spyOn(files, 'lookup').mockRejectedValueOnce(new Error('Read refused'));
  await reopened.recover();
  await reopened.cleanup;
  if (phase === 'cancelled') {
    expect(audio.size).toBe(0);
    expect(await reopened.hasClip('book', paid, 'One.')).toBe(false);
    return;
  }
  vi.resetModules();
  mock.repository = reopened;
  const restarted = await import('../../src/offline/runtime');
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  restarted.configureDownloads(settings(paid.model));
  await start(restarted);
  const [task] = restarted.downloadTasks('book');
  restarted.toggleTask(task);
  await vi.waitFor(() => expect(task.state).toBe('done'));
  expect(mock.synthesize.mock.calls).toEqual([[paid.model, 'One.'], [paid.model, 'Two.']]);
  expect((await reopened.readClip('book', paid, 'One.')).clip?.note).toBe(paid.model);
  expect(await catalog.pendingWrites()).toEqual([]);
  expect(await catalog.pendingDeletes()).toEqual([]);
});

it('continues an active Fish Audio Download when every Voice source is turned off (#899)', async () => {
  const { runtime } = await fixture();
  const reply = Promise.withResolvers<SynthesisResult>();
  mock.synthesize.mockReturnValueOnce(reply.promise);
  await start(runtime);
  await runtime.startDownload('book', voice, ['a']);
  await vi.waitFor(() => expect(mock.synthesize).toHaveBeenCalledOnce());
  const current = settings();
  runtime.configureDownloads({ ...current, fish: { ...current.fish, includeOfficial: false, includeManual: false, includeOwn: false, voices: '' } });
  reply.resolve(clip(FREE));
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0].state).toBe('done'));
  expect(mock.synthesize.mock.calls).toEqual([[FREE, 'One.'], [FREE, 'Two.']]);
});

it('pauses only Downloads for the previous OpenRouter Model, keeps a late Clip and resumes explicitly after restart (#899)', async () => {
  const { runtime, repository, catalog } = await fixture(routerSettings);
  const late = Promise.withResolvers<SynthesisResult>();
  mock.synthesize.mockReturnValueOnce(late.promise);
  await start(runtime);
  expect(await runtime.startDownload('book', freeSarah, ['a'])).toBe(true);
  await vi.waitFor(() => expect(mock.synthesize).toHaveBeenCalledWith(freeSarah.voice, 'One.'));
  const old = runtime.downloadTasks('book')[0];
  const second = routerVoice(routerFree, 'a'.repeat(32));
  runtime.configureDownloads(selectVoice(routerSettings, 'openrouter', second.voice));
  expect(old.state).toBe('downloading');
  await runtime.enqueue('other', second, ['a']);
  await runtime.enqueue('other', voice, ['a']);
  const edited: AppSettings = {
    ...routerSettings, provider: 'fish', voice: voice.voice,
    fish: { ...routerSettings.fish, includeOfficial: false, includeManual: false, voices: '' },
    openrouter: { ...routerSettings.openrouter, model: routerModel,
      sources: { [routerFree]: { includeOfficial: false, includeManual: false, voices: '' } } },
  };
  runtime.configureDownloads(edited);
  expect(old.state).toBe('downloading');
  expect(runtime.downloadTasks('other').map(t => t.state)).toEqual(['queued', 'queued']);
  expect(await runtime.startDownload('book', paidSarah, ['a'])).toBe(false);
  runtime.configureDownloads(selectSavedVoice(edited, 'openrouter', paidSarah.voice));
  expect(runtime.downloadTasks('other').map(t => t.state)).toEqual(['paused', 'queued']);
  runtime.toggleTask(old);
  runtime.toggleChapter(old, 'a');
  expect(old.state).toBe('paused');
  const timestamps = [{ charStart: 0, charEnd: 3, start: 0.1, end: 0.46 }];
  late.resolve({ ...clip(freeSarah.voice), timestamps });
  await vi.waitFor(() => expect(runtime.downloadTasks('other')[1].state).toBe('done'));
  expect((await repository.readClip('book', freeSarah, 'One.')).clip?.timestamps).toEqual(timestamps);
  expect((await repository.readClip('book', paidSarah, 'One.')).clip).toBeNull();
  expect(await runtime.startDownload('book', paidSarah, ['a'])).toBe(true);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[1].state).toBe('done'));
  runtime.configureDownloads(routerSettings);
  await vi.waitFor(async () => expect((await catalog.readTasks())?.[0].state).toBe('paused'));
  expect(mock.synthesize.mock.calls.filter(([id]) => id === freeSarah.voice)).toHaveLength(1);

  stop();
  vi.resetModules();
  mock.synthesize.mockClear();
  const restarted = await import('../../src/offline/runtime');
  const offline = { ...routerSettings, enabledProviders: [] };
  restarted.configureDownloads(offline);
  const ask = vi.fn(async () => false);
  (await import('../../src/app/consent')).configureConsent({ kept: () => false, keep: () => {}, ask });
  await start(restarted);
  await restarted.requestInventory('book', freeSarah);
  expect(restarted.savedVoices('book')).toEqual(expect.arrayContaining([freeSarah, paidSarah]));
  for (const v of [freeSarah, paidSarah]) {
    expect(restarted.hasSavedVoice('book', 'openrouter', v.voice)).toBe(true);
    restarted.requestProgress('book', v);
    const provider = restarted.offlineProvider('book', selectSavedVoice(offline, 'openrouter', v.voice));
    expect(provider.capabilities.wordTimestamps).toBe(true);
    await provider.ensureConsent!('One.', { voice: v.voice });
    const saved = await provider.synthesize('One.', { ...options, voice: v.voice });
    expect(saved.note).toBe(v.voice);
    expect(saved.timestamps).toEqual(v === freeSarah ? timestamps : undefined);
  }
  await vi.waitFor(() => {
    expect(restarted.chapterProgress('book', freeSarah).get('a')).toMatchObject({ complete: false, count: 1 });
    expect(restarted.chapterProgress('book', paidSarah).get('a')).toMatchObject({ complete: true, count: 2 });
  });
  expect(await restarted.startDownload('book', freeSarah, ['a'])).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  const restored = restarted.downloadTasks('book')[0];
  restarted.configureDownloads(edited);
  expect(restored.state).toBe('paused');
  expect(mock.synthesize).not.toHaveBeenCalled();
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask });
  restarted.toggleTask(restored);
  await vi.waitFor(() => expect(restored.state).toBe('done'));
  expect(mock.synthesize).toHaveBeenCalledExactlyOnceWith(freeSarah.voice, 'Two.');
  await restarted.removeOtherVoiceDownloads('book', paidSarah);
  expect(await repository.savedVoices('book')).toEqual([paidSarah]);
  expect(restarted.downloadTasks('other')[0].state).toBe('paused');
});

it('retires Download selected if the Fish Audio Model changes away and back during the key read (#905)', async () => {
  const { runtime } = await fixture(settings(paid.model));
  await start(runtime);
  const gate = Promise.withResolvers<void>();
  const read = vi.spyOn(await import('../../src/keys/store'), 'readProviderKey').mockImplementationOnce(async () => {
    await gate.promise;
    return { outcome: 'found', secret: 'test-only' };
  });
  const pending = runtime.startDownload('book', paid, ['a']);
  expect(read).toHaveBeenCalledOnce();
  runtime.configureDownloads(settings());
  runtime.configureDownloads(settings(paid.model));
  gate.resolve();
  const accepted = await pending;
  if (accepted) await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  expect(mock.synthesize).not.toHaveBeenCalled();
  expect(accepted).toBe(false);
  expect(runtime.downloadTasks('book')).toEqual([]);

  expect(await runtime.startDownload('book', paid, ['a'])).toBe(true);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  expect(mock.synthesize.mock.calls).toEqual([[paid.model, 'One.'], [paid.model, 'Two.']]);
});

it('keeps a switch-away-and-back paused even before saved tasks have loaded', async () => {
  const { runtime, catalog } = await fixture();
  await catalog.saveTasks([{ id: 'old', document: 'book', voice, chapters: ['a'], state: 'queued', error: null, failed: [] }]);
  runtime.configureDownloads(settings('drama-3'));
  runtime.configureDownloads(settings());
  await start(runtime);
  expect(runtime.downloadTasks('book')[0].state).toBe('paused');
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it('isolates both in-flight and memory audio by Model; switching back reuses the original', async () => {
  const { runtime } = await fixture();
  const free = runtime.offlineProvider('book', settings());
  const drama = runtime.offlineProvider('book', settings('drama-3'));
  const [first, same, second] = await Promise.all([
    free.synthesize('One.', options), free.synthesize('One.', options), drama.synthesize('One.', options),
  ]);
  expect(first.note).toBe(FREE);
  expect(same).toBe(first);
  expect(second.note).toBe('drama-3');
  expect(mock.synthesize).toHaveBeenCalledTimes(2);
  expect(await free.synthesize('One.', options)).toBe(first);
  expect(mock.synthesize).toHaveBeenCalledTimes(2);
});

it('keeps old free addresses through a real SQLite upgrade, scopes chapter deletion and deletes all Models together', async () => {
  const { repository, catalog, connection, runtime } = await fixture();
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  // Simulate the installed v1 schema, with its existing voice row and payload.
  await connection.execAsync('ALTER TABLE voices DROP COLUMN model; ALTER TABLE chapters DROP COLUMN recheck; PRAGMA user_version = 1;');
  await catalog.initialize();
  await catalog.initialize(); // idempotent on another open
  expect(voiceKey(voice)).toBe(voiceKey({ ...voice, model: FREE }));
  expect(voiceKey(voice)).not.toBe(voiceKey(paid));
  expect((await repository.readClip('book', { ...voice, model: FREE }, 'One.')).clip?.note).toBe(FREE);
  expect((await repository.readClip('book', paid, 'One.')).clip).toBeNull();
  await repository.saveClip('book', paid, 'One.', clip('drama-3'), () => true);
  expect(await repository.savedVoices('book')).toEqual(expect.arrayContaining([voice, paid]));
  await runtime.requestInventory('book');
  expect(runtime.hasSavedVoice('book', 'fish', voice.voice, FREE)).toBe(true);
  expect(runtime.hasSavedVoice('book', 'fish', voice.voice, 's2-pro')).toBe(false);
  expect(runtime.occupied('book', voice)).toBe(3);
  expect(runtime.occupied('book', paid)).toBe(3);
  expect(runtime.occupied('book')).toBe(6);
  await repository.deleteChapters('book', paid, ['a'], []);
  expect((await repository.readClip('book', paid, 'One.')).clip).toBeNull();
  expect((await repository.readClip('book', voice, 'One.')).clip?.note).toBe(FREE);
  await repository.saveClip('book', paid, 'One.', clip('drama-3'), () => true);
  await runtime.removeDownloads('book');
  expect(await repository.inventory('book')).toEqual([]);
});

it('does not publish a pre-deletion inventory after a delayed Voice lookup (#1056)', async () => {
  const { runtime, repository, catalog } = await fixture();
  await start(runtime);
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  const gate = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const voices = catalog.savedVoices.bind(catalog);
  vi.spyOn(catalog, 'savedVoices').mockImplementationOnce(async key => {
    const result = await voices(key);
    read.resolve();
    await gate.promise;
    return result;
  });
  const pending = runtime.requestInventory('book');
  await read.promise;
  await runtime.removeDownloads('book');
  gate.resolve();
  await pending;
  await runtime.requestInventory('book');
  expect(await repository.inventory('book')).toEqual([]);
  expect(runtime.occupied('book')).toBe(0);
  expect(runtime.savedVoices('book')).toEqual([]);
  expect(runtime.hasSavedVoice('book', voice.provider, voice.voice)).toBe(false);
});

it('makes a new Model selectable while the old Model is still checking its files (#584)', async () => {
  const { runtime, repository, files } = await fixture();
  const current = { ...voice, model: 's3-pro-free' };
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  runtime.configureDownloads(settings(current.model));
  await start(runtime);
  const checking = Promise.withResolvers<boolean>();
  const present = vi.spyOn(files, 'present').mockReturnValueOnce(checking.promise);
  runtime.requestProgress('book', current);
  try {
    await vi.waitFor(() => expect(present).toHaveBeenCalledOnce());
    expect(present.mock.calls[0][0].voice).toBe(voiceKey(voice));
    expect(runtime.inventoryReady('book')).toBe(false);
    await vi.waitFor(() => expect(runtime.chapterProgress('book', current).get('a')).toEqual({ id: 'a', count: 0, complete: false }));
    expect(runtime.downloadError()).toBeNull();
    expect(mock.synthesize).not.toHaveBeenCalled();
  } finally {
    checking.resolve(true);
    await runtime.requestInventory('book');
  }
  expect(runtime.occupied('book', voice)).toBe(3);
  expect(await runtime.startDownload('book', current, ['a'])).toBe(true);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  expect(mock.synthesize.mock.calls.map(([model]) => model)).toEqual([current.model, current.model]);
  expect(runtime.occupied('book', current)).toBe(6);
});

it('saves the selection and refreshes the pending inventory with the new audio (#584)', async () => {
  const { runtime, catalog } = await fixture();
  await start(runtime);
  const pending = Promise.withResolvers<OfflineVoice[]>();
  const saved = vi.spyOn(catalog, 'savedVoices').mockReturnValueOnce(pending.promise);
  runtime.requestProgress('book', voice);
  try {
    await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(await runtime.startDownload('book', voice, ['a'])).toBe(true);
    await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
    await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).get('a')?.complete).toBe(true));
    expect(runtime.inventoryReady('book')).toBe(false);
  } finally {
    pending.resolve([]);
    await runtime.requestInventory('book');
  }
  expect(saved).toHaveBeenCalledTimes(2);
  expect(runtime.savedVoices('book')).toEqual([{ ...voice, model: FREE }]);
  expect(runtime.occupied('book', voice)).toBe(6);
});

it('retries the saved Voice lookup for concurrent inventory callers and reuses its Clip (#464)', async () => {
  const { repository, catalog, runtime } = await fixture();
  const savedClip = clip(paid.model);
  await repository.saveClip('book', paid, 'One.', savedClip, () => true);

  const failure = new Error('Saved Voices temporarily unavailable');
  const read = Promise.withResolvers<OfflineVoice[]>();
  const lookup = vi.spyOn(catalog, 'savedVoices').mockReturnValueOnce(read.promise);
  const first = runtime.requestInventory('book', voice);
  await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce());
  expect(runtime.inventoryReady('book')).toBe(false);
  expect(runtime.occupied('book')).toBe(0);
  const second = runtime.requestInventory('book');
  const requests = Promise.allSettled([first, second]);
  read.reject(failure);
  expect(await requests).toEqual([
    { status: 'rejected', reason: failure },
    { status: 'rejected', reason: failure },
  ]);
  expect(runtime.inventoryReady('book')).toBe(false);
  expect(runtime.inventoryError('book')).toContain(failure.message);

  await Promise.all([runtime.requestInventory('book'), runtime.requestInventory('book', voice)]);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(runtime.inventoryError('book')).toBeNull();
  expect(runtime.inventoryReady('book')).toBe(true);
  expect(runtime.savedVoices('book')).toEqual([paid]);
  expect(runtime.occupied('book', paid)).toBe(3);
  expect(await runtime.offlineProvider('book', settings(paid.model)).synthesize('One.', options)).toBe(savedClip);
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it('clears the drawer error when reopening retries a failed inventory read (#464)', async () => {
  const { runtime, catalog } = await fixture();
  await start(runtime);
  await runtime.startDownload('book', voice, ['a']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book')[0]?.state).toBe('done'));
  expect(mock.synthesize).toHaveBeenCalledTimes(2);

  stop();
  vi.resetModules();
  const reopened = await import('../../src/offline/runtime');
  reopened.configureDownloads(settings());
  await start(reopened);
  const failure = new Error('Saved Voices temporarily unavailable');
  vi.spyOn(catalog, 'savedVoices').mockRejectedValueOnce(failure);
  reopened.requestProgress('book', voice);
  await vi.waitFor(() => expect(reopened.downloadError()).toBe(failure.message));

  reopened.releaseProgress('book', voice);
  reopened.requestProgress('book', voice);
  // Chapter progress can now be ready before the saved Voice lookup.
  await vi.waitFor(() => {
    expect(reopened.chapterProgress('book', voice).get('a')?.complete).toBe(true);
    expect(reopened.inventoryReady('book')).toBe(true);
  });
  expect(reopened.savedVoices('book')).toEqual([voice]);
  expect(reopened.occupied('book', voice)).toBe(6);
  expect(reopened.inventoryError('book')).toBeNull();
  expect(reopened.downloadError()).toBeNull();
  expect(mock.synthesize).toHaveBeenCalledTimes(2);
});

it('clears a progress error only when the same Document, Voice and Model recover (#499)', async () => {
  const { runtime, repository } = await fixture();
  await start(runtime);
  const failure = new Error('Progress unavailable');
  vi.spyOn(repository, 'progress').mockRejectedValueOnce(failure);
  runtime.requestProgress('book', voice);
  await vi.waitFor(() => expect(runtime.downloadError()).toBe(failure.message));
  runtime.releaseProgress('book', voice);

  for (const [document, choice] of [['other', voice], ['book', paid]] as const) {
    runtime.requestProgress(document, choice);
    await vi.waitFor(() => expect(runtime.chapterProgress(document, choice).size).toBe(1));
    expect(runtime.downloadError()).toBe(failure.message);
  }
  runtime.requestProgress('book', voice);
  await vi.waitFor(() => expect(runtime.chapterProgress('book', voice).size).toBe(1));
  expect(runtime.downloadError()).toBeNull();
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it('does not hide a failed task write behind a progress retry (#499)', async () => {
  const { runtime, repository, catalog } = await fixture();
  await start(runtime);
  vi.spyOn(catalog, 'saveTasks').mockRejectedValueOnce(new Error('Task write failed'));
  runtime.configureDownloads(settings('drama-3'));
  await vi.waitFor(() => expect(runtime.downloadError()).toContain('Task write failed'));
  const progress = vi.spyOn(repository, 'progress').mockRejectedValueOnce(new Error('Progress unavailable'));
  runtime.requestProgress('book', paid);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledOnce());
  runtime.requestProgress('book', paid);
  await vi.waitFor(() => expect(runtime.chapterProgress('book', paid).size).toBe(1));
  expect(runtime.downloadError()).toContain('Task write failed');
  expect(mock.synthesize).not.toHaveBeenCalled();
});

it('preserves a separate progress error when an inventory retry succeeds (#464)', async () => {
  const { runtime, catalog, repository } = await fixture();
  const failure = new Error('Catalogue temporarily unavailable');
  vi.spyOn(repository, 'progress').mockRejectedValueOnce(failure);
  runtime.requestProgress('other', voice);
  await vi.waitFor(() => expect(runtime.downloadError()).toBe(failure.message));

  vi.spyOn(catalog, 'savedVoices').mockRejectedValueOnce(failure);
  runtime.requestProgress('book', voice);
  await vi.waitFor(() => expect(runtime.inventoryError('book')).toContain(failure.message));
  await runtime.requestInventory('book');
  expect(runtime.inventoryError('book')).toBeNull();
  expect(runtime.downloadError()).toBe(failure.message);
});

it('retries inventory and cleans deleted files after a saved Voice lookup fails (#464, #1047)', async () => {
  const { runtime, catalog, repository, audio } = await fixture();
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  await repository.saveClip('book', paid, 'One.', clip(paid.model), () => true);
  await runtime.requestInventory('book');

  const failure = new Error('Saved Voices temporarily unavailable');
  const read = Promise.withResolvers<OfflineVoice[]>();
  const lookup = vi.spyOn(catalog, 'savedVoices').mockReturnValueOnce(read.promise);
  const removal = runtime.removeOtherVoiceDownloads('book', voice);
  await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce());
  const inventory = runtime.requestInventory('book');
  read.reject(failure);
  await Promise.all([expect(removal).rejects.toBe(failure), expect(inventory).rejects.toBe(failure)]);
  expect(runtime.inventoryReady('book')).toBe(false);
  await runtime.requestInventory('book');
  expect(runtime.inventoryReady('book')).toBe(true);
  expect(runtime.savedVoices('book')).toEqual([voice]);
  expect(runtime.occupied('book')).toBe(3);
  expect(runtime.inventoryError('book')).toBeNull();
  expect(audio.size).toBe(1);
  expect(await catalog.pendingDeletes()).toEqual([]);
});

it('pauses all Fish Downloads, files late replies under the old Model, keeps other Providers running and requires explicit resume', async () => {
  const { runtime, repository, catalog } = await fixture();
  let release!: () => void;
  mock.synthesize.mockImplementationOnce((model) => new Promise((resolve) => { release = () => resolve(clip(model)); }));
  await start(runtime);
  runtime.enqueue('book', voice, ['a']);
  await vi.waitFor(() => expect(mock.synthesize).toHaveBeenCalledTimes(1));
  runtime.enqueue('other', { ...voice, voice: 'en/B' }, ['a']);
  runtime.enqueue('other', { provider: 'speechify', voice: 'G', label: 'G' }, ['a']);
  runtime.configureDownloads(settings('drama-3'));
  const old = runtime.downloadTasks('book')[0];
  expect(old.state).toBe('paused');
  expect(runtime.downloadTasks('other').find((t) => t.voice.provider === 'fish')?.state).toBe('paused');
  expect(runtime.downloadTasks('other').find((t) => t.voice.provider === 'speechify')?.state).toBe('queued');
  runtime.toggleTask(old); runtime.toggleChapter(old, 'a');
  expect(old.state).toBe('paused'); // stale callback cannot resume a hidden Model
  release();
  await vi.waitFor(() => expect(runtime.downloadTasks('other').find((t) => t.voice.provider === 'speechify')?.state).toBe('done'));
  expect((await repository.readClip('book', voice, 'One.')).clip?.note).toBe(FREE);
  expect((await repository.readClip('book', paid, 'One.')).clip).toBeNull();
  expect(mock.synthesize.mock.calls.filter(([model]) => model === FREE)).toHaveLength(1);
  runtime.enqueue('book', paid, ['a']);
  await vi.waitFor(() => expect(runtime.downloadTasks('book').find((t) => t.voice.model === 'drama-3')?.state).toBe('done'));
  expect(runtime.downloadTasks('book')).toHaveLength(2);
  expect((await repository.readClip('book', paid, 'One.')).clip?.note).toBe('drama-3');
  runtime.configureDownloads(settings());
  expect(old.state).toBe('paused');
  await vi.waitFor(async () => expect((await catalog.readTasks())?.find((t) => t.id === old.id)?.state).toBe('paused'));
  // A fresh runtime reads the persisted pause; choosing the old Model resumes nothing.
  stop();
  vi.resetModules();
  (await import('../../src/app/consent')).configureConsent({ kept: () => true, keep: () => {}, ask: async () => true });
  const restarted = await import('../../src/offline/runtime');
  restarted.configureDownloads(settings());
  await start(restarted);
  const restored = restarted.downloadTasks('book').find((t) => narrationIdentity(t.voice) === narrationIdentity(voice))!;
  expect(restored.state).toBe('paused');
  restarted.toggleTask(restored);
  await vi.waitFor(() => expect(restored.state).toBe('done'));
  expect(mock.synthesize.mock.calls.filter(([model]) => model === FREE).map(([, text]) => text)).toEqual(['One.', 'Two.']);
});

it('keeps exactly the chosen Fish Model and Voice across all Providers and old Models (#586)', async () => {
  const { runtime, repository, catalog } = await fixture();
  const different = { ...voice, voice: 'en/B' };
  const provider: OfflineVoice = { ...voice, provider: 'azure' };
  const waiting: OfflineVoice = { ...voice, provider: 'speechify' };
  const paused = { document: 'book', chapters: ['a'], state: 'paused' as const, error: null, failed: [] };
  await catalog.saveTasks([
    { ...paused, id: 'free', voice },
    { ...paused, id: 'paid', voice: paid },
    { ...paused, id: 'empty', voice: waiting },
    { ...paused, id: 'unrelated', document: 'other', voice: paid },
  ]);
  await start(runtime);
  await repository.saveClip('book', voice, 'One.', clip(FREE), () => true);
  await repository.saveClip('other', paid, 'One.', clip('other'), () => true);
  for (const target of [paid, different, provider]) {
    await repository.saveClip('book', target, 'One.', clip('old'), () => true);
    await repository.saveClip('book', target, 'No longer in a chapter.', clip('old'), () => true);
  }
  await runtime.requestInventory('book');
  expect(runtime.occupied('book')).toBe(21);
  await runtime.removeOtherVoiceDownloads('book', { ...voice, model: FREE });
  for (const target of [paid, different, provider]) {
    expect((await repository.readClip('book', target, 'One.')).clip).toBeNull();
    expect((await repository.readClip('book', target, 'No longer in a chapter.')).clip).toBeNull();
  }
  expect((await repository.readClip('other', paid, 'One.')).clip?.note).toBe('other');
  expect((await repository.readClip('book', voice, 'One.')).clip?.note).toBe(FREE);
  expect(runtime.occupied('book', paid)).toBe(0);
  expect(runtime.occupied('book', voice)).toBe(3);
  expect(await repository.savedVoices('book')).toEqual([voice]);
  expect(runtime.downloadTasks('book').map((t) => t.id)).toEqual(['free']);
  expect((await catalog.readTasks())?.map((t) => t.id)).toEqual(['free', 'unrelated']);
  expect(mock.synthesize).not.toHaveBeenCalled();
});


it('can download the same chapter with both Cloudflare Lunas and MiMo, then replay each saved Clip offline', async () => {
  const { runtime, repository } = await fixture();
  const selections: OfflineVoice[] = [
    { provider: 'cloudflare', voice: '@cf/deepgram/aura-1/luna', label: 'Luna · Aura 1' },
    { provider: 'cloudflare', voice: '@cf/deepgram/aura-2-en/luna', label: 'Luna · Aura 2' },
    { provider: 'mimo', voice: '冰糖', label: '冰糖' },
  ];
  const setup = (selection: OfflineVoice): AppSettings => ({
    ...DEFAULT_SETTINGS, provider: selection.provider, voice: selection.voice, enabledProviders: ['cloudflare', 'mimo'],
    cloudflare: { accountId: 'a'.repeat(32) },
  });
  runtime.configureDownloads(setup(selections[0]!));
  await start(runtime);
  for (const selection of selections) {
    runtime.configureDownloads(setup(selection));
    mock.synthesize.mockResolvedValue(clip(selection.label));
    runtime.enqueue('book', selection, ['a']);
    await vi.waitFor(() => expect(runtime.downloadTasks('book').find((t) => t.voice.voice === selection.voice)?.state).toBe('done'));
  }
  expect(await repository.savedVoices('book')).toEqual(expect.arrayContaining(selections));
  expect(mock.synthesize).toHaveBeenCalledTimes(6);
  for (const selection of selections) {
    const offline = { ...setup(selection), enabledProviders: [] };
    runtime.configureDownloads(offline);
    const result = await runtime.offlineProvider('book', offline).synthesize('One.', { ...options, voice: selection.voice });
    expect(result.note).toBe(selection.label);
    expect(result.timestamps).toBeUndefined();
  }
  expect(mock.synthesize).toHaveBeenCalledTimes(6);
});

// The same SQLite and audio-file fixture exercises the upgrade with overlapping
// Voice IDs. No API request leaves the test.
it.each([true, false])('keeps both saved catalogues distinct when official OpenAI wins=%s (#588)', async moved => {
  const { runtime, repository, catalog } = await fixture();
  const old: OfflineVoice = { provider: 'openai-official', voice: 'alloy', label: 'alloy' };
  const thirdParty: OfflineVoice = { ...old, provider: 'compatible' };
  const selected: AppSettings = { ...settings(), provider: 'compatible', voice: old.voice, enabledProviders: ['compatible'],
    compatible: moved ? { baseURL: 'https://api.openai.com', model: 'tts-1', migratedOpenAI: true }
      : { baseURL: 'https://tts.example', model: 'tts-1' } };
  const { configureConsent } = await import('../../src/app/consent');
  const ask = vi.fn(async () => true);
  configureConsent({ kept: () => false, keep: () => {}, ask });
  const archive = moved ? thirdParty : old;
  const active = moved ? old : thirdParty;
  for (const item of [old, thirdParty]) await repository.saveClip('book', item, 'One.', clip(item.provider), () => true);
  await catalog.saveTasks([archive, active].map(item => ({
    id: item.provider, document: 'book', voice: item, chapters: ['a'],
    state: item === archive ? 'interrupted' as const : 'paused' as const, failed: [], error: null,
  })));
  runtime.configureDownloads(selected);
  await start(runtime);
  const task = runtime.downloadTasks('book').find(t => t.voice.provider === archive.provider)!;
  expect(task.state).toBe('paused');
  runtime.toggleTask(task);
  runtime.toggleChapter(task, 'a');
  expect(task.state).toBe('paused');
  expect(await runtime.startDownload('book', archive, ['a'])).toBe(false);
  const speech = { ...options, voice: old.voice };
  const offline = runtime.offlineProvider('book', selectSavedVoice(selected, archive.provider, archive.voice));
  const online = runtime.offlineProvider('book', selected);
  expect((await offline.synthesize('One.', speech)).note).toBe(archive.provider);
  expect((await online.synthesize('One.', speech)).note).toBe(active.provider);
  await expect(offline.synthesize('Two.', speech)).rejects.toThrow('Only saved audio');
  expect(ask).not.toHaveBeenCalled();
  expect(mock.synthesize).not.toHaveBeenCalled();
  expect((await online.synthesize('Two.', speech)).note).toBe('compatible');
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ key: 'provider:compatible@' + selected.compatible.baseURL }));
  expect(mock.synthesize).toHaveBeenCalledTimes(1);
  runtime.requestPlan('book', 'Book');
  await vi.waitFor(() => expect(runtime.planOf('book')?.chapters[0].id).toBe('a'));
  await runtime.deleteDownloaded('book', archive, ['a']);
  expect((await repository.readClip('book', archive, 'One.')).clip).toBeNull();
  expect((await repository.readClip('book', active, 'One.')).clip?.note).toBe(active.provider);
});
