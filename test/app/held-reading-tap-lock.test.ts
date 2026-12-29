import { createElement, useContext, useEffect, type Context } from 'react';
import { ReaderProvider } from '@epubjs-react-native/core';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPdfViewComponent } from '../../src/app/pdf-view-module';
import { type ReadingHandle, ReadingHost, useHeldReading } from '../../src/app/reading-host';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/app/settings';
import type { DocumentId, LibraryEntry } from '../../src/core/document';
import type { ReportedBlock } from '../../src/renderer/messages';
import type { ContentsSheetProps } from '../../src/app/contents-sheet';

interface EpubContext {
  setCurrentLocation(location: { start: { cfi: string } }): void;
  setToc(rows: { label: string; href: string }[]): void;
  setMeta(meta: { language: string }): void;
  getMeta(): { language: string };
}

/**
 * **The Tap Lock ends with the visit to the reader (#336).** Turned on in the
 * Player, it holds while the Reader is on screen; leaving the Reader turns it
 * off, whether the Reading goes on playing behind the navigator (the view is
 * parked, ADR 0049) or ends; another Document, or a new launch, starts with it
 * off. The Debug Log says when it was turned on and off, and why.
 *
 * Real: ReadingHost, ReadingView, useReading, useLookup and the playback engine.
 * Doubled as in `held-reading-drawers.test.ts`: the shell's Library and sync,
 * the page (the WebView bridge, which records what it is told about the lock),
 * the native audio graph, the Provider, the lock screen module and the view's
 * children; the Player is a probe that records its props, and the Debug Log
 * keeps its lines here.
 */
const world = vi.hoisted(() => ({
  shell: null as unknown,
  handle: null as unknown,
  page: null as null | {
    onBlocks?(blocks: readonly unknown[], section: { index: number; href: string; spine: number }): void;
    onIllustration?(src: string, background: string): void;
  },
  player: null as null | { onPlay(): void; onPause(): void; tapLock: boolean; onTapLock(on: boolean): void },
  /** What the page was told about the lock, in order. */
  told: [] as boolean[],
  /** The Debug Log's lines, `[category] message`. */
  log: [] as string[],
  renderer: null as null | {
    width: number; height: number; enableSwipe?: boolean;
    initialLocation?: string;
    onReady(): void; onContentProcessDidTerminate(): void;
  },
  epub: null as EpubContext | null,
  contents: null as ContentsSheetProps['contents'] | null,
  goToRow: null as ContentsSheetProps['onGo'] | null,
  consent: vi.fn<() => Promise<void>>(),
  requests: vi.fn(),
  canRun: null as null | ((command: { do: string }) => boolean),
  rendererMounts: 0,
}));
const insets = vi.hoisted(() => ({ top: 62, bottom: 34, left: 0, right: 0 }));

