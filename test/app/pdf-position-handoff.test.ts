import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, type LibraryEntry } from '../../src/core/document';
import { createFolderStore } from '../../src/core/folders';
import { serializePositionsFile, type PositionsItem } from '../../src/core/sync/positions-file';
import { createPositionsTransport } from '../../src/core/sync/transport';
import { ReadingHost, useHeldReading, type ReadingHandle } from '../../src/app/reading-host';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { useLibrary, type Library } from '../../src/app/use-library';

// Real paused choices, Reading cleanup, Library, adoption and Sync merge.
// No native page, audio graph, network or device files.
const host = vi.hoisted(() => ({
  shell: {} as { library: Library },
  reading: null as ReadingHandle | null,
  page: null as null | {
    onTap(index: number): void;
    onBlocks(blocks: unknown[], section: { index: number; href: string; spine: number }): void;
  },
  shown: vi.fn(), entries: [] as readonly LibraryEntry[], refuse: false,
}));
vi.mock('expo-file-system', () => ({}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  StyleSheet: { create: (styles: unknown) => styles }, View: 'View', Text: 'Text', useColorScheme: () => 'light',
}));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize() {} }));
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@epubjs-react-native/core', async () => ({
  ReaderProvider: (await import('react')).Fragment, useReader: () => ({ toc: [], getMeta: () => ({}) }),
}));
vi.mock('../../src/renderer', async () => ({
  ...await vi.importActual('../../src/renderer/cursor'),
  useReaderBridge: (page: typeof host.page) => {
    host.page = page;
    const noop = () => {};
    return {
      readerProps: { onWebViewMessage: noop }, show: host.shown, goTo: noop, hold: noop, clear: noop, setUtterances: noop, setInset: noop,
      setOpenPlayer: noop, setLinePosition: noop, setScrolling: noop, setBar: noop, setAppearance: noop,
      setTheme: noop, setTapLock: noop, setFollowOnly: noop, releaseSelection: noop, resumeFollowing: noop,
    };
  },
}));
vi.mock('../../src/playback', async () => vi.importActual('../../src/playback/navigation'));
vi.mock('../../src/now-playing', () => ({ useNowPlaying() {}, chapterOf: () => null }));
vi.mock('../../src/offline/runtime', () => ({
  prioritizeRecheck() {}, setReadingPlays() {}, useDownloads: () => 0, requestInventory: async () => {},
  inventoryReady: () => true, inventoryError: () => null, hasSavedVoice: () => false, planOf: () => null,
  chapterProgress: () => new Map(), releaseProgress() {}, requestProgress() {},
}));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
vi.mock('../../src/app/routes', () => ({ useShell: () => host.shell }));
vi.mock('../../src/app/use-lookup', () => ({ useLookup: () => ({ selection: null, cancelAudio() {} }) }));
vi.mock('../../src/app/saved-highlights', () => ({ SavedHighlights: () => null }));
vi.mock('../../src/app/lookup-drawer', () => ({ LookupDrawer: () => null }));
vi.mock('../../src/app/contents-sheet', () => ({ ContentsSheet: () => null }));
vi.mock('../../src/app/voice-sheet', () => ({ VoiceSheet: () => null }));
vi.mock('../../src/app/player', () => ({ Player: () => null }));
vi.mock('../../src/app/document-cover', () => ({ useDocumentCover: () => null }));
vi.mock('../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, asking: () => false, noteOf: () => null }) }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../src/app/walkthrough-harness', () => ({ hlog() {}, useHarnessCommands() {} }));
vi.mock('../../src/app/pdf-view-module', () => ({ loadPdfViewComponent: () => () => null }));
vi.mock('../../src/app/document', () => ({
  openDocument: async (entry: LibraryEntry) => ({ identity: entry, title: entry.title, packageUri: 'file:///paper.pdf' }),
}));
vi.mock('../../src/app/folder-storage', () => ({
  openFolderStore: () => createFolderStore({ read: () => null, write() {}, id: () => 'folder' }),
}));
vi.mock('../../src/app/display-names', () => ({ displayNames: () => ({}), saveDisplayName() {} }));
vi.mock('../../src/app/library', () => ({
  thisDevice: () => 'phone',
  readLibrary: () => ({ entries: host.entries, ignored: [], problems: [], frozen: false, note: null }),
  migrateDocumentIds: (loaded: unknown) => loaded,
  writeLibrary(entries: LibraryEntry[]) {
    if (host.refuse) throw new Error('Write refused');
    host.entries = entries;
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const id = asDocumentId('sha256:' + 'a'.repeat(64))!;
const blocks = ['First line.', 'Local stop.', 'Next chapter.', 'New choice.', 'Remote stop.'].map((text, page) => ({
  id: 'b' + page, text, role: 'paragraph', sectionIndex: 0, section: 'document.pdf', cfi: 'pdf:1:' + page + ':0',
}));
let tree: ReactTestRenderer;
let folder: string;
let sync: ReturnType<typeof createPositionsTransport>;

function Handle() {
  const reading = useHeldReading();
  useEffect(() => { host.reading = reading; }, [reading]);
  return null;
}
function App() {
  const library = useLibrary();
  Object.assign(host.shell, { library, settings: DEFAULT_SETTINGS, secretRevisions: {}, sync });
  return createElement(ReadingHost, null, createElement(Handle));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 100000 });
  host.refuse = false;
  host.shown.mockClear();
  host.entries = [{
    id, format: 'pdf', publicationId: null, publicationIdSource: 'none', title: 'Paper', position: null,
    stamp: { at: 1, device: 'phone' },
  }];
  folder = serializePositionsFile([]);
  sync = createPositionsTransport({
    enabled: () => true, now: Date.now, report: vi.fn(),
    local: () => host.shell.library.positionsItems(),
    adopt: rows => host.shell.library.adopt(rows),
    client: async () => ({ download: async () => folder, upload: async (_, text) => { folder = text; } }),
  });
  await act(async () => { tree = create(createElement(App)); });
  await act(async () => { host.reading!.show(id); });
  await act(async () => { host.page!.onBlocks(blocks, { index: 0, href: 'document.pdf', spine: 1 }); });
  await act(async () => { host.page!.onTap(1); });
  expect(host.entries[0].position?.anchor.exact).toBe(blocks[1].text);
});
afterEach(async () => {
  await act(async () => { tree.unmount(); });
  vi.useRealTimers();
});

function incoming(page: number): PositionsItem {
  const row = host.shell.library.positionsItems()[0];
  return { ...row, locator: blocks[page].cfi, anchor: { ...row.anchor, exact: blocks[page].text },
    stamp: { at: row.stamp.at + 100, device: 'tablet' } };
}

it('takes a verified Zotero quotation without rewriting it on replay or leave (#1126)', async () => {
  const newer = { ...incoming(4), locator: 'pdf:page:4', anchor: { prefix: 'Remote ', exact: 'stop.', suffix: '' } };
  folder = serializePositionsFile([newer]);
  await act(async () => { expect((await sync.flush('foreground'))?.adopted).toEqual([id]); });
  expect(host.shown).toHaveBeenLastCalledWith(4);
  expect(host.entries[0].position?.stamp).toEqual(newer.stamp);
  expect(host.entries[0].pdfCandidate).toBeUndefined();
  await act(async () => { host.page!.onTap(4); });
  await act(async () => { host.reading!.left(id); });
  expect(host.shell.library.positionsItems()).toEqual([newer]);
  expect(folder).toBe(serializePositionsFile([newer]));
});

it('keeps a local sentence and remote bytes after an unverified page, then stamps a new choice above both', async () => {
  const local = host.entries[0].position;
  const newer = { ...incoming(4), locator: 'pdf:page:2' };
  folder = serializePositionsFile([newer]);
  await act(async () => { await sync.flush('foreground'); });
  expect(host.shown).toHaveBeenLastCalledWith(1);
  expect(host.entries[0].position).toBe(local);
  expect(host.entries[0].pdfCandidate?.stamp).toEqual(newer.stamp);
  expect((await sync.flush('play'))?.adopted).toEqual([]);
  expect(folder).toBe(serializePositionsFile([newer]));
  await act(async () => { host.page!.onTap(3); });
  await act(async () => { host.reading!.left(id); });
  expect(host.entries[0].pdfCandidate).toBeUndefined();
  expect(host.entries[0].position!.stamp.at).toBeGreaterThan(newer.stamp.at);
  expect(host.entries[0].position!.anchor.exact).toBe(blocks[3].text);
  expect(folder).toBe(serializePositionsFile(host.shell.library.positionsItems()));
});

it.each([true, false])('verifies the latest Stamp on an identical pending page quotation, found = %s (#1131)', async found => {
  const local = host.entries[0].position;
  const first = { ...incoming(4), locator: found ? 'pdf:page:4' : 'pdf:page:2' };
  const latest = { ...first, stamp: { at: first.stamp.at + 1, device: 'desktop' } };
  await act(async () => { host.reading!.left(id); });
  folder = serializePositionsFile([first]);
  await act(async () => { await sync.flush('foreground'); });
  expect(host.entries[0].pdfCandidate?.stamp).toEqual(first.stamp);

  host.shown.mockClear();
  await act(async () => { host.reading!.show(id); });
  folder = serializePositionsFile([latest]);
  await act(async () => { await sync.flush('foreground'); });
  expect(host.entries[0].pdfCandidate?.stamp).toEqual(latest.stamp);
  await act(async () => { host.page!.onBlocks(blocks, { index: 0, href: 'document.pdf', spine: 1 }); });
  expect(host.shown).toHaveBeenLastCalledWith(found ? 4 : 1);
  expect(host.entries[0].position?.stamp).toEqual(found ? latest.stamp : local?.stamp);
  expect(host.entries[0].pdfCandidate?.stamp).toEqual(found ? undefined : latest.stamp);
  await act(async () => { host.page!.onTap(found ? 4 : 1); });
  await act(async () => { host.reading!.left(id); });
  expect(host.shell.library.positionsItems()).toEqual([latest]);
  expect(folder).toBe(serializePositionsFile([latest]));
});

it('cannot undo a pending page quotation when Sync and leave share one render', async () => {
  const newer = { ...incoming(4), locator: 'pdf:page:4' };
  folder = serializePositionsFile([newer]);
  await act(async () => {
    await sync.flush('foreground');
    host.reading!.left(id);
  });
  expect(host.shell.library.positionsItems()).toEqual([newer]);
  expect(folder).toBe(serializePositionsFile([newer]));
});

it('keeps the newer PDF position in both stores when leaving before the adoption renders (#673)', async () => {
  const newer = incoming(4);
  folder = serializePositionsFile([newer]);
  await act(async () => {
    expect((await sync.flush('foreground'))?.adopted).toEqual([id]);
    expect(host.entries[0].position?.stamp).toEqual(newer.stamp);
    host.reading!.left(id);
  });
  expect(host.reading!.current).toBeNull();
  expect(host.entries[0].position?.stamp).toEqual(newer.stamp);
  expect(folder).toBe(serializePositionsFile([newer]));
});

it('reveals both adoptions at a fixed clock and still saves a subsequent local choice', async () => {
  for (const page of [2, 4]) {
    folder = serializePositionsFile([incoming(page)]);
    await act(async () => { await sync.flush('foreground'); });
    expect(host.shown).toHaveBeenLastCalledWith(page);
  }
  await act(async () => { host.page!.onTap(3); });
  await act(async () => { host.reading!.left(id); });
  expect(host.entries[0].position?.anchor.exact).toBe(blocks[3].text);
  expect(folder).toBe(serializePositionsFile(host.shell.library.positionsItems()));
});

it('a refused adoption leaves the saved choice and its original Stamp in place', async () => {
  const local = host.entries[0].position;
  folder = serializePositionsFile([incoming(4)]);
  host.refuse = true;
  await act(async () => { expect((await sync.flush('foreground'))?.result).toBe('error'); });
  host.refuse = false;
  await act(async () => { host.reading!.left(id); });
  expect(host.entries[0].position).toEqual(local);
});

it('keeps a fresh choice even in the same batch as the adoption and exit', async () => {
  const newer = incoming(4);
  folder = serializePositionsFile([newer]);
  await act(async () => {
    await sync.flush('foreground');
    host.page!.onTap(2);
    host.reading!.left(id);
  });
  const [written] = host.shell.library.positionsItems();
  expect(written.locator).toBe(blocks[2].cfi);
  expect(written.stamp.at).toBeGreaterThan(newer.stamp.at);
  expect(folder).toBe(serializePositionsFile([written]));
});

it('retries a refused local PDF save at leave without changing its Stamp (#674)', async () => {
  const original = host.entries[0].position;
  host.refuse = true;
  await act(async () => { host.page!.onTap(3); });
  const pending = host.shell.library.current(id)!.position;
  expect(pending?.anchor.exact).toBe(blocks[3].text);
  expect(host.entries[0].position).toBe(original);
  expect(host.shell.library.note).toContain('Write refused');
  host.refuse = false;
  await act(async () => { host.reading!.left(id); });
  expect(host.entries[0].position).toEqual(pending);
  expect(host.shell.library.note).toBeNull();
});

it('skips a clean duplicate write at leave even when storage becomes unavailable', async () => {
  host.refuse = true;
  await act(async () => { host.reading!.left(id); });
  expect(host.shell.library.note).toBeNull();
});

it('retires a failed local choice when a newer adoption has saved the Library', async () => {
  host.refuse = true;
  await act(async () => { host.page!.onTap(3); });
  const newer = incoming(4);
  host.refuse = false;
  await act(async () => {
    host.shell.library.adopt([newer]);
    host.reading!.left(id);
  });
  expect(host.entries[0].position?.stamp).toEqual(newer.stamp);
  expect(host.shell.library.note).toBeNull();
});

it('a paused PDF choice quotes the full joined sentence and both outer contexts (#682)', async () => {
  const pages = ['A start. The wind', 'was very', 'light. Birds sang.']
    .map((text, page) => ({ ...blocks[page], text }));
  await act(async () => { host.page!.onBlocks(pages, { index: 0, href: 'document.pdf', spine: 1 }); });
  await act(async () => { host.page!.onTap(1); });
  const [row] = host.shell.library.positionsItems();
  expect(row).toMatchObject({
    locator: 'pdf:1:0:0',
    anchor: { prefix: 'A start. ', exact: 'The wind was very light.', suffix: ' Birds sang.' },
  });
});

it('restoring and choosing the same legacy fragment keeps its adopted Stamp', async () => {
  const pages = ['A start. The wind', 'was very', 'light. Birds sang.']
    .map((text, page) => ({ ...blocks[page], text }));
  await act(async () => { host.page!.onBlocks(pages, { index: 0, href: 'document.pdf', spine: 1 }); });
  const old = { ...incoming(0), anchor: { prefix: 'A start. ', exact: 'The wind', suffix: '' } };
  folder = serializePositionsFile([old]);
  await act(async () => { await sync.flush('foreground'); });
  expect(host.shown).toHaveBeenLastCalledWith(1);
  expect(host.entries[0].position?.stamp).toEqual(old.stamp);
  await act(async () => { host.page!.onTap(1); });
  expect(host.entries[0].position?.stamp).toEqual(old.stamp);
  await act(async () => { host.page!.onTap(0); });
  await act(async () => { host.page!.onTap(1); });
  expect(host.entries[0].position?.anchor.exact).toBe('The wind was very light.');
  expect(host.entries[0].position!.stamp.at).toBeGreaterThan(old.stamp.at);
});

it('keeps the adopted Stamp when a verified PDF ligature restores a blank (#696)', async () => {
  const page = { ...blocks[0], text: 'A proﬁle is printed.', pdfOriginalText: 'A pro le is printed.' };
  await act(async () => { host.page!.onBlocks([page, blocks[1]], { index: 0, href: 'document.pdf', spine: 1 }); });
  const old = { ...incoming(0), anchor: { prefix: '', exact: page.pdfOriginalText, suffix: '' } };
  folder = serializePositionsFile([old]);
  await act(async () => { await sync.flush('foreground'); });
  expect(host.shown).toHaveBeenLastCalledWith(0);
  await act(async () => { host.page!.onTap(0); });
  expect(host.entries[0].position?.stamp).toEqual(old.stamp);
  await act(async () => { host.page!.onTap(1); });
  await act(async () => { host.page!.onTap(0); });
  expect(host.entries[0].position?.anchor.exact).toBe(page.text);
  expect(host.entries[0].position!.stamp.at).toBeGreaterThan(old.stamp.at);
});

it.each(['pdf:page:4', 'pdf:1:4:0', 'pdf:sdt:4:0'])(
  'carries %s with a non-null publicationId through consecutive runs (#1132)', async locator => {
    const local = host.entries[0].position;
    const opaque = { ...incoming(4), locator, publicationId: 'unsupported' };
    const original = serializePositionsFile([opaque]);
    folder = original;
    for (let run = 0; run < 2; run++) {
      await act(async () => {
        expect(await sync.flush('foreground')).toMatchObject({ adopted: [], uploaded: false });
      });
      expect(host.entries[0].position).toBe(local);
      expect(host.entries[0].pdfCandidate).toBeUndefined();
      expect(folder).toBe(original);
    }
  },
);

it.each([
  ['pdf', 'page=3'],
  ['openreader-pdf-v2', 'pdf:2:4:0'],
  ['openreader-pdf-v1', 'pdf:1:04:0'],
  ['openreader-pdf-v1', 'pdf:1:4:-1'],
  ['openreader-pdf-v1', 'pdf:1:4:9007199254740992'],
  ['openreader-pdf-v1', 'pdf:page:04'],
  ['openreader-pdf-v1', 'pdf:page:-1'],
  ['openreader-pdf-v1', 'pdf:page:4:0'],
  ['openreader-pdf-v1', 'pdf:page:9007199254740992'],
])('Sync carries %s with Locator %s without applying it (#639)', async (format, locator) => {
  const local = host.entries[0].position;
  const opaque = { ...incoming(4), format, locator };
  const other = { ...incoming(3), id: 'sha256:' + 'd'.repeat(64) };
  folder = serializePositionsFile([opaque, other]);
  await act(async () => {
    expect((await sync.flush('foreground'))?.adopted).toEqual([]);
  });
  expect(host.entries[0].position).toBe(local);
  expect(folder).toBe(serializePositionsFile([opaque, other]));

  // An unrelated local edit forces an upload containing the opaque record.
  const peer = { ...opaque, id: 'sha256:' + 'c'.repeat(64) };
  folder = serializePositionsFile([peer, other]);
  await act(async () => { expect((await sync.flush('foreground'))?.uploaded).toBe(true); });
  expect(folder).toBe(serializePositionsFile([...host.shell.library.positionsItems(), peer, other]));
});

it('merges the latest local position when a download races a newer paused choice (#639)', async () => {
  const [old] = host.shell.library.positionsItems();
  let complete!: (text: string) => void;
  const received = new Promise<string>(resolve => { complete = resolve; });
  const race = createPositionsTransport({
    enabled: () => true, now: Date.now, report: vi.fn(),
    local: () => host.shell.library.positionsItems(),
    adopt: rows => host.shell.library.adopt(rows),
    client: async () => ({ download: () => received, upload: async (_, text) => { folder = text; } }),
  });
  const pending = race.flush('foreground');
  await act(async () => { host.page!.onTap(4); });
  complete(serializePositionsFile([old]));
  expect((await pending)?.adopted).toEqual([]);
  const [latest] = host.shell.library.positionsItems();
  expect(latest.locator).toBe(blocks[4].cfi);
  expect(folder).toBe(serializePositionsFile([latest]));
});
