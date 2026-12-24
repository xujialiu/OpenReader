import { sdtFixture } from './pdf-sdt-fixture';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { File } from 'expo-file-system';
import { strToU8, zipSync } from 'fflate';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportCover, scanCover, slideCover } from './cover-files';
import { installNowPlayingDouble } from '../now-playing/native-double';

import { asDocumentId, createLocator, readingPlaceAt } from '../../src/core/document';
import type { NowPlayingReading } from '../../modules/open-reader-now-playing';
import { useNowPlaying } from '../../src/now-playing';
import { useDocumentCover } from '../../src/app/document-cover';
import { openDocument, type OpenDocument } from '../../src/app/document';
import { importDocument } from '../../src/app/import-document';
import { documentFile, readLibrary } from '../../src/app/library';
import { forgetPdf, loadPdf, removeLibraryPdf } from '../../src/app/pdf';
import { useLibrary, type Library } from '../../src/app/use-library';
import { readPdfPlan } from '../../src/offline/pdf-plan';

// Only native calls and files are doubled. The folder, display names,
// Library, import and duplicate paths use their production stores.
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), folders: new Set<string>(), inspect: vi.fn(), cover: vi.fn(), refuse: '', unreadable: '',
  alert: vi.fn(), readSdt: vi.fn(), extractCached: vi.fn(), forgetExtraction: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, Alert: { alert: disk.alert } }));
vi.mock('expo', () => ({ requireNativeModule: () => disk }));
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
installNowPlayingDouble({
  addListener: () => ({ remove() {} }),
  hide() {},
  setPosition() {},
  show(reading) { published.push(reading); },
});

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

