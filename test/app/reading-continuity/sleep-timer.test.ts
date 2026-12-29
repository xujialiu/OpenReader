import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { contentsOf } from '../../../src/core/document/contents';
import type { ReportedBlock } from '../../../src/renderer/messages';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../src/app/settings';
import { useReading, type Reading } from '../../../src/app/use-reading';

/**
 * The Sleep Timer's request reaching the engine (#326): the Reading pauses by
 * itself at the end of the sentence being spoken, or of the chapter, says so
 * through `onSlept`, and the next Play reads on from the sentence after it.
 *
 * Real: `useReading`, the segmenter, `createPlaybackEngine`,
 * `src/playback/audio-graph.ts` and the Contents rule.
 *
 * Doubled as in `empty-end.test.ts`: the page, `react-native-audio-api` (a
 * queue whose buffers end when the test says so), the Provider, and
 * `react-native`'s `useColorScheme`, `src/now-playing`, `src/app/body-text-sizes`.
 */

interface FakeNode {
  queue: string[];
  onBufferEnded: ((e: { bufferId: string; isLastBufferInQueue: boolean }) => void) | null;
}

const world = vi.hoisted(() => ({
  nodes: [] as FakeNode[],
  nextBuffer: 0,
  synthesize: vi.fn(async (_text: string) => ({ audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 })),
  onAnchors: null as null | ((section: number, anchors: ReadonlyMap<string, number>) => void),
  onBlocks: null as null | ((blocks: readonly unknown[], section: { index: number; href: string; spine: number }) => void),
  /** The audio thread finishing every queued buffer, front first. */
  endAll() {
    const node = this.nodes[this.nodes.length - 1];
    for (let id = node?.queue.shift(); node && id !== undefined; id = node.queue.shift()) {
      node.onBufferEnded?.({ bufferId: id, isLastBufferInQueue: node.queue.length === 0 });
    }
  },
}));

