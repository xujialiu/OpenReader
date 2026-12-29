import { createElement, useEffect, useMemo } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentId, LibraryEntry } from '../../../src/core/document';
import { createFolderStore } from '../../../src/core/folders';
import type { ReportedBlock } from '../../../src/renderer/messages';
import { ReadingHost, useHeldReading } from '../../../src/app/reading-host';
import { ShellContext, type Shell } from '../../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../src/app/settings';
import { useLibrary } from '../../../src/app/use-library';
import { useSync } from '../../../src/app/use-sync';

/**
 * Play pressed again after the last sentence of a Document has been spoken.
 *
 * Run at test/_repro/app-reading--play-after-book-end-silent/ (the relative
 * imports are three levels below the repository root).
 *
 * Real: ReadingHost, ReadingView, useReading, the playback engine, useSync (sync
 * is off), useLibrary, the shell's context.
 * Doubled: the page (the WebView bridge), the native audio graph, the Provider,
 * the Library's disk, the Keychain, the Now Playing module and the view's own
 * child controls (the Player and the Drawers). Timers and the clock are pinned.
 */
const world = vi.hoisted(() => ({
  page: null as null | {
    onBlocks?(blocks: readonly unknown[], section: { index: number; href: string; spine: number }): void;
    onTap?(utterance: number): void;
  },
  audio: {
    handlers: null as null | { onBufferEnded(id: string): void },
    /** The native queue: what was handed to it and has not been heard yet. */
    queue: [] as string[],
    /** Whether the engine last asked the native graph to resume (true) or to pause (false). */
    running: false,
    resumes: 0,
  },
  /** How many sentences the Provider was asked for. */
  asked: 0,
  restated: 0,
  spinners: 0,
  key: 'held' as 'held' | 'absent' | 'refused' | 'unknown',
  /** Now Playing, which the Lock Screen and the headphones reach: what it is told, and the handler a press there calls. */
  remote: null as null | { playing: boolean; live: boolean; press(intent: 'play' | 'pause'): void },
  player: null as null | { enabled: boolean; playing: boolean; buffering: boolean; notes: readonly { said: string }[]; onCollapsed(value: boolean): void; onPlay(): void },
  disk: { entries: [] as unknown[] },
  /** The Reading the host holds, as the Reading Button is told, and the Reader's way out. */
  held: null as null | { playing: boolean; buffering: boolean; chrome: boolean },
  leave: null as null | (() => void),
}));

