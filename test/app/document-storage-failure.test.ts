import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { File } from 'expo-file-system';
import { zip, utf8 } from '../core/document/zip-fixture';

import { DOCUMENT_ID_RULE, asDocumentId, createLocator, readingPositionAt, serializeLibrary, type LibraryEntry } from '../../src/core/document';
import { createFolderStore } from '../../src/core/folders';
import { documentFile, keepDocument, migrateDocumentIds, readLibrary } from '../../src/app/library';
import { currentChoice } from '../../src/app/markdown-choice';
import { useDocumentCover } from '../../src/app/document-cover';
import { useReadingPercentage } from '../../src/app/document-progress';
import { reportCover, scanCover } from './cover-files';
import { importDocument } from '../../src/app/import-document';
import { useHandedOverDocuments, type HandedOverFile } from '../../src/app/opened-document';
import { createPositionsTransport } from '../../src/core/sync/transport';
import { serializePositionsFile } from '../../src/core/sync/positions-file';
import { openDocument, pickDocument } from '../../src/app/document';
import { readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import { sourceFormat } from '../../src/app/source-format';
import { useLibrary, type Library } from '../../src/app/use-library';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), directories: new Set<string>(),
  folders: null as string | null, failNames: false, nextFolder: 0, inspectPdf: vi.fn(), pick: vi.fn(), initialURL: vi.fn(), listen: vi.fn(), inaccessible: '',
  refusedSource: '', refusedCleanup: '', failure: null as 'copy' | 'replace' | null, nativeAvailable: true, identify: vi.fn(), alert: vi.fn(), failFolders: false, failLibrary: false,
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, Alert: { alert: disk.alert }, Linking: { getInitialURL: disk.initialURL, addEventListener: disk.listen },
}));
vi.mock('../../src/app/pdf-native', () => ({ nativePdf: vi.fn() }));
vi.mock('/src/app/pdf', () => ({ inspectPdf: disk.inspectPdf, prepareImportedPdf: vi.fn(async () => {}) }));
vi.mock('expo-file-system', () => {
  class File {
    static pickFileAsync = disk.pick;
    uri: string;
    constructor(base: string | { uri: string }, name?: string) {
      const path = typeof base === 'string' ? base : base.uri;
      this.uri = name === undefined ? path : `${path}/${name}`;
    }
    get size() { return Buffer.byteLength(disk.files.get(this.uri) ?? '', 'latin1'); }
    open() {
      const bytes = Buffer.from(disk.files.get(this.uri) ?? '', 'latin1');
      return { offset: 0, readBytesSync(length: number) { return bytes.subarray(this.offset, this.offset + length); }, close() {} };
    }
    get name() { return this.uri.split('/').pop()!; }
    get parentDirectory() {
      const prefix = this.uri.slice(0, this.uri.lastIndexOf('/') + 1);
      return { list: () => [...disk.files.keys()].filter(uri => uri.startsWith(prefix)).map(uri => new File(uri)) };
    }
    get exists() { return this.uri !== disk.inaccessible && disk.files.has(this.uri); }
    textSync() { return disk.files.get(this.uri); }
    get modificationTime() { return 1000; }
    async text() { return this.textSync(); }
    async bytes() { return Uint8Array.from(Buffer.from(disk.files.get(this.uri)!, 'latin1')); }
    async base64() { return disk.files.get(this.uri); }
    writeSync(data: string | Uint8Array) { disk.files.set(this.uri, typeof data === 'string' ? data : Buffer.from(data).toString('latin1')); }
    delete() { if (disk.refusedCleanup === this.uri) throw new Error('Cleanup refused'); disk.files.delete(this.uri); }
    async copy(to: File) { this.copySync(to); }
    copySync(to: File, options?: { overwrite?: boolean }) {
      if (options?.overwrite) disk.files.delete(to.uri);
      else if (to.exists) throw new Error('Destination exists');
      const text = disk.files.get(this.uri);
      if (text === undefined) throw new Error('Source is missing');
      if (disk.failure === 'copy' || this.uri === disk.refusedSource) {
        disk.files.set(to.uri, 'PARTIAL');
        throw new Error('Source disconnected');
      }
      disk.files.set(to.uri, text);
    }
    moveSync(to: File, options?: { overwrite?: boolean }) {
      this.copySync(to, options); this.delete(); this.uri = to.uri;
    }
  }
  class Directory {
    uri: string;
    constructor(base: string | { uri: string }, name: string) {
      this.uri = `${typeof base === 'string' ? base : base.uri}/${name}`;
    }
    create(options?: { idempotent?: boolean }) {
      if (disk.directories.has(this.uri) && !options?.idempotent) throw new Error('Directory exists');
      disk.directories.add(this.uri);
    }
    delete() {
      for (const uri of disk.files.keys()) if (uri.startsWith(`${this.uri}/`)) disk.files.delete(uri);
      disk.directories.delete(this.uri);
    }
  }
  return { File, Directory, Paths: { document: { uri: 'file:///documents' }, cache: { uri: 'file:///cache' } }, FileMode: { ReadOnly: 'r' } };
});
vi.mock('../../modules/open-reader-offline', () => ({
  get offlineNative() {
    return disk.nativeAvailable ? {
      writeJson: (uri: string, text: string) => {
        if (uri.endsWith('/display-names.json')) {
          if (disk.failNames) throw new Error('Name write refused');
        } else if (disk.failLibrary) throw new Error('Library write refused');
        disk.files.set(uri, text);
      },
      replaceFile: (source: string, destination: string) => {
        if (disk.failure === 'replace') throw new Error('Replacement refused');
        const bytes = disk.files.get(source);
        if (bytes === undefined) throw new Error('Source is missing');
        disk.files.set(destination, bytes);
        disk.files.delete(source);
      },
    } : null;
  },
}));
vi.mock('../../src/app/epub-publication', () => ({
  retireChangedPublication: vi.fn(),
  prepareEpubPublication: async (_id: string, file: File) => {
    const saved = disk.files.get(file.uri) ?? '';
    if (!saved.startsWith('PK') && !['OLD EPUB', 'NEW EPUB'].includes(saved)) throw new Error('Lost saved archive');
    return 'file:///fixture/content.opf';
  },
}));
vi.mock('../../src/app/document', async () => ({
  ...(await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document')),
  identifyFile: disk.identify,
}));
vi.mock('../../src/app/folder-storage', () => ({ openFolderStore: () => createFolderStore({
  read: () => disk.folders, write: text => {
    if (disk.failFolders) throw new Error('Folder write refused');
    disk.folders = text;
  }, id: () => 'folder-' + disk.nextFolder++,
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const id = asDocumentId(`sha256:${'a'.repeat(64)}`)!;
const sentence = 'Keep this Reading Position.';
const entry: LibraryEntry = {
  id, format: 'epub', publicationId: null, publicationIdSource: 'none', title: 'Kept Document',
  position: readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), sentence, 0, sentence.length, { at: 2, device: 'phone' }),
  stamp: { at: 1, device: 'phone' },
};
const source = 'file:///source.epub';
const trees: ReactTestRenderer[] = [];
async function mount() {
  let library!: Library;
  function Probe() { library = useLibrary(); return null; }
  await act(async () => { trees.push(create(createElement(Probe))); });
  return { get library() { return library; } };
}
function expectNoStaging() {
  expect([...disk.files.keys()].filter((uri) => uri.includes('/.import-'))).toEqual([]);
  expect([...disk.directories].filter((uri) => uri.includes('/.import-'))).toEqual([]);
}
beforeEach(() => {
  disk.inaccessible = '';
  disk.listen.mockReset();
  disk.refusedSource = ''; disk.refusedCleanup = '';
  disk.alert.mockReset(); disk.folders = null; disk.failNames = false; disk.failFolders = false; disk.failLibrary = false;
  disk.files.clear(); disk.directories.clear(); disk.failure = null; disk.nativeAvailable = true;
  disk.files.set('file:///documents/this-device', 'iPhone-test0001');
  disk.files.set('file:///documents/library-id-rule', DOCUMENT_ID_RULE);
  disk.files.set('file:///documents/library.json', serializeLibrary([entry]));
  disk.files.set(documentFile(id, 'epub').uri, 'OLD EPUB');
  disk.files.set(source, 'NEW EPUB');
  disk.identify.mockReset(); disk.identify.mockResolvedValue({ filesId: entry.id, identity: entry, title: 'Re-added' });
});
afterEach(async () => { await act(async () => { for (const tree of trees.splice(0)) tree.unmount(); }); });

it.each([true, false])('reuses the saved entry across repacks after relaunch, stored directory records = %s (#409)', async storedDirs => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const file = { name: 'EPUB/ch1.xhtml', data: utf8('The same words.') };
  const dir = { name: 'EPUB/', data: new Uint8Array() };
  const packed = (dirs: boolean) => Buffer.from(zip(dirs ? [dir, file] : [file])).toString('latin1');
  disk.files.set(source, packed(storedDirs));
  const original = await identifyFile(new File(source));
  const kept = documentFile(original.identity.id, 'epub').uri;
  disk.files.set(kept, packed(storedDirs));
  disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, id: original.identity.id }]));
  disk.files.set(source, packed(!storedDirs));
  const current = await mount();
  await act(async () => {
    const imported = await current.library.add(new File(source), { move: true });
    expect(imported).toMatchObject({ duplicate: true, entry: { id: original.identity.id, position: entry.position } });
  });
  expect(disk.files.has(source)).toBe(false);
  expect(disk.files.get(kept)).toBe(packed(storedDirs));
  expect(readLibrary().entries).toEqual([{ ...entry, id: original.identity.id }]);
  const changed = { ...file, data: utf8('Other words.') };
  disk.files.set(source, Buffer.from(zip([dir, changed])).toString('latin1'));
  await act(async () => {
    expect(await current.library.add(new File(source), { move: false })).toMatchObject({ duplicate: false });
  });
  expect(readLibrary().entries).toHaveLength(2);
});