vi.mock('react-native', () => ({
  Modal: 'Modal', Pressable: 'Pressable',
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' },
  StyleSheet: { create: <T,>(styles: T) => styles }, Text: 'Text', View: 'View', useColorScheme: () => 'light',
}));
// Native padding follows the window during layout, before the JS context
// receives the same insets. Keep the two sources independent (#760).
const nativeInsets = vi.hoisted(() => ({ left: 0, right: 0 }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => insets,
  SafeAreaView: ({ edges, style, ...props }: { edges: string[]; style: unknown }) => createElement('View', {
    ...props, style: [style, {
      paddingLeft: edges.includes('left') ? nativeInsets.left : 0,
      paddingRight: edges.includes('right') ? nativeInsets.right : 0,
    }],
  }),
}));
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children, PortalHost: () => null }));
vi.mock('@epubjs-react-native/core', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { ReaderProvider, ReaderContext } = require('@epubjs-react-native/core/lib/commonjs/context.js');
  const { useReader } = require('@epubjs-react-native/core/lib/commonjs/hooks/useReader.js');
  return {
    ReaderProvider, useReader,
    Reader(props: NonNullable<typeof world.renderer>) {
      world.epub = useContext(ReaderContext as Context<EpubContext>);
      world.renderer = props;
      useEffect(() => { world.rendererMounts++; }, []);
      return null;
    },
  };
});
vi.mock('../../src/app/routes', () => ({ useShell: () => world.shell }));
// The page: the test reports a section's Blocks as the WebView would.
vi.mock('../../src/renderer', async () => {
  const cursor = await vi.importActual<typeof import('../../src/renderer/cursor')>('../../src/renderer/cursor');
  const nothing = () => {};
  return {
    ...cursor,
    useReaderBridge: (options: typeof world.page) => {
      world.page = options;
      return {
        goTo: nothing, goToSection: nothing, browse: nothing, show: nothing, clock: { onClip: nothing, onPosition: nothing },
        setUtterances: nothing, setInset: nothing, setOpenPlayer: nothing, setLinePosition: nothing, setScrolling: nothing, setBar: nothing,
        setAppearance: nothing, setTheme: nothing, resumeFollowing: nothing, snapshot: nothing, hold: nothing, clear: nothing,
        returnToReading: nothing, setFollowOnly: nothing, setTapLock: (on: boolean) => { world.told.push(on); }, releaseSelection: nothing, restart: () => null, readerProps: {},
        setLookupEnabled: nothing, closeLookup: nothing, onSelection: () => nothing,
      };
    },
  };
});
// The native audio graph: it takes every Clip and never ends one, so the Reading stays on its first sentence, playing.
vi.mock('../../src/playback/audio-graph', () => ({
  createAudioGraph: async () => {
    let serial = 0;
    return {
      sampleRate: 24000,
      prepare: async (clip: unknown) => ({ clip, samples: new Float32Array(2400), duration: 0.1 }),
      enqueue: (audio: { duration: number }, gap: number, from = 0, to = audio.duration) =>
        [{ bufferId: `b${serial++}`, speech: to - from, gap, offset: from, duration: audio.duration }],
      remove() {}, setRate() {}, resume() {}, pause() {}, clear() {}, dispose: async () => {},
    };
  },
}));
// The Provider: silence for every sentence. Nothing leaves the machine.
vi.mock('../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true, inventoryError: () => null, planOf: () => null, chapterProgress: () => new Map(),
  releaseProgress: () => {}, requestProgress: () => {}, requestInventory: async () => {}, useDownloads: () => 0, prioritizeRecheck: () => {}, setReadingPlays: () => {},
  offlineProvider: (document: DocumentId, settings: AppSettings) => ({
    id: 'local', capabilities: { wordTimestamps: false }, listVoices: async () => [],
    ensureConsent: settings.voice === 'af_heart' ? world.consent : undefined,
    synthesize: async (text: string) => {
      world.requests(document, settings.voice, text);
      return { audio: 'pcm' as const, samples: new Uint8Array(4800), sampleRate: 24000 };
    },
  }),
}));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition: () => {}, restateNowPlaying: () => {}, chapterOf: () => null, useNowPlaying: () => {} }));
vi.mock('../../src/app/markdown-links', () => ({ readMarkdownLinks: () => new Map() }));
vi.mock('../../src/app/document', () => ({
  openDocument: async (entry: { id: string; format: string; title: string }) => ({ identity: { id: entry.id, format: entry.format }, title: entry.title, packageUri: 'file:///fixture/content.opf' }),
}));
vi.mock('../../src/keys/store', () => ({ readTranslationKey: async () => ({ outcome: 'absent' }) }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize: () => {} }));
vi.mock('../../src/translation/services', () => ({ lookup: async () => { throw new Error('not in this test'); } }));
vi.mock('../../src/translation/pronunciation-audio', () => ({ playPronunciation: async () => {} }));
// The view's children.
vi.mock('../../src/app/pdf-view-module', () => {
  function PdfPage(props: { id: DocumentId }) { return createElement('PdfPage', props); }
  return { loadPdfViewComponent: vi.fn(() => PdfPage) };
});
vi.mock('../../src/app/contents-sheet', () => ({
  ContentsSheet: (props: ContentsSheetProps) => { world.contents = props.contents; world.goToRow = props.onGo; return null; },
}));
vi.mock('../../src/app/voice-sheet', () => ({ VoiceSheet: () => null }));
vi.mock('../../src/app/saved-highlights', () => ({ SavedHighlights: ({ renderLookup }: { renderLookup(): unknown }) => renderLookup() }));
vi.mock('../../src/app/lookup-drawer', () => ({ LookupDrawer: () => null }));
vi.mock('../../src/app/player', () => ({ Player: (props: NonNullable<typeof world.player>) => { world.player = props; return null; } }));
// The Debug Log: its lines, kept here.
vi.mock('../../src/debug/debug-log', async () => ({
  ...(await vi.importActual<typeof import('../../src/debug/debug-log')>('../../src/debug/debug-log')),
  debugLog: (category: string, message: string) => { world.log.push(`[${category}] ${message}`); },
}));
vi.mock('../../src/app/document-cover', () => ({ useDocumentCover: () => null }));
vi.mock('../../src/app/reader-file-system', () => ({
  useReaderFileSystem: () => ({ publicationRoot: 'file:///book', documentDirectory: 'file:///book/visible' }),
  prepareIllustrationPage: () => 'file:///book/visible/illustration.html',
}));
vi.mock('../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, ask() {}, asking: () => false, noteOf: () => null }) }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../src/app/text-styles', () => ({ TEXT: { subhead: {} } }));
vi.mock('../../src/app/walkthrough-harness', () => ({
  hlog() {}, probeScript: () => '', statusLine: () => '',
  useHarnessCommands(_run: unknown, _target: string, ready: typeof world.canRun) { world.canRun = ready; },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DOCUMENT = ('sha256:' + 'd'.repeat(64)) as DocumentId;
const OTHER = ('sha256:' + 'e'.repeat(64)) as DocumentId;
const SETTINGS: AppSettings = { ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella' };
const entry = (id: DocumentId, title: string): LibraryEntry => ({
  id, format: 'epub', publicationId: null, publicationIdSource: 'none', title, position: null,
  stamp: { at: 1, device: 'iPhone-test0001' },
});
const ENTRIES = [entry(DOCUMENT, 'A novel'), entry(OTHER, 'Another novel')];
world.shell = {
  settings: SETTINGS, setSettings() {}, secretRevisions: {},
  sync: { poke() {}, wait: async () => null },
  library: {
    entries: ENTRIES, adoptedAt: {}, current: (id: DocumentId) => ENTRIES.find((one) => one.id === id) ?? null,
    opened() {}, reached() {}, heard() {}, retitled() {},
  },
};

/** One section's Blocks as the page reports them, a sentence to a paragraph. */
const BLOCKS: ReportedBlock[] = ['Sentence one.', 'Sentence two.', 'Sentence three.'].map((text, at) => ({
  id: `0.${at}`, text, role: 'paragraph' as const, section: 's0.xhtml', sectionIndex: 0, cfi: `epubcfi(/6/2[s0]!/4/${2 * (at + 1)})`,
}));

/** The Reader screen: it asks for its Document's Reading as it arrives. */
function Reader() {
  const handle = useHeldReading();
  useEffect(() => { world.handle = handle; });
  const { show } = handle;
  useEffect(() => { show(DOCUMENT); }, [show]);
  return null;
}
const handle = () => world.handle as ReadingHandle;
const held = () => handle().current;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
};

async function mountReader(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(ReadingHost, null, createElement(Reader))); });
  await settle();
  return tree;
}