vi.mock('expo-file-system', () => ({}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active' }, Platform: { OS: 'ios' }, StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text', View: 'View', useColorScheme: () => 'light',
}));
vi.mock('@react-navigation/native', () => ({ createNavigationContainerRef: () => ({}) }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }) }));
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children, PortalHost: () => null }));
vi.mock('@epubjs-react-native/core', async () => ({
  ReaderProvider: (await import('react')).Fragment,
  Reader: 'WebView',
  useReader: () => ({ getMeta: () => ({}), toc: [], injectJavascript() {}, currentLocation: null }),
}));
// The page: the WebView bridge. The test reports a section's Blocks, and taps a sentence, as the page would.
vi.mock('../../../src/renderer', async () => {
  const cursor = await vi.importActual<typeof import('../../../src/renderer/cursor')>('../../../src/renderer/cursor');
  return {
    ...cursor,
    useReaderBridge: (options: typeof world.page) => {
      world.page = options;
      const nothing = () => {};
      return {
        goTo: nothing, goToSection: nothing, prepareSection: nothing, browse: nothing, show: nothing, clock: { onClip: nothing, onPosition: nothing },
        setUtterances: nothing, setInset: nothing, setOpenPlayer: nothing, setLinePosition: nothing, setScrolling: nothing, setBar: nothing,
        setAppearance: nothing, setTheme: nothing, resumeFollowing: nothing, snapshot: nothing, hold: nothing, clear: nothing,
        returnToReading: nothing, setFollowOnly: nothing, setTapLock: nothing, releaseSelection: nothing, restart: () => null, readerProps: {},
      };
    },
  };
});
// The native audio graph: it queues what it is given, and the test ends the front of the queue (a sentence heard).
vi.mock('../../../src/playback/audio-graph', () => ({
  createAudioGraph: async (_first: unknown, handlers: NonNullable<typeof world.audio.handlers>) => {
    world.audio.handlers = handlers;
    let serial = 0;
    return {
      sampleRate: 24000,
      prepare: async (clip: { utterance: number }) => ({ clip, samples: new Float32Array(2400), duration: 0.1 }),
      enqueue: (audio: { duration: number }, gap: number, from = 0, to = audio.duration) => {
        const id = `b${serial++}`;
        world.audio.queue.push(id);
        return [{ bufferId: id, speech: to - from, gap, offset: from, duration: audio.duration }];
      },
      remove() {}, setRate() {},
      resume() { world.audio.running = true; world.audio.resumes++; },
      pause() { world.audio.running = false; },
      clear() { world.audio.queue = []; }, dispose: async () => {},
    };
  },
}));
// The Provider: silence for every sentence it is asked for.
vi.mock('../../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true, inventoryError: () => null, planOf: () => null, chapterProgress: () => new Map(),
  releaseProgress: () => {}, requestProgress: () => {}, requestInventory: async () => {}, useDownloads: () => 0, prioritizeRecheck: () => {}, setReadingPlays: () => {},
  offlineProvider: () => ({
    id: 'local', capabilities: { wordTimestamps: false }, listVoices: async () => [],
    synthesize: async () => {
      world.asked++;
      return { audio: 'pcm' as const, samples: new Uint8Array(4800), sampleRate: 24000 };
    },
  }),
}));
// Now Playing: the test presses its Play through the handler the view gave, and reads what it was told.
vi.mock('../../../src/now-playing', () => ({
  lockScreenPosition: () => {}, restateNowPlaying: () => { world.restated++; }, chapterOf: () => null,
  useNowPlaying: (now: { playing: boolean; live: boolean; onIntent(intent: 'play' | 'pause'): void }) => { world.remote = { playing: now.playing, live: now.live, press: now.onIntent }; },
}));
// The Library's disk.
vi.mock('../../../src/app/library', () => ({
  thisDevice: () => 'iPhone-test0001',
  readLibrary: () => ({ entries: world.disk.entries, problems: [], ignored: [], frozen: false, note: null }),
  migrateDocumentIds: (loaded: { entries: unknown[] }) => ({ entries: loaded.entries, note: null }),
  writeLibrary: (entries: unknown[]) => { world.disk.entries = entries; },
}));
vi.mock('../../../src/app/folder-storage', () => ({
  openFolderStore: () => createFolderStore({ read: () => null, write: () => {}, id: () => 'folder-1' }),
}));
vi.mock('../../../src/app/display-names', () => ({ displayNames: () => ({}), saveDisplayName: () => {} }));
vi.mock('../../../src/app/document', () => ({
  identifyFile: async () => { throw new Error('not in this test'); },
  openDocument: async (entry: { id: string; format: string; title: string }) => ({ identity: { id: entry.id, format: entry.format }, title: entry.title, packageUri: 'file:///fixture/content.opf' }),
}));
vi.mock('../../../src/keys/store', () => ({ readSyncPassword: async () => ({ outcome: 'absent' }) }));
vi.mock('../../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: world.key, message: 'read refused' } }) }));
// The view's own children, which draw and decide nothing here. Each is doubled because it does not load under Node.
vi.mock('../../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize: () => {} }));
vi.mock('../../../src/app/use-lookup', () => ({ useLookup: () => ({ selection: null, cancelAudio() {} }) }));
vi.mock('../../../src/app/saved-highlights', () => ({ SavedHighlights: ({ renderLookup }: { renderLookup(): unknown }) => renderLookup() }));
vi.mock('../../../src/app/lookup-drawer', () => ({ LookupDrawer: () => null }));
vi.mock('../../../src/app/contents-sheet', () => ({ ContentsSheet: () => null }));
vi.mock('../../../src/app/voice-sheet', () => ({ VoiceSheet: () => null }));
vi.mock('../../../src/app/player', () => ({ Player: (props: NonNullable<typeof world.player>) => { world.player = props; if (props.buffering) world.spinners++; return null; } }));
vi.mock('../../../src/app/document-cover', () => ({ useDocumentCover: () => null }));
vi.mock('../../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, ask() {}, asking: () => false, noteOf: () => null }) }));
vi.mock('../../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../../src/app/walkthrough-harness', () => ({ hlog() {}, probeScript: () => '', statusLine: () => '', useHarnessCommands() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DOCUMENT = ('sha256:' + 'd'.repeat(64)) as DocumentId;
const SETTINGS: AppSettings = { ...DEFAULT_SETTINGS, provider: 'mimo', enabledProviders: ['mimo'], voice: 'alloy' };
const END = 'That was the last of this document. The reading has stopped at the end of the book.';
/** The whole Document: one section, which is the whole spine, holding one sentence. */
const BLOCKS: ReportedBlock[] = [{
  id: '0.0', text: 'The only sentence.', role: 'paragraph', section: 's0.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2[s0]!/4/2)',
}];

function Open() {
  const { show, left, current } = useHeldReading();
  useEffect(() => { show(DOCUMENT); }, [show]);
  useEffect(() => {
    world.held = current ? { playing: current.playing, buffering: current.buffering, chrome: current.chrome } : null;
    world.leave = () => left(DOCUMENT);
  }, [current, left]);
  return null;
}
/** What `shell.tsx` holds for every screen: the Library, the sync transport and the settings, in the real context. */
function ShellProbe({ revision = 0, disabled = false }: { revision?: number; disabled?: boolean }) {
  const library = useLibrary();
  // Sync is off in these settings. A client asked for anyway would be a network request, and the test would fail on it.
  const { sync, last } = useSync(SETTINGS, library, { client: () => { throw new Error('no network in this test'); }, now: () => Date.now() });
  const value = useMemo<Shell>(
    () => ({ settings: disabled ? { ...SETTINGS, enabledProviders: [] } : SETTINGS, setSettings() {}, library, secretsWritten: revision, secretRevisions: { mimo: revision }, noteSecretWritten() {}, sync, syncLast: last }),
    [library, sync, last, disabled, revision],
  );
  return createElement(ShellContext.Provider, { value }, createElement(ReadingHost, null, createElement(Open)));
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
};
async function press(what: () => void) {
  await act(async () => { what(); });
  await settle();
}
/** Time passes, with nobody touching the phone. */
async function wait(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await settle();
}
/** The native queue finishes its front: a sentence has been heard. */
async function hear() {
  const front = world.audio.queue.shift();
  if (!front) throw new Error('nothing is queued to be heard');
  await press(() => world.audio.handlers!.onBufferEnded(front));
}
/** What the owner is shown, and what the phone was asked to do. */
function shown() {
  return {
    button: world.player!.playing ? (world.player!.buffering ? 'Pause, with the spinner' : 'Pause') : 'Play',
    note: world.player!.notes.map((note) => note.said).join(' | ') || null,
    nowPlaying: world.remote!.playing ? 'playing' : 'paused',
    queued: world.audio.queue.length,
    audioRunning: world.audio.running,
    asked: world.asked,
  };
}

async function openReading(spine = 1, blocks = BLOCKS) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(ShellProbe)); });
  await settle();
  await press(() => world.page!.onBlocks!(blocks, { index: 0, href: 's0.xhtml', spine }));
  return {
    down: () => act(async () => { tree.unmount(); }),
    changeProvider: (disabled: boolean) => press(() => tree.update(createElement(ShellProbe, { revision: 1, disabled }))),
  };
}

async function openingPage() {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(ShellProbe)); });
  await settle();
  const viewport = tree.root.find(n => String(n.type) === 'View' && typeof n.props.onLayout === 'function');
  await press(() => viewport.props.onLayout({ nativeEvent: { layout: { width: 400, height: 800 } } }));
  return {
    page: () => tree.root.find(n => String(n.type) === 'WebView').props,
    down: () => act(async () => { tree.unmount(); }),
  };
}