it.each(['truncated', 'missing', 'misplaced', 'replacement refused', 'read refused', 'short read'])(
  'reimport of a recognized repack when the saved archive is %s (#923)', async fault => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(identifyFile);
    const chapter = { name: 'EPUB/ch1.xhtml', data: utf8('Chapter one.') };
    const original = Buffer.from(zip([chapter])).toString('latin1');
    const repack = Buffer.from(zip([{ name: 'EPUB/', data: new Uint8Array() }, chapter])).toString('latin1');
    disk.files.set(source, original);
    const { identity } = await identifyFile(new File(source));
    const kept = documentFile(identity.id, 'epub');
    const row = { ...entry, id: identity.id };
    disk.files.set('file:///documents/library.json', serializeLibrary([row]));
    disk.files.set(source, repack);
    const refused = fault === 'read refused' || fault === 'short read';
    if (fault === 'misplaced') disk.files.set(kept.uri, Buffer.from(zip([{ ...chapter, data: utf8('A different book.') }])).toString('latin1'));
    else if (fault !== 'missing') disk.files.set(kept.uri, refused ? original : original.slice(0, -30));
    const app = await mount();
    const open = vi.spyOn(File.prototype, 'open');
    if (refused) {
      const handle = kept.open();
      handle.readBytesSync = () => {
        if (fault === 'read refused') throw new Error('Read refused');
        return new Uint8Array();
      };
      open.mockReturnValueOnce(new File(source).open()).mockReturnValueOnce(handle);
    }
    if (fault === 'replacement refused') disk.failure = 'replace';
    try {
      await act(async () => {
        const adding = app.library.add(new File(source), { move: true });
        if (refused || disk.failure) await expect(adding).rejects.toThrow(/refused|partial read/);
        else expect(await adding).toEqual({ duplicate: true, entry: row });
      });
    } finally { open.mockRestore(); }
    const expected = refused ? original : disk.failure ? original.slice(0, -30) : repack;
    expect(disk.files.get(kept.uri)).toBe(expected);
    expect(disk.files.has(source)).toBe(refused || !!disk.failure);
    expect((await mount()).library.entries).toEqual([row]);
    expectNoStaging();
  });

it('keeps the Note and Sync identity when migration retries a repaired repack (#1025)', async () => {
  const rule = 'file:///documents/library-id-rule';
  disk.files.delete(rule);
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const incoming = new File(source);
  const chapter = { name: 'EPUB/ch1.xhtml', data: utf8(sentence) };
  const original = zip([chapter]);
  incoming.writeSync(original);
  const { identity } = await identifyFile(incoming);
  const row = { ...entry, id: identity.id };
  const kept = documentFile(row.id, 'epub');
  kept.writeSync(original.slice(0, -30));
  disk.files.set('file:///documents/library.json', serializeLibrary([row]));
  const mark = saveHighlight(row.id, {
    section: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'Keep', block: 0, offset: 0, endBlock: 0,
  }, 'Chapter', '1');
  const saved = saveHighlightNote(row.id, mark, 'Important', 10);

  const first = await mount();
  expect(disk.files.has(rule)).toBe(false);
  const [item] = first.library.positionsItems();
  incoming.writeSync(zip([{ name: 'EPUB/', data: new Uint8Array() }, chapter]));
  await act(async () => {
    expect(await first.library.add(incoming, { move: false })).toEqual({ duplicate: true, entry: row });
  });

  const retry = await mount();
  expect(readHighlights(retry.library.entries[0].id)).toEqual([saved]);
  expect(retry.library.positionsItems()).toEqual([item]);
  expect(readLibrary().entries).toEqual([row]);
  expect(disk.files.get(kept.uri)).toBe(disk.files.get(source));
  expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
  const newer = { ...item, stamp: { at: 12, device: 'tablet' } };
  await act(async () => { expect(retry.library.adopt([newer])).toEqual([row.id]); });
  expect(retry.library.positionsItems()).toEqual([newer]);
});

it.each(['complete', 'pending', 'write refused'])('keeps a verified repack without its former ZIP directories, migration %s (#1033)', async mode => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const incoming = new File(source);
  const chapter = { name: 'EPUB/ch1.xhtml', data: utf8(sentence) };
  incoming.writeSync(zip([{ name: 'EPUB/', data: new Uint8Array() }, chapter]));
  const first = await mount();
  const { identity, filesId } = await identifyFile(incoming);
  expect(identity.id).not.toBe(filesId);
  const kept = documentFile(identity.id, 'epub');
  await act(async () => {
    await first.library.add(incoming, { move: false });
    first.library.reached(identity.id, entry.position!);
  });
  const row = first.library.current(identity.id)!;
  const items = first.library.positionsItems();
  const mark = saveHighlight(row.id, {
    section: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'Keep', block: 0, offset: 0, endBlock: 0,
  }, 'Chapter', '1');
  const saved = saveHighlightNote(row.id, mark, 'Repack', 10);
  kept.delete();
  incoming.writeSync(zip([chapter]));
  await act(async () => {
    if (mode === 'write refused') {
      disk.failLibrary = true;
      await expect(first.library.add(incoming, { move: true })).rejects.toThrow('write refused');
      disk.failLibrary = false;
      expect(kept.exists).toBe(false);
      expect(incoming.exists).toBe(true);
    }
    expect(await first.library.add(incoming, { move: false })).toEqual({ duplicate: true, entry: row });
  });
  if (mode === 'pending') disk.files.delete('file:///documents/library-id-rule');
  const retry = await mount();
  expect(retry.library.current(row.id)).toEqual(row);
  expect(readHighlights(row.id)).toEqual([saved]);
  expect(retry.library.positionsItems()).toEqual(items);
  expect(disk.files.get(kept.uri)).toBe(disk.files.get(source));
  await act(async () => {
    expect(await retry.library.add(incoming, { move: false, nameTaken: async () => true })).toEqual({ duplicate: true, entry: row });
  });
  expect(readLibrary().entries).toHaveLength(2);
  // An unrelated publication misplaced later is still a different Document.
  const other = new File('file:///other.epub');
  other.writeSync(zip([{ ...chapter, data: utf8('Other.') }]));
  kept.delete();
  other.copySync(kept);
  const reopened = await mount();
  await act(async () => {
    expect(await reopened.library.add(other, { move: false })).toMatchObject({ duplicate: false });
  });
  expectNoStaging();
});

it.each(['missing', 'truncated', 'misplaced', 'placement refused'])(
  'restores a verified repack after relaunch with its previous archive %s (#1111)', async fault => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(identifyFile);
    const incoming = new File(source);
    disk.files.set('file:///documents/library.json', serializeLibrary([]));
    const chapter = { name: 'EPUB/ch1.xhtml', data: utf8(sentence + fault) };
    incoming.writeSync(zip([{ name: 'EPUB/', data: new Uint8Array() }, chapter]));
    const { identity } = await identifyFile(incoming);
    const first = await mount();
    let folder!: string;
    await act(async () => {
      folder = first.library.folders.create('Books', null);
      await first.library.add(incoming, { move: false, folder });
      first.library.rename(identity.id, 'Saved title');
      first.library.reached(identity.id, entry.position!);
    });
    const row = first.library.current(identity.id)!;
    const mark = saveHighlight(row.id, {
      section: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'Keep', block: 0, offset: 0, endBlock: 0,
    }, 'Chapter', '1');
    const saved = saveHighlightNote(row.id, mark, 'My Note', 12);
    const kept = documentFile(row.id, 'epub');
    kept.delete();
    incoming.writeSync(zip([chapter]));
    await act(async () => {
      if (fault === 'placement refused') {
        disk.failure = 'replace';
        await expect(first.library.add(incoming, { move: false })).rejects.toThrow('Replacement refused');
        disk.failure = null;
      } else {
        expect(await first.library.add(incoming, { move: false })).toEqual({ duplicate: true, entry: row });
        if (fault === 'missing') kept.delete();
        if (fault === 'truncated') kept.writeSync('short');
        if (fault === 'misplaced') kept.writeSync(zip([{ ...chapter, data: utf8('Other.') }]));
      }
    });
    disk.files.delete('file:///documents/library-id-rule');
    const retry = await mount();
    await act(async () => {
      const result = await retry.library.add(incoming, { move: false });
      expect(result).toEqual({ duplicate: true, entry: row });
      expect(readHighlights(result!.entry.id)).toEqual([saved]);
    });
    expect(disk.files.get(kept.uri)).toBe(disk.files.get(source));
    const [item] = first.library.positionsItems();
    const remote = { ...item, stamp: { at: item.stamp.at + 1, device: 'tablet' }, locator: 'epubcfi(/6/2!/4/6)' };
    const transport = createPositionsTransport({
      enabled: () => true, client: async () => ({ download: async () => serializePositionsFile([remote]), upload: vi.fn() }),
      local: retry.library.positionsItems, adopt: retry.library.adopt, now: () => 100, report: vi.fn(),
    });
    await act(async () => { expect(await transport.flush('open')).toMatchObject({ result: 'ok', adopted: [row.id] }); });
    const reopened = await mount();
    expect(reopened.library.folderSnapshot.tree.documents[row.id]).toBe(folder);
    expect(reopened.library.current(row.id)?.title).toBe(row.title);
    expect(reopened.library.positionsItems()).toEqual([remote]);
    expect(reopened.library.entries).toHaveLength(1);
    expect(disk.files.get('file:///documents/library-id-rule')).toBe(DOCUMENT_ID_RULE);
    expectNoStaging();
  });

it.each(['saved', 'read refused'])('does not orphan a Note during migration of a misplaced archive, %s (#1066)', async mode => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const book = (text: string) => zip([{ name: 'chapter.xhtml', data: utf8(text) }]);
  const incoming = new File(source);
  incoming.writeSync(book(sentence + mode));
  const { identity } = await identifyFile(incoming);
  const original = { ...entry, ...identity };
  const kept = documentFile(original.id, 'epub');
  kept.writeSync(book('Different publication'));
  const misplaced = await identifyFile(kept);
  const peer = documentFile(entry.id, 'epub');
  peer.writeSync(book('Unrelated legacy entry'));
  const peerId = (await identifyFile(peer)).identity.id;
  disk.files.set('file:///documents/library.json', serializeLibrary([original, { ...entry, title: 'Peer' }]));
  const rule = 'file:///documents/library-id-rule';
  disk.files.delete(rule);
  const mark = saveHighlight(original.id, {
    section: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'Keep', block: 0, offset: 0, endBlock: 0,
  }, 'Chapter', '1');
  const note = saveHighlightNote(original.id, mark, 'Keep this Note', 12);
  const refused = mode === 'read refused' ? vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce(() => {
    throw new Error('Highlights unavailable');
  }) : null;
  const first = await mount().finally(() => refused?.mockRestore());
  const visible = first.library.current(original.id);
  const recorded = disk.files.has(rule);
  const item = first.library.positionsItems().find(item => item.id === original.id);
  let duplicate;
  await act(async () => {
    duplicate = (await first.library.add(incoming, { move: false }))?.duplicate;
  });
  const reopened = await mount();
  expect(readHighlights(original.id)).toEqual([note]);
  expect(visible).toEqual(original);
  expect(first.library.note).toMatch(/highlights/i);
  expect(first.library.current(peerId)?.title).toBe('Peer');
  expect(first.library.current(misplaced.identity.id)).toBeNull();
  expect(recorded).toBe(false);
  expect(duplicate).toBe(true);
  expect(reopened.library.current(original.id)).toEqual(original);
  expect(reopened.library.positionsItems()).toContainEqual(item);
  expect(disk.files.get(kept.uri)).toBe(disk.files.get(source));
  expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
  expectNoStaging();
});