/** The Document open in the Reader, its section reported. */
async function open(): Promise<ReactTestRenderer> {
  const tree = await mountReader();
  await act(async () => { world.page!.onBlocks!(BLOCKS, { index: 0, href: 's0.xhtml', spine: 1 }); });
  await settle();
  return tree;
}
/** One press of the Player's Tap Lock button, which it reads back as pressed. */
const press = async (on: boolean) => {
  await act(async () => { world.player!.onTapLock(on); });
  await settle();
  expect(world.player!.tapLock).toBe(on);
};
const play = async () => {
  await act(async () => { world.player!.onPlay(); });
  await settle();
  expect(held()?.playing).toBe(true);
};
/** The back arrow or the edge swipe: the Reader screen unmounts and says it has gone. */
const leave = async (id = DOCUMENT) => {
  await act(async () => { handle().left(id); });
  await settle();
};
/** The Reader for `id` on screen again: the Reading Button, or the Document's row. */
const show = async (id = DOCUMENT) => {
  await act(async () => { handle().show(id); });
  await settle();
};
const lockLines = () => world.log.filter((line) => line.includes('tap lock'));
/** What the page was told, each change once: the doubled bridge is a new object every render, so the view tells it again. */
const told = () => world.told.filter((on, at) => at === 0 || on !== world.told[at - 1]);