describe('a terminal Reader startup failure (#940)', () => {
  it.each([false, true])('leaves no playing Reading behind after Back, Play pending=%s', async pending => {
    const book = await openingPage();
    try {
      if (pending) {
        await press(() => world.player!.onPlay());
        expect(world.held?.playing).toBe(true);
      }
      await press(() => book.page().onDisplayError('Page write failed'));
      expect(shown().note).toContain('Page write failed');
      expect.soft(world.held?.playing).toBe(false);
      expect.soft(world.player!.enabled).toBe(false);
      await press(() => world.remote!.press('play'));
      expect(shown()).toMatchObject({ button: 'Play', asked: 0 });
      await press(() => world.leave!());
      expect(world.held).toBeNull();
    } finally { await book.down(); }
  });

  it('ignores a stale error and keeps speaking known text when the replacement fails', async () => {
    const book = await openingPage();
    try {
      const old = book.page();
      await press(() => old.onContentProcessDidTerminate());
      await press(() => old.onDisplayError('Old failure'));
      expect(shown().note).toBeNull();
      await press(() => book.page().onReady());
      await press(() => world.page!.onBlocks!(BLOCKS, { index: 0, href: 's0.xhtml', spine: 1 }));
      await press(() => world.player!.onPlay());
      await press(() => book.page().onContentProcessDidTerminate());
      await press(() => book.page().onDisplayError('Replacement failed'));
      expect(shown().note).toContain('Replacement failed');
      expect(shown()).toMatchObject({ button: 'Pause', audioRunning: true });
      expect(world.player!.enabled).toBe(true);
    } finally { await book.down(); }
  });
});