it.each([false, true])('keeps a misplaced EPUB separate from the recorded Document, repaired = %s (#917)', async repaired => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const incoming = async (name: string) => {
    const file = new File(`file:///${name}.epub`);
    const bytes = Buffer.from(zip([{ name: 'part.xhtml', data: utf8(name) }])).toString('latin1');
    disk.files.set(file.uri, bytes);
    return { file, bytes, id: (await identifyFile(file)).identity.id };
  };
  const a = await incoming('First');
  const b = await incoming('Second');
  const kept = documentFile(a.id, 'epub');
  // A Library saved by the earlier Keep Both race (#769).
  disk.files.set(kept.uri, b.bytes);
  disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, id: a.id }]));
  const app = await mount();
  await act(async () => {
    if (repaired) {
      await app.library.add((await incoming('Third')).file, { move: false });
      expect((await app.library.add(a.file, { move: false }))?.duplicate).toBe(true);
    }
    const result = await app.library.add(b.file, { move: false });
    expect(result).toMatchObject({ duplicate: false, entry: { id: b.id, title: 'Second', position: null } });
  });
  expect(disk.files.get(kept.uri)).toBe(repaired ? a.bytes : b.bytes);
  expect(disk.files.get(documentFile(b.id, 'epub').uri)).toBe(b.bytes);
  expect(readLibrary().entries.find(row => row.id === a.id)?.position).toEqual(entry.position);
  expectNoStaging();
});

describe.each([false, true])('EPUB snapshot with move=%s (#769)', (move) => {
  const packed = (text: string) => Buffer.from(zip([{ name: 'part.xhtml', data: utf8(text) }])).toString('latin1');
  const original = packed('Original');
  const replacement = packed('Replacement');

  it.each(['Keep Both', 'duplicate repair'])('keeps the archive identified before %s', async path => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    const incoming = new File(move ? 'file:///documents/Inbox/Kept Document.epub' : 'file:///Kept Document.epub');
    disk.files.set(incoming.uri, original);
    const { identity } = await identifyFile(incoming);
    const duplicate = path === 'duplicate repair';
    if (duplicate) disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, id: identity.id }]));
    disk.identify.mockImplementation(async (file: File) => {
      const identified = await identifyFile(file);
      if (duplicate) disk.files.set(incoming.uri, replacement);
      return identified;
    });
    const app = await mount();
    await act(async () => {
      const result = await app.library.add(incoming, { move, nameTaken: async () => {
        disk.files.set(incoming.uri, replacement);
        return true;
      } });
      expect(result).toMatchObject({ duplicate, entry: { id: identity.id, title: duplicate ? entry.title : 'Kept Document 2' } });
    });
    const kept = documentFile(identity.id, 'epub');
    expect((await identifyFile(kept)).identity.id).toBe(identity.id);
    expect(disk.files.get(kept.uri)).toBe(original);
    expect(disk.files.get(incoming.uri)).toBe(move ? undefined : replacement);
    expect(readLibrary().entries.find(one => one.id === identity.id)?.position).toEqual(duplicate ? entry.position : null);
    expectNoStaging();
  });
});

describe.each([false, true])('keepDocument with move=%s (#261)', (move) => {
  it.each(['copy', 'replace'] as const)('preserves the old file and source after %s failure', (failure) => {
    disk.failure = failure;
    expect(() => keepDocument(id, 'epub', new File(source), { move })).toThrow();
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('OLD EPUB');
    expect(disk.files.get(source)).toBe('NEW EPUB');
    expectNoStaging();
  });

  it('replaces a kept file successfully, removing only a move source', () => {
    keepDocument(id, 'epub', new File(source), { move });
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('NEW EPUB');
    expect(disk.files.has(source)).toBe(!move);
    expectNoStaging();
  });

  it('restores a missing kept file', () => {
    disk.files.delete(documentFile(id, 'epub').uri);
    keepDocument(id, 'epub', new File(source), { move });
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('NEW EPUB');
    expectNoStaging();
  });

  it('does not delete the kept file when it is also the source', () => {
    keepDocument(id, 'epub', documentFile(id, 'epub'), { move });
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('OLD EPUB');
    expectNoStaging();
  });

  it('refuses before any copying when the native replacement is unavailable', () => {
    disk.nativeAvailable = false;
    expect(() => keepDocument(id, 'epub', new File(source), { move })).toThrow();
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('OLD EPUB');
    expect(disk.files.get(source)).toBe('NEW EPUB');
    expectNoStaging();
  });
});

describe('real duplicate-import path (#261)', () => {
  it.each(['copy', 'replace'] as const)('a failed %s keeps the entry, position, voice and a file that still opens', async (failure) => {
    const app = await mount();
    disk.failure = failure;
    await act(async () => {
      await expect(app.library.add(new File(source), { move: false })).rejects.toThrow();
    });
    expect(app.library.current(id)).toEqual(entry);
    expect(disk.files.get('file:///documents/library.json')).toBe(serializeLibrary([entry]));
    expect((await openDocument(entry, entry.title)).packageUri).toBe('file:///fixture/content.opf');
    expectNoStaging();
  });
});


const newId = asDocumentId(`sha256:${'b'.repeat(64)}`)!;
describe('original PDF storage (#624)', () => {
  let paper: File;
  const bytes = '%PDF-1.7\nA comment\xff\n%%EOF';
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(actual.identifyFile);
    disk.inspectPdf.mockReset().mockResolvedValue(newId);
    paper = new File('file:///Documents/Paper.PDF');
    disk.files.set(paper.uri, bytes);
  });

  it('offers PDFs in Import file and requires a .pdf extension', async () => {
    disk.pick.mockResolvedValueOnce({ canceled: false, result: paper });
    expect(await pickDocument()).toBe(paper);
    expect(disk.pick).toHaveBeenCalledWith({ mimeTypes: expect.arrayContaining(['application/pdf']) });
    expect(sourceFormat('Paper.PDF', 'application/octet-stream')).toBe('pdf');
    expect(sourceFormat('Paper.bin', 'application/pdf')).toBeNull();
  });

  it('accepts a Files URL at launch and a later Inbox copy, moving only the latter', async () => {
    const handed: HandedOverFile[] = [];
    function Probe() { useHandedOverDocuments(file => handed.push(file)); return null; }
    disk.initialURL.mockResolvedValueOnce(paper.uri);
    disk.listen.mockReturnValueOnce({ remove: vi.fn() });
    await act(async () => { trees.push(create(createElement(Probe))); });
    const inbox = 'file:///documents/Inbox/Paper.pdf';
    disk.files.set(inbox, bytes);
    disk.listen.mock.calls[0][1]({ url: inbox });
    expect(handed.map(({ file, move }) => [file.uri, move])).toEqual([[paper.uri, false], [inbox, true]]);
  });

  it.each(['launch', 'event'])('reports an inaccessible PDF at %s and accepts a later Inbox copy (#733)', async arrival => {
    const app = await mount();
    const name = 'Clinical ' + 'A'.repeat(198) + '.pdf';
    const external = 'file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs/Downloads/' + name;
    disk.files.set(external, bytes);
    disk.inaccessible = external;
    disk.initialURL.mockResolvedValueOnce(arrival === 'launch' ? external : null);
    disk.listen.mockReturnValueOnce({ remove: vi.fn() });
    disk.alert.mockImplementationOnce((_title, _message, buttons) => buttons[0].onPress());
    let pending: Promise<void> | undefined;
    function Receiver() {
      useHandedOverDocuments(({ file, move }) => {
        pending = importDocument(app.library, file, { move }, vi.fn());
      });
      return null;
    }
    await act(async () => { trees.push(create(createElement(Receiver))); });
    const send = disk.listen.mock.calls[0][1];
    await act(async () => {
      if (arrival === 'event') send({ url: external });
      await pending;
    });
    expect(disk.alert).toHaveBeenCalledOnce();
    expect(disk.alert.mock.calls[0][1]).toContain('Import file');
    expect(disk.inspectPdf).not.toHaveBeenCalled();
    expect(app.library.current(newId)).toBeNull();
    const inbox = 'file:///documents/Inbox/' + name;
    disk.files.set(inbox, bytes);
    await act(async () => { send({ url: inbox }); await pending; });
    expect(app.library.current(newId)).toMatchObject({ format: 'pdf', title: name.slice(0, -4) });
    expect(disk.files.get(documentFile(newId, 'pdf').uri)).toBe(bytes);
    expect(disk.files.get(external)).toBe(bytes);
    expect(disk.files.has(inbox)).toBe(false);
    expectNoStaging();
  });

  it('inspects by URI, keeps one PDF and opens it directly after relaunch', async () => {
    const app = await mount();
    const open = vi.fn();
    const synced = vi.fn();
    const read = vi.spyOn(paper, 'bytes');
    const handle = vi.spyOn(paper, 'open');
    await act(async () => { await importDocument(app.library, paper, { move: false, onSuccess: synced }, open); });
    expect(disk.inspectPdf).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^file:\/\/\/cache\/\.import-.+\/Paper\.PDF$/));
    expect(read).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
    expect(synced).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    const kept = documentFile(newId, 'pdf');
    expect(disk.files.get(kept.uri)).toBe(bytes);
    expect(documentFile(newId, 'epub').exists).toBe(false);
    expectNoStaging();
    const reopened = await mount();
    const registered = reopened.library.current(newId)!;
    expect(registered).toMatchObject({ format: 'pdf', title: 'Paper', position: null });
    expect(await openDocument(registered, registered.title)).toEqual({ identity: registered, title: 'Paper', packageUri: kept.uri });
    expect(disk.inspectPdf).toHaveBeenCalledOnce();
    await act(async () => { reopened.library.remove(newId); });
    expect(kept.exists).toBe(false);
    expect(disk.files.get(paper.uri)).toBe(bytes);
    expect(readLibrary().entries).toEqual([entry]);
  });

  it('keeps exactly the PDF inspected even when the external file changes during Keep Both', async () => {
    disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, title: 'Paper' }]));
    const app = await mount();
    await act(async () => {
      const added = await app.library.add(paper, { move: false, nameTaken: async () => {
        disk.files.set(paper.uri, 'Revised while the alert is open');
        return true;
      } });
      expect(added?.entry.title).toBe('Paper 2');
    });
    expect(disk.files.get(paper.uri)).toBe('Revised while the alert is open');
    expect(disk.files.get(documentFile(newId, 'pdf').uri)).toBe(bytes);
    expectNoStaging();
  });

  it('removes the temporary PDF if Keep Both is cancelled', async () => {
    disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, title: 'Paper' }]));
    const app = await mount();
    await act(async () => {
      expect(await app.library.add(paper, { move: false, nameTaken: async () => false })).toBeNull();
    });
    expect(disk.files.get(paper.uri)).toBe(bytes);
    expect(documentFile(newId, 'pdf').exists).toBe(false);
    expectNoStaging();
  });

  it('repairs a missing PDF under its existing name and position and registers an edited PDF separately', async () => {
    const saved = { ...entry, id: newId, format: 'pdf' as const, title: 'Saved paper',
      position: readingPositionAt(createLocator('pdf', 'pdf:1:2:7'), sentence, 0, sentence.length, entry.stamp) };
    disk.files.set('file:///documents/library.json', serializeLibrary([saved]));
    const app = await mount();
    await expect(openDocument(saved, saved.title)).rejects.toThrow('not on this device');
    const incoming = new File('file:///documents/Inbox/New name.pdf');
    disk.files.set(incoming.uri, bytes);
    const open = vi.fn();
    disk.alert.mockImplementation((_title, _message, buttons) => buttons[0].onPress());
    await act(async () => { await importDocument(app.library, incoming, { move: true }, open); });
    expect(disk.alert.mock.calls[0][0]).toBe('Document already exists');
    expect(open).not.toHaveBeenCalled();
    expect(incoming.exists).toBe(false);
    expect(readLibrary().entries).toEqual([saved]);
    const changed = asDocumentId('sha256:' + 'c'.repeat(64))!;
    disk.files.set(paper.uri, bytes + '\nRevision');
    disk.inspectPdf.mockResolvedValueOnce(changed);
    await act(async () => {
      expect(await app.library.add(paper, { move: true })).toMatchObject({ entry: { id: changed, position: null }, duplicate: false });
    });
    expect(paper.exists).toBe(false);
    expect(disk.files.get(documentFile(newId, 'pdf').uri)).toBe(bytes);
    expect(disk.files.get(documentFile(changed, 'pdf').uri)).toBe(bytes + '\nRevision');
    expect(readLibrary().entries).toHaveLength(2);
  });

  it.each(['This PDF requires a password.', 'This PDF does not allow text extraction.'])('forwards the inspection failure and leaves the Library unchanged – %s', async reason => {
    const app = await mount();
    disk.inspectPdf.mockRejectedValueOnce(new Error(reason));
    await act(async () => {
      await expect(importDocument(app.library, paper, { move: false }, vi.fn())).rejects.toThrow(reason);
    });
    expect(readLibrary().entries).toEqual([entry]);
    expect(disk.files.get(paper.uri)).toBe(bytes);
    expect(documentFile(newId, 'pdf').exists).toBe(false);
    expectNoStaging();
  });

  it.each(['copy', 'replace'] as const)('preserves the external original and clears temporary files on %s failure', async failure => {
    disk.failure = failure;
    const app = await mount();
    await act(async () => {
      await expect(app.library.add(paper, { move: false })).rejects.toThrow(failure === 'copy' ? 'Source disconnected' : 'Replacement refused');
    });
    expect(disk.files.get(paper.uri)).toBe(bytes);
    expect(documentFile(newId, 'pdf').exists).toBe(false);
    expect(readLibrary().entries).toEqual([entry]);
    expectNoStaging();
  });

  it.each([true, false])('rolls back the PDF when registration fails with move=%s', async move => {
    const app = await mount();
    disk.failLibrary = true;
    await act(async () => {
      await expect(app.library.add(paper, { move })).rejects.toThrow('Library write refused');
    });
    expect(disk.files.get(paper.uri)).toBe(bytes);
    expect(documentFile(newId, 'pdf').exists).toBe(false);
    expect(readLibrary().entries).toEqual([entry]);
    expectNoStaging();
  });
});