vi.mock('react-native-audio-api', () => {
  class FakeBuffer {
    constructor(public channels: number, public length: number, public sampleRate: number) {}
    copyToChannel() {}
    getChannelData() { return new Float32Array(this.length); }
  }
  class AudioContext {
    sampleRate: number;
    destination = {};
    constructor(options: { sampleRate: number }) { this.sampleRate = options.sampleRate; }
    createBufferQueueSource() {
      const record: FakeNode = { queue: [], onBufferEnded: null };
      world.nodes.push(record);
      return {
        playbackRate: { value: 1 },
        onPositionChangedInterval: 0,
        set onPositionChanged(_cb: unknown) {},
        set onBufferEnded(cb: FakeNode['onBufferEnded']) { record.onBufferEnded = cb; },
        connect() {},
        disconnect() {},
        enqueueBuffer() { const id = String(++world.nextBuffer); record.queue.push(id); return id; },
        dequeueBuffer(id: string) { record.queue = record.queue.filter((queued) => queued !== id); },
        pause() {},
        stop() { record.queue = []; },
        node: { start() {} },
      };
    }
    createBuffer(channels: number, frames: number, hz: number) { return new FakeBuffer(channels, frames, hz); }
    async resume() {}
    async suspend() {}
    async close() {}
    decodeAudioData() { return Promise.resolve(new FakeBuffer(1, 2400, this.sampleRate)); }
  }
  const AudioManager = {
    setAudioSessionOptions() {},
    setAudioSessionActivity: () => Promise.resolve(),
    getDevicePreferredSampleRate: () => 48000,
    observeAudioInterruptions() {},
    addSystemEventListener: () => ({ remove() {} }),
  };
  return { AudioContext, AudioManager };
});
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('../../../src/renderer', async () => {
  const cursor = await vi.importActual<typeof import('../../../src/renderer/cursor')>('../../../src/renderer/cursor');
  return {
    ...cursor,
    useReaderBridge: (options: { onBlocks?: typeof world.onBlocks; onAnchors?: typeof world.onAnchors }) => {
      world.onAnchors = options.onAnchors ?? null;
      world.onBlocks = options.onBlocks ?? null;
      return {
        goTo() {}, goToSection() {}, prepareSection() {}, browse() {}, show() {},
        clock: { onClip() {}, onPosition() {} },
        setUtterances() {}, setInset() {}, setOpenPlayer() {}, setLinePosition() {}, setScrolling() {}, setBar() {},
        setAppearance() {}, setTheme() {}, resumeFollowing() {}, hold() {}, clear() {},
        returnToReading() {}, setFollowOnly() {}, setTapLock() {}, snapshot() {}, readerProps: {},
      };
    },
  };
});
vi.mock('../../../src/offline/runtime', () => ({
  hasSavedVoice: () => false,
  inventoryReady: () => true,
  offlineProvider: () => ({
    id: 'local',
    capabilities: { wordTimestamps: false },
    listVoices: async () => [],
    synthesize: world.synthesize,
  }),
}));
vi.mock('../../../src/now-playing', () => ({ lockScreenPosition: () => {}, restateNowPlaying: () => {} }));
vi.mock('../../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize: () => {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DOCUMENT = 'sha256:' + 'e'.repeat(64);
const READY: AppSettings = { ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella' };
const SPINE = 3;
const ROWS = contentsOf(
  [{ id: 'a', href: 's0.xhtml', label: 'One' }, { id: 'b', href: 's1.xhtml', label: 'Two' }, { id: 'c', href: 's2.xhtml', label: 'Three' }],
  ['s0.xhtml', 's1.xhtml', 's2.xhtml'],
).rows;

/** A section's Blocks as the page reports them: one paragraph per text. */
function blocks(section: number, texts: readonly string[]): ReportedBlock[] {
  return texts.map((text, at) => ({
    id: `${section}.${at}`, text, role: 'paragraph' as const, section: `s${section}.xhtml`, sectionIndex: section,
    cfi: `epubcfi(/6/${2 * (section + 1)}[s${section}]!/4/${2 * (at + 1)})`,
  }));
}

/** Three chapters of two sentences each, reported in order. */
async function open(sections = SPINE) {
  world.synthesize.mockClear();
  let reading!: Reading;
  const slept: number[] = [];
  let settings = READY;
  function Probe() {
    reading = useReading(settings, { hasKey: false, writtenAt: 0 }, null, DOCUMENT, undefined, undefined, () => slept.push(Date.now()));
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  const settle = async (ms = 0) => {
    if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const all = [
    ...blocks(0, ['First of one.', 'Second of one.']),
    ...blocks(1, ['First of two.', 'Second of two.']),
    ...blocks(2, ['First of three.', 'Second of three.']),
  ];
  const report = (section: number, reported = all.filter((block) => block.sectionIndex <= section)) =>
    act(async () => { world.onBlocks!(reported, { index: section, href: `s${section}.xhtml`, spine: SPINE }); await settle(); });
  for (let section = 0; section < sections; section++) await report(section);
  return {
    slept,
    report,
    changeVoice: () => act(async () => {
      settings = { ...READY, voice: 'replacement' };
      tree.update(createElement(Probe));
      await settle();
    }),
    seek: (at: number) => act(async () => { reading.seekTo(at); await settle(); }),
    voice: (voice: string, selected: () => void) => act(async () => { reading.chooseVoice('local', voice, selected); await settle(); }),
    play: (ms = 150) => act(async () => { reading.play(); await settle(ms); }),
    stopAt: (request: Parameters<Reading['stopAt']>[0]) => act(async () => { reading.stopAt(request); await settle(); }),
    /** The front buffer is heard to its end, and the 100 ms the engine adds between chapters passes. */
    async hearOne() {
      await act(async () => {
        const node = world.nodes[world.nodes.length - 1];
        const id = node?.queue.shift();
        if (node && id !== undefined) node.onBufferEnded?.({ bufferId: id, isLastBufferInQueue: node.queue.length === 0 });
        await settle(150);
      });
    },
    get status() { const s = reading.status; return { playing: s.playing, utterance: s.utterance, note: s.note }; },
    close: () => act(async () => { tree.unmount(); }),
  };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('the chapter Sleep Timer limits synthesis before a cue (#494)', () => {
  it.each(['before Play', 'during speech', 'after speech'] as const)('the next chapter reports %s', async (when) => {
    const book = await open(0);
    try {
      const here = blocks(0, ['Last.']);
      const next = [...here, ...blocks(1, ['Next.'])];
      await book.report(0, here);
      if (when === 'before Play') await book.report(1, next);
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.play();
      if (when === 'during speech') await book.report(1, next);
      await book.hearOne();
      if (when === 'after speech') {
        expect(book.status.note).toContain('waiting for more');
        await book.report(1, next);
      }
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Last.']);
      expect(book.status).toEqual({ playing: false, utterance: 0, note: null });
      expect(book.slept).toHaveLength(1);
      await book.play();
      expect(book.status).toEqual({ playing: true, utterance: 1, note: null });
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Last.', 'Next.']);
    } finally { await book.close(); }
  });

  it.each([false, true])('re-arms after a chapter stop (third chapter reports during restart: %s)', async (late) => {
    const book = await open(0);
    try {
      const first = blocks(0, ['First.']);
      const second = [...first, ...blocks(1, ['Second.'])];
      await book.report(0, first);
      await book.report(1, second);
      const third = [...second, ...blocks(2, ['Third.'])];
      if (!late) await book.report(2, third);
      for (let chapter = 0; chapter < 2; chapter++) {
        await book.stopAt({ kind: 'chapter', rows: ROWS });
        if (late && chapter === 1) {
          // Report before the engine's 100 ms section pause finishes.
          await book.play(0);
          await book.report(2, third);
          expect(book.status.playing).toBe(true);
          await act(async () => { await vi.advanceTimersByTimeAsync(150); });
        } else await book.play();
        expect(book.status).toMatchObject({ playing: true, utterance: chapter });
        await book.hearOne();
        expect(book.status).toEqual({ playing: false, utterance: chapter, note: null });
        expect(book.slept).toHaveLength(chapter + 1);
        expect(world.synthesize).toHaveBeenCalledTimes(chapter + 1);
      }
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['First.', 'Second.']);
    } finally { await book.close(); }
  });

  it.each(['late chapter', 'earlier report', 'Voice rebuild'])('starts a fresh chapter timer after a completed sentence, %s (#1041)', async change => {
    const book = await open(0);
    try {
      const first = blocks(1, ['Finished.']);
      const next = [...first, ...blocks(2, ['Fresh.', 'Last.'])];
      await book.report(1, first);
      if (change === 'earlier report') await book.report(2, next);
      await book.play();
      await book.stopAt({ kind: 'sentence' });
      await book.hearOne();
      expect(book.slept).toHaveLength(1);
      if (change === 'Voice rebuild') await book.changeVoice();
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.play(0);
      if (change === 'earlier report') await book.report(0, [...blocks(0, ['Earlier.']), ...next]);
      else await book.report(2, next);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      const start = change === 'earlier report' ? 2 : 1;
      expect(book.status).toEqual({ playing: true, utterance: start, note: null });
      expect(book.slept).toHaveLength(1);
      await book.hearOne();
      await book.hearOne();
      expect(book.status).toEqual({ playing: false, utterance: start + 1, note: null });
      expect(book.slept).toHaveLength(2);
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Finished.', 'Fresh.', 'Last.']);
    } finally { await book.close(); }
  });

  it('waits for the adjacent chapter and keeps the distant one beyond the new timer (#1041)', async () => {
    const book = await open(0);
    try {
      const first = blocks(0, ['Finished.']);
      const distant = blocks(2, ['Beyond.']);
      await book.report(0, first);
      await book.report(2, [...first, ...distant]);
      await book.play();
      await book.stopAt({ kind: 'sentence' });
      await book.hearOne();
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.play();
      expect(book.status).toMatchObject({ playing: true, utterance: 0 });
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Finished.']);
      await book.report(1, [...first, ...blocks(1, ['Middle.']), ...distant]);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(book.status).toEqual({ playing: true, utterance: 1, note: null });
      await book.hearOne();
      expect(book.status).toEqual({ playing: false, utterance: 1, note: null });
      expect(book.slept).toHaveLength(2);
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Finished.', 'Middle.']);
    } finally { await book.close(); }
  });

  it('consumes the request when an empty last section confirms the end', async () => {
    const book = await open(0);
    try {
      const here = blocks(1, ['Last.']);
      await book.report(1, here);
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.play();
      await book.hearOne();
      expect(book.status.note).toContain('waiting for more');
      await book.report(2, here);
      expect(book.slept).toHaveLength(1);
      expect(book.status).toEqual({ playing: false, utterance: 0, note: null });
      await book.play();
      expect(book.status.note).toContain('end of the book');
      expect(book.slept).toHaveLength(1);
    } finally { await book.close(); }
  });

  it('honours the line at a seek, including when an earlier section renumbers it', async () => {
    const book = await open(0);
    try {
      const here = blocks(1, ['First.', 'Continuing.', 'Still here.', 'More.', 'Last.']);
      const next = [...here, ...blocks(2, ['Next.'])];
      await book.report(1, here);
      await book.report(2, next);
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.play();
      await book.seek(4);
      expect(world.synthesize.mock.calls.map(([text]) => text)).toContain('Last.');
      expect(world.synthesize.mock.calls.map(([text]) => text)).not.toContain('Next.');
      await book.report(0, [...blocks(0, ['Earlier.']), ...next]);
      expect(world.synthesize.mock.calls.map(([text]) => text)).not.toContain('Next.');
      await book.hearOne();
      expect(book.status).toEqual({ playing: false, utterance: 5, note: null });
      expect(book.slept).toHaveLength(1);
    } finally { await book.close(); }
  });
});

describe('the Sleep Timer stops the Reading by itself', () => {
  it.each(['prepend', 'Voice', 'select again'] as const)('remembers a completed sentence across a reload: %s (#596)', async change => {
    const book = await open(0);
    try {
      const here = blocks(2, ['Here.', 'Next.']);
      await book.report(2, here);
      await book.play();
      await book.stopAt({ kind: 'sentence' });
      await book.hearOne();
      expect(book.slept).toHaveLength(1);
      if (change === 'Voice') await book.changeVoice();
      else {
        await book.report(1, [...blocks(1, ['Earlier.']), ...here]);
        if (change === 'select again') await book.seek(1);
      }
      expect(book.status).toMatchObject({ playing: false, utterance: change === 'Voice' ? 0 : 1 });
      await book.play();
      expect(book.status).toMatchObject({ playing: true, utterance: change === 'prepend' ? 2 : 1 });
      expect(world.nodes.at(-1)?.queue).toHaveLength(change === 'select again' ? 2 : 1);
    } finally { await book.close(); }
  });

  it('keeps the chapter stop when a pending Voice choice is cancelled (#506)', async () => {
    const book = await open(0);
    try {
      const rows = contentsOf(
        ['a', 'b'].map((id) => ({ id, href: `s0.xhtml#${id}`, label: id })),
        ['s0.xhtml', 's1.xhtml', 's2.xhtml'],
      ).rows;
      await act(async () => { world.onAnchors!(0, new Map([['a', 0], ['b', 2]])); });
      await book.report(0, blocks(0, ['First.', 'Last.', 'Next.', 'More.', 'Later.', 'Additional.']));
      await book.play();
      expect(world.nodes.at(-1)?.queue).toHaveLength(4);
      const selected = vi.fn();
      await book.voice('replacement', selected);
      expect(world.nodes.at(-1)?.queue).toHaveLength(2);
      await book.stopAt({ kind: 'chapter', rows });
      const asked = world.synthesize.mock.calls.length;
      await book.voice(READY.voice, selected);
      expect(world.nodes.at(-1)?.queue).toHaveLength(2);
      await book.hearOne();
      await book.hearOne();
      expect(book.status).toEqual({ playing: false, utterance: 1, note: null });
      expect(book.slept).toHaveLength(1);
      expect(world.synthesize).toHaveBeenCalledTimes(asked);
      await book.play();
      expect(book.status).toMatchObject({ playing: true, utterance: 2 });
      expect(world.synthesize.mock.calls.filter(([text]) => text === 'Next.')).toHaveLength(1);
      expect(selected).not.toHaveBeenCalled();
    } finally { await book.close(); }
  });

  it('at the end of the sentence being spoken, and Play reads on from the next', async () => {
    const book = await open();
    await book.play();
    expect(book.status).toMatchObject({ playing: true, utterance: 0 });
    await book.stopAt({ kind: 'sentence' });
    await book.hearOne();
    expect({ status: book.status, slept: book.slept.length }).toEqual({ status: { playing: false, utterance: 0, note: null }, slept: 1 });
    await book.play();
    expect(book.status).toMatchObject({ playing: true, utterance: 1 });
    await book.close();
  });

  it('at the end of the chapter, before the next chapter’s first sentence', async () => {
    const book = await open();
    await book.stopAt({ kind: 'chapter', rows: ROWS });
    await book.play();
    for (let turn = 0; turn < 6 && book.status.playing; turn++) await book.hearOne();
    expect({ status: book.status, slept: book.slept.length }).toEqual({ status: { playing: false, utterance: 1, note: null }, slept: 1 });
    await book.play();
    expect(book.status).toMatchObject({ playing: true, utterance: 2 });
    await book.close();
  });

  it.each([1, SPINE])('reuses the chapter walk on subsequent cues with %i sections reported (#457)', async (sections) => {
    const book = await open(sections);
    try {
      let reads = 0;
      const rows = ROWS.map((row) => ({ ...row, get target() { reads++; return row.target; } }));
      await book.play();
      await book.stopAt({ kind: 'chapter', rows });
      expect(reads).toBeGreaterThan(0);
      reads = 0;
      await book.hearOne();
      expect(book.status.utterance).toBe(1);
      expect(reads).toBe(0);
      if (sections === 1) {
        await book.report(1);
        expect(reads).toBeGreaterThan(0);
      }
      await book.hearOne();
      expect(book.status).toMatchObject({ playing: false, utterance: 1 });
      expect(book.slept).toHaveLength(1);
    } finally {
      await book.close();
    }
  });

  it('extends a known stop when a new paragraph arrives in the chapter (#457)', async () => {
    const book = await open();
    try {
      await book.play();
      await book.stopAt({ kind: 'chapter', rows: ROWS });
      await book.report(0, [
        ...blocks(0, ['First of one.', 'Second of one.', 'Third of one.']),
        ...blocks(1, ['First of two.', 'Second of two.']),
        ...blocks(2, ['First of three.', 'Second of three.']),
      ]);
      for (let i = 0; i < 3; i++) await book.hearOne();
      expect(book.status).toMatchObject({ playing: false, utterance: 2 });
      expect(book.slept).toHaveLength(1);
    } finally {
      await book.close();
    }
  });

  it('moves a queued stop when only a fragment position changes (#457)', async () => {
    const book = await open();
    try {
      const rows = contentsOf(
        ['a', 'b'].map((id) => ({ id, href: `s0.xhtml#${id}`, label: id })),
        ['s0.xhtml', 's1.xhtml', 's2.xhtml'],
      ).rows;
      const place = (block: number) => act(async () => { world.onAnchors!(0, new Map([['a', 0], ['b', block]])); });
      await place(2);
      await book.play();
      await book.stopAt({ kind: 'chapter', rows });
      await place(1);
      await book.hearOne();
      expect(book.status).toMatchObject({ playing: false, utterance: 0 });
      expect(book.slept).toHaveLength(1);
    } finally {
      await book.close();
    }
  });

  it('once: after it, the Reading reads on through the next chapter', async () => {
    const book = await open();
    await book.stopAt({ kind: 'chapter', rows: ROWS });
    await book.play();
    for (let turn = 0; turn < 6 && book.status.playing; turn++) await book.hearOne();
    await book.play();
    // Sentences 2, 3 and 4 heard: past the end of chapter Two, at sentence 3, into Three.
    for (let turn = 0; turn < 3; turn++) await book.hearOne();
    expect({ status: book.status, slept: book.slept.length }).toMatchObject({ status: { playing: true, utterance: 5 }, slept: 1 });
    await book.close();
  });

  it('not when the request is taken back', async () => {
    const book = await open();
    await book.stopAt({ kind: 'chapter', rows: ROWS });
    await book.play();
    await book.stopAt(null);
    for (let turn = 0; turn < 3; turn++) await book.hearOne();
    expect({ status: book.status, slept: book.slept.length }).toMatchObject({ status: { playing: true, utterance: 3 }, slept: 0 });
    await book.close();
  });
});
