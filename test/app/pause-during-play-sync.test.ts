import PdfView from '../../src/app/pdf-view';
import { sdtFixture } from './pdf-sdt-fixture';
import { createElement, useEffect, useMemo, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportCover } from './cover-files';
import { installNowPlayingDouble } from '../now-playing/native-double';

import type { DocumentId, LibraryEntry } from '../../src/core/document';
import { createFolderStore } from '../../src/core/folders';
import { WebDAVError } from '../../src/core/sync/webdav';
import type { ReaderBridgeOptions } from '../../src/renderer';
import type { ReportedBlock } from '../../src/renderer/messages';
import { ReadingHost, useHeldReading } from '../../src/app/reading-host';
import { ShellContext, type Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useLibrary } from '../../src/app/use-library';
import { useSync, WAIT_MS, type SyncDeps } from '../../src/app/use-sync';
import { configurePurchases } from '../../src/app/purchase';
import { alertAsker } from '../../src/app/purchase-alert';
import { createFakeStore, FAKE_UNLOCKED } from '../../src/purchase/fake-store';
import { createPurchases } from '../../src/purchase/purchases';

/**
 * Play in Now Playing, then Pause before Play's sync has answered: does the
 * Reading stay paused?
 *
 * #160: a Pause during the wait takes the press of Play back, as it does in the
 * three other waits a press of Play can be in.
 *
 * Real: ReadingHost, ReadingView, useReading, the playback engine, useSync and
 * its Positions File transport, useLibrary, the shell's context, and
 * src/now-playing (useNowPlaying and intentOf), which is what turns a press in
 * Now Playing into the view's play or pause.
 * Doubled: the native Now Playing module, the page (the WebView bridge), the
 * native audio graph, the Provider, the Library's disk, the Sync Folder, the
 * Keychain and the view's own child controls. The clock and the timers are pinned.
 */