function identifyNew(title: string) {
  disk.identify.mockResolvedValue({ filesId: newId, identity: { ...entry, id: newId }, title });
}

describe('files after import cancellation or refusal (#265, #309)', () => {
  it.each(['Folder', 'Library'])('rolls back a newly kept EPUB on a %s write failure and permits retry', async (store) => {
    identifyNew('Another book');
    const app = await mount();
    const target = documentFile(newId, 'epub');
    disk.failFolders = store === 'Folder';
    disk.failLibrary = store === 'Library';
    await act(async () => {
      await expect(importDocument(app.library, new File(source), { move: false }, vi.fn())).rejects.toThrow(`${store} write refused`);
    });
    expect(target.exists).toBe(false);
    expect(readLibrary().entries).toEqual([entry]);
    expect(disk.files.get(source)).toBe('NEW EPUB');
    disk.failFolders = disk.failLibrary = false;
    await act(async () => { await importDocument(app.library, new File(source), { move: false }, vi.fn()); });
    expect(readLibrary().entries).toHaveLength(2);
    expect(disk.files.get(target.uri)).toBe('NEW EPUB');
    expectNoStaging();
  });

  it.each(['visible', 'hidden', 'listing refused'])('preserves a prior unlisted file on refused registration, %s (#1042)', async fault => {
    identifyNew('Another book');
    const target = documentFile(newId, 'epub');
    disk.files.set(target.uri, 'PREVIOUS CONTENTS');
    const app = await mount();
    disk.failLibrary = true;
    if (fault !== 'visible') disk.inaccessible = target.uri;
    const listing = vi.spyOn(File.prototype, 'parentDirectory', 'get');
    if (fault === 'listing refused') listing.mockImplementation(() => { throw new Error('Listing refused'); });
    try {
      await act(async () => {
        await expect(app.library.add(new File(source), { move: false })).rejects.toThrow(
          fault === 'listing refused' ? 'Listing refused' : 'Library write refused');
      });
    } finally { listing.mockRestore(); }
    expect(disk.files.get(target.uri)).toBe('PREVIOUS CONTENTS');
    expect(disk.files.get(source)).toBe('NEW EPUB');
    expectNoStaging();
  });

  it.each(['cancel', 'corrupt'])('%s clears only the arriving Inbox copy', async (reason) => {
    const app = await mount();
    identifyNew(entry.title);
    disk.alert.mockImplementation((_title, _message, buttons) => buttons[0].onPress());
    if (reason === 'corrupt') disk.identify.mockRejectedValue(new Error('Invalid EPUB'));
    for (const move of [true, false]) {
      const file = new File(move ? 'file:///documents/Inbox/book.epub' : source);
      disk.files.set(file.uri, 'INCOMING');
      const open = vi.fn();
      await act(async () => {
        const importing = importDocument(app.library, file, { move }, open);
        if (reason === 'cancel') await importing;
        else await expect(importing).rejects.toThrow('Invalid EPUB');
      });
      expect(open).not.toHaveBeenCalled();
      expect(file.exists).toBe(!move);
      expectNoStaging();
    }
    expect(readLibrary().entries).toEqual([entry]);
    expect(disk.files.get(documentFile(id, 'epub').uri)).toBe('OLD EPUB');
  });
});

it('keeps the registered Document without navigating when removal of the picker copy fails (#447)', async () => {
  identifyNew('Another book');
  const app = await mount();
  disk.refusedCleanup = source;
  const open = vi.fn();
  await act(async () => { await importDocument(app.library, new File(source), { move: true }, open); });
  expect(open).not.toHaveBeenCalled();
  expect(readLibrary().entries.filter((one) => one.id === newId)).toHaveLength(1);
  expect(disk.files.get(documentFile(newId, 'epub').uri)).toBe('NEW EPUB');
  expect(app.library.note).toContain('Cleanup refused');
});

function coveredBook(title: string, picture?: Uint8Array, repack = false, text = 'Text.') {
  return zip([
    ...(repack ? [{ name: 'META-INF/', data: new Uint8Array() }] : []),
    { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
    { name: 'book.opf', data: utf8('<package><metadata><title>' + title + '</title></metadata><manifest>' +
      (picture ? '<item href="p.jpg" properties="cover-image" media-type="image/jpeg"/>' : '') +
      '<item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
    ...(picture ? [{ name: 'p.jpg', data: picture }] : []),
    { name: 'a.xhtml', data: utf8('<html><head/><body><p>' + text + '</p><p>Read.</p></body></html>') },
  ]);
}

it.each(['truncated', 'misplaced', 'no previous Cover', 'no restored Cover', 'cleanup refused', 'refused',
  'fresh import', 'fresh import without old Cover', 'same metadata', 'hidden Cover', 'fresh import with hidden Cover',
  'hidden Cover and no restored Cover', 'hidden index'])(
  'refreshes Cover and Reading Progress after EPUB repair, %s (#938, #1029, #1046, #1113)', async fault => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(identifyFile);
    const fresh = fault.startsWith('fresh import');
    const restored = fault.endsWith('no restored Cover') ? undefined : reportCover.bytes;
    const initial = fault === 'no previous Cover' || fault === 'fresh import without old Cover' ? undefined : scanCover.bytes;
    new File(source).writeSync(coveredBook(fault, restored));
    const { identity } = await identifyFile(new File(source));
    const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), 'Read.', 0, 5, entry.stamp);
    const catalogue = serializeLibrary([{ ...entry, ...identity, position }]);
    disk.files.set('file:///documents/library.json', catalogue);
    if (fault === 'misplaced') new File(source).writeSync(coveredBook(fault, restored, true));
    const kept = documentFile(identity.id, 'epub');
    // Spaces keep the byte count equal but change the index's non-space length.
    const sameSize = fault === 'same metadata' || fault === 'hidden index';
    kept.writeSync(fault === 'truncated' ? 'TRUNCATED' : coveredBook(fault, initial, false, sameSize ? 'A    ' : 'Text.'));
    let app!: Library;
    let result!: { cover?: string | null; percent: number | null };
    function Row({ book }: { book: LibraryEntry }) {
      result = { cover: useDocumentCover(book, true), percent: useReadingPercentage(book.id, book.position) };
      return null;
    }
    function Page() {
      app = useLibrary();
      return app.entries.length ? createElement(Row, { book: app.entries[0] }) : null;
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settle = () => act(async () => { await vi.runAllTimersAsync(); });
    try {
      await act(async () => { trees.push(create(createElement(Page))); });
      await settle();
      const picture = () => result.cover ? disk.files.get(result.cover) : result.cover;
      if (fault === 'truncated') expect(result).toEqual({ cover: null, percent: null });
      else expect(picture()).toBe(initial ? scanCover.stored : null);
      if (sameSize) {
        expect(kept.size).toBe(new File(source).size);
        expect(result.percent).toBe(17);
      }
      if (fault.includes('hidden Cover')) disk.inaccessible = result.cover!;
      if (fault === 'hidden index') disk.inaccessible = [...disk.files.keys()].find(uri => uri.endsWith(identity.id + '.json'))!;
      if (fault.includes('hidden')) expect(disk.files.has(disk.inaccessible)).toBe(true);
      if (fresh) await act(async () => app.remove(identity.id));
      if (fault === 'refused') disk.failure = 'replace';
      if (fault === 'cleanup refused') disk.refusedCleanup = result.cover!;
      await act(async () => {
        const adding = app.add(new File(source), { move: false });
        if (disk.failure) await expect(adding).rejects.toThrow('Replacement refused');
        else expect((await adding)?.duplicate).toBe(!fresh);
        if (fresh) app.reached(identity.id, position);
      });
      // Relaunch could happen before the next row measurement.
      if (disk.inaccessible) expect(disk.files.has(disk.inaccessible)).toBe(false);
      disk.inaccessible = '';
      await settle();
      expect(result.percent).toBe(50);
      expect(picture()).toBe(disk.failure ? scanCover.stored : restored ? reportCover.stored : null);
      if (!fresh) expect(disk.files.get('file:///documents/library.json')).toBe(catalogue);
    } finally { vi.useRealTimers(); }
  });

it('shows the winning EPUB after migration to a deleted entry’s Id (#1119)', async () => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  const incoming = new File(source);
  incoming.writeSync(coveredBook('Migration', reportCover.bytes));
  const { identity } = await identifyFile(incoming);
  const kept = documentFile(identity.id, 'epub');
  kept.writeSync(coveredBook('Migration', scanCover.bytes, false, 'A    '));
  expect(kept.size).toBe(incoming.size);
  const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), 'Read.', 0, 5, entry.stamp);
  const legacy = { ...entry, id: newId, title: 'Original', position };
  disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, ...identity, position }, legacy]));
  disk.files.delete('file:///documents/library-id-rule');
  // The annotation keeps the misplaced entry at its current Id (#1066).
  saveHighlight(identity.id, {
    section: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:4)', text: 'Read', block: 0, offset: 0, endBlock: 0,
  }, 'Chapter', '1');
  let cover: string | null | undefined;
  let percent: number | null = null;
  function Row({ book }: { book: LibraryEntry }) {
    cover = useDocumentCover(book);
    percent = useReadingPercentage(book.id, book.position);
    return null;
  }
  async function inspect(book: LibraryEntry) {
    let view!: ReactTestRenderer;
    await act(async () => { view = create(createElement(Row, { book })); });
    await act(async () => { await vi.runAllTimersAsync(); });
    await act(async () => { view.unmount(); });
    return { picture: cover && disk.files.get(cover), percent };
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const first = await mount();
    expect(await inspect(first.library.current(identity.id)!)).toEqual({ picture: scanCover.stored, percent: 17 });
    await act(async () => {
      const folder = first.library.folders.create('Books', null);
      first.library.folders.place(legacy.id, folder);
      first.library.remove(identity.id);
    });
    incoming.copySync(documentFile(legacy.id, 'epub'));
    const before = new Map(disk.files);
    disk.failLibrary = true;
    expect((await mount()).library.current(legacy.id)).toEqual(legacy);
    expect(disk.files).toEqual(before);
    disk.failLibrary = false;
    const retry = await mount();
    const winner = retry.library.current(identity.id)!;
    expect(winner).toEqual({ ...legacy, ...identity });
    expect(retry.library.folderSnapshot.tree.documents[winner.id]).toBe(first.library.folderSnapshot.tree.documents[legacy.id]);
    expect(disk.files.get(kept.uri)).toBe(disk.files.get(source));
    expect(await inspect(winner)).toEqual({ picture: reportCover.stored, percent: 50 });
  } finally { vi.useRealTimers(); }
});

