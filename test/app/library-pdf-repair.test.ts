import { File } from 'expo-file-system';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPositionAt, serializeLibrary, type LibraryEntry } from '../../src/core/document';
import { useDocumentCover } from '../../src/app/document-cover';
import { useReadingPercentage } from '../../src/app/document-progress';
import { documentFile } from '../../src/app/library';
import { useLibrary, type Library } from '../../src/app/use-library';
import { reportCover, scanCover } from './cover-files';
import { sdtFixture } from './pdf-sdt-fixture';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), folders: new Set<string>(), refuse: false,
  inspect: vi.fn(), cover: vi.fn(), extractCached: vi.fn(), readSdt: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo', () => ({ requireNativeModule: () => disk }));
vi.mock('expo-file-system', async () => (await import('./cover-files')).fileSystem(disk));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson(uri: string, text: string) { disk.files.set(uri, text); },
  replaceFile(source: string, target: string) {
    if (disk.refuse) throw new Error('Replacement refused');
    disk.files.set(target, disk.files.get(source)!);
    disk.files.delete(source);
  },
} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([['failed', 'a'], ['delayed', 'b'], ['refused', 'c'], ['late extraction', 'd']])('retries a mounted PDF after in-place repair, %s (#1071)', async (mode, digit) => {
  disk.files.clear();
  disk.folders.clear();
  const id = asDocumentId('sha256:' + digit.repeat(64))!;
  const stamp = { at: 10, device: 'phone' };
  const text = 'The next page.';
  const position = readingPositionAt(createLocator('pdf', 'pdf:1:1:0'), text, 0, text.length, stamp);
  const entry: LibraryEntry = { id, format: 'pdf', title: 'Report', position, stamp, publicationId: null, publicationIdSource: 'none' };
  const catalogue = serializeLibrary([entry]);
  disk.files.set('file:///documents/library.json', catalogue);
  const kept = documentFile(id, 'pdf');
  kept.writeSync('Truncated');
  const incoming = new File('file:///Report.pdf');
  incoming.writeSync('Complete');
  const source = { outline: [], pages: [1, 2].map(n => ({
    label: String(n), width: 400, height: 650, text,
    lines: [{ start: 0, end: text.length, x: 40, y: 125, width: 360, height: 12 }],
  })) };
  const late = Promise.withResolvers<Uint8Array>();
  disk.inspect.mockResolvedValue(id);
  disk.cover.mockReset().mockImplementation(async (uri: string) => {
    if (disk.files.get(uri) === 'Complete') return reportCover.bytes;
    if (mode === 'delayed') return late.promise;
    throw new Error('Cannot draw page');
  });
  const extraction = Promise.withResolvers<void>();
  disk.extractCached.mockReset().mockImplementation(async (uri: string) => {
    if (disk.files.get(uri) !== 'Complete') {
      if (mode === 'late extraction') await extraction.promise;
      throw new Error('Cannot open PDF');
    }
    return JSON.stringify(source);
  });
  disk.readSdt.mockResolvedValue(sdtFixture(source));
  let app!: Library;
  let cover: string | null | undefined;
  let percent: number | null = null;
  function Row({ book }: { book: LibraryEntry }) {
    cover = useDocumentCover(book, true);
    percent = useReadingPercentage(book.id, book.position);
    return null;
  }
  function Page() {
    app = useLibrary();
    return app.entries.length ? createElement(Row, { book: app.entries[0] }) : null;
  }
  let view!: ReactTestRenderer;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settle = () => act(async () => {
    await vi.runAllTimersAsync();
    await vi.dynamicImportSettled();
    await vi.runAllTimersAsync();
  });
  try {
    await act(async () => { view = create(createElement(Page)); });
    await settle();
    expect(cover).toBe(mode === 'delayed' ? undefined : null);
    expect(percent).toBeNull();
    expect(disk.extractCached).toHaveBeenCalledOnce();
    disk.refuse = mode === 'refused';
    await act(async () => {
      const adding = app.add(incoming, { move: false });
      if (disk.refuse) await expect(adding).rejects.toThrow('Replacement refused');
      else expect(await adding).toEqual({ entry, duplicate: true });
    });
    await settle();
    await act(async () => {
      late.resolve(scanCover.bytes);
      extraction.resolve();
    });
    await settle();
    expect(disk.files.get('file:///documents/library.json')).toBe(catalogue);
    expect(disk.files.get(kept.uri)).toBe(disk.refuse ? 'Truncated' : 'Complete');
    expect.soft(cover ? disk.files.get(cover) : cover).toBe(disk.refuse ? null : reportCover.stored);
    expect(percent).toBe(disk.refuse ? null : 50);
    expect(disk.cover).toHaveBeenCalledTimes(disk.refuse ? 1 : 2);
  } finally {
    await act(async () => view.unmount());
    vi.useRealTimers();
  }
});