const world = vi.hoisted(() => ({
  cover: vi.fn(),
  page: null as null | ReaderBridgeOptions,
  /** What the audio graph was last told: whether sound is coming out. */
  sounding: false,
  onRoute: null as null | ((reason: string) => void),
  graphLoss: null as null | (() => void),
  firstClip: null as null | Promise<void>,
  rate: 0,
  spokenVoice: '',
  voiceSheet: null as null | { onChoose(provider: string, voice: string): void },
  nowPlaying: {
    /** Whether the commands are claimed: the native module claims them in `show`, and not before. */
    claimed: false,
    listener: null as null | ((event: { command: 'play' | 'pause' | 'toggle' }) => void),
    /** The state Now Playing was last told. */
    playing: null as null | boolean,
    covers: [] as string[],
  },
  player: null as null | { enabled: boolean; playing: boolean; buffering: boolean; onPlay(): void; onPause(): void; onRate(rate: number): void },
  disk: { entries: [] as LibraryEntry[], files: new Map<string, string>(), folders: new Set<string>() },
  /**
   * The Sync Folder: while `slow`, a download waits in `waiting` until the test
   * lets it answer; while `unreachable`, it fails as a server that cannot be reached.
   */
  folder: { slow: false, unreachable: false, waiting: [] as (() => void)[] },
  /** The shell's sync handle, for a sync moment the test starts itself, such as the app coming to the foreground. */
  sync: null as null | { poke(trigger: string): void },
  /** What the network path monitor would tell the sync (#304). */
  connectivity: null as null | ((connected: boolean) => void),
}));

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'ios' }, StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text', View: 'View', useColorScheme: () => 'light',
}));
vi.mock('@react-navigation/native', () => ({ createNavigationContainerRef: () => ({}) }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }) }));
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children, PortalHost: () => null }));
vi.mock('@epubjs-react-native/core', async () => {
  const reader = { getMeta: () => ({}), toc: [], changeTheme() {}, injectJavascript() {}, currentLocation: null };
  return { ReaderProvider: (await import('react')).Fragment, Reader: () => null, useReader: () => reader };
});
// The page: the WebView bridge. The test reports a section's Blocks as the page would.
vi.mock('../../src/renderer', async () => {
  const bridge = await vi.importActual<typeof import('../../src/renderer/reader-bridge')>('../../src/renderer/reader-bridge');
  const cursor = await vi.importActual<typeof import('../../src/renderer/cursor')>('../../src/renderer/cursor');
  return {
    ...cursor,
    useReaderBridge: (options: ReaderBridgeOptions) => {
      if (options.pdf) return bridge.useReaderBridge(options);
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
// The native audio graph: it records when the engine starts and stops the sound.
vi.mock('../../src/playback/audio-graph', () => ({
  createAudioGraph: async (_first: unknown, handlers: { onOutputLost(): void }) => {
    world.graphLoss = handlers.onOutputLost;
    let serial = 0;
    return {
      sampleRate: 24000,
      prepare: async (clip: { utterance: number }) => ({ clip, samples: new Float32Array(2400), duration: 0.1 }),
      enqueue: (audio: { duration: number }, gap: number, from = 0, to = audio.duration) =>
        [{ bufferId: `b${serial++}`, speech: to - from, gap, offset: from, duration: audio.duration }],
      remove() {}, setRate(rate: number) { world.rate = rate; }, clear() {}, dispose: async () => {},
      resume() { world.sounding = true; },
      pause() { world.sounding = false; },
    };
  },
}));
// The Provider: silence for every sentence.
vi.mock('../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true, inventoryError: () => null, planOf: () => null, chapterProgress: () => new Map(),
  releaseProgress: () => {}, requestProgress: () => {}, requestInventory: async () => {}, useDownloads: () => 0, prioritizeRecheck: () => {}, setReadingPlays: () => {},
  offlineProvider: () => ({
    id: 'local', capabilities: { wordTimestamps: false }, listVoices: async () => [],
    synthesize: async (_text: string, options: { voice: string }) => {
      world.spokenVoice = options.voice;
      if (world.firstClip) await world.firstClip;
      return { audio: 'pcm' as const, samples: new Uint8Array(4800), sampleRate: 24000 };
    },
  }),
}));
vi.mock('../../src/app/pdf-view-module', () => ({ loadPdfViewComponent: () => PdfView }));
vi.mock('expo-file-system', async () => (await import('./cover-files')).fileSystem(world.disk));
vi.mock('expo', () => ({
  requireNativeView: () => 'NativePage',
  requireOptionalNativeModule: () => null,
  requireNativeModule: () => ({
    cover: world.cover,
    extractCached: async () => JSON.stringify(paperSource()),
    readSdt: async () => sdtFixture(paperSource()),
  }),
}));
function paperSource() {
  return { outline: [], pages: [{
      text: 'Sentence one.', width: 500, height: 600, label: '',
      lines: [{ start: 0, end: 13, x: 50, y: 80, width: 100, height: 12 }],
  }] };
}
// The Library's disk.
vi.mock('../../src/app/library', () => ({
  documentFile: (_id: string, format: string) => ({ exists: format === 'pdf', uri: 'file:///fixture/paper.pdf' }),
  thisDevice: () => 'iPhone-test0001',
  readLibrary: () => ({ entries: world.disk.entries, problems: [], ignored: [], frozen: false, note: null }),
  migrateDocumentIds: (loaded: { entries: unknown[] }) => ({ entries: loaded.entries, note: null }),
  writeLibrary: (entries: LibraryEntry[]) => { world.disk.entries = entries; },
}));
vi.mock('../../src/app/folder-storage', () => ({
  openFolderStore: () => createFolderStore({ read: () => null, write: () => {}, id: () => 'folder-1' }),
}));
vi.mock('../../src/app/display-names', () => ({ displayNames: () => ({}), saveDisplayName: () => {} }));
vi.mock('../../src/app/document', () => ({
  identifyFile: async () => { throw new Error('not in this test'); },
  openDocument: async (entry: { id: string; format: string; title: string }) => ({ identity: { id: entry.id, format: entry.format }, title: entry.title, packageUri: entry.format === 'pdf' ? 'file:///fixture/paper.pdf' : 'file:///fixture/content.opf' }),
}));
vi.mock('../../src/keys/store', () => ({ readSyncPassword: async () => ({ outcome: 'absent' }) }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
// The view's own children, which draw and decide nothing here.
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize: () => {} }));
vi.mock('../../src/app/use-lookup', () => ({ useLookup: () => ({ selection: null, cancelAudio() {} }) }));
vi.mock('../../src/app/saved-highlights', () => ({ SavedHighlights: ({ renderLookup }: { renderLookup(): unknown }) => renderLookup() }));
vi.mock('../../src/app/lookup-drawer', () => ({ LookupDrawer: () => null }));
vi.mock('../../src/app/contents-sheet', () => ({ ContentsSheet: () => null }));
vi.mock('../../src/app/voice-sheet', () => ({ VoiceSheet: (props: NonNullable<typeof world.voiceSheet>) => { world.voiceSheet = props; return null; } }));
vi.mock('../../src/app/player', () => ({ Player: (props: NonNullable<typeof world.player>) => { world.player = props; return null; } }));
vi.mock('../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, ask() {}, asking: () => false, noteOf: () => null }) }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../src/app/walkthrough-harness', () => ({ hlog() {}, probeScript: () => '', statusLine: () => '', useHarnessCommands() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Like the iOS module, claim the commands only after showing a Reading.
installNowPlayingDouble({
  addListener(_event, listener) {
    world.nowPlaying.listener = listener;
    return { remove() { world.nowPlaying.listener = null; } };
  },
  show(reading) {
    world.nowPlaying.claimed = true;
    world.nowPlaying.playing = reading.playing;
    world.nowPlaying.covers.push(reading.cover);
  },
  setPosition() {},
  hide() { world.nowPlaying.claimed = false; world.nowPlaying.playing = null; },
});

const DOCUMENT = ('sha256:' + 'd'.repeat(64)) as DocumentId;
const SETTINGS: AppSettings = {
  ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella',
  sync: { url: 'https://dav.example/openreader', username: 'owner', enabled: true },
};
const SENTENCE: ReportedBlock = {
  id: '0.0', text: 'Sentence one.', role: 'paragraph', section: 's0.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2[s0]!/4/2)',
};

/** The Sync Folder: it holds no Positions File, and answers at once unless it is slow or cannot be reached. */
const WEBDAV: SyncDeps = {
  client: () => ({
    check: async () => {},
    download: async () => {
      if (world.folder.slow) await new Promise<void>((answer) => { world.folder.waiting.push(answer); });
      if (world.folder.unreachable) throw new WebDAVError('network', 'No reply from https://dav.example/openreader/ within 15 s.');
      throw new WebDAVError('not-found', 'no file', 404);
    },
    upload: async () => {},
  }),
  now: () => Date.now(),
  onConnectivity: (listener) => {
    world.connectivity = listener;
    return () => { world.connectivity = null; };
  },
};

function Open() {
  const { show } = useHeldReading();
  useEffect(() => { show(DOCUMENT); }, [show]);
  return null;
}
/** What `shell.tsx` holds for every screen: the Library, the sync transport and the settings, in the real context. */
function watchAudioRoute(onRoute: (reason: string) => void) {
  world.onRoute = onRoute;
  return () => { world.onRoute = null; };
}

async function disconnect() {
  await act(async () => {
    world.graphLoss?.();
    world.onRoute?.('OldDeviceUnavailable');
  });
  await act(async () => { vi.advanceTimersByTime(400); });
}

function ShellProbe() {
  const library = useLibrary();
  const [settings, setSettings] = useState(SETTINGS);
  const { sync, last } = useSync(settings, library, WEBDAV);
  useEffect(() => { world.sync = sync; }, [sync]);
  const value = useMemo<Shell>(
    () => ({ settings, setSettings, library, watchAudioRoute, secretsWritten: 0, secretRevisions: {}, noteSecretWritten() {}, sync, syncLast: last }),
    [settings, library, sync, last],
  );
  return createElement(ShellContext.Provider, { value }, createElement(ReadingHost, null, createElement(Open)));
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
};
/** A press in Now Playing (the Lock Screen, Control Centre, the Dynamic Island), as the native module reports it. */
async function press(command: 'play' | 'pause' | 'toggle') {
  if (!world.nowPlaying.claimed) throw new Error('Now Playing has not been shown a Reading, so no press can reach the app.');
  await act(async () => { world.nowPlaying.listener!({ command }); });
  await settle();
}
/** What the owner would hear and see. */
const reading = () => ({ sounding: world.sounding, player: world.player!.playing, nowPlaying: world.nowPlaying.playing });
const PAUSED = { sounding: false, player: false, nowPlaying: false };
const PLAYING = { sounding: true, player: true, nowPlaying: true };
/** A press taken and waiting for its sync: nothing sounds yet, and the Player shows it starting (#304). */
const STARTING = { sounding: false, player: true, nowPlaying: false };

/** A Reading that has spoken and was paused from Now Playing, with a Sync Folder that has turned slow. */
let tree: ReactTestRenderer | null = null;
async function pausedWithSlowFolder() {
  await act(async () => { tree = create(createElement(ShellProbe)); });
  await act(async () => { vi.advanceTimersByTime(0); });
  await settle();
  await act(async () => { world.page!.onBlocks!([SENTENCE], { index: 0, href: 's0.xhtml', spine: 1 }); });
  await settle();
  await act(async () => { world.player!.onPlay(); });
  await settle();
  await press('pause');
  expect(reading()).toEqual(PAUSED);
  world.folder.slow = true;
}
async function folderAnswers() {
  world.folder.slow = false;
  for (const answer of world.folder.waiting.splice(0)) answer();
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.UTC(2026, 9, 11, 9, 0, 0) });
  world.disk.files.clear();
  world.disk.folders.clear();
  world.nowPlaying.covers.length = 0;
  world.page = null; world.player = null; world.sounding = false;
  world.graphLoss = null; world.onRoute = null; world.firstClip = null;
  world.nowPlaying.claimed = false; world.nowPlaying.listener = null; world.nowPlaying.playing = null;
  world.disk.entries = [{
    id: DOCUMENT, format: 'epub', publicationId: null, publicationIdSource: 'none', title: 'A novel', position: null,
    stamp: { at: 1, device: 'iPhone-test0001' },
  } satisfies LibraryEntry];
  world.folder.slow = false; world.folder.unreachable = false; world.folder.waiting.length = 0;
  world.rate = 0; world.spokenVoice = ''; world.voiceSheet = null;
  world.sync = null; world.connectivity = null;
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = null;
  vi.useRealTimers();
});

describe('remote commands while the existing Unlock is being verified (#537)', () => {
  it.each(['pause', 'toggle', 'continue', 'play again', 'disconnect'] as const)('honours the latest intent: %s', async (action) => {
    const store = createFakeStore(FAKE_UNLOCKED, { now: Date.now });
    const controller = createPurchases({
      lockOn: true, store, record: { load: () => null, save() {} }, ask: alertAsker, now: Date.now, log() {},
    });
    configurePurchases(controller);
    try {
      await controller.ready();
      await pausedWithSlowFolder();
      await folderAnswers();
      const snapshot = store.snapshot;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      store.snapshot = async (ids) => { await held; return snapshot(ids); };
      const checked = controller.refresh();
      await press('play');
      expect(reading()).toEqual(PAUSED);
      if (action === 'disconnect') await disconnect();
      else if (action !== 'continue') await press(action === 'toggle' ? 'toggle' : 'pause');
      if (action === 'play again') await press('play');
      await act(async () => { release(); await checked; });
      await settle();
      expect(reading()).toEqual(action === 'continue' || action === 'play again' ? PLAYING : PAUSED);
      expect(store.calls.purchase).toBe(0);
    } finally { configurePurchases(null); }
  });
});

describe('output loss during a pending Play (#922)', () => {
  it.each(['reply', 'timeout'])('retires Play before a Sync %s and accepts a fresh press', async outcome => {
    await pausedWithSlowFolder();
    await press('play');
    expect(reading()).toEqual(STARTING);
    await disconnect();
    if (outcome === 'timeout') await act(async () => { vi.advanceTimersByTime(WAIT_MS); });
    await folderAnswers();
    expect(reading()).toEqual(PAUSED);
    await press('play');
    expect(reading()).toEqual(PLAYING);
  });

  it('holds the first Clip when no graph exists yet', async () => {
    let finish!: () => void;
    world.firstClip = new Promise<void>(resolve => { finish = resolve; });
    await act(async () => { tree = create(createElement(ShellProbe)); });
    await act(async () => { vi.advanceTimersByTime(0); });
    await settle();
    await act(async () => { world.page!.onBlocks!([SENTENCE], { index: 0, href: 's0.xhtml', spine: 1 }); });
    await act(async () => { world.player!.onPlay(); });
    await settle();
    expect(world.spokenVoice).toBe(SETTINGS.voice);
    expect(world.graphLoss).toBeNull();
    await disconnect();
    finish();
    await settle();
    expect(world.sounding).toBe(false);
    expect(world.player!.playing).toBe(false);
  });

  it('ignores other route changes and releases the listener with the Reading', async () => {
    await pausedWithSlowFolder();
    await press('play');
    expect(world.onRoute).not.toBeNull();
    await act(async () => { world.onRoute?.('NewDeviceAvailable'); });
    await folderAnswers();
    expect(reading()).toEqual(PLAYING);
    await act(async () => { tree?.unmount(); });
    tree = null;
    expect(world.onRoute).toBeNull();
  });
});

describe('Play in Now Playing, with a Sync Folder that takes a moment to answer', () => {
  it.each(['toggle', 'play'] as const)('pauses on a toggle after %s resumes the engine before the next render (#604)', async first => {
    await pausedWithSlowFolder();
    world.folder.slow = false;
    await act(async () => {
      world.nowPlaying.listener!({ command: first });
      // Let Sync hand Play to the Reading without committing a new render.
      await new Promise(resolve => setImmediate(resolve));
      expect(world.sounding).toBe(true);
      world.nowPlaying.listener!({ command: 'toggle' });
    });
    await settle();
    expect(reading()).toEqual(PAUSED);
  });

  it.each(['toggle', 'pause'] as const)('resumes when a toggle follows %s before the paused render (#520)', async (first) => {
    await pausedWithSlowFolder();
    await folderAnswers();
    await press('play');
    expect(reading()).toEqual(PLAYING);
    await act(async () => {
      world.nowPlaying.listener!({ command: first });
      expect(world.sounding).toBe(false);
      world.nowPlaying.listener!({ command: 'toggle' });
    });
    await settle();
    expect(reading()).toEqual(PLAYING);
  });

  it.each(['reply', 'timeout'])('applies the voice and speed chosen while waiting for a sync %s (#270)', async (outcome) => {
    await act(async () => { tree = create(createElement(ShellProbe)); });
    await act(async () => { vi.advanceTimersByTime(0); });
    await settle();
    await act(async () => { world.page!.onBlocks!([SENTENCE], { index: 0, href: 's0.xhtml', spine: 1 }); });
    await settle();
    world.folder.slow = true;
    await act(async () => { world.player!.onPlay(); });
    await settle();
    expect(world.folder.waiting.length).toBeGreaterThan(0);
    expect(world.sounding).toBe(false);
    await act(async () => {
      world.player!.onRate(2.5);
      world.voiceSheet!.onChoose('local', 'af_heart');
    });
    if (outcome === 'reply') await folderAnswers();
    else await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_MS); });
    await settle();
    expect([world.sounding, world.rate, world.spokenVoice]).toEqual([true, 2.5, 'af_heart']);
  });

  it('nothing sounds while Play waits for its sync, the Player shows the press as starting at once (#304), and the Reading starts when the folder answers', async () => {
    await pausedWithSlowFolder();
    await press('play');
    expect(world.folder.waiting).toHaveLength(1);
    expect(reading()).toEqual(STARTING);
    expect(world.player!.buffering).toBe(true);
    await folderAnswers();
    expect(reading()).toEqual(PLAYING);
  });

  it("the Player's own Play shows the press at once too, and its Pause takes the press back (#304)", async () => {
    await pausedWithSlowFolder();
    await act(async () => { world.player!.onPlay(); });
    await settle();
    expect(reading()).toEqual(STARTING);
    await act(async () => { world.player!.onPause(); });
    await settle();
    expect(reading()).toEqual(PAUSED);
    expect(world.player!.buffering).toBe(false);
    await folderAnswers();
    expect(reading()).toEqual(PAUSED);
  });

  it('a second headphone toggle cancels the start while the folder is still answering (#435)', async () => {
    await pausedWithSlowFolder();
    await press('toggle');
    expect(reading()).toEqual(STARTING);
    await press('toggle');
    await folderAnswers();
    expect(reading()).toEqual(PAUSED);
  });

  it('also cancels two toggle events delivered before the next render (#435)', async () => {
    await pausedWithSlowFolder();
    await act(async () => {
      world.nowPlaying.listener!({ command: 'toggle' });
      world.nowPlaying.listener!({ command: 'toggle' });
    });
    await folderAnswers();
    expect(reading()).toEqual(PAUSED);
  });

  it('a Pause pressed before the folder answers leaves the Reading paused once it does', async () => {
    await pausedWithSlowFolder();
    await press('play');
    await press('pause');
    expect(world.folder.waiting).toHaveLength(1);
    expect(reading()).toEqual(PAUSED);
    await folderAnswers();
    expect(reading()).toEqual(PAUSED);
  });

  it('a Pause pressed before the folder answers leaves the Reading paused when the wait runs out instead', async () => {
    await pausedWithSlowFolder();
    await press('play');
    await press('pause');
    await act(async () => { vi.advanceTimersByTime(WAIT_MS - 1); });
    await settle();
    expect(reading()).toEqual(PAUSED);
    await act(async () => { vi.advanceTimersByTime(1); });
    await settle();
    expect(reading()).toEqual(PAUSED);
  });
});