it('publishes a repaired duplicate without writing or changing its saved position (#448)', async () => {
  disk.files.delete(documentFile(id, 'epub').uri);
  const app = await mount();
  const before = app.library.entries;
  const original = disk.files.get('file:///documents/library.json');
  await act(async () => { await app.library.add(new File(source), { move: false }); });
  expect(documentFile(id, 'epub').exists).toBe(true);
  expect(app.library.entries).not.toBe(before);
  expect(app.library.entries).toEqual(before);
  expect(disk.files.get('file:///documents/library.json')).toBe(original);
});

it.each(['hidden', 'read refused', 'hidden with peer'])('retries migration after an EPUB was %s (#774)', async fault => {
  const rule = 'file:///documents/library-id-rule';
  disk.files.delete(rule);
  const packed = (text: string) => Buffer.from(zip([{ name: 'part.xhtml', data: utf8(text) }])).toString('latin1');
  const legacy = documentFile(entry.id, 'epub');
  disk.files.set(legacy.uri, packed('First'));
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  const { identity } = await identifyFile(legacy);
  if (fault === 'hidden with peer') {
    disk.files.set(documentFile(newId, 'epub').uri, packed('Peer'));
    disk.files.set('file:///documents/library.json', serializeLibrary([entry, { ...entry, id: newId, title: 'Peer' }]));
  }
  const open = vi.spyOn(File.prototype, 'open');
  if (fault === 'read refused') {
    const handle = legacy.open();
    vi.spyOn(handle, 'readBytesSync').mockImplementation(() => { throw new Error('Read refused'); });
    open.mockReturnValueOnce(handle);
  } else disk.inaccessible = legacy.uri;
  const app = await mount();
  open.mockRestore();
  expect(app.library.current(entry.id)).toEqual(entry);
  expect(disk.files.has(rule)).toBe(false);
  expect(app.library.note).toContain('could not be read');
  if (fault === 'hidden with peer') expect(app.library.current(newId)).toBeNull();

  disk.inaccessible = '';
  const retry = await mount();
  expect(retry.library.current(identity.id)).toEqual({ ...entry, ...identity });
  expect(retry.library.current(entry.id)).toBeNull();
  expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
  expectNoStaging();
});

it.each(['ordinary', 'stale target', 'root', 'merge', 'Folder refusal', 'name refusal', 'catalogue refusal'])(
  'keeps the winning Folder and explicit name on migration and relaunch, %s (#1061)', async mode => {
    const rule = 'file:///documents/library-id-rule';
    disk.files.delete(rule);
    const legacy = documentFile(entry.id, 'epub');
    legacy.writeSync(zip([{ name: 'chapter.xhtml', data: utf8(sentence) }]));
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    const { identity } = await identifyFile(legacy);
    const target = documentFile(identity.id, 'epub');
    if (mode === 'merge') {
      legacy.copySync(target);
      disk.files.set('file:///documents/library.json', serializeLibrary([
        entry, { ...entry, id: identity.id, position: null, title: 'Other', stamp: { at: 0, device: 'phone' } },
      ]));
    }
    disk.inaccessible = legacy.uri;
    const first = await mount();
    let folder: string | null = null;
    await act(async () => {
      const store = first.library.folders;
      const parent = store.create('Books', null);
      if (mode !== 'root') {
        folder = store.create('Reading', parent);
        store.place(entry.id, folder);
      }
      if (mode !== 'ordinary') store.place(identity.id, parent);
    });
    // A rename can reach the independent display-name record before a
    // refused catalogue write. A deleted entry may still name the target.
    const names: Record<string, string> = { [entry.id]: 'My book' };
    if (mode !== 'ordinary') names[identity.id] = 'Old title';
    disk.files.set('file:///documents/display-names.json', JSON.stringify({ version: 1, names }));
    disk.inaccessible = '';
    if (mode.endsWith('refusal')) {
      const before = disk.folders;
      disk.failNames = mode === 'name refusal';
      disk.failFolders = mode === 'Folder refusal';
      disk.failLibrary = mode === 'catalogue refusal';
      const refused = await mount();
      expect(refused.library.current(entry.id)?.title).toBe('My book');
      expect(legacy.exists).toBe(true);
      expect(target.exists).toBe(false);
      expect(disk.folders).toBe(before);
      expect(JSON.parse(disk.files.get('file:///documents/display-names.json')!).names).toEqual(names);
      expect(disk.files.has(rule)).toBe(false);
      expect(refused.library.note).toContain(disk.failLibrary ? 'Library write refused' : disk.failNames ? 'Name write refused' : 'Folder write refused');
      disk.failNames = disk.failLibrary = disk.failFolders = false;
    }
    for (let launch = 0; launch < 2; launch++) {
      const app = await mount();
      expect(app.library.folderSnapshot.tree.documents[identity.id] ?? null).toBe(folder);
      expect(app.library.entries).toEqual([{ ...entry, ...identity, title: 'My book' }]);
      expect(readLibrary().entries).toEqual(app.library.entries);
      expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
    }
    expectNoStaging();
  });

it.each(['no position', 'an older position'])('keeps the latest Reading Position across migration and relaunch when the newer entry has %s (#971)', async held => {
  const rule = 'file:///documents/library-id-rule';
  disk.files.delete(rule);
  const legacy = documentFile(entry.id, 'epub');
  const bytes = Buffer.from(zip([{ name: 'part.xhtml', data: utf8('Earlier. ' + sentence) }])).toString('latin1');
  disk.files.set(legacy.uri, bytes);
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  const { identity } = await identifyFile(legacy);
  const target = documentFile(identity.id, 'epub');
  disk.files.set(target.uri, bytes);
  const saved = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), sentence, 0, sentence.length, { at: 4, device: 'tablet' });
  const original = { ...entry, stamp: saved.stamp, position: saved };
  const current = {
    ...entry, id: identity.id, title: 'Added today', stamp: { at: 9, device: 'phone' },
    position: held === 'no position' ? null : readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), 'Earlier.', 0, 8, entry.stamp),
  };
  disk.files.set('file:///documents/library.json', serializeLibrary([current, original]));

  const expected = [{ ...current, position: saved }];
  expect((await mount()).library.entries).toEqual(expected);
  expect(readLibrary().entries).toEqual(expected);
  expect(legacy.exists).toBe(false);
  expect(disk.files.get(target.uri)).toBe(bytes);
  expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
  expect((await mount()).library.entries).toEqual(expected);
});

it.each(['missing', 'different', 'different with write refusal'])('protects both entries when a migration target is %s (#772)', async fault => {
  const rule = 'file:///documents/library-id-rule';
  disk.files.delete(rule);
  const packed = (text: string) => Buffer.from(zip([{ name: 'part.xhtml', data: utf8(text) }])).toString('latin1');
  const legacy = documentFile(entry.id, 'epub');
  disk.files.set(legacy.uri, packed('First'));
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  const { identity } = await identifyFile(legacy);
  const target = documentFile(identity.id, 'epub');
  const other = { ...entry, id: identity.id, title: 'Second', stamp: { ...entry.stamp, at: 5 } };
  disk.files.set('file:///documents/library.json', serializeLibrary([entry, other]));
  if (fault !== 'missing') disk.files.set(target.uri, packed('Second'));
  disk.failLibrary = fault === 'different with write refusal';
  const before = new Map(disk.files);
  const app = await mount();
  expect(disk.files).toEqual(before);
  expect(app.library.entries).toEqual([other, entry]);
  expect(app.library.note).toContain('could not be updated');
  expectNoStaging();

  // Once the destination is verifiably the same Document, the newer Stamp wins.
  disk.failLibrary = false;
  disk.files.set(target.uri, packed('First'));
  const retry = await mount();
  expect(retry.library.entries).toEqual([other]);
  expect(readLibrary().entries).toEqual([other]);
  expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
  expect(legacy.exists).toBe(false);
  expect(disk.files.get(target.uri)).toBe(packed('First'));
});

