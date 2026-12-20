import { createHash } from 'node:crypto';
import { File } from 'expo-file-system';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { asDocumentId, createLocator, readingPlaceAt } from '../../src/core/document';
import { importDocument } from '../../src/app/import-document';
import { documentFile, readLibrary } from '../../src/app/library';
import { useLibrary, type Library } from '../../src/app/use-library';

// Only native calls and files are doubled. The folder, display names,
// Library, import and duplicate paths use their production stores.
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), folders: new Set<string>(), inspect: vi.fn(), refuse: '',
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo', () => ({ requireNativeModule: () => ({ inspect: disk.inspect }) }));
vi.mock('../../src/app/epub-publication', () => ({ prepareEpubPublication: vi.fn() }));
vi.mock('expo-file-system', () => {
  class Path {
    uri: string;
    constructor(parent: string | Path, name?: string) {
      this.uri = [typeof parent === 'string' ? parent : parent.uri, name].filter(Boolean).join('/');
    }
    get name() { return this.uri.split('/').at(-1)!; }
  }
  class Directory extends Path {
    create() { disk.folders.add(this.uri); }
    delete() {
      for (const file of disk.files.keys()) if (file.startsWith(this.uri + '/')) disk.files.delete(file);
      disk.folders.delete(this.uri);
    }
    list() { return [...disk.files.keys()].filter(file => file.startsWith(this.uri + '/')).map(file => new Path(file)); }
  }
  class File extends Path {
    get exists() { return disk.files.has(this.uri); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    textSync() { return disk.files.get(this.uri); }
    writeSync(text: string) { disk.files.set(this.uri, text); }
    delete() { disk.files.delete(this.uri); }
    copySync(to: File) {
      if (!this.exists || to.exists) throw new Error('Bad copy');
      to.writeSync(this.textSync()!);
    }
    async copy(to: File) { this.copySync(to); }
  }
  return { File, Directory, Paths: { cache: new Directory('file:///cache'), document: new Directory('file:///documents') } };
});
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
let library: Library;
let tree: ReactTestRenderer;
async function mount() {
  function Shelf() { library = useLibrary(); return null; }
  await act(async () => { tree = create(createElement(Shelf)); });
}
beforeEach(async () => {
  disk.files.clear();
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
  await act(async () => { tree.unmount(); });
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
