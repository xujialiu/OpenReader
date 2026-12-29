import { createElement, useEffect, useMemo } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentId, LibraryEntry } from '../../src/core/document';
import { createFolderStore } from '../../src/core/folders';
import { WebDAVError } from '../../src/core/sync/webdav';
import { SELECTION_MESSAGE, type ReportedBlock } from '../../src/renderer/messages';
import type { ReaderBridge, ReaderBridgeOptions } from '../../src/renderer/reader-bridge';
import { configureConsent } from '../../src/app/consent';
import { purchases } from '../../src/app/purchase';
import { Player } from '../../src/app/player';
import type { LookupHandle } from '../../src/app/use-lookup';
import { ReadingHost, useHeldReading } from '../../src/app/reading-host';
import { ShellContext, type Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useLibrary } from '../../src/app/use-library';
import { useSync, type SyncDeps } from '../../src/app/use-sync';
import { standInPage, type StandInPage } from '../renderer/stand-in-page';

/**
 * A Reading paused by a Word Lookup, against one paused from Now Playing, with
 * the Player collapsed.
 *
 * A lookup keeps the Player collapsed and resumes just its own interruption
 * (#590). Like every stop it still writes the place and starts a sync (#155).
 *
 * Real: ReadingHost, ReadingView, useReading, useLookup, the reader bridge,
 * the playback engine, useSync and its Positions File transport, useLibrary.
 * Doubled: the WebView (the close tests run the real selection program), the
 * native audio graph, the Provider, the Library's disk, the WebDAV folder, the
 * Keychain, the Now Playing module and the view's child controls (the Player
 * and the lookup Drawer record their props). The clock is pinned.
 */
const world = vi.hoisted(() => ({
  page: null as ReaderBridgeOptions | null,
  bridge: null as ReaderBridge | null,
  web: null as StandInPage | null,
  appState: new Set<(state: string) => void>(),
  lookup: vi.fn(async () => ({ text: 'definition', source: 'fixture', pronunciations: [] })),
  audioLost: null as null | (() => void),
  audio: {
    handlers: null as null | { onPosition(p: number): void; onBufferEnded(id: string): void; onOutputLost(): void; onError(e: unknown): void },
    queue: [] as { id: string; utterance: number }[],
    serial: 0,
  },
  provider: { refuse: null as string | null },
  remote: null as null | ((intent: 'play' | 'pause') => void),
  player: null as null | { playing: boolean; collapsed: boolean; notes: { said: string }[]; onPlay(): void; onPause(): void; onCollapsed(collapsed: boolean): void },
  /** Whether the navigation bar is shown, as the host tells the Reader's screen (`HeldReading.chrome`). */
  bar: null as null | boolean,
  disk: { entries: [] as unknown[], folders: null as string | null },
  folder: { file: null as string | null, runs: [] as string[] },
  drawer: null as LookupHandle | null,
  onScreenChange: undefined as undefined | ((shown: boolean) => void),
}));