it.each(['existing', 'new'])('protects a hidden %s migration destination on catalogue refusal (#1042)', async mode => {
  disk.files.delete('file:///documents/library-id-rule');
  const legacy = documentFile(entry.id, 'epub');
  legacy.writeSync(zip([{ name: 'one.xhtml', data: utf8('Earlier edition') }]));
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  const { identity } = await identifyFile(legacy);
  const target = documentFile(identity.id, 'epub');
  if (mode === 'existing') target.writeSync('Earlier unlisted copy');
  disk.inaccessible = target.uri;
  disk.failLibrary = true;
  const before = new Map(disk.files);
  const app = await mount();
  expect(app.library.current(entry.id)).toEqual(entry);
  expect(app.library.note).toContain('could not be updated');
  expect(disk.files).toEqual(before);
  expectNoStaging();
});

it.each(['retained file', 'Folder', 'display name', 'catalogue', 'later copy', 'backup'])(
  'restores an occupied migration destination after refusal, %s (#1112)', async fault => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    const rule = 'file:///documents/library-id-rule';
    disk.files.delete(rule);
    const legacy = documentFile(entry.id, 'epub');
    const chapters = [{ name: 'book.xhtml', data: utf8(sentence) }];
    legacy.writeSync(zip(chapters));
    const { identity } = await identifyFile(legacy);
    const target = documentFile(identity.id, 'epub');
    target.writeSync(zip(chapters, { level: 6 }));
    expect(disk.files.get(target.uri)).not.toBe(disk.files.get(legacy.uri));
    const rows = [entry];
    if (fault !== 'retained file') rows.push({ ...entry, ...identity, stamp: { at: 0, device: 'phone' }, position: null });
    if (fault === 'later copy') {
      rows.push({ ...entry, id: newId, title: 'Peer' });
      const peer = documentFile(newId, 'epub');
      peer.writeSync(zip([{ name: 'other.xhtml', data: utf8('Other') }]));
      disk.refusedSource = peer.uri;
    }
    disk.folders = JSON.stringify({ version: 1, current: null, folders: [{ id: 'books', name: 'Books', parent: null }],
      documents: { [entry.id]: 'books' } });
    disk.files.set('file:///documents/display-names.json', JSON.stringify({ version: 1, names: { [identity.id]: 'Previous' } }));
    disk.files.set('file:///documents/library.json', serializeLibrary(rows));
    disk.failFolders = fault === 'Folder';
    disk.failNames = fault === 'display name';
    disk.failLibrary = fault === 'catalogue' || fault === 'retained file';
    if (fault === 'backup') disk.refusedSource = target.uri;
    const files = new Map(disk.files);
    const folders = JSON.parse(disk.folders);
    const first = await mount();
    expect(first.library.note).toContain('could not be updated');
    expect(disk.files).toEqual(files);
    expect(JSON.parse(disk.folders)).toEqual(folders);
    expectNoStaging();

    disk.failFolders = disk.failNames = disk.failLibrary = false;
    disk.refusedSource = '';
    const retry = await mount();
    expect(retry.library.current(identity.id)).toEqual({ ...entry, ...identity });
    expect(retry.library.folderSnapshot.tree.documents[identity.id]).toBe('books');
    expect(disk.files.get(target.uri)).toBe(files.get(legacy.uri));
    expect(legacy.exists).toBe(false);
    expect(disk.files.get(rule)).toBe(DOCUMENT_ID_RULE);
    expectNoStaging();
  });

it('reports a failed migration rollback and keeps the only backup (#1112)', async () => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.files.delete('file:///documents/library-id-rule');
  const legacy = documentFile(entry.id, 'epub');
  legacy.writeSync(zip([{ name: 'book.xhtml', data: utf8(sentence) }]));
  const { identity } = await identifyFile(legacy);
  const target = documentFile(identity.id, 'epub');
  target.writeSync('Earlier copy');
  const result = migrateDocumentIds(readLibrary(), () => false, () => {
    disk.failure = 'replace';
    throw new Error('Catalogue refused');
  });
  expect(result.note).toMatch(/Catalogue refused.*backup was retained.*Replacement refused/);
  expect(result.entries).toEqual([entry]);
  expect(legacy.exists).toBe(true);
  expect([...disk.files.values()]).toContain('Earlier copy');
});

it.each(['second EPUB', 'catalogue'])('a refused %s keeps every original readable across an import and a retry (#446)', async (fault) => {
  const other = { ...entry, id: asDocumentId('sha256:' + 'd'.repeat(64))!, title: 'Second old book' };
  const originals = [entry, other];
  disk.files.delete('file:///documents/library-id-rule');
  disk.files.set('file:///documents/library.json', serializeLibrary(originals));
  const bytes = originals.map(({ title }) => Buffer.from(zip([{ name: 'c.xhtml', data: utf8(title) }])).toString('latin1'));
  originals.forEach((one, i) => disk.files.set(documentFile(one.id, 'epub').uri, bytes[i]));
  if (fault === 'second EPUB') disk.refusedSource = documentFile(other.id, 'epub').uri;
  else disk.failLibrary = true;
  const app = await mount();
  expect(app.library.entries.map((one) => one.id)).toEqual(originals.map((one) => one.id));
  originals.forEach((one, i) => expect(disk.files.get(documentFile(one.id, 'epub').uri)).toBe(bytes[i]));
  disk.failLibrary = false;
  identifyNew('Another book');
  await act(async () => { await app.library.add(new File(source), { move: false }); });
  expect(readLibrary().entries).toEqual(expect.arrayContaining(originals));
  disk.refusedSource = '';
  const reopened = await mount();
  for (const [i, original] of originals.entries()) {
    const migrated = reopened.library.entries.find((one) => one.title === original.title)!;
    expect(migrated.id).not.toBe(original.id);
    expect(migrated.position).toEqual(original.position);
    expect(disk.files.get(documentFile(migrated.id, 'epub').uri)).toBe(bytes[i]);
    expect(documentFile(original.id, 'epub').exists).toBe(false);
  }
});

describe.each(['epub', 'pdf'] as const)('the %s Reading Position Stamp (#1133)', format => {
  const locator = createLocator(format, format === 'pdf' ? 'pdf:1:0:18' : 'epubcfi(/6/2!/4/4)');
  const saved = (at: number) => {
    const stamp = { at, device: 'other' };
    const position = readingPositionAt(locator, sentence, 0, sentence.length, stamp);
    disk.files.set('file:///documents/library.json', serializeLibrary([{ ...entry, format, position, stamp }]));
    return position;
  };

  it('recovers a bad persisted time, accepts a valid Sync and shares the next local save', async () => {
    const original = saved(2 ** 53);
    const app = await mount();
    const recovered = app.library.current(id)!;
    expect(recovered.position).toEqual({ ...original, stamp: { at: 0, device: '' } });
    expect(recovered.stamp).toEqual({ at: 0, device: '' });
    const remote = { ...app.library.positionsItems()[0], stamp: { at: 42, device: 'desktop' } };
    let file = serializePositionsFile([remote]);
    const transport = createPositionsTransport({
      enabled: () => true, now: () => 100, report: vi.fn(),
      client: async () => ({ download: async () => file, upload: async (_name, text) => { file = text; } }),
      local: () => app.library.positionsItems(), adopt: items => app.library.adopt(items),
    });
    await act(async () => { expect(await transport.flush('open')).toMatchObject({ adopted: [id], uploaded: false }); });
    expect(readLibrary().entries[0].position?.stamp).toEqual(remote.stamp);
    const next = readingPositionAt(locator, 'Read on.', 0, 8, entry.stamp);
    await act(async () => {
      app.library.reached(id, next);
      expect(await transport.flush('pause')).toMatchObject({ result: 'ok', uploaded: true });
    });
    const reopened = await mount();
    const [shared] = reopened.library.positionsItems();
    expect(shared.anchor).toEqual(next.anchor);
    expect(shared.stamp.at).toBeGreaterThan(42);
    expect(shared.stamp.at).toBeLessThan(8_640_000_000_000_000);
    expect(file).toBe(serializePositionsFile([shared]));
  });

  it('advances to the last valid millisecond and keeps it if a later save cannot be represented', async () => {
    const limit = 8_640_000_000_000_000;
    const original = saved(limit - 1);
    const app = await mount();
    const next = readingPositionAt(locator, 'Last.', 0, 5, entry.stamp);
    await act(async () => { app.library.reached(id, next); });
    const last = app.library.current(id)!.position;
    expect(last?.stamp.at).toBe(limit);
    const before = disk.files.get('file:///documents/library.json');
    await act(async () => { app.library.reached(id, original); });
    expect(app.library.current(id)?.position).toEqual(last);
    expect(disk.files.get('file:///documents/library.json')).toBe(before);
    expect(readLibrary().entries[0].position).toEqual(last);
    expect(app.library.positionsItems()[0].stamp.at).toBe(limit);
    expect(app.library.note).toContain('latest supported date');
  });

  it('keeps the limit even when a different Library row for the same Document comes first', async () => {
    const position = saved(8_640_000_000_000_000);
    const other = readingPositionAt(locator, 'Earlier.', 0, 8, entry.stamp);
    const bytes = serializeLibrary([
      { ...entry, format, position: other, stamp: { ...entry.stamp, at: 10 } },
      { ...entry, format, position },
    ]);
    disk.files.set('file:///documents/library.json', bytes);
    const app = await mount();
    await act(async () => { app.library.reached(id, readingPositionAt(locator, 'New.', 0, 4, entry.stamp)); });
    expect(disk.files.get('file:///documents/library.json')).toBe(bytes);
    expect(app.library.note).toContain('latest supported date');
  });
});

it('reports a refused adoption and persists the remote place on the next successful sync (#444)', async () => {
  const app = await mount();
  const [local] = app.library.positionsItems();
  const remote = { ...local, locator: 'epubcfi(/6/8!/4/2)', stamp: { at: 42, device: 'desktop' } };
  const transport = createPositionsTransport({
    enabled: () => true, client: async () => ({ download: async () => serializePositionsFile([remote]), upload: vi.fn() }),
    local: () => app.library.positionsItems(), adopt: (items) => app.library.adopt(items), now: () => 100, report: vi.fn(),
  });
  disk.failLibrary = true;
  await act(async () => { expect(await transport.flush('open')).toMatchObject({ result: 'error', adopted: [] }); });
  expect(app.library.current(id)?.position).toEqual(entry.position);
  disk.failLibrary = false;
  await act(async () => { expect(await transport.flush('foreground')).toMatchObject({ result: 'ok', adopted: [id] }); });
  const reopened = await mount();
  expect(reopened.library.current(id)?.position?.stamp).toEqual(remote.stamp);
});

