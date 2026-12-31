import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DOCUMENT_ID_RULE, asDocumentId, createLocator, readingPositionAt, type LibraryEntry } from '../../src/core/document';
import { createPositionsTransport } from '../../src/core/sync/transport';
import { serializePositionsFile } from '../../src/core/sync/positions-file';
import { readLibrary, writeLibrary } from '../../src/app/library';
import { itemsOf } from '../../src/app/sync-items';
import { useLibrary, type Library } from '../../src/app/use-library';

/** Real Library serialization and reload; only the native filesystem is doubled. */
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failure: null as 'empty' | 'partial' | null,
  nativeAvailable: true,
  refused: '', readDenied: false,
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' }, FileMode: { ReadOnly: 'r' }, Directory: class {},
  File: class {
    readonly uri: string;
    constructor(directory: string, name: string) { this.uri = `${directory}/${name}`; }
    get exists() { return disk.files.has(this.uri); }
    get name() { return this.uri.split('/').pop()!; }
    get parentDirectory() { return { list: () => [...disk.files.keys()].map(uri => ({ name: uri.split('/').pop() })) }; }
    textSync() {
      if (this.uri === pendingFile && disk.readDenied) throw new Error('Pending read refused');
      return disk.files.get(this.uri);
    }
    writeSync(text: string) {
      if (disk.failure) {
        disk.files.set(this.uri, disk.failure === 'empty' ? '' : text.slice(0, 30));
        throw new Error('No space left on device');
      }
      disk.files.set(this.uri, text);
    }
  },
}));
vi.mock('../../modules/open-reader-offline', () => ({
  get offlineNative() {
    return disk.nativeAvailable ? {
      writeJson(uri: string, text: string) {
        if (disk.failure || disk.refused === uri) throw new Error('No space left on device');
        disk.files.set(uri, text);
      },
    } : null;
  },
}));

const uri = 'file:///documents/library.json';
const pendingFile = 'file:///documents/pdf-incoming.json';
const sentence = 'The sentence that was saved.';
const saved: LibraryEntry = {
  id: asDocumentId(`sha256:${'a'.repeat(64)}`)!, format: 'epub', publicationId: null, publicationIdSource: 'none',
  title: 'Kept Document', stamp: { at: 1, device: 'phone' },
  position: readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), sentence, 0, sentence.length, { at: 2, device: 'phone' }),
};
const changed = { ...saved, title: 'Changed Document' };

beforeEach(() => { disk.files.clear(); disk.failure = null; disk.nativeAvailable = true; disk.refused = ''; disk.readDenied = false; });

it('keeps an unverified PDF quotation beside the last local position over restart (#1126)', () => {
  const local = readingPositionAt(createLocator('pdf', 'pdf:1:0:18'), sentence, 0, sentence.length, { at: 2, device: 'phone' });
  const remote = readingPositionAt(createLocator('pdf', 'pdf:page:3'), 'Elsewhere.', 0, 10, { at: 3, device: 'desktop' });
  const pdf = { ...saved, format: 'pdf' as const, position: local, pdfCandidate: remote, stamp: remote.stamp };
  writeLibrary([pdf], readLibrary());
  expect(disk.files.get(uri)).not.toContain('Elsewhere.');
  const loaded = readLibrary();
  expect(loaded.entries).toEqual([pdf]);
  const pending = 'file:///documents/pdf-incoming.json';
  const stale = disk.files.get(pending)!;
  for (const path of [uri, pending]) {
    disk.refused = path;
    expect(() => writeLibrary([], loaded)).toThrow('No space left');
    expect(readLibrary().entries).toEqual([pdf]);
  }
  disk.refused = '';
  writeLibrary([{ ...pdf, position: remote, pdfCandidate: undefined }], loaded);
  expect(disk.files.get(pending)).not.toContain('Elsewhere.');
  disk.files.set(pending, stale);
  const [restored] = readLibrary().entries;
  expect(restored.position).toEqual(remote);
  expect(restored.pdfCandidate).toBeUndefined();
});