vi.mock('expo-file-system', () => ({}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: (_event: string, callback: (state: string) => void) => {
    world.appState.add(callback);
    return { remove() { world.appState.delete(callback); } };
  } },
  Platform: { OS: 'ios' }, StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text', View: 'View', useColorScheme: () => 'light',
}));
vi.mock('@react-navigation/native', () => ({ createNavigationContainerRef: () => ({}) }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View', useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }) }));
vi.mock('react-native-teleport', () => ({ Portal: ({ children }: { children: unknown }) => children, PortalHost: () => null }));
vi.mock('@epubjs-react-native/core', async () => {
  function injectJavascript(code: string) {
    const payload = /\((\{.*\})\); true;$/.exec(code);
    if (world.web && payload) {
      const message = JSON.parse(payload[1]);
      if (message.kind === 'lookup') world.web.send(message);
    }
  }
  return { ReaderProvider: (await import('react')).Fragment, Reader: () => null,
    useReader: () => ({ getMeta: () => ({}), toc: [], injectJavascript, changeTheme() {}, currentLocation: null }) };
});
vi.mock('../../src/renderer', async (original) => {
  const renderer = await original<typeof import('../../src/renderer')>();
  return {
    ...renderer,
    useReaderBridge(options: ReaderBridgeOptions) {
      world.page = options;
      world.bridge = renderer.useReaderBridge(options);
      return world.bridge;
    },
  };
});
// The native audio graph: it queues buffers, and the test ends them or loses the output.
vi.mock('../../src/playback/audio-graph', () => ({
  createAudioGraph: async (_first: unknown, handlers: NonNullable<typeof world.audio.handlers>) => {
    world.audio.handlers = handlers;
    return {
      sampleRate: 24000,
      prepare: async (clip: { utterance: number }) => ({ clip, samples: new Float32Array(2400), duration: 0.1 }),
      enqueue: (audio: { clip: { utterance: number }; duration: number }, gap: number, from = 0, to = audio.duration) => {
        const id = `b${world.audio.serial++}`;
        world.audio.queue.push({ id, utterance: audio.clip.utterance });
        return [{ bufferId: id, speech: to - from, gap, offset: from, duration: audio.duration }];
      },
      remove() {}, setRate() {}, resume() {}, pause() {}, clear() { world.audio.queue = []; }, dispose: async () => {},
    };
  },
}));
// The Provider: silence for every sentence, or a refusal for one.
vi.mock('../../src/offline/runtime', async () => {
  const { SynthesisError: Refusal } = await vi.importActual<typeof import('../../src/core/providers/errors')>('../../src/core/providers/errors');
  return {
    hasSavedVoice: () => false, inventoryReady: () => true, inventoryError: () => null, planOf: () => null, chapterProgress: () => new Map(),
    releaseProgress: () => {}, requestProgress: () => {}, requestInventory: async () => {}, useDownloads: () => 0, prioritizeRecheck: () => {}, setReadingPlays: () => {},
    offlineProvider: () => ({
      id: 'local', capabilities: { wordTimestamps: false }, listVoices: async () => [],
      synthesize: async (text: string) => {
        if (text === world.provider.refuse) throw new Refusal('network', 'local: the server did not answer');
        return { audio: 'pcm' as const, samples: new Uint8Array(4800), sampleRate: 24000 };
      },
    }),
  };
});
// Now Playing: the test presses its buttons through the handler the view gave.
vi.mock('../../src/now-playing', () => ({
  markPlayPending: () => () => {}, lockScreenPosition: () => {}, restateNowPlaying: () => {}, chapterOf: () => null,
  useNowPlaying: (now: { onIntent(intent: 'play' | 'pause'): void }) => { world.remote = now.onIntent; },
}));
// The Library's disk.
vi.mock('../../src/app/document-progress', () => ({ refreshReadingProgress() {} }));
vi.mock('../../src/app/library', () => ({
  thisDevice: () => 'iPhone-test0001',
  readLibrary: () => ({ entries: world.disk.entries, problems: [], ignored: [], frozen: false, note: null }),
  migrateDocumentIds: (loaded: { entries: unknown[] }) => ({ entries: loaded.entries, note: null }),
  writeLibrary: (entries: unknown[]) => { world.disk.entries = entries; },
}));
vi.mock('../../src/app/folder-storage', () => ({ openFolderStore: () => {
  let n = 0;
  return createFolderStore({ read: () => world.disk.folders, write: (text) => { world.disk.folders = text; }, id: () => `folder-${++n}` });
} }));
vi.mock('../../src/app/display-names', () => ({ displayNames: () => ({}), saveDisplayName: () => {} }));
vi.mock('../../src/app/document', () => ({
  identifyFile: async () => { throw new Error('not in this test'); },
  openDocument: async (entry: { id: string; format: string; title: string }) => ({ identity: { id: entry.id, format: entry.format }, title: entry.title, packageUri: 'file:///fixture/content.opf' }),
}));
vi.mock('../../src/keys/store', () => ({ readSyncPassword: async () => ({ outcome: 'absent' }) }));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
// The view's own children, which draw and decide nothing here.
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize: () => {} }));
vi.mock('../../src/app/saved-highlights', () => ({ SavedHighlights: ({ renderLookup }: { renderLookup(): unknown }) => renderLookup() }));
vi.mock('../../src/app/lookup-drawer', () => ({
  LookupDrawer: ({ lookup, onScreenChange }: { lookup: LookupHandle; onScreenChange?(shown: boolean): void }) => {
    world.drawer = lookup;
    world.onScreenChange = onScreenChange;
    return null;
  },
}));
vi.mock('../../src/translation/services', () => ({ lookup: world.lookup }));
vi.mock('../../src/translation/pronunciation-audio', () => ({ playPronunciation: async () => {},
  watchAudioLoss(lost: () => void) { world.audioLost = lost; return () => { world.audioLost = null; }; } }));
