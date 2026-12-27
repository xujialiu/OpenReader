import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { ReaderScreen } from '../../src/app/reader-screen';
import { ReadingView } from '../../src/app/reading-view';
import { ReadingHost } from '../../src/app/reading-host';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { createLocator, type DocumentId, type LibraryEntry, type ReadingPosition, readingPlaceAt, stampPlace } from '../../src/core/document';

/**
 * Which place taken from another device the Reading hands `<ReadingView>` as
 * `adopted` (#55): the real screen inside the real shell-level host that holds
 * the Reading since #68, with their neighbours stubbed and `<ReadingView>`
 * replaced by a probe that records the props of every render.
 *
 * `adopted` means a place that arrived **while this book is open**, and
 * `<ReadingView>` moves the paused reading to it — through `resumeAt`, which asks
 * the renderer to display its section. Before the fix the screen handed over the
 * session's last adoption for the Document whenever it had one, so reopening a
 * book adopted at launch asked for the section a second time, on top of the
 * display `initialLocation` had already started (measured 2026-09-24).
 */

interface Seen {
  id: string;
  position: ReadingPosition | null;
  adopted: { at: number; position: ReadingPosition } | null;
}

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true, useTheme: () => ({ colors: { background: '#fff' } }) }));
vi.mock('../../modules/open-reader-window', () => ({ WindowTraitsObserver: () => null }));
const seen = vi.hoisted(() => [] as Seen[]);
/** Each open waits here until the test lets it finish, as reading a 34 MB file does. */
const opening = vi.hoisted(() => new Map<string, (failure?: Error) => void>());
const shell = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react-native', () => ({ Platform: { OS: 'ios', Version: '27.0' }, ScrollView: 'ScrollView', StyleSheet: { create: <T,>(styles: T) => styles }, Text: 'Text', View: 'View' }));
vi.mock('../../src/app/reading-view', () => ({
  ReadingView: (props: { document: { identity: { id: string } }; position: Seen['position']; adopted: Seen['adopted'] }) => {
    seen.push({ id: props.document.identity.id, position: props.position, adopted: props.adopted });
    return null;
  },
}));
vi.mock('../../src/app/document', () => ({
  openDocument: (entry: { id: string; format: string; title: string }) =>
    new Promise((resolve, reject) => {
      opening.set(entry.id, failure => failure ? reject(failure) :
        resolve({ identity: { id: entry.id, format: entry.format }, title: entry.title, packageUri: 'file:///fixture/content.opf' }));
    }),
}));
vi.mock('../../src/app/routes', () => ({ useShell: () => shell.current }));
vi.mock('../../src/app/appearance-sheet', () => ({ AppearanceSheet: () => null }));
vi.mock('../../src/app/reader-actions', () => ({ ReaderActions: () => null }));
vi.mock('../../src/app/controls', () => ({ HeaderButton: () => null, LandscapeHeaderButton: () => null, Note: () => null, INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
vi.mock('../../src/app/walkthrough-harness', () => ({ useHarnessCommands: () => {} }));
vi.mock('../../src/offline/runtime', () => ({ prioritizeRecheck: () => {}, setReadingPlays: () => {} }));
// The bar's height (#67), as native-stack reports it on an iPhone 17: a 62-point
// status bar and a 54-point bar.
const native = vi.hoisted(() => ({ header: 116, top: 62 }));
vi.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => native.header }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: native.top, bottom: 34, left: 0, right: 0 }) }));
// The move itself is native; here the page is simply rendered where the host is.
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children, PortalHost: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const A = ('sha256:' + 'a'.repeat(64)) as DocumentId;
const B = ('sha256:' + 'b'.repeat(64)) as DocumentId;

/** A place in the Document, stamped by `device` at `at`. */
function place(at: number, device: string, sentence: string): ReadingPosition {
  return stampPlace(readingPlaceAt(createLocator('epub', 'epubcfi(/6/4!/4/2)'), sentence, 0, sentence.length), { at, device });
}

function entry(id: DocumentId, position: ReadingPosition | null): LibraryEntry {
  return {
    id,
    format: 'epub',
    publicationId: null,
    publicationIdSource: 'none',
    title: id === A ? 'Book A' : 'Book B',
    position,
    stamp: { at: 1, device: 'iPhone-test' },
  };
}

