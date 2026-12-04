import { strToU8, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { navigationPlan } from '../../src/offline/model';
import { OfflineRepository, type AudioFiles } from '../../src/offline/repository';
import { testCatalog } from './sqlite';

const mock = vi.hoisted(() => ({ repository: null as OfflineRepository | null, epub: new Uint8Array() }));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: { endBackground: async () => {}, addListener: () => ({ remove() {} }) } }));
vi.mock('../../src/keys/store', () => ({}));
vi.mock('../../src/offline/database', () => ({ offlineRepository: async () => mock.repository }));
vi.mock('../../src/app/library', () => ({
  documentFile: () => ({
    size: mock.epub.length,
    open: () => ({ offset: 0, readBytesSync(n: number) { return mock.epub.slice(this.offset, this.offset + n); }, close() {} }),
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
