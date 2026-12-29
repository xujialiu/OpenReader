import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { audioAddress, audioKey, documentKey, voiceKey } from '../../src/offline/catalog-keys';
import type { AudioAddress, StoredAudio } from '../../src/offline/catalog';
import { downloadSpeech, speechKeying } from '../../src/offline/speech';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { standInPage } from '../renderer/stand-in-page';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { navigationPlan, sectionChapters, type DownloadTask } from '../../src/offline/model';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { testCatalog } from './sqlite';

const mock = vi.hoisted(() => ({ repository: null as OfflineRepository | null, epub: new Uint8Array(), open: vi.fn(), provider: vi.fn() }));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: { submitContinued: async () => false, endBackground: async () => {}, addListener: () => ({ remove() {} }) } }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: async () => ({ outcome: 'found', secret: 'test' }) }));
vi.mock('../../src/core/providers/factory', () => ({ createProvider: mock.provider }));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => mock.repository }));
vi.mock('../../src/app/library', () => ({
  documentFile: () => ({
    size: mock.epub.length,
    open: () => {
      mock.open();
      return { offset: 0, readBytesSync(n: number) { return mock.epub.slice(this.offset, this.offset + n); }, close() {} };
    },
  }),
}));
const document = 'sha256:' + '1'.repeat(64);
const sections = [{ path: 's.xhtml', href: 's.xhtml' }];

it('opens an existing fallback Download with the recovered UTF-16 chapter name', async () => {
  mock.epub = zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="package.opf"/></container>'),
    'package.opf': strToU8('<package><manifest><item id="s" href="s.xhtml"/><item id="n" href="nav.xhtml" properties="nav"/></manifest><spine><itemref idref="s"/></spine></package>'),
    'nav.xhtml': Buffer.from('\ufeff<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="s.xhtml">序章</a></li></ol></nav></html>', 'utf16le'),
    's.xhtml': strToU8('<html><body><p>First.</p></body></html>'),
  });
  const store = testCatalog();
  try {
    await store.catalog.initialize();
    const repository = new OfflineRepository(store.catalog, {} as AudioFiles);
    mock.repository = repository;
    await repository.savePlan(document, navigationPlan({ sections, chapters: [] }));
    expect((await repository.plan(document))!.chapters.map(c => c.title)).toEqual(['Part 1']);
    const runtime = await import('../../src/offline/runtime');
    const fresh = 'sha256:' + '2'.repeat(64);
    runtime.requestPlan(fresh, 'Book');
    await vi.waitFor(() => expect(runtime.indexingState(fresh)).toBeUndefined(), { interval: 1 });
    expect((await repository.plan(fresh))!.chapters.map(c => c.title)).toEqual(['序章']);
    runtime.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(runtime.indexingState(document)).toBeUndefined(), { interval: 1 });
    expect(runtime.planOf(document)?.chapters.map(c => c.title)).toEqual(['序章']);
    expect((await repository.plan(document))!.chapters.map(c => c.title)).toEqual(['序章']);
  } finally {
    store.close();
  }
});

const bodies = [
  '<p>Before.</p><h1 id="a">Start</h1><p>Same.</p><p>Read (silently) on.</p><h2 id="b">Next</h2><p>Same.</p>',
  '<p>End.</p>', '<p>Later.</p>',
];
const spine = ['s.xhtml', 'end.xhtml', 'later.xhtml'].map(href => ({ href, path: href }));
const settings = { ...DEFAULT_SETTINGS, stripBrackets: true, bracketPairs: '()' };
const full = { provider: 'speechify' as const, voice: 'one', label: 'One' };
const partial = { ...full, voice: 'two', label: 'Two' };
const expanded = ['section-0', 'nav.0.0', 'nav.0.1'];

function splitEpub() {
  const toc = '<li><span>Volume</span><ol><li><a href="s.xhtml#a">First</a></li><li><a href="s.xhtml#b">Second</a></li></ol></li>' +
    '<li><a href="end.xhtml">End</a></li><li><a href="later.xhtml">Later</a></li>';
  return zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="package.opf"/></container>'),
    'package.opf': strToU8('<package><manifest><item id="n" href="nav.xhtml" properties="nav"/>' +
      spine.map((s, i) => `<item id="f${i}" href="${s.href}"/>`).join('') + '</manifest><spine>' +
      spine.map((_, i) => `<itemref idref="f${i}"/>`).join('') + '</spine></package>'),
    'nav.xhtml': Buffer.from(`\ufeff<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>${toc}</ol></nav></html>`, 'utf16le'),
    ...Object.fromEntries(spine.map((s, i) => [s.path, strToU8('<html><body>' + bodies[i] + '</body></html>')])),
  });
}