beforeEach(() => {
  vi.mocked(loadPdfViewComponent).mockClear();
  world.requests.mockClear();
  world.consent.mockReset();
  world.page = null; world.player = null; world.told = []; world.log = [];
  world.renderer = null; world.rendererMounts = 0; world.canRun = null;
  Object.assign(insets, { top: 62, bottom: 34, left: 0, right: 0 });
  Object.assign(nativeInsets, { left: 0, right: 0 });
});

describe('the Tap Lock, for one visit to the reader (#336)', () => {
  it('starts off, and the button turns it on and off, telling the page and the Debug Log', async () => {
    const tree = await open();
    expect(world.player!.tapLock).toBe(false);
    await press(true);
    expect(world.player!.tapLock).toBe(true);
    await press(false);
    expect(world.player!.tapLock).toBe(false);
    expect(told()).toEqual([false, true, false]);
    expect(lockLines()).toEqual(['[reading] tap lock on', '[reading] tap lock off']);
    await act(async () => { tree.unmount(); });
  });

  it('holds while the Reader stays on screen, playing or paused', async () => {
    const tree = await open();
    await press(true);
    await play();
    await act(async () => { world.player!.onPause(); });
    await settle();
    expect(world.player!.tapLock).toBe(true);
    expect(told().at(-1)).toBe(true);
    await act(async () => { tree.unmount(); });
  });

  it('is turned off by leaving the Reader while the Reading plays, and is off on coming back', async () => {
    const tree = await open();
    await press(true);
    await play();
    await leave();
    expect(held()).toMatchObject({ id: DOCUMENT, playing: true });
    expect(told().at(-1)).toBe(false);
    await show();
    expect(held()).toMatchObject({ id: DOCUMENT, playing: true });
    expect(world.player!.tapLock).toBe(false);
    expect(lockLines()).toEqual(['[reading] tap lock on', '[reading] tap lock off: left the reader']);
    await act(async () => { tree.unmount(); });
  });

  it('says nothing about the lock when the Reader is left with it off', async () => {
    const tree = await open();
    await play();
    await leave();
    await show();
    expect(lockLines()).toEqual([]);
    await act(async () => { tree.unmount(); });
  });

  it('paused, leaving ends the Reading, and the Document opened again starts with the lock off', async () => {
    const tree = await open();
    await press(true);
    await leave();
    expect(held()).toBeNull();
    // The view goes in the same commit, before an effect on `shown` could run,
    // and still says why the lock went with it (#336, found on the simulator).
    expect(lockLines()).toEqual(['[reading] tap lock on', '[reading] tap lock off: left the reader']);
    await show();
    await settle();
    expect(held()).toMatchObject({ id: DOCUMENT });
    expect(world.player!.tapLock).toBe(false);
    expect(lockLines()).toHaveLength(2);
    await act(async () => { tree.unmount(); });
  });

  it('another Document opened starts with the lock off', async () => {
    const tree = await open();
    await press(true);
    await play();
    await show(OTHER);
    await settle();
    expect(held()).toMatchObject({ id: OTHER });
    expect(world.player!.tapLock).toBe(false);
    expect(lockLines()).toEqual(['[reading] tap lock on', '[reading] tap lock off: left the reader']);
    await act(async () => { tree.unmount(); });
  });
});

it('passes the reading background to the isolated illustration view under Tap Lock (#571)', async () => {
  const tree = await open();
  try {
    await press(true);
    const views = () => tree.root.findAll(node => String(node.type) === 'WebView');
    await act(async () => world.page!.onIllustration!('file:///other/publication/chart.svg', '#f9e8dc'));
    expect(views()).toHaveLength(0);
    const src = 'file:///book/publication/chart.svg#blue';
    await act(async () => world.page!.onIllustration!(src, '#f9e8dc'));
    const { props } = views()[0];
    expect(props.allowingReadAccessToURL).toBe('file:///book');
    expect(props.injectedJavaScript).toContain(src);
    expect(props.injectedJavaScript).toContain('#f9e8dc');
    await act(async () => props.onMessage({ nativeEvent: { data: 'close' } }));
    expect(views()).toHaveLength(0);
    expect(world.player!.tapLock).toBe(true);
  } finally { await act(async () => tree.unmount()); }
});