vi.mock('../../src/app/contents-sheet', () => ({ ContentsSheet: () => null }));
vi.mock('../../src/app/voice-sheet', () => ({ VoiceSheet: () => null }));
vi.mock('../../src/app/player', () => ({ Player: (props: NonNullable<typeof world.player>) => { world.player = props; return null; } }));
vi.mock('../../src/app/document-cover', () => ({ useDocumentCover: () => null }));
vi.mock('../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../src/app/use-voices', () => ({ useVoiceLists: () => ({ voicesOf: () => null, ask() {}, asking: () => false, noteOf: () => null }) }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: () => null }));
vi.mock('../../src/app/controls', () => ({ INK: { page: '#fff', quiet: '#888' } }));
vi.mock('../../src/app/text-styles', () => ({ TEXT: { subhead: {} } }));
vi.mock('../../src/app/walkthrough-harness', () => ({ hlog() {}, probeScript: () => '', statusLine: () => '', useHarnessCommands() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DOCUMENT = ('sha256:' + 'd'.repeat(64)) as DocumentId;
const SETTINGS: AppSettings = {
  ...DEFAULT_SETTINGS, lookup: { ...DEFAULT_SETTINGS.lookup, enabled: true, pauseReading: true }, provider: 'local', enabledProviders: ['local'], voice: 'af_bella',
  sync: { url: 'https://dav.example/openreader', username: 'owner', enabled: true },
};
const SENTENCES = ['Sentence one.', 'Sentence two.', 'Sentence three.', 'Sentence four.', 'Sentence five.', 'Sentence six.', 'Sentence seven.', 'Sentence eight.'];
/** How long each sentence is taken to last. The interval between two writes of the place to the Library is ten seconds (`reading-view.tsx`). */
const SENTENCE_MS = 4_000;

/** One section's Blocks as the page reports them, a sentence to a paragraph. */
function blocks(texts: readonly string[]): ReportedBlock[] {
  return texts.map((text, at) => ({
    id: `0.${at}`, text, role: 'paragraph' as const, section: 's0.xhtml', sectionIndex: 0, cfi: `epubcfi(/6/2[s0]!/4/${2 * (at + 1)})`,
  }));
}

/** The WebDAV folder: one file, kept as the last upload left it. */
const WEBDAV: SyncDeps = {
  client: () => ({
    check: async () => {},
    download: async () => { if (world.folder.file === null) throw new WebDAVError('not-found', 'no file', 404); return world.folder.file; },
    upload: async (_name: string, text: string) => { world.folder.file = text; },
  }),
  now: () => Date.now(),
};

/** The sentence the Positions File in the folder holds for the Document, or null. */
function inTheFolder(): string | null {
  if (world.folder.file === null) return null;
  const items = (JSON.parse(world.folder.file) as { items: { id: string; anchor: { exact: string } }[] }).items;
  return items.find((item) => item.id === DOCUMENT)?.anchor.exact ?? null;
}
/** The sentence the Library on disk holds for the Document, or null. */
function onDisk(): string | null {
  return (world.disk.entries as LibraryEntry[]).find((entry) => entry.id === DOCUMENT)?.position?.anchor.exact ?? null;
}

const shell = { sync: null as null | Shell['sync'] };
function Open() {
  const { show, current } = useHeldReading();
  const chrome = current?.chrome ?? null;
  useEffect(() => { world.bar = chrome; }, [chrome]);
  useEffect(() => { show(DOCUMENT); }, [show]);
  return null;
}
/** What `shell.tsx` holds for every screen: the Library, the sync transport and the settings, in the real context. */
function ShellProbe() {
  const library = useLibrary();
  const { sync, last } = useSync(SETTINGS, library, WEBDAV);
  useEffect(() => { shell.sync = sync; }, [sync]);
  const value = useMemo<Shell>(
    () => ({ settings: SETTINGS, setSettings() {}, library, secretsWritten: 0, secretRevisions: {}, noteSecretWritten() {}, sync, syncLast: last }),
    [library, sync, last],
  );
  useEffect(() => { if (last) world.folder.runs.push(last.trigger); }, [last]);
  return createElement(ShellContext.Provider, { value }, createElement(ReadingHost, null, createElement(Open)));
}

const settle = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
};

/**
 * The Document open, its one section reported, Play pressed, one sync run (the
 * shell's `background` moment, so that the Sync Folder holds a place before
 * the pause), and `heard` sentences heard since.
 */
async function reading(options: { sentences?: readonly string[]; heard: number }) {
  const sentences = options.sentences ?? SENTENCES;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(ShellProbe)); });
  await settle();
  await act(async () => { world.page!.onBlocks!(blocks(sentences), { index: 0, href: 's0.xhtml', spine: 1 }); });
  await settle();
  await act(async () => { world.player!.onPlay(); });
  await settle();
  // One sync moment early in the Reading, the one `shell.tsx` makes when the app goes to the background.
  await act(async () => { shell.sync!.poke('background'); });
  await settle();
  const hear = async () => {
    vi.setSystemTime(Date.now() + SENTENCE_MS);
    const front = world.audio.queue.shift();
    if (!front) throw new Error('nothing is queued to be heard');
    await act(async () => { world.audio.handlers!.onBufferEnded(front.id); });
    await settle();
  };
  for (let i = 0; i < options.heard; i++) await hear();
  world.folder.runs.length = 0;
  return { hear, playerMounted: () => tree.root.findAllByType(Player).length === 1, down: async () => { await act(async () => { tree.unmount(); }); } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 9, 11, 9, 0, 0) });
  world.web = null; world.bridge = null; world.drawer = null; world.lookup.mockClear();
  world.audioLost = null;
  world.page = null; world.remote = null; world.player = null; world.bar = null;
  world.audio.handlers = null; world.audio.queue = []; world.audio.serial = 0;
  world.provider.refuse = null;
  world.disk.folders = null;
  world.disk.entries = [{
    id: DOCUMENT, format: 'epub', publicationId: null, publicationIdSource: 'none', title: 'A novel', position: null,
    stamp: { at: 1, device: 'iPhone-test0001' },
  } satisfies LibraryEntry];
  world.folder.file = null; world.folder.runs = [];
});
afterEach(() => { vi.useRealTimers(); });