describe('Play when the Sync Folder has just shown it cannot be reached (#304)', () => {
  /** A sync moment the app takes by itself, such as coming to the foreground, against a server that does not answer. */
  async function aRunFindsTheServerUnreachable() {
    world.folder.slow = false;
    world.folder.unreachable = true;
    await act(async () => { world.sync!.poke('foreground'); });
    await settle();
    // From here on its requests hang, as they did on the owner's phone.
    world.folder.unreachable = false;
    world.folder.slow = true;
  }

  it('after a run that could not reach the server, Play starts the Reading at once, and still asks the folder behind it', async () => {
    await pausedWithSlowFolder();
    await aRunFindsTheServerUnreachable();
    await press('play');
    expect(reading()).toEqual(PLAYING);
    expect(world.folder.waiting).toHaveLength(1);
  });

  it('with a run already out at the server for as long as Play would wait, Play starts the Reading at once', async () => {
    await pausedWithSlowFolder();
    await act(async () => { world.sync!.poke('foreground'); });
    await settle();
    expect(world.folder.waiting).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(WAIT_MS); });
    await press('play');
    expect(reading()).toEqual(PLAYING);
  });

  it('control: with a run out at the server for less than that, Play waits for its sync', async () => {
    await pausedWithSlowFolder();
    await act(async () => { world.sync!.poke('foreground'); });
    await settle();
    await act(async () => { vi.advanceTimersByTime(WAIT_MS - 500); });
    await press('play');
    expect(reading()).toEqual(STARTING);
  });

  it('once a run has reached the server again, Play waits for its sync again', async () => {
    await pausedWithSlowFolder();
    await aRunFindsTheServerUnreachable();
    // The network is back: the run behind the next Play gets through.
    world.folder.slow = false;
    await press('play');
    expect(reading()).toEqual(PLAYING);
    await press('pause');
    world.folder.slow = true;
    await press('play');
    expect(reading()).toEqual(STARTING);
  });

  it('a minute after the failure, Play waits for its sync again', async () => {
    await pausedWithSlowFolder();
    await aRunFindsTheServerUnreachable();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await press('play');
    expect(reading()).toEqual(STARTING);
  });

  it('when the phone reports its network back, Play waits for its sync again', async () => {
    await pausedWithSlowFolder();
    await aRunFindsTheServerUnreachable();
    await act(async () => { world.connectivity!(false); });
    await act(async () => { world.connectivity!(true); });
    await press('play');
    expect(reading()).toEqual(STARTING);
  });
});

