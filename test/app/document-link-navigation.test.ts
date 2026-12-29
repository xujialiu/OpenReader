import { createContext, createElement, useContext } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReaderScreen } from '../../src/app/reader-screen';
import { ReadingHost } from '../../src/app/reading-host';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import type { RootStackParamList } from '../../src/app/routes';
import {
  createLocator, type DocumentId, type LibraryEntry, type ReadingPlace, readingPlaceAt, stampPlace,
} from '../../src/core/document';
import type { ReaderClock } from '../../src/playback';
import type { ReaderBridgeOptions, ReportedBlock } from '../../src/renderer';

// The real screens, held Reading, position writeback and useReading, with
// native stack focus, WebView messages and the speech clock driven by the test.
type Page = ReaderBridgeOptions & {
  onDocumentLink(href: string, origin: string): void;
  markdownLinks?: readonly string[];
};
const host = vi.hoisted(() => ({
  shell: {}, page: null as Page | null, clock: null as ReaderClock | null,
  play: vi.fn(), dispose: vi.fn(), seek: vi.fn(), browse: vi.fn(), prepare: vi.fn(), goTo: vi.fn(), show: vi.fn(),
  poke: vi.fn(), openURL: vi.fn(), alert: vi.fn(), links: vi.fn(), log: vi.fn(),
}));
vi.mock('react-native', () => ({
  Alert: { alert: host.alert }, Linking: { openURL: host.openURL },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  StyleSheet: { create: (styles: unknown) => styles }, View: 'View', Text: 'Text', ScrollView: 'ScrollView',
  useColorScheme: () => 'light',
}));
vi.mock('@react-navigation/native', () => ({
  useTheme: () => ({ colors: { background: '#fff' } }), useIsFocused: () => useContext(Focused),
}));
vi.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 84 }));
vi.mock('../../modules/open-reader-window', () => ({ WindowTraitsObserver: () => null }));
vi.mock('react-native-teleport', () => ({ Portal: 'Portal', PortalHost: 'PortalHost' }));
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@epubjs-react-native/core', () => ({
  ReaderProvider: 'ReaderProvider', Reader: 'WebView', useReader: () => ({ toc: [], getMeta: () => ({}) }),
}));
vi.mock('../../src/renderer', async () => ({
  ...await vi.importActual('../../src/renderer/cursor'),
  useReaderBridge(page: Page) {
    host.page = page;
    const noop = () => {};
    return {
      readerProps: { onWebViewMessage: ({ href, origin }: { href: string; origin: string }) => page.onDocumentLink(href, origin) },
      show: host.show, goTo: host.goTo, prepareSection: host.prepare, browse: host.browse, restart: () => null,
      clock: { onClip: noop }, hold: noop, clear: noop, setUtterances: noop, setInset: noop, setOpenPlayer: noop,
      setLinePosition: noop, setScrolling: noop, setBar: noop, setAppearance: noop, setTheme: noop, setTapLock: noop,
      setFollowOnly: noop, releaseSelection: noop, resumeFollowing: noop,
    };
  },
}));
vi.mock('../../src/playback', async () => ({
  ...await vi.importActual('../../src/playback/navigation'),
  createPlaybackEngine({ clock, onState }: { clock: ReaderClock; onState(state: unknown): void }) {
    host.clock = clock;
    let start = 0;
    return {
      load(_: unknown, at: number) { start = at; }, extend() {}, stopAfter() {}, cancelVoiceSwitch() {},
      play() { host.play(start); onState({ playing: true, buffering: false }); },
      seek: host.seek, snapshot: () => ({ playing: true, queued: 1 }), dispose: host.dispose,
    };
  },
}));
vi.mock('../../src/now-playing', () => ({ useNowPlaying() {}, restateNowPlaying() {}, chapterOf: () => null }));
vi.mock('../../src/offline/runtime', () => ({
  prioritizeRecheck() {}, setReadingPlays() {}, useDownloads: () => 0, requestInventory: async () => {},
  inventoryReady: () => true, inventoryError: () => null, hasSavedVoice: () => false, planOf: () => null,
  chapterProgress: () => new Map(), releaseProgress() {}, requestProgress() {},
  offlineProvider: () => ({ capabilities: { wordTimestamps: false } }),
}));
// Vitest uses the raw import specifier while the ZIP importer is on a
// separate branch, and the resolved module after integration.
vi.mock('./markdown-links', () => ({ readMarkdownLinks: host.links }));
vi.mock('../../src/app/markdown-links', () => ({ readMarkdownLinks: host.links }));
vi.mock('../../src/app/document', () => ({
  openDocument: async (entry: LibraryEntry) => ({ identity: entry, title: entry.title, packageUri: 'file:///fixture/content.opf' }),
}));
vi.mock('../../src/debug/debug-log', async () => ({ ...await vi.importActual('../../src/debug/debug-log'), debugLog: host.log }));
vi.mock('../../src/app/routes', () => ({ useShell: () => host.shell }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize() {} }));
vi.mock('../../src/app/use-lookup', () => ({ useLookup: () => ({ selection: null, cancelAudio() {} }) }));
vi.mock('../../src/app/appearance-sheet', () => ({ AppearanceSheet: () => null }));
vi.mock('../../src/app/reader-actions', () => ({ ReaderActions: () => null }));
vi.mock('../../src/app/reader-title', () => ({ ReaderTitle: () => null }));
vi.mock('../../src/app/saved-highlights', () => ({ SavedHighlights: () => null }));
vi.mock('../../src/app/lookup-drawer', () => ({ LookupDrawer: () => null }));
vi.mock('../../src/app/contents-sheet', () => ({ ContentsSheet: () => null }));
vi.mock('../../src/app/voice-sheet', () => ({ VoiceSheet: () => null }));
vi.mock('../../src/app/player', () => ({ Player: 'Player' }));
vi.mock('../../src/app/document-cover', () => ({ useDocumentCover: () => null }));
vi.mock('../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, asking: () => false, noteOf: () => null }) }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' }, Note: () => null }));
vi.mock('../../src/app/walkthrough-harness', () => ({ hlog() {}, useHarnessCommands() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const A = ('sha256:' + 'a'.repeat(64)) as DocumentId;
const B = ('sha256:' + 'b'.repeat(64)) as DocumentId;
const missing = ('sha256:' + 'c'.repeat(64)) as DocumentId;
const hrefs = ['part-0.xhtml', 'part-1.xhtml', 'part-2.xhtml'];
const origin = 'part-2.xhtml#link-7';
const raw = '../other/B.md#results';
const web = 'https://example.org/article?q=reader';
const blocks: ReportedBlock[] = ['First sentence.', 'Saved sentence.', 'Another sentence.'].map((text, index) => ({
  id: '0.' + index, role: 'paragraph', text, sectionIndex: 0, section: hrefs[0], cfi: 'epubcfi(/6/2!/4/' + (index * 2 + 2) + ')',
}));
function position(index: number) {
  const { text, cfi } = blocks[index];
  return stampPlace(readingPlaceAt(createLocator('epub', cfi), text, 0, text.length), { at: 10, device: 'source' });
}
function entry(id: DocumentId): LibraryEntry {
  return { id, title: 'Same title', format: 'md', stamp: { at: 1, device: 'phone' }, position: null,
    publicationId: null, publicationIdSource: 'none' };
}
let entries: LibraryEntry[];
const current = (id: DocumentId) => entries.find(e => e.id === id);
const reached = vi.fn((id: DocumentId, place: ReadingPlace) => {
  current(id)!.position = stampPlace(place, { at: 20, device: 'phone' });
});

const Focused = createContext(false);
type Params = RootStackParamList['Reader'];
const stack: { key: string; params: Params; navigation: { isFocused(): boolean } }[] = [];
function screen(params: Params) {
  const key = 'reader-' + stack.length;
  const navigation = {
    setOptions() {}, isFocused: () => stack.at(-1)?.key === key,
    push(_: string, next: Params) { stack.push(screen(next)); },
  };
  return { key, params, navigation };
}
let tree: ReactTestRenderer | undefined;
async function render() {
  const app = createElement(ReadingHost, null, stack.map(route =>
    createElement(Focused.Provider, { key: route.key, value: route.navigation.isFocused() },
      createElement(ReaderScreen, { route, navigation: route.navigation } as never))));
  await act(async () => { if (tree) tree.update(app); else tree = create(app); });
}
const props = (name: string) => tree!.root.find(n => String(n.type) === name).props;
const install = () => act(async () => { host.page!.onDocument!({ spine: hrefs.length, hrefs }); });
const report = () => act(async () => { host.page!.onBlocks!(blocks, { index: 0, href: hrefs[0], spine: hrefs.length }); });
const tap = (href = raw, from = origin) => host.page!.onDocumentLink(href, from);
async function back() {
  stack.pop();
  await render();
  await install();
}
beforeEach(() => {
  vi.clearAllMocks();
  stack.length = 0;
  stack.push(screen({ id: A }));
  entries = [entry(A), entry(B)];
  host.links.mockImplementation((id: DocumentId) => id === A
    ? new Map([[raw, { id: B, href: 'part-1.xhtml#h-5' }], ['gone.md', { id: missing, href: hrefs[0] }]])
    : new Map([['a.md', { id: A, href: hrefs[0] }]]));
  host.shell = {
    library: { entries, current, reached, heard() {}, adoptedAt: {} },
    settings: { ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella', savePositionWhilePaused: true },
    sync: { poke: host.poke, wait: async () => null }, secretRevisions: {},
  };
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
});

describe('Reader link navigation (#902, #903)', () => {
  it('ends A and flushes its latest spoken sentence, browses B, then returns to the source link paused', async () => {
    const savedB = entries[1].position = position(2);
    await render();
    await install();
    await report();
    expect(host.page!.markdownLinks).toEqual([raw]);
    await act(async () => props('Player').onPlay());
    await act(async () => {
      for (const utterance of [0, 1]) host.clock!.onClip({ utterance, duration: 2, rate: 1, words: null });
      host.page!.onFollowing!(false);
    });
    expect(current(A)!.position?.anchor.exact).toBe(blocks[0].text);
    const stale = host.page!;
    tap();
    tap();
    expect(stack).toHaveLength(2);
    expect(stack[1].params).toEqual({ id: B, browseHref: 'part-1.xhtml#h-5' });
    await render();
    expect(host.dispose).toHaveBeenCalledTimes(1);
    expect(current(A)!.position?.anchor.exact).toBe(blocks[1].text);
    expect(host.poke.mock.calls).toEqual([['open'], ['leave'], ['open']]);
    reached.mockClear();
    host.show.mockClear();
    await install();
    expect(host.browse).toHaveBeenCalledExactlyOnceWith(1, 'h-5');
    expect(host.prepare).toHaveBeenCalledWith(0);
    await report();
    expect(host.show).toHaveBeenCalledExactlyOnceWith(2, { reveal: false });
    expect(current(B)!.position).toBe(savedB);
    expect(props('Player').playing).toBe(false);
    stale.onDocumentLink(web, origin);
    stale.onDocumentLink(raw, origin);
    expect(stack).toHaveLength(2);
    expect(host.alert).not.toHaveBeenCalled();
    await back();
    expect(host.browse).toHaveBeenLastCalledWith(2, 'link-7');
    await report();
    expect(host.show).toHaveBeenLastCalledWith(1, { reveal: false });
    expect(props('Player').playing).toBe(false);
    expect(host.goTo).not.toHaveBeenCalled();
    expect(host.seek).not.toHaveBeenCalled();
    expect(host.play).toHaveBeenCalledTimes(1);
    expect(reached).not.toHaveBeenCalled();
    await act(async () => props('Player').onPlay());
    expect(host.play).toHaveBeenLastCalledWith(1);
  });

  it('keeps a separate Back location for each route through a cycle, with no saved sentences', async () => {
    await render();
    await install();
    tap();
    await render();
    await install();
    tap('a.md', 'part-1.xhtml#backlink');
    await render();
    await install();
    expect(new Set(tree!.root.findAll(n => String(n.type) === 'PortalHost').map(n => n.props.name)).size).toBe(3);
    await back();
    await back();
    expect(host.browse.mock.calls).toEqual([[1, 'h-5'], [0, ''], [1, 'backlink'], [2, 'link-7']]);
    expect(host.show).not.toHaveBeenCalled();
    expect(reached).not.toHaveBeenCalled();
    expect(host.play).not.toHaveBeenCalled();
  });

  it('ignores unbound or stale targets and invalid source pages', async () => {
    await render();
    await install();
    tap('other.md');
    tap(raw, 'absent.xhtml#link');
    entries.pop();
    tap();
    expect(stack).toHaveLength(1);
    expect(host.alert).not.toHaveBeenCalled();
  });

  it.each(['before installation', 'during preparation'])('honours explicit Play %s at the saved sentence', async when => {
    entries[1].position = position(1);
    await render();
    await install();
    tap();
    await render();
    if (when === 'during preparation') await install();
    await act(async () => props('Player').onPlay());
    expect(host.play).not.toHaveBeenCalled();
    if (when === 'before installation') {
      expect(host.goTo).not.toHaveBeenCalled();
      await install();
      expect(host.browse).not.toHaveBeenCalled();
    }
    expect(host.goTo).toHaveBeenCalledExactlyOnceWith(blocks[1].cfi);
    await report();
    expect(host.play).toHaveBeenCalledExactlyOnceWith(1);
    expect(reached).not.toHaveBeenCalled();
  });

  it('retires the old prompt as soon as its route loses focus, before unmount', async () => {
    await render();
    await install();
    tap(web);
    stack.push(screen({ id: B }));
    await host.alert.mock.calls[0][2][1].onPress();
    tap();
    expect(host.openURL).not.toHaveBeenCalled();
    expect(stack).toHaveLength(2);
  });

  it('keeps the article readable if the bindings cannot be read', async () => {
    host.links.mockImplementationOnce(() => { throw new Error(web); });
    await render();
    await install();
    expect(props('Player').playing).toBe(false);
    expect(host.page!.markdownLinks).toBeUndefined();
    tap();
    expect(stack).toHaveLength(1);
    expect(JSON.stringify(host.log.mock.calls)).not.toContain(web);
  });

  it('confirms EPUB links, observes collapsed Tap Lock and ignores stale page events and prompts', async () => {
    entries[0].format = 'epub';
    await render();
    await install();
    await report();
    expect(host.links).not.toHaveBeenCalled();
    expect(host.page!.markdownLinks).toBeUndefined();
    await act(async () => props('Player').onCollapsed(true));
    tap(web);
    expect(host.alert).not.toHaveBeenCalled();
    await act(async () => props('Player').onTapLock(true));
    const viewport = tree!.root.findAll(n => String(n.type) === 'View' && typeof n.props.onLayout === 'function')[0];
    await act(async () => viewport.props.onLayout({ nativeEvent: { layout: { width: 400, height: 800 } } }));
    const page = props('WebView');
    page.onWebViewMessage({ href: web, origin });
    expect(host.alert.mock.calls[0][1]).toBe(web);
    await act(async () => page.onContentProcessDidTerminate());
    page.onWebViewMessage({ href: web, origin });
    await host.alert.mock.calls[0][2][1].onPress();
    expect(host.alert).toHaveBeenCalledTimes(1);
    expect(host.openURL).not.toHaveBeenCalled();
    tap(web);
    await host.alert.mock.calls[1][2][1].onPress();
    expect(host.openURL).toHaveBeenCalledExactlyOnceWith(web);
    expect(JSON.stringify(host.log.mock.calls)).not.toContain(web);
    expect(reached).not.toHaveBeenCalled();
    expect(host.browse).not.toHaveBeenCalled();
    expect(host.show).not.toHaveBeenCalled();
  });
});