it.each(['construction', 'Voice', 'Contents'])('retires pending %s work when the Reader changes Document (#863, #610, #785, #623)', async stage => {
  const tree = await mountReader();
  let allow!: () => void;
  const permission = new Promise<void>(resolve => { allow = resolve; });
  world.consent.mockImplementation(() => permission);
  try {
    const previous = world.page!;
    await act(async () => previous.onBlocks!(BLOCKS, { index: 0, href: 's0.xhtml', spine: 2 }));
    if (stage === 'construction') {
      await act(async () => {
        world.player!.onPlay();
        await Promise.resolve(); // Sync has answered, but build has not loaded text yet.
        world.player!.onPause();
        handle().show(OTHER);
      });
    } else {
      if (stage === 'Contents') await act(async () => world.goToRow!(1, ''));
      await play();
      if (stage === 'Voice') {
        expect(world.requests).toHaveBeenCalledWith(DOCUMENT, 'af_bella', BLOCKS[0].text);
        await act(async () => handle().chooseVoice('local', 'af_heart'));
        await settle();
        expect(world.consent).toHaveBeenCalled();
        expect(world.requests).not.toHaveBeenCalledWith(DOCUMENT, 'af_heart', expect.any(String));
        world.requests.mockClear();
      }
      await show(OTHER);
    }
    await settle();
    expect(held()).toMatchObject({ id: OTHER, opened: true, playing: false, place: null });
    await act(async () => {
      allow();
      const late = { ...BLOCKS[0], text: 'Old chapter.', id: '1.0', section: 's1.xhtml', sectionIndex: 1 };
      previous.onBlocks!([...BLOCKS, late], { index: 1, href: late.section, spine: 2 });
    });
    await settle();
    expect(world.requests).not.toHaveBeenCalled();
    await act(async () => world.page!.onBlocks!([{ ...BLOCKS[0], text: 'Next document.' }], { index: 0, href: 's0.xhtml', spine: 1 }));
    await play();
    expect(world.requests).toHaveBeenCalledExactlyOnceWith(OTHER, 'af_bella', 'Next document.');
  } finally { allow(); await act(async () => tree.unmount()); }
});

async function measureReader(tree: ReactTestRenderer) {
  const viewport = tree.root.find(node => String(node.type) === 'View' && typeof node.props.onLayout === 'function');
  await act(async () => viewport.props.onLayout({ nativeEvent: { layout: { width: 402, height: 812 } } }));
}