async function playPdf(cover: Promise<Uint8Array>) {
  world.disk.entries[0] = { ...world.disk.entries[0], format: 'pdf', title: 'Report' };
  world.cover.mockReturnValueOnce(cover);
  await act(async () => {
    tree = create(createElement(ShellProbe), { createNodeMock: () => ({ command: async () => {} }) });
  });
  await settle();
  await act(async () => { vi.advanceTimersByTime(0); });
  await act(async () => {
    tree!.root.find(node => !!node.props.onPdfEvent).props.onPdfEvent({ nativeEvent: { kind: 'ready', page: 0 } });
    // The layout builder loads on demand. Wait for its import while the
    // independent Cover lookup is still pending (#776).
    await vi.dynamicImportSettled();
  });
  await settle();
  expect(world.player!.enabled).toBe(true);
  await act(async () => { world.player!.onPlay(); });
  await settle();
}

it('lets PDF Play start before the first Now Playing picture is ready (#739)', async () => {
  let finish!: (cover: Uint8Array) => void;
  await playPdf(new Promise(resolve => { finish = resolve; }));
  expect(reading()).toEqual({ sounding: true, player: true, nowPlaying: null });
  expect(world.nowPlaying.covers).toEqual([]);
  await act(async () => { finish(reportCover.bytes); });
  await settle();
  expect(reading()).toEqual(PLAYING);
  expect(world.disk.files.get(world.nowPlaying.covers[0])).toBe(reportCover.stored);
});

it('publishes the app icon only after a delayed failure and recovers on the next PDF Play (#739)', async () => {
  let fail!: (error: Error) => void;
  await playPdf(new Promise((_, reject) => { fail = reject; }));
  expect(reading()).toEqual({ sounding: true, player: true, nowPlaying: null });
  expect(world.nowPlaying.covers).toEqual([]);

  await act(async () => { fail(new Error('Page unavailable')); });
  await settle();
  expect(reading()).toEqual(PLAYING);
  expect(world.nowPlaying.covers).toEqual(['']);

  await act(async () => { tree!.unmount(); });
  await playPdf(Promise.resolve(reportCover.bytes));
  expect(reading()).toEqual(PLAYING);
  expect(world.disk.files.get(world.nowPlaying.covers[1])).toBe(reportCover.stored);
});
