import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { File } from 'expo-file-system';

import { DOCUMENT_ID_RULE, asDocumentId, createLocator, readingPositionAt, serializeLibrary, type LibraryEntry } from '../../src/core/document';
import { createFolderStore } from '../../src/core/folders';
import { migrateDocumentIds, readLibrary, writeLibrary } from '../../src/app/library';
import { useLibrary, type Library } from '../../src/app/use-library';
import { libraryRows } from '../../src/app/library-search';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), readFailure: false, deviceFailure: false,
  hidden: '', refuseListing: false,
  identify: vi.fn(), keep: vi.fn(), forgetName: vi.fn(), saveName: vi.fn(), folderWrite: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents', cache: 'file:///cache' }, FileMode: { ReadOnly: 'r' },
  Directory: class { create() {} delete() {} },
  File: class {
    readonly uri: string;
    constructor(base: string, name?: string) { this.uri = name === undefined ? base : `${base}/${name}`; }
    get exists() { return this.uri !== disk.hidden && disk.files.has(this.uri); }
    get name() { return this.uri.split('/').pop()!; }
    get parentDirectory() {
      return { list() {
        if (disk.refuseListing) throw new Error('Listing refused');
        return [...disk.files.keys()].map(uri => ({ name: uri.split('/').pop() }));
      } };
    }
    textSync() {
      if (this.uri === disk.hidden) throw new Error('Read access denied');
      if (disk.readFailure && this.uri.endsWith('/library.json')) throw new Error('Read refused');
      if (disk.deviceFailure && this.uri.endsWith('/this-device')) throw new Error('Device name unavailable');
      return disk.files.get(this.uri);
    }
    writeSync(text: string) { disk.files.set(this.uri, text); }
    async copy() {}
  },
}));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson: (uri: string, text: string) => { disk.files.set(uri, text); },
} }));
vi.mock('../../src/app/document', () => ({ indexImportContents: vi.fn(), identifyFile: disk.identify, keepFile: disk.keep }));
vi.mock('../../src/app/display-names', async (original) => ({
  ...await original<typeof import('../../src/app/display-names')>(),
  forgetDisplayName: disk.forgetName, saveDisplayName: disk.saveName,
}));
vi.mock('../../src/app/folder-storage', () => ({ openFolderStore: () => createFolderStore({
  read: () => null, write: disk.folderWrite, id: () => 'folder',
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const uri = 'file:///documents/library.json';
const names = 'file:///documents/display-names.json';
const rule = 'file:///documents/library-id-rule';
const entry: LibraryEntry = {
  id: asDocumentId(`sha256:${'a'.repeat(64)}`)!, format: 'epub', publicationId: null, publicationIdSource: 'none',
  title: 'New Document', position: null, stamp: { at: 1, device: 'phone' },
};
const cases = [
  ['truncated', '{"version":2,"entries":['],
  ['not a Library', '{"version":2,"documents":[]}'],
  ['newer layout', '{"version":3,"documents":[]}'],
  ['newer with entries', '{"version":3,"entries":[]}'],
  ['read refused', serializeLibrary([entry])],
] as const;
const trees: ReactTestRenderer[] = [];
async function mount() {
  let library!: Library;
  function Probe() { library = useLibrary(); return null; }
  await act(async () => { trees.push(create(createElement(Probe))); });
  return { get library() { return library; } };
}
beforeEach(() => {
  disk.files.clear(); disk.readFailure = false; disk.deviceFailure = false;
  disk.hidden = ''; disk.refuseListing = false;
  disk.files.set('file:///documents/this-device', 'iPhone-test0001');
  disk.files.set(rule, DOCUMENT_ID_RULE);
  disk.files.set(names, JSON.stringify({ version: 1, names: { [entry.id]: 'Earlier name' } }));
  disk.identify.mockReset(); disk.keep.mockReset().mockImplementation((_added, _source, _options, register) => register?.()); disk.forgetName.mockReset(); disk.saveName.mockReset(); disk.folderWrite.mockReset();
  disk.identify.mockResolvedValue({ filesId: entry.id, identity: entry, title: entry.title });
});
afterEach(async () => { await act(async () => { for (const tree of trees.splice(0)) tree.unmount(); }); });

it('searches both the catalogue fallback and an intact explicit name after one damaged name (#508)', async () => {
  const other = { ...entry, id: asDocumentId('sha256:' + 'b'.repeat(64))!, title: 'Original' };
  disk.files.set(uri, serializeLibrary([entry, other]));
  const before = JSON.stringify({ version: 1, names: { [entry.id]: 42, [other.id]: 'Saved title' } });
  disk.files.set(names, before);
  const { library } = await mount();
  const search = (query: string) => libraryRows(library.folderSnapshot.tree, library.entries, null, query);
  expect(search('Saved')).toMatchObject([{ entry: { id: other.id } }]);
  expect(search('New Document')).toMatchObject([{ entry: { id: entry.id } }]);
  expect(disk.files.get(names)).toBe(before);
});

describe('an unreadable Library is kept, not reinitialized (#233)', () => {
  it.each([
    [uri, false], [uri, true], [names, false], ['file:///documents/this-device', false],
  ] as const)('protects the shelf when exists hides %s (listing refused %s)', async (hidden, refuseListing) => {
    const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), 'Only copy.', 0, 10, entry.stamp);
    const old = { ...entry, id: asDocumentId('sha256:' + 'b'.repeat(64))!, position };
    disk.files.set(uri, serializeLibrary([old]));
    const original = new Map(disk.files);
    disk.hidden = hidden;
    disk.refuseListing = refuseListing;
    const first = await mount();
    disk.hidden = '';
    disk.refuseListing = false;
    await act(async () => {
      await expect(first.library.add(new File('file:///new.epub'), { move: false })).rejects.toThrow();
    });
    expect(first.library.note).toContain(refuseListing ? 'Listing refused' : 'Read access denied');
    expect(disk.identify).not.toHaveBeenCalled();
    expect(disk.files).toEqual(original);
    const next = await mount();
    expect(next.library.current(old.id)?.position).toEqual(position);
  });

  it.each(cases)('%s: refuses every write without changing the original bytes', (kind, original) => {
    disk.files.set(uri, original); disk.readFailure = kind === 'read refused';
    const loaded = readLibrary();
    expect(loaded.frozen).toBe(true);
    expect(loaded.note).toBeTruthy();
    for (let n = 0; n < 2; n++) {
      expect(() => writeLibrary([{ ...entry, title: `Import ${n}` }], loaded)).toThrow();
      expect(disk.files.get(uri)).toBe(original);
    }
    if (kind === 'read refused') expect(loaded.note).toContain('Read refused');
  });

  it.each(cases)('%s: import refuses before touching files, names or Folder membership', async (kind, original) => {
    disk.files.set(uri, original); disk.readFailure = kind === 'read refused';
    const app = await mount();
    await act(async () => {
      await expect(app.library.add(new File('file:///source.epub'), { move: false })).rejects.toThrow();
    });
    expect(app.library.entries).toEqual([]);
    expect(disk.keep).not.toHaveBeenCalled();
    expect(disk.forgetName).not.toHaveBeenCalled();
    expect(disk.folderWrite).not.toHaveBeenCalled();
    expect(disk.files.get(uri)).toBe(original);
  });

  it('does not record an id migration as complete over an unreadable Library', () => {
    disk.files.delete(rule);
    disk.files.set(uri, cases[0][1]);
    const hasHighlights = vi.fn();
    const commit = vi.fn();
    migrateDocumentIds(readLibrary(), hasHighlights, commit);
    expect(hasHighlights).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(disk.files.has(rule)).toBe(false);
  });

  it('still initializes and imports when there was no Library file', async () => {
    const app = await mount();
    await act(async () => { await app.library.add(new File('file:///source.epub'), { move: false }); });
    expect(readLibrary().entries[0].id).toBe(entry.id);
    expect(disk.keep).toHaveBeenCalledTimes(1);
    expect(disk.forgetName).toHaveBeenCalledTimes(1);
    expect(disk.folderWrite).toHaveBeenCalled();
  });

  it.each(['save', 'import', 'migration'])('keeps an unsupported format and its position through %s (#944)', async action => {
    const position = readingPositionAt(createLocator('epub', '/6/2!/4/2'), 'Only copy.', 0, 10, entry.stamp);
    const other = { ...entry, id: asDocumentId('sha256:' + 'b'.repeat(64))!, title: 'Other', position };
    const catalogue = JSON.parse(serializeLibrary([{ ...entry, format: 'txt' }, other]));
    catalogue.entries[1].format = 'html';
    const original = JSON.stringify(catalogue);
    disk.files.set(uri, original);
    if (action === 'migration') disk.files.delete(rule);
    const app = await mount();
    if (action === 'save') await act(async () => { app.library.heard(entry.id); });
    if (action === 'import') {
      const incoming = { ...entry, id: asDocumentId('sha256:' + 'c'.repeat(64))! };
      disk.identify.mockResolvedValue({ filesId: incoming.id, identity: incoming, title: 'Another' });
      await act(async () => {
        await expect(app.library.add(new File('file:///new.epub'), { move: false })).rejects.toThrow(/format/);
      });
      expect(disk.identify).not.toHaveBeenCalled();
    }
    expect(disk.files.get(uri)).toBe(original);
    if (action === 'migration') expect(disk.files.has(rule)).toBe(false);
    expect(app.library.entries).toMatchObject([{ id: entry.id, stamp: entry.stamp }]);
    expect(app.library.note).toMatch(/format/);
    expect(() => app.library.assertWritable()).toThrow(/format/);
  });

  it('preserves a nested field on a damaged position when a different Document is heard (#943)', async () => {
    const damaged = { ...entry, id: asDocumentId('sha256:' + 'b'.repeat(64))!, title: 'Other' };
    const catalogue = JSON.parse(serializeLibrary([entry, damaged]));
    catalogue.entries[1].position = { anchor: { exact: 'Kept.', language: 'en' } };
    const original = JSON.stringify(catalogue);
    disk.files.set(uri, original);
    const app = await mount();
    expect(app.library.entries).toHaveLength(2);
    await act(async () => { app.library.heard(entry.id); });
    expect(disk.files.get(uri)).toBe(original);
    expect(app.library.note).toContain('entries[1].position.anchor.language');
    expect(app.library.current(entry.id)?.stamp).toEqual(entry.stamp);
  });

  it('an unknown-key Library cannot be renamed in a side file or changed in memory', async () => {
    const original = serializeLibrary([entry]).replace('"version": 2,', '"version": 2, "future": true,');
    disk.files.set(uri, original);
    const app = await mount();
    const before = app.library.current(entry.id);
    expect(() => app.library.rename(entry.id, 'Changed')).toThrow();
    expect(disk.saveName).not.toHaveBeenCalled();
    await act(async () => { app.library.heard(entry.id); });
    expect(app.library.current(entry.id)).toEqual(before);
    expect(disk.files.get(uri)).toBe(original);
  });
});

it('retains the saved sentence across a refused device-name read and a later import (#393)', async () => {
  const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), 'Old sentence.', 0, 13, entry.stamp);
  const old = { ...entry, id: asDocumentId('sha256:' + 'b'.repeat(64))!, title: 'Old Document', position };
  const original = serializeLibrary([old]);
  disk.files.set(uri, original);
  disk.deviceFailure = true;
  const first = await mount();
  expect(first.library.note).toContain('Device name unavailable');
  disk.deviceFailure = false;
  const source = new File('file:///source.epub');
  await expect(first.library.add(source, { move: false })).rejects.toThrow();
  expect(disk.identify).not.toHaveBeenCalled();
  expect(disk.files.get(uri)).toBe(original);
  const next = await mount();
  await act(async () => { await next.library.add(source, { move: false }); });
  expect(readLibrary().entries).toEqual(expect.arrayContaining([old, expect.objectContaining({ id: entry.id })]));
});