async function atTheEnd(spine = 1) {
  const reading = await openReading(spine);
  await press(() => world.player!.onPlay());
  await hear();
  return reading;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: Date.UTC(2026, 9, 11, 9, 0, 0) });
  world.page = null; world.remote = null; world.player = null; world.held = null; world.leave = null;
  world.audio.handlers = null; world.audio.queue = []; world.audio.running = false; world.audio.resumes = 0;
  world.asked = 0; world.restated = 0; world.key = 'held';
  world.disk.entries = [{
    id: DOCUMENT, format: 'epub', publicationId: null, publicationIdSource: 'none', title: 'A novel', position: null,
    stamp: { at: 1, device: 'iPhone-test0001' },
  } satisfies LibraryEntry];
});
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['absent', 'Xiaomi MiMo needs an API key.'],
  ['refused', 'The Keychain would not say whether a key is saved: read refused'],
  ['unknown', null],
] as const)('reports only confirmed missing credentials before and after remote Play when key presence is %s (#286)', async (key, note) => {
  world.key = key;
  const reading = await openReading();
  try {
    expect(world.player!.enabled).toBe(false);
    expect.soft(shown().note).toBe(note);
    await press(() => world.remote!.press('play'));
    expect(shown()).toMatchObject({ note, asked: 0, audioRunning: false, nowPlaying: 'paused' });
  } finally { await reading.down(); }
});

describe('after the last sentence of the Document has been spoken', () => {
  it('restates the paused card when remote Play rebuilds the engine at the end (#788)', async () => {
    const reading = await atTheEnd();
    try {
      await reading.changeProvider(false);
      const before = world.restated;
      await press(() => world.remote!.press('play'));
      expect(shown()).toEqual({ button: 'Play', note: END, nowPlaying: 'paused', queued: 0, audioRunning: false, asked: 1 });
      expect(world.restated).toBe(before + 1);
    } finally { await reading.down(); }
  });

  it('Pause and Play while waiting for another section retain the waiting explanation', async () => {
    const reading = await atTheEnd(2);
    expect(shown().note).toContain('waiting for more');
    await press(() => world.remote!.press('pause'));
    await press(() => world.remote!.press('play'));
    expect(shown()).toMatchObject({ button: 'Pause, with the spinner', queued: 0 });
    expect(shown().note).toContain('waiting for more');
    await reading.down();
  });
  it('control: the Reading has stopped, and the Player says why', async () => {
    const reading = await atTheEnd();
    expect(shown()).toEqual({ button: 'Play', note: END, nowPlaying: 'paused', queued: 0, audioRunning: false, asked: 1 });
    await reading.down();
  });

  it('control: the sentence tapped and then Play, and it is spoken again and ends the Reading again', async () => {
    const reading = await atTheEnd();
    await press(() => world.page!.onTap!(0));
    await press(() => world.player!.onPlay());
    expect(shown()).toEqual({ button: 'Pause', note: null, nowPlaying: 'playing', queued: 1, audioRunning: true, asked: 1 });
    await hear();
    expect(shown()).toEqual({ button: 'Play', note: END, nowPlaying: 'paused', queued: 0, audioRunning: false, asked: 1 });
    await reading.down();
  });

  for (const [name, play] of [
    ['Play on the Player', () => world.player!.onPlay()],
    ['Play in Now Playing or on the headphones', () => world.remote!.press('play')],
  ] as const) {
    it(`${name}: ten minutes on, a sentence is waiting to be heard, or the Reading is stopped with a note saying why`, async () => {
      const reading = await atTheEnd();
      const resumes = world.audio.resumes;
      const restated = world.restated;
      await press(play);
      expect(world.restated).toBe(restated + 1);
      expect(world.audio.resumes, 'Play at the end must not start an empty audio session').toBe(resumes);
      await wait(10 * 60_000);
      const after = shown();
      const speaking = after.queued > 0;
      const stoppedAndSaidSo = after.button === 'Play' && after.note !== null;
      expect(speaking || stoppedAndSaidSo, JSON.stringify(after)).toBe(true);
      await reading.down();
    });
  }

  it('Play, then back to the Library: no Reading is kept as playing with nothing to be heard', async () => {
    const reading = await atTheEnd();
    await press(() => world.player!.onPlay());
    await press(() => world.leave!());
    await wait(10 * 60_000);
    const kept = { readingButton: world.held, queued: world.audio.queue.length, audioRunning: world.audio.running };
    expect(kept.readingButton === null || kept.queued > 0, JSON.stringify(kept)).toBe(true);
    await reading.down();
  });
});