describe('Library survives a failed save (#260)', () => {
  it.each(['empty', 'partial'] as const)('reloads all saved fields after a %s write failure', (failure) => {
    writeLibrary([saved], readLibrary());
    const before = disk.files.get(uri);
    const loaded = readLibrary();
    disk.failure = failure;
    expect(() => writeLibrary([changed], loaded)).toThrow('No space left on device');
    expect(disk.files.get(uri)).toBe(before);
    expect(readLibrary().entries).toEqual([saved]);
  });

  it('can save again when storage recovers', () => {
    writeLibrary([saved], readLibrary());
    const loaded = readLibrary();
    disk.failure = 'empty';
    expect(() => writeLibrary([changed], loaded)).toThrow();
    disk.failure = null;
    writeLibrary([changed], loaded);
    expect(readLibrary().entries).toEqual([changed]);
  });

  it('leaves a failed first save absent, allowing a later first save', () => {
    const loaded = readLibrary();
    disk.failure = 'partial';
    expect(() => writeLibrary([saved], loaded)).toThrow();
    expect(disk.files.has(uri)).toBe(false);
    expect(readLibrary().note).toBeNull();
    disk.failure = null;
    writeLibrary([saved], readLibrary());
    expect(readLibrary().entries).toEqual([saved]);
  });

  it('never falls back to an in-place write when the atomic writer is unavailable', () => {
    writeLibrary([saved], readLibrary());
    disk.nativeAvailable = false;
    expect(() => writeLibrary([changed], readLibrary())).toThrow();
    expect(readLibrary().entries).toEqual([saved]);
  });
});