function hostFiles(folder: string): AudioFiles {
  const location = (a: AudioAddress) => join(folder, a.voice + '-' + a.key + '.audio');
  const metadata = new Map<string, StoredAudio>();
  return {
    async lookup(a) { return metadata.get(location(a)) ?? null; },
    async write(id, voice, text, clip) {
      if (clip.audio !== 'encoded') throw new Error('Expected encoded fixture.');
      const address = audioAddress(id, voice, text);
      const path = location(address);
      writeFileSync(path, clip.bytes);
      metadata.set(path, { ...address, path, size: clip.bytes.length, format: 'encoded', mediaType: clip.mediaType });
      return true;
    },
    async present(a) { return existsSync(a.path); },
    async read(a) { return { audio: 'encoded', bytes: readFileSync(a.path), mediaType: 'audio/mp4' }; },
    async remove(a) { rmSync(location(a)); },
    async cleanTemporary() {}, async removeDocumentFiles() {},
  };
}

it.each([false, true])('retains both Voices, partial progress and split membership on startup (rollback first: %s)', async fault => {
  const folder = mkdtempSync(join(process.cwd(), '.plan-upgrade-'));
  const path = join(folder, 'catalog.sqlite');
  let store = testCatalog({ path });
  const files = hostFiles(folder);
  let repo = new OfflineRepository(store.catalog, files);
  let stop: (() => void) | undefined;
  mock.epub = splitEpub();
  mock.open.mockClear();
  mock.provider.mockClear();
  const key = documentKey(document);
  const page = standInPage();
  bodies.forEach((body, index) => page.addSection(index, body));
  const clips = () => store.connection.getAllAsync<{ path: string }>('SELECT * FROM clips ORDER BY voice,key');
  const members = () => store.connection.getAllAsync<{ chapter: string; ordinal: number; clip_key: string }>(
    'SELECT chapter,ordinal,clip_key FROM memberships ORDER BY chapter,ordinal');
  async function launch() {
    vi.resetModules();
    mock.repository = repo;
    const rt = await import('../../src/offline/runtime');
    rt.configureDownloads(settings);
    stop = rt.startDownloads();
    await vi.waitFor(() => expect(rt.downloadsReady()).toBe(true), { interval: 1 });
    return rt;
  }
  async function reopen() {
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    store.close();
    store = testCatalog({ path });
    await store.catalog.initialize();
    repo = new OfflineRepository(store.catalog, files);
  }
  async function split(rt: Awaited<ReturnType<typeof launch>>) {
    await vi.waitFor(() => expect(rt.preparationRequest()?.section).toBe(0), { interval: 1 });
    const request = rt.preparationRequest()!;
    const playback = rt.offlineProvider(document, { ...settings, provider: full.provider });
    const saved = await playback.synthesize('Same.', { voice: full.voice, signal: new AbortController().signal });
    expect(saved.audio === 'encoded' && Buffer.from(saved.bytes).toString()).toBe('OneSame.');
    const message = await page.prepare(0, request.points, request.token);
    rt.finishPreparation(request.token, sectionChapters(0, message.blocks, message.points, message.language, request.locatePreparedText));
    await vi.waitFor(() => expect(rt.planOf(document)).not.toBeNull(), { interval: 1 });
  }
  try {
    await store.catalog.initialize();
    await store.catalog.recordWalk(BLOCK_WALK);
    await store.catalog.recordSegmentation(SEGMENTATION);
    await store.catalog.recordSpeechKeying(speechKeying(settings));
    await repo.savePlan(document, navigationPlan({ sections: spine, chapters: [] }));
    const texts = ['Before.', 'Start', 'Same.', 'Read (silently) on.', 'Next', 'Same.'];
    const speech = (text: string) => downloadSpeech(text, settings);
    for (const [section, lines] of [texts, ['End.']].entries()) {
      await repo.saveSection(document, section, [{ id: 'section-' + section, depth: 0, parent: null,
        title: 'Part ' + (section + 1), texts: lines }], text => audioKey(speech(text)));
    }
    for (const [voice, lines] of [[full, texts], [partial, ['Before.', 'Same.', 'End.']]] as const) {
      await repo.rememberVoice(document, voice);
      for (const text of new Set(lines)) {
        await repo.saveClip(document, voice, speech(text), {
          audio: 'encoded', bytes: strToU8(voice.label + text), mediaType: 'audio/mp4',
        }, () => true);
      }
    }
    const tasks: DownloadTask[] = [
      { id: 'full', document, voice: full, chapters: ['section-0'], state: fault ? 'done' : 'queued', error: null, failed: [] },
      { id: 'part', document, voice: partial, chapters: ['section-0', 'section-2'], ownedChapters: ['section-1', 'section-0', 'section-2'],
        state: 'paused', error: 'Earlier refusal', paused: ['section-0'], failed: ['section-2'] },
      { id: 'blocked', document, voice: { ...partial, voice: 'three' }, chapters: ['section-0'],
        state: 'blocked', error: 'Earlier failure', failed: ['section-0'] },
    ];
    await store.catalog.saveTasks(tasks);
    await store.connection.runAsync('INSERT INTO recheck_holds VALUES(?,?,?)', key, voiceKey(partial), 'section-0');
    if (fault) await store.connection.runAsync('UPDATE chapters SET recheck=1 WHERE document=? AND section=0', key);
    const before = await repo.plan(document);
    const originalMembers = await members();
    const originalClips = await clips();
    const originalFiles = originalClips.map(c => readFileSync(c.path));
    expect(before!.chapters.map(c => c.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
    expect((await repo.progress(document, partial))[0]).toEqual({ id: 'section-0', count: 3, complete: false });
    expect((await repo.progress(document, full))[0]).toEqual({ id: 'section-0', count: 6, complete: true });
    // Inject a real SQLite failure after the chapter, membership and hold writes.
    if (fault) await store.connection.execAsync(`CREATE TRIGGER fail_upgrade BEFORE UPDATE ON state
      WHEN NEW.name='tasks' AND instr(NEW.value, 'nav.0.1')>0 BEGIN SELECT RAISE(ABORT,'test interruption'); END`);
    let rt = await launch();
    await split(rt);
    if (fault) {
      expect(await repo.plan(document)).toEqual(before);
      expect(await members()).toEqual(originalMembers);
      expect(await store.catalog.recheckHolds(key, voiceKey(partial))).toEqual(['section-0']);
      expect((await repo.tasks()).map(t => t.chapters)).toEqual(tasks.map(t => t.chapters));
      await store.connection.execAsync('DROP TRIGGER fail_upgrade');
      await reopen();
      rt = await launch();
      await split(rt);
    }
    expect(rt.planOf(document)!.chapters.map(c => [c.id, c.title, c.parent, c.depth])).toEqual([
      ['nav.0', 'Volume', null, 0], ['section-0', 'Part 1', null, 0],
      ['nav.0.0', 'First', 'nav.0', 1], ['nav.0.1', 'Second', 'nav.0', 1],
      ['nav.1', 'End', null, 0], ['nav.2', 'Later', null, 0],
    ]);
    await vi.waitFor(() => expect(rt.downloadTasks(document)[0]?.state).toBe('done'), { interval: 1 });
    const [a, b, c] = rt.downloadTasks(document);
    expect(c).toMatchObject({ state: 'blocked', error: 'Earlier failure', failed: expanded, chapters: expanded });
    expect(a).toMatchObject({ chapters: expanded, state: 'done', failed: [] });
    expect(b).toMatchObject({ chapters: [...expanded, 'nav.2'], ownedChapters: ['nav.1', ...expanded, 'nav.2'],
      paused: expanded, failed: ['nav.2'], recheckHeld: expanded, state: 'paused', error: 'Earlier refusal' });
    const plan = await repo.plan(document);
    expect(plan!.preparedSections).toEqual([0, 1]);
    expect(plan!.chapters.filter(c => c.section === 0).map(c => c.recheck)).toEqual(expanded.map(() => fault));
    expect(plan!.chapters.at(-1)!.prepared).toBe(false);
    for (const [id, lines] of [
      ['section-0', texts.slice(0, 1)], ['nav.0.0', texts.slice(1, 4)], ['nav.0.1', texts.slice(4)], ['nav.1', ['End.']],
    ] as const) {
      expect((await repo.chapter(document, id))?.texts).toEqual(lines);
      expect((await members()).filter(m => m.chapter === id).map(m => [m.ordinal, m.clip_key]))
        .toEqual(lines.map((line, i) => [i, audioKey(speech(line))]));
    }
    expect((await repo.progress(document, partial)).map(p => [p.count, p.complete])).toEqual([
      [0, false], [1, true], [1, false], [1, false], [1, true], [0, false],
    ]);
    expect((await repo.progress(document, full)).slice(1, 4).map(p => [p.count, p.complete]))
      .toEqual([[1, true], [3, true], [2, true]]);
    expect((await store.catalog.recheckHolds(key, voiceKey(partial))).sort()).toEqual([...expanded].sort());
    expect(await store.catalog.recheckHolds(key, voiceKey(full))).toEqual([]);
    expect(await clips()).toEqual(originalClips);
    expect(originalClips.map(c => readFileSync(c.path))).toEqual(originalFiles);
    const clip = (await repo.readClip(document, partial, 'Same.')).clip;
    expect(clip?.audio === 'encoded' && Buffer.from(clip.bytes).toString()).toBe('TwoSame.');
    const persisted = await repo.tasks();
    expect(persisted).toEqual([a, b, c].map(t => JSON.parse(JSON.stringify(t))));
    // A delayed preparation using the superseded point list cannot erase a split.
    await repo.saveSection(document, 0, [{ id: 'section-0', depth: 0, parent: null, title: 'Part 1', texts }]);
    expect(await repo.plan(document)).toEqual(plan);
    if (fault) {
      // Drive the normal pending Recheck. Losing a saved sentence now holds
      // that recovered chapter for the formerly complete Voice.
      await vi.waitFor(() => expect(rt.preparationRequest()?.section).toBe(0), { interval: 1 });
      const request = rt.preparationRequest()!;
      const message = await page.prepare(0, request.points, request.token);
      const checked = sectionChapters(0, message.blocks, message.points, message.language);
      checked.find(c => c.id === 'nav.0.0')!.texts.push('Newly speakable.');
      rt.finishPreparation(request.token, checked);
      await vi.waitFor(() => expect(rt.planOf(document)?.chapters.find(c => c.id === 'nav.0.0')?.recheck).toBe(false), { interval: 1 });
      expect(await store.catalog.recheckHolds(key, voiceKey(full))).toEqual(['nav.0.0']);
    }
    await store.catalog.saveTasks([{ ...persisted[0], state: 'queued' }, ...persisted.slice(1)]);
    const reads = mock.open.mock.calls.length;
    await reopen();
    rt = await launch();
    await vi.waitFor(() => expect(rt.downloadTasks(document)[0]?.state).toBe('done'), { interval: 1 });
    expect(rt.downloadTasks(document)[1]).toMatchObject({ chapters: b.chapters, paused: b.paused, failed: b.failed });
    expect(mock.open).toHaveBeenCalledTimes(reads);
    expect(mock.provider).toHaveBeenCalledTimes(0);
  } finally {
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('keeps a pause saved while the navigation transaction is publishing its new chapter IDs', async () => {
  const store = testCatalog();
  let stop: (() => void) | undefined;
  const committed = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  try {
    mock.epub = splitEpub();
    mock.provider.mockClear();
    await store.catalog.initialize();
    const repo = new OfflineRepository(store.catalog, {} as AudioFiles);
    mock.repository = repo;
    await repo.savePlan(document, navigationPlan({ sections: spine, chapters: [] }));
    await store.catalog.saveTasks([{ id: 'queued', document, voice: full, chapters: ['section-0'],
      state: 'queued', error: null, failed: [] }]);
    const replace = store.catalog.replaceFallbackPlan.bind(store.catalog);
    const transaction = vi.spyOn(store.catalog, 'replaceFallbackPlan').mockImplementation(async (...args) => {
      const result = await replace(...args);
      committed.resolve();
      await publish.promise;
      return result;
    });
    vi.resetModules();
    const rt = await import('../../src/offline/runtime');
    rt.configureDownloads(settings);
    stop = rt.startDownloads();
    await committed.promise;
    rt.requestPlan(document, 'Book');
    const task = rt.downloadTasks(document)[0];
    expect(task.chapters).toEqual(['section-0']);
    rt.toggleTask(task);
    expect(task.state).toBe('paused');
    publish.resolve();
    await vi.waitFor(async () => expect((await repo.tasks())[0]).toMatchObject({
      chapters: expanded, paused: expanded, state: 'paused',
    }), { interval: 1 });
    expect(task.chapters).toEqual(expanded);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(mock.provider).toHaveBeenCalledTimes(0);
  } finally {
    publish.resolve();
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    store.close();
  }
});

it('checks an existing genuinely section-only EPUB once across launches', async () => {
  const store = testCatalog();
  try {
    await store.catalog.initialize();
    const repo = new OfflineRepository(store.catalog, {} as AudioFiles);
    mock.repository = repo;
    const archive = unzipSync(splitEpub());
    archive['nav.xhtml'] = strToU8('<html><body/></html>');
    mock.epub = zipSync(archive);
    mock.open.mockClear();
    await repo.savePlan(document, navigationPlan({ sections: spine, chapters: [] }));
    for (let launch = 0; launch < 2; launch++) {
      vi.resetModules();
      const rt = await import('../../src/offline/runtime');
      rt.requestPlan(document, 'Book');
      await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
      expect(rt.planOf(document)?.chapters.map(c => c.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
      expect(rt.preparationRequest()).toBeNull();
      expect(mock.open).toHaveBeenCalledTimes(1);
    }
  } finally {
    store.close();
  }
});

it('places historical sentences by the fragment even when the current splitter joins across it', async () => {
  const store = testCatalog();
  try {
    const body = '<p id="a">It begins</p><p id="b">with this end.</p>';
    const archive = unzipSync(splitEpub());
    archive['s.xhtml'] = strToU8('<html><body>' + body + '</body></html>');
    mock.epub = zipSync(archive);
    const page = standInPage();
    page.addSection(0, body);
    await store.catalog.initialize();
    const repo = new OfflineRepository(store.catalog, {} as AudioFiles);
    mock.repository = repo;
    await repo.savePlan(document, navigationPlan({ sections: spine, chapters: [] }));
    await repo.saveSection(document, 0, [{ id: 'section-0', depth: 0, parent: null, title: 'Part 1', texts: ['It begins', 'with this end.'] }]);
    vi.resetModules();
    const rt = await import('../../src/offline/runtime');
    rt.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(rt.preparationRequest()).not.toBeNull(), { interval: 1 });
    const request = rt.preparationRequest()!;
    const msg = await page.prepare(request.section, request.points, request.token);
    const current = sectionChapters(0, msg.blocks, msg.points, msg.language);
    expect(current.map(c => c.texts)).toEqual([['It begins with this end.'], []]);
    rt.finishPreparation(request.token, sectionChapters(0, msg.blocks, msg.points, msg.language, request.locatePreparedText));
    await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
    expect((await repo.chapter(document, 'nav.0.0'))?.texts).toEqual(['It begins']);
    expect((await repo.chapter(document, 'nav.0.1'))?.texts).toEqual(['with this end.']);
  } finally {
    store.close();
  }
});

it('reopens Download without a stale plan after removal during an EPUB navigation check (#1056)', async () => {
  vi.resetModules();
  const store = testCatalog();
  const gate = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();
  try {
    await store.catalog.initialize();
    mock.epub = splitEpub();
    const repo = new OfflineRepository(store.catalog, hostFiles(''));
    mock.repository = repo;
    const first = await import('../../src/offline/runtime');
    first.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(first.indexingState(document)).toBeUndefined(), { interval: 1 });
    vi.resetModules();
    const rt = await import('../../src/offline/runtime');
    const read = store.catalog.navigationChecked.bind(store.catalog);
    vi.spyOn(store.catalog, 'navigationChecked').mockImplementationOnce(async key => {
      const answer = await read(key);
      checked.resolve();
      await gate.promise;
      return answer;
    });
    rt.requestPlan(document, 'Book');
    await checked.promise;
    await rt.removeDownloads(document);
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(await repo.plan(document)).toBeNull();
    rt.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
    expect(rt.planOf(document)?.chapters[0].title).toBe('Volume');
    expect(await repo.plan(document)).toEqual(rt.planOf(document));
  } finally {
    gate.resolve();
    store.close();
  }
});

it('retries an interrupted split on the next open without restarting the runtime', async () => {
  const store = testCatalog();
  try {
    await store.catalog.initialize();
    mock.epub = splitEpub();
    const repo = new OfflineRepository(store.catalog, {} as AudioFiles);
    mock.repository = repo;
    await repo.savePlan(document, navigationPlan({ sections: spine, chapters: [] }));
    const page = standInPage();
    page.addSection(0, bodies[0]);
    const original = await page.prepare(0, [], 1);
    await repo.saveSection(document, 0, sectionChapters(0, original.blocks, [], original.language));
    vi.resetModules();
    const rt = await import('../../src/offline/runtime');
    rt.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(rt.preparationRequest()).not.toBeNull(), { interval: 1 });
    const token = rt.preparationRequest()!.token;
    rt.failPreparation(token, 'Interrupted');
    await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
    expect(rt.planOf(document)?.chapters.map(c => c.id)).toEqual(['section-0', 'section-1', 'section-2']);
    rt.requestPlan(document, 'Book');
    await vi.waitFor(() => expect(rt.preparationRequest()?.token).toBeGreaterThan(token), { interval: 1 });
    const request = rt.preparationRequest()!;
    const reply = await page.prepare(0, request.points, request.token);
    rt.finishPreparation(request.token, sectionChapters(0, reply.blocks, reply.points, reply.language, request.locatePreparedText));
    await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
    expect((await repo.plan(document))?.chapters.map(c => c.title)).toEqual(['Volume', 'Part 1', 'First', 'Second', 'End', 'Later']);
  } finally {
    store.close();
  }
});

it.each(['normal', 'read refusal', 'commit refusal'] as const)(
  'refreshes image labels on an existing Download and preserves prepared audio — %s (#503)', async fault => {
    const folder = mkdtempSync(join(process.cwd(), '.plan-upgrade-'));
    const store = testCatalog();
    const repo = new OfflineRepository(store.catalog, hostFiles(folder));
    mock.repository = repo;
    mock.open.mockClear();
    mock.provider.mockClear();
    const saved = { id: 'nav.0', title: 'Chapter', parent: null, depth: 0, section: 0, fragment: '' };
    const task: DownloadTask = { id: 'paused', document, voice: full, chapters: [saved.id], state: 'paused', error: null, failed: [] };
    const bytes = strToU8('Saved audio');
    mock.epub = zipSync({
      'META-INF/container.xml': strToU8('<container><rootfile full-path="package.opf"/></container>'),
      'package.opf': strToU8('<package><manifest><item id="s" href="s.xhtml"/><item id="n" href="nav.xhtml" properties="nav"/></manifest><spine><itemref idref="s"/></spine></package>'),
      'nav.xhtml': strToU8('<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="s.xhtml">Chapter <img alt="One" src="one.png"/></a></li></ol></nav></html>'),
      's.xhtml': strToU8('<html><body><p>First.</p></body></html>'),
    });
    async function open() {
      vi.resetModules();
      const rt = await import('../../src/offline/runtime');
      rt.requestPlan(document, 'Book');
      await vi.waitFor(() => expect(rt.indexingState(document)).toBeUndefined(), { interval: 1 });
      expect(rt.preparationRequest()).toBeNull();
      const title = rt.planOf(document)?.chapters[0].title;
      expect((await repo.chapter(document, saved.id))?.title).toBe(title);
      return title;
    }
    try {
      await store.catalog.initialize();
      await repo.savePlan(document, navigationPlan({ sections, chapters: [saved] }));
      await repo.saveSection(document, 0, [{ ...saved, texts: ['First.'] }]);
      await repo.saveClip(document, full, 'First.', { audio: 'encoded', bytes, mediaType: 'audio/mp4' }, () => true);
      await store.catalog.saveTasks([task]);
      const before = await repo.chapter(document, saved.id);
      const members = () => store.connection.getAllAsync('SELECT * FROM memberships');
      const keys = await members();
      if (fault === 'read refusal') mock.open.mockImplementationOnce(() => { throw new Error('File unavailable'); });
      if (fault === 'commit refusal') await store.connection.execAsync(`CREATE TRIGGER refuse_titles BEFORE INSERT ON state
        WHEN NEW.name LIKE 'navigation-checked:%' BEGIN SELECT RAISE(ABORT,'Refused'); END`);
      if (fault !== 'normal') expect(await open()).toBe('Chapter');
      if (fault === 'commit refusal') await store.connection.execAsync('DROP TRIGGER refuse_titles');
      expect(await open()).toBe('Chapter One');
      expect(await open()).toBe('Chapter One');
      expect(mock.open).toHaveBeenCalledTimes(fault === 'normal' ? 1 : 2);
      expect(await repo.chapter(document, saved.id)).toEqual({ ...before, title: 'Chapter One' });
      expect(await members()).toEqual(keys);
      expect(await repo.tasks()).toEqual([task]);
      expect((await repo.readClip(document, full, 'First.')).clip).toMatchObject({ bytes: Buffer.from(bytes) });
      expect(mock.provider).not.toHaveBeenCalled();
    } finally {
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
