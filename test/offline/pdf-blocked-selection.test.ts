import { mkdtempSync, rmSync } from 'node:fs';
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
  repo: null as OfflineRepository | null,
  send: vi.fn<(text: string) => Promise<SynthesisResult>>(),
  plan: vi.fn<typeof import('../../src/offline/pdf-plan').readPdfPlan>(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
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
async function open() {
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
    sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, speechify: 1 },
  });
  stop = runtime.startDownloads();
  await until(() => expect(runtime.downloadsReady()).toBe(true));
  runtime.nameDocuments([{ id, title: 'Journey', format: 'pdf' }]);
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
      const prior = current();
      prior.sections![0]!.pdfRevision = 6;
      prior.chapters[0].texts = ['It was calm.', 'I knew—Mr.', 'Vale had arrived.'];
      host.plan.mockResolvedValueOnce(prior);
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

it('continues an interrupted page without requiring a new selection (#711)', async () => {
  await open();
  await store.catalog.saveTasks([{
    id: 'work', document: id, voice, chapters: [first], state: 'interrupted', failed: [], error: null,
  }]);
  await open();
  await until(() => expect(task().state).toBe('done'));
  expect(sent()).toEqual(['It was calm.', missing]);
});