describe('preparing an imported PDF (#741)', () => {
  const idle = vi.fn<(start: () => void) => void>();
  const text = 'The rain fell.';
  const source = JSON.stringify({ outline: [], pages: [{ label: '1', text, width: 320, height: 480,
    lines: [{ start: 0, end: text.length, x: 30, y: 100, width: 80, height: 12 }] }] });

  beforeEach(() => {
    vi.stubGlobal('requestIdleCallback', idle.mockReset());
    disk.extractCached.mockReset().mockResolvedValue(source);
    disk.readSdt.mockResolvedValue(sdtFixture(JSON.parse(source)));
    disk.forgetExtraction.mockReset().mockResolvedValue(undefined);
    disk.alert.mockReset();
  });
  afterEach(async () => {
    disk.forgetExtraction.mockReset().mockResolvedValue(undefined);
    await forgetPdf(id);
    idle.mock.lastCall?.[0]();
    vi.unstubAllGlobals();
  });
  const importPaper = (file = fixture('Files/Paper.pdf'), open = vi.fn()) =>
    act(async () => { await importDocument(library, file, { move: false }, open); });
  const runIdle = () => act(async () => { idle.mock.lastCall![0](); });

  it('starts on the saved original before a tap and joins Reading and Download to that single extraction', async () => {
    let finish!: (json: string) => void;
    disk.extractCached.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    const open = vi.fn();
    await importPaper(fixture('Files/Paper.pdf'), open);
    expect(library.current(id)?.title).toBe('Paper');
    expect(open).not.toHaveBeenCalled();
    expect(disk.extractCached).not.toHaveBeenCalled();
    await runIdle();
    expect(disk.extractCached).toHaveBeenCalledExactlyOnceWith(documentFile(id, 'pdf').uri, id);
    const reading = loadPdf(id, { signal: new AbortController().signal });
    const download = readPdfPlan(id);
    await vi.dynamicImportSettled();
    finish(source);
    expect((await reading).blocks).toHaveLength(1);
    expect((await download).chapters[0].texts).toEqual([text]);
    expect(disk.extractCached).toHaveBeenCalledTimes(1);
  });

  it('keeps the registered PDF available for a Download retry when idle extraction fails', async () => {
    disk.extractCached.mockRejectedValueOnce(new Error('Source temporarily unavailable'));
    await importPaper();
    await runIdle();
    expect(disk.extractCached).toHaveBeenCalledTimes(1);
    expect(library.current(id)?.title).toBe('Paper');
    expect((await readPdfPlan(id)).chapters[0].texts).toEqual([text]);
    expect(disk.extractCached).toHaveBeenCalledTimes(2);
  });

  it('leaves both duplicate choices, cancelled Keep Both and a refused registration out of the queue', async () => {
    await act(async () => { await library.add(fixture('Files/Paper.pdf'), { move: false }); });
    const open = vi.fn();
    const choose = (index: number) => disk.alert.mockImplementationOnce((_title, _message, buttons) => buttons[index].onPress());
    choose(0);
    await importPaper(fixture('Files/Renamed.pdf'), open);
    expect(open).not.toHaveBeenCalled();
    choose(1);
    await importPaper(fixture('Files/Renamed.pdf'), open);
    expect(open).toHaveBeenCalledExactlyOnceWith(id);
    choose(0);
    await importPaper(fixture('Other/Paper.pdf', bytes + 'New edition'));
    disk.refuse = 'library.json';
    await act(async () => {
      await expect(importDocument(library, fixture('Other/Separate.pdf', bytes + 'Separate'), { move: false }, open))
        .rejects.toThrow('Refused');
    });
    expect(readLibrary().entries.map(entry => entry.id)).toEqual([id]);
    expect(idle).not.toHaveBeenCalled();
    expect(disk.extractCached).not.toHaveBeenCalled();
  });

  it('preserves the active extraction when the catalogue refuses deletion', async () => {
    let finish!: (json: string) => void;
    disk.extractCached.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    await importPaper();
    await runIdle();
    disk.refuse = 'library.json';
    await act(async () => {
      await expect(removeLibraryPdf(library, id)).rejects.toThrow('Refused');
    });
    expect(readLibrary().entries.map(entry => entry.id)).toEqual([id]);
    expect(disk.forgetExtraction).not.toHaveBeenCalled();
    const reading = loadPdf(id);
    finish(source);
    expect((await reading).source.pages[0].text).toBe(text);
    expect(disk.extractCached).toHaveBeenCalledOnce();
  });

  it('reports a native cleanup failure after a successful removal and skips a second delete', async () => {
    await importPaper();
    const error = new Error('Native cleanup failed');
    disk.forgetExtraction.mockRejectedValueOnce(error);
    await act(async () => { await expect(removeLibraryPdf(library, id)).rejects.toBe(error); });
    expect(library.current(id)).toBeNull();
    await removeLibraryPdf(library, id);
    await runIdle();
    expect(disk.forgetExtraction).toHaveBeenCalledExactlyOnceWith(id);
    expect(disk.extractCached).not.toHaveBeenCalled();
  });

  it.each(['success', 'Saved Highlights', 'original'])('invalidates once after committed removal with %s and isolates the reimport', async outcome => {
    let finishOld!: (json: string) => void;
    disk.extractCached.mockReturnValueOnce(new Promise<string>(resolve => { finishOld = resolve; }));
    await importPaper();
    await runIdle();
    const old = loadPdf(id);
    const cleanupError = new Error(outcome);
    const refuse = () => { throw cleanupError; };
    const fault = outcome === 'original' ? vi.spyOn(File.prototype, 'delete').mockImplementationOnce(refuse)
      : outcome === 'Saved Highlights' ? vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce(refuse) : null;
    let failNativeCleanup: ((error: Error) => void) | undefined;
    try {
      await act(async () => {
        if (fault) {
          disk.forgetExtraction.mockImplementationOnce(() => new Promise<void>((_, reject) => { failNativeCleanup = reject; }));
          await expect(removeLibraryPdf(library, id)).rejects.toBe(cleanupError);
        } else await removeLibraryPdf(library, id);
      });
    } finally { fault?.mockRestore(); }
    expect(readLibrary().entries).toEqual([]);
    await importPaper();
    // Immediate Reading takes the reimport before its idle callback.
    const reading = loadPdf(id);
    finishOld(source);
    failNativeCleanup?.(new Error('Native cleanup failed'));
    await expect(old).rejects.toThrow('cancelled');
    const fresh = await reading;
    await runIdle();
    expect(disk.forgetExtraction).toHaveBeenCalledExactlyOnceWith(id);
    expect(await loadPdf(id)).toBe(fresh);
    expect(fresh.source.pages[0].text).toBe(text);
    expect(disk.extractCached).toHaveBeenCalledTimes(2);
  });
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
  await act(async () => { release(reportCover.bytes); });
  expect(published).toMatchObject([{ title: 'Report', playing: true, cover: expect.stringMatching(/^file:\/\/\/cache\//) }]);
  expect(disk.files.get(published[0].cover)).toBe(reportCover.stored);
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
    .mockResolvedValueOnce(scanCover.bytes)
    .mockRejectedValue(new Error('Already preparing this page'));
  const a = await openDocument(library.current(id)!, 'A');
  await play(a);
  await play(await openDocument(library.current(digest(other))!, 'B'));
  await play(a);
  const pictures = () => published.map(({ title, cover }) => [title, disk.files.get(cover)]);
  expect(pictures()).toEqual([['B', scanCover.stored]]);
  await act(async () => { finishA(reportCover.bytes); });
  expect(pictures()).toEqual([['B', scanCover.stored], ['A', reportCover.stored]]);
});

it.each(['damaged', 'unreadable'])('discards the %s cached image, falls back if rendering fails, and retries next Reading (#739)', async problem => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  const report = await openDocument(library.current(id)!, 'Report');
  disk.cover.mockResolvedValueOnce(reportCover.bytes)
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(scanCover.bytes);
  await play(report);
  const saved = published[0].cover;
  expect(disk.files.get(saved)).toBe(reportCover.stored);
  if (problem === 'unreadable') disk.unreadable = saved;
  else disk.files.set(saved, slideCover.stored);
  await act(async () => { player!.unmount(); player = undefined; });
  await play(report);
  expect(published[1].cover).toBe('');
  expect(disk.files.has(saved)).toBe(false);
  await act(async () => { player!.unmount(); player = undefined; });
  await play(report);
  expect(disk.files.get(published[2].cover)).toBe(scanCover.stored);
});

it('removes the stored page only after Library deletion succeeds (#739)', async () => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  disk.cover.mockResolvedValue(reportCover.bytes);
  await play(await openDocument(library.current(id)!, 'Report'));
  const picture = published[0].cover;
  disk.refuse = 'library.json';
  await act(async () => { expect(() => library.remove(id)).toThrow('Refused'); });
  expect(disk.files.get(picture)).toBe(reportCover.stored);
  disk.refuse = '';
  await act(async () => { library.remove(id); });
  expect(documentFile(id, 'pdf').exists).toBe(false);
  expect([...disk.files.values()]).not.toContain(reportCover.stored);
});

it.each([
  ['Saved Highlights', 'saved'], ['Saved Highlights', 'pending'],
  ['original', 'saved'], ['original', 'pending'],
])('clears a removed PDF’s Cover even if deleting the %s fails with the picture %s (#739)', async (failure, state) => {
  await act(async () => { await library.add(fixture('Files/Report.pdf'), { move: false }); });
  let finish!: (page: Uint8Array) => void;
  disk.cover.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await play(await openDocument(library.current(id)!, 'Report'));
  const complete = () => act(async () => { finish(reportCover.bytes); });
  if (state === 'saved') {
    await complete();
    expect(disk.files.get(published[0].cover)).toBe(reportCover.stored);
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
  expect([...disk.files.values()]).not.toContain(reportCover.stored);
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
  const late = () => act(async () => { old(reportCover.bytes); });
  if (order === 'before reimport') await late();
  expect([...disk.files.values()]).not.toContain(reportCover.stored);
  await add();
  if (order === 'during reimport') await late();
  expect(published).toEqual([]);
  await act(async () => { fresh(scanCover.bytes); });
  if (order === 'after replacement') await late();
  expect(published).toHaveLength(1);
  expect(disk.files.get(published[0].cover)).toBe(scanCover.stored);
  expect([...disk.files.values()]).not.toContain(reportCover.stored);
});

it('waits for a new Cover when removal and reimport share a render with the same Document Id (#739)', async () => {
  await act(async () => { await library.add(fixture('Files/Old.pdf'), { move: false }); });
  disk.cover.mockResolvedValueOnce(reportCover.bytes);
  await play(await openDocument(library.current(id)!, 'Old'));
  await act(async () => {
    library.remove(id);
    await library.add(fixture('Files/New.pdf'), { move: false });
  });
  let finish!: (page: Uint8Array) => void;
  disk.cover.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await play(await openDocument(library.current(id)!, 'New'));
  expect(published.map(item => item.title)).toEqual(['Old']);
  await act(async () => { finish(scanCover.bytes); });
  expect(published.map(item => item.title)).toEqual(['Old', 'New']);
  expect(disk.files.get(published[1].cover)).toBe(scanCover.stored);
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
