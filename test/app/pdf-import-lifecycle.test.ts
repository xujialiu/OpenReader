import { createHash } from 'node:crypto';
import Module from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { File } from 'expo-file-system';
import { strToU8, zipSync } from 'fflate';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { asDocumentId, createLocator, readingPlaceAt } from '../../src/core/document';
import type { NowPlayingReading } from '../../modules/open-reader-now-playing';
import { useNowPlaying } from '../../src/now-playing';
import { useDocumentCover } from '../../src/app/document-cover';
import { openDocument, type OpenDocument } from '../../src/app/document';
import { importDocument } from '../../src/app/import-document';
import { documentFile, readLibrary } from '../../src/app/library';
import { useLibrary, type Library } from '../../src/app/use-library';

// Only native calls and files are doubled. The folder, display names,
// Library, import and duplicate paths use their production stores.
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), folders: new Set<string>(), inspect: vi.fn(), cover: vi.fn(), refuse: '', unreadable: '',
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo', () => ({ requireNativeModule: () => ({ inspect: disk.inspect, cover: disk.cover }) }));
vi.mock('../../src/app/epub-publication', () => ({ prepareEpubPublication: vi.fn() }));
vi.mock('expo-file-system', async () => (await import('./cover-files')).fileSystem(disk));
vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: {
    writeJson(uri: string, text: string) {
      if (disk.refuse && uri.endsWith(disk.refuse)) throw new Error('Refused');
      disk.files.set(uri, text);
    },
    replaceFile(source: string, destination: string) {
      if (!disk.files.has(source)) throw new Error('Staging file missing');
      disk.files.set(destination, disk.files.get(source)!);
      disk.files.delete(source);
    },
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const bytes = '%PDF-1.7\n%\xff\nInvented report.\n%%EOF';
const digest = (text: string) => asDocumentId('sha256:' + createHash('sha256')
  .update('openreader-pdf-v1\n').update(text, 'latin1').digest('hex'))!;
const id = digest(bytes);
function fixture(name: string, text = bytes) {
  const file = new File('file:///' + name);
  disk.files.set(file.uri, text);
  return file;
}
// Observe the metadata sent to the iOS module, loaded on demand via require().
const published: NowPlayingReading[] = [];
const loader = Module as unknown as { _load(request: string, ...args: unknown[]): unknown };
const load = loader._load;
loader._load = function (request, ...args) {
  if (!request.endsWith('modules/open-reader-now-playing')) return load.call(this, request, ...args);
  return { default: {
    addListener: () => ({ remove() {} }), hide() {},
    show(reading: NowPlayingReading) { published.push(reading); },
  } };
};
afterAll(() => { loader._load = load; });

function Reading({ document }: { document: OpenDocument }) {
  const cover = useDocumentCover(document.identity);
  useNowPlaying({ title: document.title, chapter: '', cover, playing: true, rate: 1, live: true, onIntent() {} });
  return null;
}
let player: ReactTestRenderer | undefined;
async function play(document: OpenDocument) {
  await act(async () => {
    const reading = createElement(Reading, { document });
    if (player) player.update(reading);
    else player = create(reading);
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

let library: Library;
let tree: ReactTestRenderer;
async function mount() {
  function Shelf() {
    const value = useLibrary();
    useEffect(() => { library = value; }, [value]);
    return null;
  }
  await act(async () => { tree = create(createElement(Shelf)); });
}
beforeEach(async () => {
  disk.files.clear();
  disk.unreadable = '';
  published.length = 0;
  disk.cover.mockReset();
  disk.folders.clear();
  disk.refuse = '';
  disk.inspect.mockReset().mockImplementation(async (uri: string) => {
    const text = disk.files.get(uri)!;
    if (text === 'locked') throw new Error('Password required');
    return digest(text);
  });
  await mount();
});
afterEach(async () => {
  await act(async () => { tree.unmount(); player?.unmount(); player = undefined; });
  expect([...disk.files.keys(), ...disk.folders].filter(path => path.includes('/.import-'))).toEqual([]);
});

it.each([true, false])('keeps the inspected bytes through Keep Both with move=%s (#678)', async move => {
  const held = fixture('Files/Paper.pdf', bytes + 'Another edition');
  const paper = fixture(move ? 'documents/Inbox/Paper.PDF' : 'Files/Paper.PDF');
  await act(async () => {
    await library.add(held, { move: false });
    const result = await library.add(paper, { move, nameTaken: async () => {
      disk.files.set(paper.uri, 'locked');
      return true;
    } });
    expect(result).toMatchObject({ duplicate: false, entry: { title: 'Paper 2', id, format: 'pdf' } });
  });
  expect(disk.files.get(documentFile(id, 'pdf').uri)).toBe(bytes);
  expect(paper.exists).toBe(!move);
  expect(held.exists).toBe(true);
});

it('preserves the original and position on a duplicate, then deletes and reimports cleanly', async () => {
  const source = fixture('Files/Report.pdf');
  const place = readingPlaceAt(createLocator('pdf', 'pdf:1:2:3'), 'New line.', 0, 9);
  await act(async () => {
    await library.add(source, { move: false });
    library.rename(id, 'My paper');
    library.reached(id, place);
  });
  const saved = library.current(id);
  const incoming = fixture('documents/Inbox/Renamed.pdf');
  disk.inspect.mockImplementationOnce(async (uri: string) => {
    const inspected = digest(disk.files.get(uri)!);
    disk.files.set(incoming.uri, bytes + 'Edited');
    return inspected;
  });
  const kept = documentFile(id, 'pdf');
  await act(async () => {
    expect(await library.add(incoming, { move: true })).toEqual({ entry: saved, duplicate: true });
  });
  expect(incoming.exists).toBe(false);
  expect(disk.files.get(kept.uri)).toBe(bytes);
  expect(readLibrary().entries).toEqual([saved]);
  await act(async () => { tree.unmount(); });
  await mount();
  expect(library.current(id)).toEqual(saved);
  await act(async () => {
    library.remove(id);
    expect(kept.exists).toBe(false);
    expect(await library.add(source, { move: false })).toMatchObject({
      duplicate: false, entry: { title: 'Report', position: null, id },
    });
  });
  expect(disk.files.get(source.uri)).toBe(bytes);
  expect(disk.files.get(kept.uri)).toBe(bytes);
});

it.each(['library.json', 'library-folders.json'])('restores prior bytes on refusal by %s', async refuse => {
  const kept = documentFile(id, 'pdf');
  disk.files.set(kept.uri, 'Prior bytes');
  const source = fixture('documents/Inbox/Paper.pdf');
  disk.refuse = refuse;
  await act(async () => {
    await expect(importDocument(library, source, { move: true }, vi.fn())).rejects.toThrow('Refused');
  });
  expect(source.exists).toBe(false);
  expect(disk.files.get(kept.uri)).toBe('Prior bytes');
  expect(readLibrary().entries).toEqual([]);
});

it('leaves an external original intact and clears refused Inbox copies', async () => {
  for (const move of [false, true]) {
    const source = fixture(move ? 'documents/Inbox/Locked.pdf' : 'Files/Locked.pdf', 'locked');
    await act(async () => {
      await expect(importDocument(library, source, { move }, vi.fn())).rejects.toThrow('Password required');
    });
    expect(source.exists).toBe(!move);
  }
  expect(readLibrary().entries).toEqual([]);
});

it('cancelling Keep Both discards only the private snapshot', async () => {
  const incoming = fixture('temporary/Paper.pdf', bytes + 'Second edition');
  await act(async () => {
    await library.add(fixture('Files/Paper.pdf'), { move: false });
    expect(await library.add(incoming, { move: true, nameTaken: async () => false })).toBeNull();
  });
  expect(incoming.exists).toBe(true);
  expect(readLibrary().entries.map(entry => entry.id)).toEqual([id]);
  expect(disk.files.get(documentFile(id, 'pdf').uri)).toBe(bytes);
});

it('opens a new PDF while its Cover is pending and first publishes Now Playing with the saved page (#739)', async () => {
  let release!: (page: Uint8Array) => void;
  const pending = new Promise<Uint8Array>(resolve => { release = resolve; });
  disk.cover.mockImplementation(async (uri: string) => {
    if (uri !== documentFile(id, 'pdf').uri || disk.files.get(uri) !== bytes) throw new Error('Wrong original');
    return pending;
  });
  await act(async () => { await library.add(fixture('Inbox/Report.pdf'), { move: true }); });
  await play(await openDocument(library.current(id)!, 'Report'));
  expect(published).toEqual([]);
  await act(async () => { release(Uint8Array.of(255, 216, 1, 255, 217)); });
  expect(published).toMatchObject([{ title: 'Report', playing: true, cover: expect.stringMatching(/^file:\/\/\/cache\//) }]);
  expect(disk.files.get(published[0].cover)).toBe('\xff\xd8\x01\xff\xd9');
});

it('shares the pending page across Readings and never pairs it with the wrong title (#739)', async () => {
  const other = bytes + 'Two';
  await act(async () => {
    await library.add(fixture('Files/A.pdf'), { move: false });
    await library.add(fixture('Files/B.pdf', other), { move: false });
  });
  let finishA!: (page: Uint8Array) => void;
  const pending = new Promise<Uint8Array>(resolve => { finishA = resolve; });
  disk.cover.mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(Uint8Array.of(255, 216, 2, 255, 217))
    .mockRejectedValue(new Error('Already preparing this page'));
  const a = await openDocument(library.current(id)!, 'A');
  await play(a);
  await play(await openDocument(library.current(digest(other))!, 'B'));
  await play(a);
  const pictures = () => published.map(({ title, cover }) => [title, disk.files.get(cover)]);
  expect(pictures()).toEqual([['B', '\xff\xd8\x02\xff\xd9']]);
  await act(async () => { finishA(Uint8Array.of(255, 216, 1, 255, 217)); });
  expect(pictures()).toEqual([['B', '\xff\xd8\x02\xff\xd9'], ['A', '\xff\xd8\x01\xff\xd9']]);
});

it.each(['damaged', 'unreadable'])('discards the %s cached image, falls back if rendering fails, and retries next Reading (#739)', async problem => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  const report = await openDocument(library.current(id)!, 'Report');
  disk.cover.mockResolvedValueOnce(Uint8Array.of(255, 216, 1, 255, 217))
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(Uint8Array.of(255, 216, 2, 255, 217));
  await play(report);
  const saved = published[0].cover;
  expect(disk.files.get(saved)).toBe('\xff\xd8\x01\xff\xd9');
  if (problem === 'unreadable') disk.unreadable = saved;
  else disk.files.set(saved, '\xff\xd8\x00\xff\xd9');
  await act(async () => { player!.unmount(); player = undefined; });
  await play(report);
  expect(published[1].cover).toBe('');
  expect(disk.files.has(saved)).toBe(false);
  await act(async () => { player!.unmount(); player = undefined; });
  await play(report);
  expect(disk.files.get(published[2].cover)).toBe('\xff\xd8\x02\xff\xd9');
});

it('removes the stored page only after Library deletion succeeds (#739)', async () => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  disk.cover.mockResolvedValue(Uint8Array.of(255, 216, 1, 255, 217));
  await play(await openDocument(library.current(id)!, 'Report'));
  const picture = published[0].cover;
  disk.refuse = 'library.json';
  await act(async () => { expect(() => library.remove(id)).toThrow('Refused'); });
  expect(disk.files.get(picture)).toBe('\xff\xd8\x01\xff\xd9');
  disk.refuse = '';
  await act(async () => { library.remove(id); });
  expect(documentFile(id, 'pdf').exists).toBe(false);
  expect([...disk.files.values()]).not.toContain('\xff\xd8\x01\xff\xd9');
});

it.each([
  ['Saved Highlights', 'saved'], ['Saved Highlights', 'pending'],
  ['original', 'saved'], ['original', 'pending'],
])('clears a removed PDF’s Cover even if deleting the %s fails with the picture %s (#739)', async (failure, state) => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  let finish!: (page: Uint8Array) => void;
  disk.cover.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await play(await openDocument(library.current(id)!, 'Report'));
  const complete = () => act(async () => { finish(Uint8Array.of(255, 216, 1, 255, 217)); });
  if (state === 'saved') {
    await complete();
    expect(disk.files.get(published[0].cover)).toBe('\xff\xd8\x01\xff\xd9');
  }
  await act(async () => { player!.unmount(); player = undefined; });
  const refuse = () => { throw new Error(failure); };
  const fault = failure === 'original' ? vi.spyOn(File.prototype, 'delete').mockImplementationOnce(refuse)
    : vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce(refuse);
  try {
    await act(async () => { expect(() => library.remove(id)).toThrow(failure); });
  } finally { fault.mockRestore(); }
  expect(readLibrary().entries).toEqual([]);
  if (state === 'pending') await complete();
  expect([...disk.files.values()]).not.toContain('\xff\xd8\x01\xff\xd9');
});

it.each(['before reimport', 'during reimport', 'after replacement'])('discards a deleted PDF’s late page %s (#739)', async order => {
  const source = fixture('Files/Report.pdf');
  const add = async () => {
    await act(async () => { await library.add(source, { move: false }); });
    await play(await openDocument(library.current(id)!, 'Report'));
  };
  let old!: (bytes: Uint8Array) => void;
  let fresh!: (bytes: Uint8Array) => void;
  disk.cover.mockReturnValueOnce(new Promise(resolve => { old = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { fresh = resolve; }));
  await add();
  await act(async () => { player!.unmount(); player = undefined; library.remove(id); });
  const late = () => act(async () => { old(Uint8Array.of(255, 216, 1, 255, 217)); });
  if (order === 'before reimport') await late();
  expect([...disk.files.values()]).not.toContain('\xff\xd8\x01\xff\xd9');
  await add();
  if (order === 'during reimport') await late();
  expect(published).toEqual([]);
  await act(async () => { fresh(Uint8Array.of(255, 216, 2, 255, 217)); });
  if (order === 'after replacement') await late();
  expect(published).toHaveLength(1);
  expect(disk.files.get(published[0].cover)).toBe('\xff\xd8\x02\xff\xd9');
  expect([...disk.files.values()]).not.toContain('\xff\xd8\x01\xff\xd9');
});

it('waits for a new Cover when removal and reimport share a render with the same Document Id (#739)', async () => {
  await act(async () => { await library.add(fixture('Files/Old.pdf'), { move: false }); });
  disk.cover.mockResolvedValueOnce(Uint8Array.of(255, 216, 1, 255, 217));
  await play(await openDocument(library.current(id)!, 'Old'));
  await act(async () => {
    library.remove(id);
    await library.add(fixture('Files/New.pdf'), { move: false });
  });
  let finish!: (page: Uint8Array) => void;
  disk.cover.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await play(await openDocument(library.current(id)!, 'New'));
  expect(published.map(item => item.title)).toEqual(['Old']);
  await act(async () => { finish(Uint8Array.of(255, 216, 2, 255, 217)); });
  expect(published.map(item => item.title)).toEqual(['Old', 'New']);
  expect(disk.files.get(published[1].cover)).toBe('\xff\xd8\x02\xff\xd9');
});

it('retains a declared EPUB Cover and the usual fallback without one (#739)', async () => {
  const books = ['Illustrated', 'Plain'];
  for (const title of books) {
    const id = digest(title);
    const declaration = title === 'Plain' ? '' : '<item properties="cover-image" href="cover.png" media-type="image/png"/>';
    documentFile(id, 'epub').writeSync(zipSync({
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
      'book.opf': strToU8(`<package><manifest>${declaration}</manifest></package>`),
      'cover.png': Uint8Array.of(137, 80, 78, 71),
    }));
    await play(await openDocument({ id, format: 'epub', publicationId: null, publicationIdSource: 'none' }, title));
  }
  expect(published.map(item => item.title)).toEqual(books);
  expect(disk.files.get(published[0].cover)).toBe('\x89PNG');
  expect(published[1].cover).toBe('');
});