const state = () => `playing ${world.player!.playing} | collapsed ${world.player!.collapsed} | bar shown ${world.bar} | Library: ${onDisk()} | folder: ${inTheFolder()} | runs: ${JSON.stringify(world.folder.runs)}`;

describe('a Word Lookup pauses a Reading while the Player is collapsed', () => {
  /** Five sentences heard, the sixth being spoken, and the Player collapsed with its arrow. */
  async function collapsed() {
    const r = await reading({ heard: 5 });
    await act(async () => { world.player!.onCollapsed(true); });
    await settle();
    expect(world.player!.collapsed).toBe(true);
    expect(world.bar).toBe(false);
    return r;
  }
  it('control: the owner presses Pause in Now Playing', async () => {
    const r = await collapsed();
    await act(async () => { world.remote!('pause'); });
    await settle();
    console.log('Now Playing pause ->', state());
    expect.soft(world.player!.playing).toBe(false);
    expect.soft(world.player!.collapsed).toBe(false);
    expect.soft(world.bar).toBe(true);
    expect.soft(onDisk()).toBe('Sentence six.');
    expect.soft(world.folder.runs).toContain('pause');
    await r.down();
  });
  const select = async (text = 'word') => {
    await act(async () => { world.bridge!.readerProps.onWebViewMessage({ type: SELECTION_MESSAGE, text, multipleWords: false, selecting: true }); });
    await settle();
  };
  const close = async () => {
    await act(async () => { world.drawer!.close(); });
    await settle();
  };
  it('leaves an existing pause and the collapsed Player alone', async () => {
    const r = await reading({ heard: 1 });
    await act(async () => { world.player!.onPause(); world.player!.onCollapsed(true); });
    await select();
    await close();
    expect(world.player).toMatchObject({ playing: false, collapsed: true });
    expect(world.bar).toBe(false);
    await r.down();
  });
  it('keeps a single interruption across words with the Player open', async () => {
    const r = await reading({ heard: 1 });
    await select();
    await select('other');
    expect(world.player!.playing).toBe(false);
    await close();
    expect(world.player).toMatchObject({ playing: true, collapsed: false });
    await r.down();
  });
  it.each(['pause', 'background', 'output'] as const)('cancels a restart on %s', async reason => {
    const r = await collapsed();
    await select();
    await act(async () => {
      if (reason === 'pause') world.remote!('pause');
      if (reason === 'background') for (const change of world.appState) change('background');
      if (reason === 'output') world.audioLost!();
    });
    await close();
    expect(world.player!.playing).toBe(false);
    expect(world.audioLost).toBeNull();
    await r.down();
  });
  it('holds a Play still waiting for sync, even if the reply arrives before close', async () => {
    const r = await reading({ heard: 1 });
    await act(async () => { world.player!.onPause(); });
    await settle();
    await act(async () => {
      world.player!.onPlay();
      world.bridge!.readerProps.onWebViewMessage({ type: SELECTION_MESSAGE, text: 'word', multipleWords: false, selecting: true });
    });
    await settle();
    expect(world.player!.playing).toBe(false);
    await close();
    expect(world.player!.playing).toBe(true);
    await r.down();
  });
  it('does not bypass an outstanding Unlock check when the Drawer closes', async () => {
    const r = await reading({ heard: 1 });
    await act(async () => { world.player!.onPause(); });
    await settle();
    let resolve!: (allowed: boolean) => void;
    const check = new Promise<boolean>(done => { resolve = done; });
    const allowed = vi.spyOn(purchases, 'canStartSpeech').mockReturnValue(false);
    const ask = vi.spyOn(purchases, 'askForSpeech').mockReturnValue(check);
    try {
      await act(async () => { world.player!.onPlay(); });
      await settle();
      expect(ask).toHaveBeenCalledOnce();
      await select();
      await close();
      expect(ask).toHaveBeenCalledTimes(2);
      await act(async () => { resolve(false); });
      await settle();
      expect(world.player!.playing).toBe(false);
    } finally {
      ask.mockRestore();
      allowed.mockRestore();
      await r.down();
    }
  });
  it('keeps playing during selection with the switch off', async () => {
    SETTINGS.lookup.pauseReading = false;
    try {
      const r = await collapsed();
      await select();
      expect(world.player!.playing).toBe(true);
      expect(world.audioLost).toBeNull();
      await close();
      expect(world.player).toMatchObject({ playing: true, collapsed: true });
      expect(world.folder.runs).not.toContain('pause');
      await r.down();
    } finally { SETTINGS.lookup.pauseReading = true; }
  });
  it('drops the automatic restart after a later Play and Pause', async () => {
    const r = await collapsed();
    await select();
    await act(async () => { world.remote!('play'); });
    await settle();
    expect(world.player!.playing).toBe(true);
    await act(async () => { world.remote!('pause'); });
    await close();
    expect(world.player!.playing).toBe(false);
    await r.down();
  });
  it('a long-pressed word pauses the Reading and the Drawer is closed', async () => {
    const r = await collapsed();
    await select();
    expect(world.player).toMatchObject({ playing: false, collapsed: true });
    expect(world.bar).toBe(false);
    await close();
    expect(world.player).toMatchObject({ playing: true, collapsed: true });
    expect(world.bar).toBe(false);
    expect(world.audioLost).toBeNull();
    expect.soft(onDisk()).toBe('Sentence six.');
    expect.soft(world.folder.runs).toContain('pause');
    // The owner locks the phone with the Reader still open.
    await act(async () => { shell.sync!.poke('background'); });
    await settle();
    console.log('then the phone is locked ->', state());
    expect.soft(inTheFolder()).toBe('Sentence six.');
    await r.down();
  });
});