it.each(['txt', 'md', 'mobi', 'azw', 'azw3'] as const)('keeps the exact %s source and a readable EPUB under the same Library entry', async format => {
  const actual = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(actual.identifyFile);
  const book = new File(`file:///Manuscript.${format}`);
  const bytes = format === 'txt' || format === 'md' ? Buffer.from('# Introduction\r\n\r\nA sentence to remember.\r\n', 'utf8').toString('latin1')
    : readFileSync(new URL('../fixtures/kindle/harbour.' + (format === 'azw3' ? 'azw3' : 'mobi'), import.meta.url)).toString('latin1');
  disk.files.set(book.uri, bytes);
  const mounted = await mount();
  let id!: LibraryEntry['id'];
  await act(async () => {
    const result = await mounted.library.add(book, { move: false });
    expect(result).toMatchObject({ duplicate: false, entry: { format, title: 'Manuscript' } });
    id = result!.entry.id;
  });
  expect(disk.files.get(documentFile(id, format).uri)).toBe(bytes);
  const epub = disk.files.get(documentFile(id, 'epub').uri)!;
  expect(epub.slice(0, 2)).toBe('PK');
  const renamed = new File(`file:///Renamed.${format === 'mobi' ? 'azw' : format}`);
  disk.files.set(renamed.uri, bytes);
  await act(async () => {
    const again = await mounted.library.add(renamed, { move: true });
    expect(again).toMatchObject({ duplicate: true, entry: { id, title: 'Manuscript' } });
  });
  expect(disk.files.has(renamed.uri)).toBe(false);
  expect(disk.files.get(book.uri)).toBe(bytes);
  expect(disk.files.get(documentFile(id, 'epub').uri)).toBe(epub);
  expect(readLibrary().entries.filter(one => one.id === id)).toHaveLength(1);
  await act(async () => { mounted.library.remove(id); });
  expect(documentFile(id, format).exists).toBe(false);
  expect(documentFile(id, 'epub').exists).toBe(false);
  expect(book.exists).toBe(true);
});

it.each(['highlights', 'source', 'hidden source', 'both', 'catalogue'])('continues independent cleanup after a %s failure (#787)', async fault => {
  const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(identifyFile);
  const input = new File('file:///fixture.txt');
  const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString('latin1');
  disk.files.set(input.uri, bytes);
  const { identity } = await identifyFile(input);
  const app = await mount();
  const chooseEncoding = vi.fn(async (choices: { encoding: string }[]) => choices[0].encoding);
  await act(async () => { await app.library.add(input, { move: false, chooseEncoding }); });
  expect(chooseEncoding).toHaveBeenCalledOnce();
  const held = documentFile(identity.id, 'txt');
  const generated = documentFile(identity.id, 'epub');
  const highlights = fault === 'highlights' || fault === 'both';
  const sourceFailure = fault === 'source' || fault === 'hidden source' || fault === 'both';
  if (fault === 'hidden source') disk.inaccessible = held.uri;
  disk.failLibrary = fault === 'catalogue';
  if (sourceFailure) disk.refusedCleanup = held.uri;
  const spy = highlights ? vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce(() => {
    throw new Error('Highlights refused');
  }) : null;
  try {
    const message = fault === 'catalogue' ? /Library write refused/ : fault === 'both'
      ? /Highlights refused.*Cleanup refused/ : highlights ? /Highlights refused/ : /Cleanup refused/;
    await act(async () => { expect(() => app.library.remove(identity.id)).toThrow(message); });
  } finally {
    spy?.mockRestore();
    disk.inaccessible = '';
    disk.refusedCleanup = '';
    disk.failLibrary = false;
  }
  expect(disk.files.get(input.uri)).toBe(bytes);
  expect(generated.exists).toBe(fault === 'catalogue');
  expect(held.exists).toBe(sourceFailure || fault === 'catalogue');
  const again = await mount();
  expect(!!again.library.current(identity.id)).toBe(fault === 'catalogue');
  await act(async () => { await again.library.add(input, { move: false, chooseEncoding }); });
  expect(chooseEncoding).toHaveBeenCalledTimes(fault === 'catalogue' ? 1 : 2);
});

describe('repair of a live reading copy (#913)', () => {
  it.each(['hidden', 'listing refused', 'concurrent', 'missing'])('protects a saved decoding when %s', async fault => {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(identifyFile);
    const input = new File('file:///fixture.txt');
    const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString('latin1');
    disk.files.set(input.uri, bytes);
    const { identity: { id } } = await identifyFile(input);
    const epub = documentFile(id, 'epub');
    const app = await mount();
    const position = readingPositionAt(createLocator('txt', 'epubcfi(/6/2!/4/2)'), '笢恅', 0, 2, entry.stamp);
    let previous: string;
    const save = async () => {
      await app.library.add(input, { move: false, chooseEncoding: async () => 'Big5' });
      app.library.reached(id, position);
      previous = disk.files.get(epub.uri)!;
      if (fault === 'missing') disk.files.delete(epub.uri);
      else disk.inaccessible = epub.uri;
    };
    if (fault !== 'concurrent') await act(save);
    const chooseEncoding = vi.fn(async () => {
      if (fault === 'concurrent') await save();
      return 'GB18030';
    });
    let refused: unknown;
    const listing = vi.spyOn(File.prototype, 'parentDirectory', 'get');
    if (fault === 'listing refused') listing.mockImplementationOnce(() => { throw new Error('Listing refused'); });
    try {
      await act(async () => {
        const adding = app.library.add(input, { move: false, chooseEncoding });
        if (fault === 'missing') expect(await adding).toMatchObject({ duplicate: true });
        else await adding.catch(error => { refused = error; });
      });
    } finally {
      listing.mockRestore();
      disk.inaccessible = '';
    }
    const saved = disk.files.get(epub.uri)!;
    const chapter = unzipSync(Buffer.from(saved, 'latin1'))['EPUB/part-1.xhtml'];
    expect(strFromU8(chapter)).toContain(fault === 'missing' ? '<p>中文</p>' : '<p>笢恅</p>');
    expect(disk.files.get(documentFile(id, 'txt').uri)).toBe(bytes);
    if (fault !== 'missing') {
      expect(saved).toBe(previous!);
      expect(String(refused)).toMatch(/reading copy|Listing refused/);
    }
    expect(chooseEncoding).toHaveBeenCalledTimes(fault === 'missing' || fault === 'concurrent' ? 1 : 0);
    expect((await mount()).library.current(id)?.position?.anchor).toEqual(position.anchor);
    expectNoStaging();
  });
});

describe('a reading copy left without a Library entry (#792)', () => {
  async function orphan() {
    const { identifyFile } = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
    disk.identify.mockImplementation(identifyFile);
    const input = new File('file:///fixture.txt');
    const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString('latin1');
    disk.files.set(input.uri, bytes);
    const { identity: { id } } = await identifyFile(input);
    const original = documentFile(id, 'txt');
    const epub = documentFile(id, 'epub');
    const chapter = () => strFromU8(unzipSync(Buffer.from(disk.files.get(epub.uri)!, 'latin1'))['EPUB/part-1.xhtml']);
    const first = await mount();
    await act(async () => {
      await first.library.add(input, { move: false, chooseEncoding: async () => 'Big5' });
      disk.refusedCleanup = epub.uri;
      expect(() => first.library.remove(id)).toThrow('Cleanup refused');
      disk.refusedCleanup = '';
    });
    expect(original.exists).toBe(false);
    expect(chapter()).toContain('<p>笢恅</p>');
    const app = await mount();
    expect(app.library.current(id)).toBeNull();
    return { app, input, bytes, id, original, epub, chapter };
  }

  it('offers encoding again and installs the newly chosen text while preserving the original', async () => {
    const { app, input, bytes, id, original, chapter } = await orphan();
    const chooseEncoding = vi.fn(async () => 'GB18030');
    await act(async () => {
      expect(await app.library.add(input, { move: false, chooseEncoding })).toMatchObject({ duplicate: false, entry: { id } });
    });
    expect(chooseEncoding).toHaveBeenCalledOnce();
    expect(chapter()).toContain('<p>中文</p>');
    expect(disk.files.get(original.uri)).toBe(bytes);
    expect(disk.files.get(input.uri)).toBe(bytes);
    expectNoStaging();
  });

  it.each(['cancel', 'Folder', 'Library'])('keeps the unlisted copy through %s and permits retry', async fault => {
    const { app, input, bytes, id, original, epub, chapter } = await orphan();
    const previous = disk.files.get(epub.uri);
    disk.failFolders = fault === 'Folder';
    disk.failLibrary = fault === 'Library';
    await act(async () => {
      const pending = app.library.add(input, { move: true, chooseEncoding: async () => fault === 'cancel' ? null : 'GB18030' });
      if (fault === 'cancel') expect(await pending).toBeNull();
      else await expect(pending).rejects.toThrow(`${fault} write refused`);
    });
    expect(app.library.current(id)).toBeNull();
    expect(readLibrary().entries).toEqual([entry]);
    expect(original.exists).toBe(false);
    expect(disk.files.get(input.uri)).toBe(bytes);
    expect(disk.files.get(epub.uri)).toBe(previous);
    expectNoStaging();
    disk.failFolders = disk.failLibrary = false;
    await act(async () => { await app.library.add(input, { move: true, chooseEncoding: async () => 'GB18030' }); });
    expect(chapter()).toContain('<p>中文</p>');
    expect(input.exists).toBe(false);
    expectNoStaging();
  });

  it('preserves the decoding and Reading Position of a duplicate registered during the prompt', async () => {
    const { app, input, id, chapter } = await orphan();
    await act(async () => {
      const late = await app.library.add(input, { move: false, chooseEncoding: async () => {
        const first = await app.library.add(input, { move: false, chooseEncoding: async () => 'GB18030' });
        expect(first?.duplicate).toBe(false);
        app.library.reached(id, entry.position!);
        return 'Big5';
      } });
      expect(late).toMatchObject({ duplicate: true, entry: { id, position: { anchor: entry.position!.anchor } } });
    });
    const saved = app.library.current(id);
    const reopened = await mount();
    const chooseEncoding = vi.fn(async () => 'Big5');
    await act(async () => {
      expect(await reopened.library.add(input, { move: false, chooseEncoding })).toEqual({ duplicate: true, entry: saved });
    });
    expect(chooseEncoding).not.toHaveBeenCalled();
    expect(chapter()).toContain('<p>中文</p>');
    expect(readLibrary().entries.filter(one => one.id === id)).toEqual([saved]);
    expectNoStaging();
  });
});

it('rolls back the original and reading copy together when registration is refused', async () => {
  const actual = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(actual.identifyFile);
  const book = new File('file:///import.txt');
  disk.files.set(book.uri, 'An original paragraph.');
  const { identity } = await actual.identifyFile(book);
  const mounted = await mount();
  disk.failLibrary = true;
  await act(async () => {
    await expect(mounted.library.add(book, { move: true })).rejects.toThrow('Library write refused');
  });
  expect(book.exists).toBe(true);
  expect(documentFile(identity.id, 'txt').exists).toBe(false);
  expect(documentFile(identity.id, 'epub').exists).toBe(false);
  expectNoStaging();
});