/** The shell as `useShell` hands it out: the Library's entries and when each was last adopted, everything else inert. */
function library(entries: readonly LibraryEntry[], adoptedAt: Partial<Record<DocumentId, number>>, poke = vi.fn()) {
  shell.current = {
    settings: DEFAULT_SETTINGS,
    setSettings: () => {},
    secretRevisions: {},
    sync: { poke, wait: async () => null, check: async () => ({ ok: true, folderMissing: false }) },
    library: {
      entries,
      adoptedAt,
      current: (id: DocumentId) => entries.find((one) => one.id === id) ?? null,
      opened: () => {},
      heard: () => {},
      reached: () => {},
    },
  };
}

function reader() {
  let tree: ReactTestRenderer;
  const screen = (id: DocumentId) =>
    createElement(ReadingHost, null, createElement(ReaderScreen, { route: { params: { id } }, navigation: { setOptions: () => {} } } as never));
  return {
    async open(id: DocumentId) {
      await act(async () => {
        if (tree) tree.update(screen(id));
        else tree = create(screen(id));
      });
    },
    /** The Library changed — a sync adopted something — and the screen renders again. */
    async rerender(id: DocumentId) {
      await act(async () => { tree.update(screen(id)); });
    },
    /** The bytes have been read, so the Document is shown. */
    async opened(id: DocumentId) {
      await act(async () => { opening.get(id)!(); });
    },
    async close() {
      await act(async () => { tree.unmount(); });
    },
  };
}

describe('the place the Reader hands over as adopted (#55)', () => {
  it('hands over nothing at the open when the adoption came before the open', async () => {
    seen.length = 0;
    const desktop = place(2_000, 'desktop', 'The sentence the desktop stopped on.');
    // The launch sync took the desktop's place for this book; the owner opens it later.
    library([entry(A, desktop)], { [A]: 1_500 });
    const r = reader();
    await r.open(A);
    await r.opened(A);
    expect(seen.at(-1)).toEqual({ id: A, position: desktop, adopted: null });
    await r.close();
  });

  it('hands over a place taken while the Document was being opened', async () => {
    seen.length = 0;
    const phone = place(1_000, 'iPhone-test', 'The sentence the phone stopped on.');
    const desktop = place(2_000, 'desktop', 'The sentence the desktop stopped on.');
    library([entry(A, phone)], {});
    const r = reader();
    await r.open(A);
    // The sync the open pokes answers while the bytes are still being read.
    library([entry(A, desktop)], { [A]: 3_000 });
    await r.rerender(A);
    await r.opened(A);
    expect(seen.at(-1)).toEqual({ id: A, position: phone, adopted: { at: 3_000, position: desktop } });
    await r.close();
  });

  it('carries nothing across a hand-over to another Document adopted by the same sync', async () => {
    seen.length = 0;
    library([entry(A, place(1_000, 'iPhone-test', 'Where A stopped.')), entry(B, place(1_000, 'iPhone-test', 'Where B stopped.'))], {});
    const r = reader();
    await r.open(A);
    await r.opened(A);
    // One run takes the desktop's places for both books while A is open: A moves.
    const deskA = place(2_000, 'desktop', 'Where the desktop left A.');
    const deskB = place(2_000, 'desktop', 'Where the desktop left B.');
    library([entry(A, deskA), entry(B, deskB)], { [A]: 5_000, [B]: 5_000 });
    await r.rerender(A);
    expect(seen.at(-1)).toEqual({ id: A, position: expect.anything(), adopted: { at: 5_000, position: deskA } });

    // Then B is handed over in the same screen, and opens at the place already taken for it.
    await r.open(B);
    await r.opened(B);
    expect(seen.at(-1)).toEqual({ id: B, position: deskB, adopted: null });
    await r.close();
  });
});