describe('a release already posted when Word Lookup closes (#578)', () => {
  it.each(['before close', 'with close', 'after close', 'after suspension'] as const)('restores the Player with the release delivered %s', async (order) => {
    configureConsent({ kept: () => true, keep() {}, ask: async () => true });
    const web = standInPage();
    world.web = web;
    const chapter = web.addSection(0, '<p>Sentence one.</p>');
    web.sweep();
    const r = await reading({ heard: 0 });
    try {
      await act(async () => { world.player!.onPause(); });
      const place = onDisk();
      const bridge = world.bridge!;
      const deliver = bridge.readerProps.onWebViewMessage;
      const choose = async () => {
        const start = web.posted.length;
        web.select(chapter, 'Sentence');
        const messages = web.posted.slice(start).filter(m => m.type === SELECTION_MESSAGE);
        expect(messages.map(m => m.selecting)).toEqual([true, false]);
        for (const message of messages) await act(async () => deliver(message));
        return messages[1];
      };
      expect(r.playerMounted()).toBe(true);
      const released = await choose();
      // A completed dictionary request does not prove the sheet is on screen.
      expect(world.drawer!.result?.text).toBe('definition');
      expect(r.playerMounted()).toBe(true);
      await act(async () => world.onScreenChange!(true));
      expect(r.playerMounted()).toBe(false);
      expect(world.lookup).toHaveBeenCalledOnce();
      // Replay the same settled message already on its way from the page.
      // Cancelling the page's release timer cannot recall it.
      if (order === 'after suspension') {
        world.web = null; // The page was suspended during the close.
        await act(async () => { world.appState.forEach(listener => listener('inactive')); });
        world.web = web;
        await act(async () => { world.appState.forEach(listener => listener('active')); });
        await act(async () => deliver(released));
      } else {
        if (order === 'before close') await act(async () => deliver(released));
        await act(async () => {
          world.drawer!.close();
          if (order === 'with close') deliver(released);
        });
        if (order === 'after close') await act(async () => deliver(released));
      }
      expect(chapter.selected).toBe('');
      expect(world.bar).toBe(true);
      expect.soft(r.playerMounted()).toBe(true);
      expect.soft(world.drawer!.selection).toBeNull();
      expect.soft(world.lookup).toHaveBeenCalledOnce();
      expect(world.player!.playing).toBe(false);
      expect(onDisk()).toBe(place);
      await act(async () => world.onScreenChange!(false));
      await choose();
      expect(world.lookup).toHaveBeenCalledTimes(2);
      expect(r.playerMounted()).toBe(true);
      await act(async () => world.onScreenChange!(true));
      expect(r.playerMounted()).toBe(false);
      await act(async () => world.onScreenChange!(false));
      expect(r.playerMounted()).toBe(true);
      await act(async () => world.drawer!.close());
      expect(r.playerMounted()).toBe(true);
    } finally {
      await r.down();
    }
  });
});
