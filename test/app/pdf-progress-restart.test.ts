import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPositionAt, serializeLibrary, type LibraryEntry } from '../../src/core/document';
import { sdtFixture } from './pdf-sdt-fixture';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), folders: new Set<string>(), modified: 1, full: false,
  extract: vi.fn(), sdt: vi.fn(), system: { OS: 'ios', Version: '27.0' },
}));
vi.mock('react-native', () => ({ Platform: disk.system }));
vi.mock('expo-file-system', async () => {
  const files = (await import('./cover-files')).fileSystem(disk);
  return { ...files, File: class extends files.File {
    get modificationTime() { return this.exists ? disk.modified : null; }
  } };
});
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson(uri: string, value: string) {
    if (disk.full) throw new Error('Full');
    disk.files.set(uri, value);
  },
} }));
vi.mock('expo', () => ({ requireNativeModule: () => ({
  extractCached: disk.extract, readSdt: disk.sdt, forgetExtraction: vi.fn(),
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file = 'file:///documents/library.json';
const stamp = { at: 123, device: 'phone' };
const text = 'A sentence on the page.';
const book = (letter: string, page: number): LibraryEntry => ({
  title: 'Example', id: asDocumentId('sha256:' + letter.repeat(64))!, format: 'pdf',
  publicationId: null, publicationIdSource: 'none', stamp,
  position: readingPositionAt(createLocator('pdf', 'pdf:1:' + page + ':0'), text, 0, text.length, stamp),
});
const entries = [book('a', 1), book('b', 0)];
const source = { outline: [], pages: [1, 2].map(n => ({
  label: String(n), width: 400, height: 650, text,
  lines: [{ start: 0, end: text.length, x: 40, y: 125, width: 360, height: 12 }],
})) };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  disk.files.clear();
  disk.modified = 1;
  disk.full = false;
  disk.system.Version = '27.0';
  disk.files.set(file, serializeLibrary(entries));
  for (const entry of entries) disk.files.set('file:///documents/library/' + entry.id.replace(':', '-') + '.pdf', 'PDF');
  disk.extract.mockReset().mockResolvedValue(JSON.stringify(source));
  disk.sdt.mockReset().mockResolvedValue(sdtFixture(source));
});
afterEach(() => { vi.useRealTimers(); });

// A new module graph and a real parse discard every JS object from the previous launch.
async function launch() {
  vi.resetModules();
  const { readLibrary } = await import('../../src/app/library');
  const { useReadingPercentage } = await import('../../src/app/document-progress');
  const library = readLibrary();
  expect(library.frozen).toBe(false);
  const values: (number | null)[] = [];
  function Row({ entry, index }: { entry: LibraryEntry; index: number }) {
    const progress = useReadingPercentage(entry.id, entry.position);
    values[index] = progress;
    return null;
  }
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(createElement('Rows', null, library.entries.map((entry, index) =>
      createElement(Row, { key: entry.id, entry, index }))));
  });
  const first = values.slice();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    await vi.runAllTimersAsync();
  });
  await act(async () => { view.unmount(); });
  return { first, settled: values };
}

it('shows verified PDF percentages including zero on the first Library render after restart (#767)', async () => {
  expect(await launch()).toEqual({ first: [null, null], settled: [50, 0] });
  expect(disk.extract).toHaveBeenCalledTimes(2);
  expect(await launch()).toEqual({ first: [50, 0], settled: [50, 0] });
  expect(disk.extract).toHaveBeenCalledTimes(2);
  expect(disk.files.get(file)).toBe(serializeLibrary(entries));
  const cache = [...disk.files].filter(([key]) => key.startsWith('file:///cache/'));
  expect(cache).toHaveLength(1);
  expect(cache[0][1]).not.toContain(text);
});

it('does not reuse a different Locator or quotation with an identical Stamp (#767)', async () => {
  await launch();
  const other = book('b', 0);
  other.position = readingPositionAt(other.position!.locator, 'Other.', 0, 6, stamp);
  disk.files.set(file, serializeLibrary([book('a', 0), other]));
  expect(await launch()).toEqual({ first: [null, null], settled: [0, null] });
});

it.each(['version', 'unreadable', 'wrong number', 'replacement', 'OS', 'context', 'Stamp', 'eviction'])(
  'rechecks a PDF after a cache miss from %s (#767)', async reason => {
    await launch();
    const row = book('a', 1);
    const key = [...disk.files.keys()].find(name => name.startsWith('file:///cache/'))!;
    const data = JSON.parse(disk.files.get(key)!);
    switch (reason) {
      case 'version': data.version++; disk.files.set(key, JSON.stringify(data)); break;
      case 'unreadable': disk.files.set(key, '{'); break;
      case 'wrong number': data.records[row.id].percent = 75; disk.files.set(key, JSON.stringify(data)); break;
      case 'replacement': disk.modified++; break;
      case 'OS': disk.system.Version = '27.1'; break;
      case 'context': row.position!.anchor.suffix = 'Only the context changed.'; break;
      case 'Stamp': row.position!.stamp = { ...stamp, at: 456 }; break;
      case 'eviction': disk.files.delete(key); break;
    }
    disk.files.set(file, serializeLibrary([row]));
    expect(await launch()).toEqual({ first: [null], settled: [50] });
    expect((await launch()).first).toEqual([50]);
  },
);

it('keeps in-memory progress on write failure and retries after restart (#767)', async () => {
  disk.full = true;
  expect((await launch()).settled).toEqual([50, 0]);
  disk.full = false;
  expect(await launch()).toEqual({ first: [null, null], settled: [50, 0] });
  expect((await launch()).first).toEqual([50, 0]);
});

it('drops only the removed PDF from the next launch, even on immediate reimport (#767)', async () => {
  await launch();
  await (await import('../../src/app/pdf')).forgetPdf(entries[0].id);
  expect(await launch()).toEqual({ first: [null, 0], settled: [50, 0] });
});

it('persists the newest position when two Library checks join the same extraction (#767)', async () => {
  vi.resetModules();
  const { readLibrary } = await import('../../src/app/library');
  const { pdfProgress } = await import('../../src/app/pdf');
  const { createLocator, readingPositionAt } = await import('../../src/core/document');
  const old = readLibrary().entries[0];
  const fresh = readingPositionAt(createLocator('pdf', 'pdf:1:0:0'), text, 0, text.length, stamp);
  const earlier = pdfProgress(old.id, old.position!, new AbortController().signal);
  const newer = pdfProgress(old.id, fresh, new AbortController().signal);
  await earlier;
  expect(await newer).toBe(0);
  disk.files.set(file, serializeLibrary([book('a', 0)]));
  expect((await launch()).first).toEqual([0]);
});