it('cancels ambiguous text decoding before adding any files or opening the reader', async () => {
  const actual = await vi.importActual<typeof import('../../src/app/document')>('../../src/app/document');
  disk.identify.mockImplementation(actual.identifyFile);
  const fixture = new File('file:///documents/Inbox/legacy.txt');
  // Chinese text encoded as GBK; each pair also decodes as a Big5 character.
  disk.files.set(fixture.uri, Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString('latin1'));
  const mounted = await mount();
  const open = vi.fn();
  disk.alert.mockImplementation((_title, _preview, buttons) => {
    const cancel = buttons.find((button: { style?: string }) => button.style === 'cancel');
    cancel.onPress();
  });
  await act(async () => { await importDocument(mounted.library, fixture, { move: true }, open); });
  expect(disk.alert.mock.calls[0][0]).toBe('Choose text encoding');
  expect(disk.alert.mock.calls[0][1]).toContain('中文');
  expect(open).not.toHaveBeenCalled();
  expect(fixture.exists).toBe(false);
  expect(readLibrary().entries).toEqual([entry]);
  expectNoStaging();
});

describe('Markdown ZIP import (#903)', () => {
  const archive = new File('file:///documents/Inbox/Research.ZIP');
  const linked = '# Start\n\n[go](notes/B.markdown#results)\n';
  const members = { 'A.md': linked, 'notes/B.markdown': '# Methods\n\nIntro.\n\n## Results\n\nDetails.', 'extras/C.md': '# Third' };
  function pack(entries: Record<string, string | Uint8Array>) {
    const data = zip(Object.entries(entries).map(([name, body]) => ({ name, data: typeof body === 'string' ? utf8(body) : body })));
    disk.files.set(archive.uri, Buffer.from(data).toString('latin1'));
  }
  async function select(library: Library, paths: string[]) {
    const pending = importDocument(library, archive, { move: true }, vi.fn());
    await vi.waitFor(() => expect(currentChoice()).toBeDefined());
    const choice = currentChoice()!;
    expect(new Set(choice.paths).size).toBe(choice.paths.length);
    expect(paths.every(path => choice.paths.includes(path))).toBe(true);
    choice.finish(paths);
    await pending;
  }
  beforeEach(() => {
    disk.alert.mockImplementation((_title, _message, buttons) => buttons[0].onPress());
  });

  it('places a handed-over ZIP in the open Folder after a failed visit (#1054)', async () => {
    const app = await mount();
    let folder = '';
    await act(async () => {
      folder = app.library.folders.create('Shelf', null);
      disk.failFolders = true;
      expect(() => app.library.folders.visit(folder)).toThrow('Folder write refused');
      disk.failFolders = false;
      pack({ 'A.md': linked });
      await importDocument(app.library, archive, { move: true }, vi.fn());
    });
    const article = app.library.entries.find(row => row.title === 'A')!;
    expect(app.library.folderSnapshot.tree.documents[article.id]).toBe(folder);
  });

  it('keeps the import result and duplicate prompt when ZIP cleanup fails (#904)', async () => {
    const app = await mount();
    pack({ 'A.md': linked });
    disk.refusedCleanup = archive.uri;
    const onSuccess = vi.fn();
    const open = vi.fn();
    await act(async () => importDocument(app.library, archive, { move: true, onSuccess }, open));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(app.library.note).toContain('Cleanup refused');
    const article = readLibrary().entries.find(row => row.title === 'A')!;
    expect(disk.files.get(documentFile(article.id, 'md').uri)).toBe(linked);
    disk.alert.mockImplementationOnce((_title, _message, buttons) => buttons[1].onPress());
    await act(async () => importDocument(app.library, archive, { move: true }, open));
    expect(open).toHaveBeenCalledWith(article.id);
    expect(readLibrary().entries.filter(row => row.id === article.id)).toHaveLength(1);
    expect(app.library.note).toContain('Cleanup refused');
  });

  it('retains the refusal reason when ZIP cleanup fails too (#904)', async () => {
    const app = await mount();
    pack({ 'other.txt': 'No manuscripts.' });
    disk.refusedCleanup = archive.uri;
    await expect(importDocument(app.library, archive, { move: true }, vi.fn()))
      .rejects.toThrow(/no Markdown files.*Cleanup refused/);
    expect(readLibrary().entries).toEqual([entry]);
  });

  it('accepts an external ZIP or a picker copy, and Cancel leaves nothing behind', async () => {
    const app = await mount();
    const handed: HandedOverFile[] = [];
    function Probe() { useHandedOverDocuments(file => handed.push(file)); return null; }
    disk.initialURL.mockResolvedValueOnce(archive.uri);
    disk.listen.mockReturnValueOnce({ remove: vi.fn() });
    await act(async () => { trees.push(create(createElement(Probe))); });
    expect(handed[0].file.uri).toBe(archive.uri);
    expect(handed[0].move).toBe(true);
    disk.pick.mockResolvedValueOnce({ canceled: false, result: archive });
    await pickDocument();
    expect(disk.pick).toHaveBeenCalledWith({ mimeTypes: expect.arrayContaining(['application/zip']) });
    const before = new Map(disk.files);
    pack(members);
    await act(async () => select(app.library, []));
    expect(disk.files).toEqual(before);
    expect(app.library.folderSnapshot.tree.folders).toEqual([]);
    expectNoStaging();
  });

  it('opens the only manuscript without a chooser and keeps a ZIP containing only its resources', async () => {
    const app = await mount();
    const source = '# Paper\n\n![Fig. 1](../images/chart.png)';
    const picture = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    pack({ 'notes/Paper.md': source, 'images/chart.png': picture, 'other.txt': 'private' });
    await act(async () => importDocument(app.library, archive, { move: false }, vi.fn()));
    expect(archive.exists).toBe(true);
    expect(currentChoice()).toBeUndefined();
    const article = app.library.entries.find(row => row.title === 'Paper')!;
    expect(article.format).toBe('md');
    expect(disk.files.get(documentFile(article.id, 'md').uri)).toBe(source);
    const readZip = (format: 'zip' | 'epub') => unzipSync(Buffer.from(disk.files.get(documentFile(article.id, format).uri)!, 'latin1'));
    expect(Object.keys(readZip('zip')).sort()).toEqual(['images/chart.png', 'notes/Paper.md']);
    const epub = readZip('epub');
    expect(strFromU8(epub['EPUB/part-1.xhtml'])).toContain('<img');
    expect(Object.values(epub)).toContainEqual(picture);
    expect(app.library.folderSnapshot.tree.folders).toEqual([]);
    await act(async () => app.library.remove(article.id));
    expect(documentFile(article.id, 'zip').exists).toBe(false);
    expect(archive.exists).toBe(true);
  });

  it('adds only selected files, preserves folders and fills a missing link without redirecting old links', async () => {
    const { readMarkdownLinks } = await import('../../src/app/markdown-links');
    const app = await mount();
    pack(members);
    await act(async () => select(app.library, ['A.md']));
    const a = app.library.entries.find(row => row.title === 'A')!;
    expect(app.library.folderSnapshot.tree.folders).toEqual([]);
    expect(readMarkdownLinks(a.id).size).toBe(0);
    pack(members);
    await act(async () => select(app.library, ['A.md', 'notes/B.markdown']));
    const b = app.library.entries.find(row => row.title === 'B')!;
    const { folders, documents } = app.library.folderSnapshot.tree;
    expect(folders.map(folder => folder.name)).toEqual(['Research', 'notes']);
    expect(documents[b.id]).toBe(folders[1].id);
    expect(documents[a.id]).toBeUndefined();
    const href = 'notes/B.markdown#results';
    expect(readMarkdownLinks(a.id).get(href)).toEqual({ id: b.id, href: 'part-2.xhtml#h-2' });
    expect(app.library.entries.some(row => row.title === 'C')).toBe(false);
    await act(async () => {
      app.library.rename(b.id, 'Renamed');
      app.library.folders.place(b.id, null);
    });
    pack({ ...members, 'notes/B.markdown': '# Results\n\nDifferent.' });
    await act(async () => select(app.library, ['A.md', 'notes/B.markdown']));
    expect(app.library.folderSnapshot.tree.folders).toEqual(folders);
    expect(readMarkdownLinks(a.id).get(href)?.id).toBe(b.id);
    expect(disk.alert.mock.calls.at(-1)?.[1]).toContain('kept its earlier link');
    expect(app.library.entries.filter(row => row.title === 'A')).toHaveLength(1);
    await act(async () => app.library.remove(a.id));
    expect(documentFile(a.id, 'md-links.json').exists).toBe(false);
    expectNoStaging();
  });

  it.each(['allowed', 'refused'])('does not inherit hidden links when cleanup is %s (#1042)', async fault => {
    const { readMarkdownLinks } = await import('../../src/app/markdown-links');
    const app = await mount();
    pack(members);
    await act(async () => select(app.library, ['A.md', 'notes/B.markdown']));
    const a = app.library.entries.find(row => row.title === 'A')!;
    const links = documentFile(a.id, 'md-links.json');
    expect(readMarkdownLinks(a.id).size).toBe(1);
    disk.inaccessible = links.uri;
    if (fault === 'refused') disk.refusedCleanup = links.uri;
    await act(async () => {
      if (fault === 'refused') expect(() => app.library.remove(a.id)).toThrow('Cleanup refused');
      else app.library.remove(a.id);
    });
    expect(app.library.current(a.id)).toBeNull();
    expect(documentFile(a.id, 'md').exists).toBe(false);
    expect(documentFile(a.id, 'epub').exists).toBe(false);
    pack({ 'A.md': linked });
    if (fault === 'refused') {
      await act(async () => {
        await expect(importDocument(app.library, archive, { move: false }, vi.fn())).rejects.toThrow('Cleanup refused');
      });
      expect(app.library.current(a.id)).toBeNull();
      disk.refusedCleanup = '';
    }
    await act(async () => importDocument(app.library, archive, { move: false }, vi.fn()));
    disk.inaccessible = '';
    expect(app.library.current(a.id)).not.toBeNull();
    expect(readMarkdownLinks(a.id).size).toBe(0);
    expectNoStaging();
  });

  it('keeps a good file when another fails and leaves no empty subfolder', async () => {
    const app = await mount();
    pack({ 'good/A.md': linked, 'bad/B.md': '\x00\x00' });
    await act(async () => select(app.library, ['bad/B.md', 'good/A.md']));
    expect(app.library.entries.filter(row => row.format === 'md').map(row => row.title)).toEqual(['A']);
    expect(app.library.folderSnapshot.tree.folders.map(item => item.name)).toEqual(['Research', 'good']);
    expect(disk.alert.mock.calls.at(-1)?.[1]).toContain('bad/B.md');
    expectNoStaging();
  });

  it('rolls back the proposed folders and all three files when registration fails', async () => {
    const app = await mount();
    const before = new Map(disk.files);
    pack(members);
    disk.failLibrary = true;
    await act(async () => select(app.library, ['A.md', 'notes/B.markdown']));
    expect(app.library.folderSnapshot.tree.folders).toHaveLength(0);
    expect(disk.files).toEqual(before);
    expectNoStaging();
  });
});