it.each(['paused', 'pending success', 'pending failure', 'playing'])('replaces a %s Reader route for the same Document in one commit (#871)', async initial => {
  const poke = vi.fn();
  library([entry(A, null)], {}, poke);
  const screen = (key: string) => createElement(ReadingHost, null, createElement(ReaderScreen, {
    key, route: { key, params: { id: A } }, navigation: { setOptions() {} },
  } as never));
  let tree!: ReactTestRenderer;
  try {
    await act(async () => { tree = create(screen('first')); });
    const first = opening.get(A)!;
    if (!initial.startsWith('pending')) await act(async () => first());
    if (initial === 'playing') await act(async () => tree.root.findByType(ReadingView).props.onState(true, false));
    await act(async () => tree.update(screen('second')));
    const second = opening.get(A)!;
    if (initial === 'playing') {
      expect(second).toBe(first);
      expect(tree.root.findByType(ReadingView).props.shown).toBe(true);
      expect(poke).toHaveBeenCalledExactlyOnceWith('open');
      return;
    }
    expect(second).not.toBe(first);
    if (initial === 'pending failure') await act(async () => first(new Error('Previous open failed')));
    if (initial === 'pending success') await act(async () => first());
    const messages = () => tree.root.findAll(node => String(node.type) === 'Text').map(node => node.props.children);
    expect(messages()).toContain('Reading Book A…');
    await act(async () => second());
    expect(tree.root.findAllByType(ReadingView)).toHaveLength(1);
    expect(messages()).not.toContain('Reading Book A…');
    expect(poke.mock.calls).toEqual([['open'], ['open']]);
  } finally { await act(async () => tree.unmount()); }
});

it.each([null, 'left', 'right'] as const)('keeps navigation available on a failed reopen after collapse, landscape edge %s (#863)', async landscapeEdge => {
  library([entry(A, null)], {});
  const navigation = { setOptions: vi.fn(), goBack: vi.fn() };
  const render = (shown: boolean) => {
    const screen = createElement(ReaderScreen, { navigation, route: { params: { id: A } } } as never);
    const host = { landscapeEdge, children: shown ? screen : null };
    return createElement(ReadingHost, host);
  };
  let tree!: ReactTestRenderer;
  const controlsVisible = () => landscapeEdge
    ? tree.root.findAllByProps({ testID: 'LandscapeReaderButtons' }).length === 1
    : Object.assign({}, ...navigation.setOptions.mock.calls.map(([options]) => options)).headerShown;
  try {
    await act(async () => { tree = create(render(true)); });
    await act(async () => opening.get(A)!());
    await act(async () => tree.root.findByType(ReadingView).props.onChrome(false));
    expect(controlsVisible()).toBe(false);
    await act(async () => tree.update(render(false)));
    expect(tree.root.findAllByType(ReadingView)).toHaveLength(0);
    await act(async () => tree.update(render(true)));
    expect.soft(controlsVisible()).toBe(true);
    await act(async () => opening.get(A)!(new Error('File unavailable')));
    expect(tree.root.findAllByType(ReadingView)).toHaveLength(0);
    expect(controlsVisible()).toBe(true);
  } finally { await act(async () => tree.unmount()); }
});

it.each(['left', 'right'] as const)('keeps the portrait reservation when the Reader starts on the %s and turns while collapsed (#750)', async edge => {
  library([entry(A, null)], {});
  let tree!: ReactTestRenderer;
  const render = (side: 'left' | 'right' | null, header: number, parked = false) => {
    native.top = side ? 0 : 62;
    native.header = header;
    const screen = createElement(ReaderScreen, { route: { params: { id: A } }, navigation: { setOptions() {} } } as never);
    const host = { landscapeEdge: side, children: parked ? null : screen };
    return createElement(ReadingHost, host);
  };
  const page = () => tree.root.findByType(ReadingView).props;
  try {
    await act(async () => { tree = create(render(edge, 0)); });
    await act(async () => opening.get(A)!());
    expect(page().barHeight).toBe(0);
    await act(async () => page().onChrome(false));
    await act(async () => tree.update(render(null, 0)));
    expect(page().barHeight).toBe(54);
    // An actual report supersedes the provisional height, even if the next
    // turn happens while the Reading is parked behind Library.
    await act(async () => page().onChrome(true));
    await act(async () => tree.update(render(null, 118)));
    expect(page().barHeight).toBe(56);
    await act(async () => page().onState(true, false));
    await act(async () => page().onChrome(false));
    await act(async () => tree.update(render(null, 0, true)));
    expect(page().shown).toBe(false);
    await act(async () => tree.update(render(edge, 0, true)));
    expect(page().barHeight).toBe(0);
    await act(async () => tree.update(render(null, 0, true)));
    expect(page().barHeight).toBe(56);
    await act(async () => tree.update(render(null, 0)));
    expect(page().shown).toBe(true);
    expect(page().barHeight).toBe(56);
  } finally {
    Object.assign(native, { header: 116, top: 62 });
    await act(async () => tree.unmount());
  }
});