it.each(['epub', 'md', 'pdf'] as const)('keeps EPUB state with a parked Reading and out of the next %s (#833)', async format => {
  const previous = ENTRIES[1];
  let tree!: ReactTestRenderer;
  // Even a long-lived provider above the navigator must not carry page state between Readings.
  await act(async () => {
    tree = create(createElement(ReaderProvider, null, createElement(ReadingHost, null, createElement(Reader))));
  });
  try {
    await settle();
    await measureReader(tree);
    const cfi = 'epubcfi(/6/14[previous]!/4/2)';
    await act(async () => {
      world.epub!.setToc([{ label: 'Previous chapter', href: 's0.xhtml' }]);
      world.epub!.setCurrentLocation({ start: { cfi } });
      world.epub!.setMeta({ language: 'de' });
      world.page!.onBlocks!(BLOCKS, { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await play();
    await leave();
    await show();
    expect(world.contents!.rows.map(row => row.label)).toEqual(['Previous chapter']);
    await act(async () => world.renderer!.onContentProcessDidTerminate());
    expect(world.renderer!.initialLocation).toBe(cfi);
    expect(world.epub!.getMeta().language).toBe('de');

    ENTRIES[1] = { ...previous, format };
    await show(OTHER);
    expect(held()).toMatchObject({ id: OTHER, opened: true, playing: false });
    expect.soft(world.contents!.rows).toEqual([]);
    if (format !== 'pdf') {
      await measureReader(tree);
      expect.soft(world.epub!.getMeta().language).toBe('');
      await act(async () => world.renderer!.onContentProcessDidTerminate());
      expect(world.renderer!.initialLocation).toBeUndefined();
      await act(async () => world.epub!.setToc([{ label: 'New chapter', href: 's0.xhtml' }]));
      expect(world.contents!.rows.map(row => row.label)).toEqual(['New chapter']);
    }
  } finally {
    ENTRIES[1] = previous;
    await act(async () => tree.unmount());
  }
});

it('enables EPUB swipes only after the current page is ready, including on restart and reopen (#583)', async () => {
  const tree = await mountReader();
  const measure = () => measureReader(tree);
  try {
    await measure();
    const first = world.renderer!;
    // The EPUB Reader defaults to swiping even before its first onStarted.
    expect(first.enableSwipe).toBe(false);
    await act(async () => first.onReady());
    expect(world.renderer!.enableSwipe).toBe(true);

    const previousPoll = world.canRun!;
    expect(previousPoll({ do: 'js' })).toBe(true);
    await act(async () => {
      world.renderer!.onContentProcessDidTerminate();
      expect(previousPoll({ do: 'js' })).toBe(false);
      expect(previousPoll({ do: 'pause' })).toBe(true);
    });
    expect(world.rendererMounts).toBe(2);
    expect(world.renderer!.enableSwipe).toBe(false);
    await act(async () => first.onReady());
    expect(world.renderer!.enableSwipe).toBe(false);
    expect(world.canRun!({ do: 'js' })).toBe(false);
    await act(async () => world.renderer!.onReady());
    expect(world.renderer!.enableSwipe).toBe(true);
    expect(world.canRun!({ do: 'js' })).toBe(true);

    await leave();
    await show();
    await measure();
    expect(world.rendererMounts).toBe(3);
    expect(world.renderer!.enableSwipe).toBe(false);
    await act(async () => world.renderer!.onReady());
    expect(world.renderer!.enableSwipe).toBe(true);
  } finally { await act(async () => tree.unmount()); }
});

describe('the measured reading viewport (#344)', () => {
  it('keeps the measured page inside changing side safe areas without remounting the Reading (#346)', async () => {
    const tree = await open();
    try {
      const viewport = () => tree.root.findAll((node) => String(node.type) === 'View' && typeof node.props.onLayout === 'function')[0];
      const page = () => tree.root.find((node) => String(node.type) === 'View' && typeof node.props.onTouchEnd === 'function');
      await press(true);
      // Native layout is doubled: after checking the actual boundary's padding,
      // deliver its resulting content width through the real measurement path.
      for (const [left, right] of [[0, 84], [84, 0], [20, 44], [0, 0]]) {
        Object.assign(insets, { left, right });
        Object.assign(nativeInsets, { left, right });
        await act(async () => tree.update(createElement(ReadingHost, null, createElement(Reader))));
        const style = Object.assign({}, ...[page().props.style].flat(Infinity));
        expect(style).toMatchObject({ paddingLeft: left, paddingRight: right });
        await act(async () => viewport().props.onLayout({ nativeEvent: { layout: { width: 466 - left - right, height: 662 } } }));
        expect(world.renderer).toMatchObject({ width: 466 - left - right, height: 662 });
        expect(world.rendererMounts).toBe(1);
        expect(held()).toMatchObject({ id: DOCUMENT, playing: false });
        expect(world.player!.tapLock).toBe(true);
        expect((world.shell as { settings: AppSettings }).settings.appearance).toEqual(SETTINGS.appearance);
      }
    } finally { await act(async () => tree.unmount()); }
  });

  it('measures the new Document width before the JS side insets catch up (#760)', async () => {
    const tree = await open();
    try {
      await press(true);
      for (const [edge, width, left, right, expected] of [
        ['left', 874, 62, 62, 812], [null, 402, 0, 0, 402],
        ['right', 874, 62, 62, 812], ['left', 874, 44, 20, 830],
        ['right', 874, 44, 20, 854], [null, 402, 0, 0, 402],
        [null, 466, 0, 84, 382], [null, 678, 84, 0, 594],
      ] as const) {
        Object.assign(nativeInsets, { left, right });
        const props = { landscapeEdge: edge, children: createElement(Reader) };
        // The same native bounds must produce the same measured width on
        // both sides of the asynchronous update.
        for (const delivered of [false, true]) {
          if (delivered) Object.assign(insets, nativeInsets);
          await act(async () => tree.update(createElement(ReadingHost, props)));
          const page = tree.root.find(node => String(node.type) === 'View' && typeof node.props.onTouchEnd === 'function');
          const style = Object.assign({}, ...[page.props.style].flat(Infinity));
          const viewport = page.find(node => String(node.type) === 'View' && typeof node.props.onLayout === 'function');
          const layout = { width: width - style.paddingLeft - style.paddingRight, height: edge ? 402 : 812 };
          await act(async () => viewport.props.onLayout({ nativeEvent: { layout } }));
          expect(world.renderer?.width).toBe(expected);
          expect(world.rendererMounts).toBe(1);
          expect(world.player!.tapLock).toBe(true);
        }
      }
    } finally { await act(async () => tree.unmount()); }
  });

  it('uses the full viewport and converts legacy margins once at the actual first width', async () => {
    const original = world.shell;
    const shell = { ...(original as { settings: AppSettings }),
      settings: { ...SETTINGS, appearance: { ...SETTINGS.appearance, margins: 8, marginsUnit: 'points' as const } },
      setSettings: vi.fn((next: AppSettings | ((was: AppSettings) => AppSettings)) => {
        world.shell = { ...shell, settings: typeof next === 'function' ? next((world.shell as { settings: AppSettings }).settings) : next };
      }),
    };
    world.shell = shell;
    const tree = await open();
    try {
      const viewport = () => tree.root.findAll((node) => String(node.type) === 'View' && typeof node.props.onLayout === 'function')[0];
      expect(viewport().props.style.maxWidth).toBeUndefined();
      expect(shell.setSettings).not.toHaveBeenCalled();
      const layout = async (width: number) => {
        await act(async () => viewport().props.onLayout({ nativeEvent: { layout: { width, height: 788 } } }));
        await act(async () => tree.update(createElement(ReadingHost, null, createElement(Reader))));
      };
      await layout(0);
      expect(shell.setSettings).not.toHaveBeenCalled();
      await layout(1180);
      expect((world.shell as { settings: AppSettings }).settings.appearance).toMatchObject({ margins: 1, marginsUnit: 'percent' });
      await layout(820);
      await layout(375);
      expect(shell.setSettings).toHaveBeenCalledTimes(1);
      expect(held()).toMatchObject({ id: DOCUMENT, playing: false });
    } finally {
      await act(async () => tree.unmount());
      world.shell = original;
    }
  });
});

describe('the Tap Lock is not a setting (#336)', () => {
  it('has no place in the settings, so nothing carries it to the next launch', () => {
    expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('tapLock');
  });
});

it('mounts the PDF on entry before JS receives any viewport measurement (#765)', async () => {
  const epub = ENTRIES[0];
  ENTRIES[0] = { ...epub, format: 'pdf' };
  let tree: ReactTestRenderer | undefined;
  try {
    tree = await mountReader();
    // UIKit already knows the bounds. Keep the JS layout event outstanding.
    expect(tree.root.findAll(node => String(node.type) === 'PdfPage').map(node => node.props.id)).toEqual([DOCUMENT]);
    expect(world.rendererMounts).toBe(0);
    expect(loadPdfViewComponent).toHaveBeenCalledOnce();
  } finally {
    await act(async () => { tree?.unmount(); });
    ENTRIES[0] = epub;
  }
});

it('loads the PDF component only on PDF entry and reports an unavailable component on that Reader', async () => {
  const previous = ENTRIES[1];
  ENTRIES[1] = { ...previous, format: 'pdf' };
  const tree = await mountReader();
  try {
    expect(held()).toMatchObject({ id: DOCUMENT, opened: true });
    expect(loadPdfViewComponent).not.toHaveBeenCalled();
    vi.mocked(loadPdfViewComponent).mockImplementationOnce(() => { throw new Error('PDF view unavailable'); });
    await show(OTHER);
    expect(held()).toMatchObject({ id: OTHER, opened: false, note: 'PDF view unavailable' });
    await leave(OTHER);
    await show(OTHER);
    expect(held()).toMatchObject({ id: OTHER, opened: true, note: null });
    expect(loadPdfViewComponent).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => { tree.unmount(); });
    ENTRIES[1] = previous;
  }
});