describe('what the Player and Now Playing show when playback changes', () => {
  it('keeps Pause during a repeated remote Play with a clip queued (#291)', async () => {
    const reading = await openReading();
    try {
      await press(() => world.remote!.press('play'));
      const speaking = shown();
      expect(speaking).toMatchObject({ button: 'Pause', audioRunning: true, queued: 1, asked: 1 });
      const spinners = world.spinners;
      await press(() => world.remote!.press('play'));
      expect(shown()).toEqual(speaking);
      expect(world.spinners).toBe(spinners);
    } finally { await reading.down(); }
  });

  it.each(['missing key', 'disabled provider'])('restores an existing paused card after a %s refusal (#272)', async (reason) => {
    const reading = await openReading();
    try {
      await press(() => world.remote!.press('play'));
      expect(shown()).toMatchObject({ button: 'Pause', audioRunning: true, asked: 1 });
      await press(() => world.remote!.press('pause'));
      if (reason === 'missing key') world.key = 'absent';
      await reading.changeProvider(reason === 'disabled provider');
      expect(world.remote).toMatchObject({ playing: false, live: true });
      const before = world.restated;
      await press(() => world.remote!.press('play'));
      expect(shown()).toMatchObject({ button: 'Play', audioRunning: false, asked: 1 });
      expect(shown().note).toMatch(reason === 'missing key' ? /API key/i : /no provider is enabled/i);
      expect(world.restated).toBe(before + 1);
    } finally { await reading.down(); }
  });

  it('answers a remote Play when the search for readable text reaches the end (#272)', async () => {
    const reading = await openReading(1, []);
    try {
      await press(() => world.remote!.press('play'));
      expect(shown()).toMatchObject({ button: 'Play', audioRunning: false, asked: 0 });
      expect(shown().note).toContain('nothing here that can be read aloud');
      expect(world.restated).toBe(1);
    } finally { await reading.down(); }
  });

  it('lets the Player collapse when the next chapter starts speaking (#271)', async () => {
    const reading = await atTheEnd(2);
    try {
      await press(() => world.player!.onCollapsed(true));
      expect(shown().note).toContain('waiting for more');
      expect(world.held?.chrome).toBe(true);
      const next = { ...BLOCKS[0], id: '1.0', sectionIndex: 1, section: 's1.xhtml', text: 'Second chapter.', cfi: 'epubcfi(/6/4[s1]!/4/2)' };
      await press(() => world.page!.onBlocks!([...BLOCKS, next], { index: 1, href: next.section, spine: 2 }));
      await wait(3000);
      expect(shown()).toMatchObject({ button: 'Pause', audioRunning: true, queued: 1, asked: 2, note: null });
      expect(world.held?.chrome).toBe(false);
    } finally { await reading.down(); }
  });
});