describe('pending PDF quotations after a refused launch read (#1134)', () => {
  const pdf = (letter: string, at: number) => ({
    ...saved, format: 'pdf' as const, id: asDocumentId('sha256:' + letter.repeat(64))!,
    position: readingPositionAt(createLocator('pdf', 'pdf:1:0:0'), 'Local.', 0, 6, { at: 1, device: 'phone' }),
    pdfCandidate: readingPositionAt(createLocator('pdf', 'pdf:page:2'), 'Remote.', 0, 7, { at, device: 'desktop' }),
  });
  const a = pdf('b', 4), b = pdf('c', 5);

  beforeEach(() => {
    writeLibrary([saved, a, { ...b, pdfCandidate: undefined }], readLibrary());
    disk.files.set('file:///documents/this-device', 'phone');
    disk.files.set('file:///documents/library-id-rule', DOCUMENT_ID_RULE);
    disk.readDenied = true;
  });

  it('refuses to replace a pending file with a partial set', () => {
    const before = disk.files.get(pendingFile);
    const loaded = readLibrary();
    expect(loaded.note).toContain('Pending read refused');
    disk.readDenied = false;
    expect(() => writeLibrary([saved, loaded.entries[1], b], loaded)).toThrow();
    expect(disk.files.get(pendingFile)).toBe(before);
    expect(readLibrary().entries[1].pdfCandidate).toEqual(a.pdfCandidate);
  });

  it.each([false, true])('restores a pending PDF despite a newer carried row, another adoption = %s (#1139)', async other => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    let tree!: ReactTestRenderer, library!: Library;
    function Probe() { library = useLibrary(); return null; }
    await act(async () => { tree = create(createElement(Probe)); });
    try {
      expect(library.current(a.id)?.pdfCandidate).toBeUndefined();
      disk.readDenied = false;
      const [newer] = itemsOf([pdf('b', 8)], 'desktop');
      const carried = { ...newer, publicationId: 'unsupported' };
      let folder = serializePositionsFile([carried, ...itemsOf(other ? [b] : [], 'desktop')]);
      const sync = createPositionsTransport({
        enabled: () => true, now: () => 10, report: vi.fn(),
        local: () => library.positionsItems(), adopt: items => library.adopt(items),
        client: async () => ({ download: async () => folder, upload: async (_, text) => { folder = text; } }),
      });
      await act(async () => {
        const result = await sync.flush('foreground');
        expect(result?.result).toBe('ok');
        expect(result?.adopted.slice().sort()).toEqual(other ? [a.id, b.id] : [a.id]);
      });
      const expectedB = other ? b : { ...b, pdfCandidate: undefined };
      for (const expected of [a, expectedB]) {
        expect(library.current(expected.id)?.pdfCandidate).toEqual(expected.pdfCandidate);
        expect(readLibrary().entries.find(row => row.id === expected.id)?.pdfCandidate).toEqual(expected.pdfCandidate);
      }
      expect(folder).toBe(serializePositionsFile([carried, ...itemsOf([saved, expectedB], 'phone')]));
      await act(async () => { expect(await sync.flush('play')).toMatchObject({ adopted: [], uploaded: false }); });
      folder = serializePositionsFile([newer]);
      await act(async () => { expect((await sync.flush('foreground'))?.adopted).toEqual([a.id]); });
      expect(library.current(a.id)?.pdfCandidate?.stamp).toEqual(newer.stamp);
    } finally {
      await act(async () => { tree.unmount(); });
    }
  });

  it.each(['immediate', 'denied', 'rollback', 'newer local', 'newer remote'])('retries before the shared merge after %s recovery', async mode => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    let tree!: ReactTestRenderer, library!: Library;
    function Probe() { library = useLibrary(); return null; }
    await act(async () => { tree = create(createElement(Probe)); });
    try {
      expect(library.note).toContain('Pending read refused');
      expect(library.current(a.id)?.position).toEqual(a.position);
      const original = disk.files.get(pendingFile);
      let folder = serializePositionsFile(itemsOf([b], 'desktop'));
      const upload = vi.fn(async (_: string, text: string) => { folder = text; });
      const sync = createPositionsTransport({
        enabled: () => true, now: () => 10, report: vi.fn(),
        local: () => library.positionsItems(), adopt: items => library.adopt(items),
        client: async () => ({ download: async () => folder, upload }),
      });
      if (mode === 'denied' || mode === 'rollback') {
        if (mode === 'rollback') { disk.readDenied = false; disk.refused = uri; }
        await act(async () => { expect((await sync.flush('foreground'))?.result).toBe('error'); });
        expect(disk.files.get(pendingFile)).toBe(original);
        expect(upload).not.toHaveBeenCalled();
        expect(library.current(b.id)?.pdfCandidate).toBeUndefined();
      }
      disk.refused = '';
      await act(async () => { library.heard(saved.id); });
      expect(readLibrary().entries.find(row => row.id === saved.id)!.stamp.at).toBeGreaterThan(saved.stamp.at);
      expect(disk.files.get(pendingFile)).toBe(original);
      if (mode === 'newer local') {
        const latest = readingPositionAt(a.position.locator, 'Latest.', 0, 7, { at: 20, device: 'phone' });
        await act(async () => { library.reached(a.id, latest); });
      }
      const expectedA = mode === 'newer local' ? library.current(a.id)! : mode === 'newer remote' ? pdf('b', 6) : a;
      if (mode === 'newer remote') folder = serializePositionsFile(itemsOf([expectedA, b], 'desktop'));
      disk.readDenied = false;
      await act(async () => { expect((await sync.flush('foreground'))?.result).toBe('ok'); });
      if (mode === 'newer local') expect(expectedA.position!.anchor.exact).toBe('Latest.');
      for (const expected of [expectedA, b]) {
        expect(library.current(expected.id)?.pdfCandidate).toEqual(expected.pdfCandidate);
        expect(readLibrary().entries.find(row => row.id === expected.id)?.pdfCandidate).toEqual(expected.pdfCandidate);
      }
      expect(folder).toBe(serializePositionsFile(itemsOf([saved, expectedA, b], 'phone')));
      await act(async () => { expect((await sync.flush('play'))?.adopted).toEqual([]); });
      expect(upload).toHaveBeenCalledOnce();
      expect(library.note).toBeNull();
    } finally {
      await act(async () => { tree.unmount(); });
    }
  });
});
