import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { PROBLEM_MESSAGE, type ProblemMessage, type ReportedBlock } from '../../../src/renderer/messages';
import { createLocator, readingPlaceAt } from '../../../src/core/document';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../src/app/settings';
import { useReading, type Reading } from '../../../src/app/use-reading';

/**
 * The last section of a Document holds no text and reports after the last
 * sentence has been spoken.
 *
 * Real: `useReading`, the segmenter, `createPlaybackEngine` and
 * `src/playback/audio-graph.ts`.
 *
 * Doubled:
 * - the page (`useReaderBridge`): the test calls `onBlocks` itself, with what
 *   `reader-bridge.ts` hands over for a section's first report (every Block
 *   reported so far, and that section's index);
 * - `react-native-audio-api`: a queue whose buffers end when the test says so;
 * - the Provider: answers every sentence with 0.1 s of silence;
 * - `react-native`'s `useColorScheme`, `src/now-playing`, `src/app/body-text-sizes`.
 */

interface FakeNode {
  queue: string[];
  onBufferEnded: ((e: { bufferId: string; isLastBufferInQueue: boolean }) => void) | null;
}

const world = vi.hoisted(() => ({
  nodes: [] as FakeNode[],
  nextBuffer: 0,
  routeChange: null as null | ((event: { reason: string }) => void),
  prepareSection: vi.fn<(section: number) => void>(),
  synthesize: vi.fn(async (_text: string, _options: { voice: string }) => ({ audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 })),
  onProblem: null as null | ((problem: ProblemMessage) => void),
  onTextError: null as null | ((section: number, detail: string) => void),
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
    addSystemEventListener(event: string, listener: NonNullable<typeof world.routeChange>) {
      if (event === 'routeChange') world.routeChange = listener;
      return { remove() {} };
    },
  };
  return { AudioContext, AudioManager };
});
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('../../../src/renderer', async () => {
  const cursor = await vi.importActual<typeof import('../../../src/renderer/cursor')>('../../../src/renderer/cursor');
  return {
    ...cursor,
    useReaderBridge: (options: { onBlocks?: typeof world.onBlocks; onTextError?: typeof world.onTextError; onProblem?: typeof world.onProblem }) => {
      world.onProblem = options.onProblem ?? null;
      world.onTextError = options.onTextError ?? null;
      world.onBlocks = options.onBlocks ?? null;
      return {
        goTo() {}, goToSection() {}, prepareSection: world.prepareSection, browse() {}, show() {},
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

const DOCUMENT = 'sha256:' + 'f'.repeat(64);
const READY: AppSettings = { ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella' };
const WAITING = 'waiting for more of it';
const ENDED = 'The reading has stopped at the end of the book.';

/** A section's Blocks as the page reports them: one paragraph per text. */
function blocks(section: number, texts: readonly string[]): ReportedBlock[] {
  return texts.map((text, at) => ({
    id: `${section}.${at}`, text, role: 'paragraph' as const, section: `s${section}.xhtml`, sectionIndex: section,
    cfi: `epubcfi(/6/${2 * (section + 1)}[s${section}]!/4/${2 * (at + 1)})`,
  }));
}

async function open(spine = 2, settings = READY) {
  world.prepareSection.mockClear();
  world.synthesize.mockClear();
  let reading!: Reading;
  function Probe() {
    reading = useReading(settings, { hasKey: false, writtenAt: 0 }, null, DOCUMENT);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  const settle = async (ms = 0) => {
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const text = () => blocks(0, ['First paragraph.', 'Second paragraph.']);
  return {
    /** The page reports spine item `section` for the first time: every Block so far, and that section's index. */
    report: (all: readonly ReportedBlock[], section: number) =>
      act(async () => { world.onBlocks!(all, { index: section, href: `s${section}.xhtml`, spine }); await settle(); }),
    text,
    changeVoice: () => act(async () => {
      settings = { ...settings, voice: 'replacement' };
      tree.update(createElement(Probe));
      await settle();
    }),
    get reading() { return reading; },
    press: (action: (r: Reading) => void) => act(async () => { action(reading); await settle(); }),
    play: () => act(async () => { reading.play(); await settle(); }),
    pause: () => act(async () => { reading.pause(); await settle(); }),
    /** Both sentences are heard to their end, and a moment passes. */
    async hearAll() {
      for (let turn = 0; turn < 2; turn++) await act(async () => { world.endAll(); await settle(); });
      await act(async () => { await settle(50); });
    },
    wait: (ms: number) => act(async () => { await settle(ms); }),
    get status() { const s = reading.status; return { playing: s.playing, buffering: s.buffering, utterance: s.utterance, note: s.note }; },
    close: () => act(async () => { tree.unmount(); }),
  };
}

describe('Pause while the first engine is being built (#610)', () => {
  it.each([false, true])('waits for another Play before synthesis, with a paused seek: %s', async move => {
    const book = await open(1);
    try {
      await book.report(blocks(0, move ? ['First.', 'Second.'] : ['First.']), 0);
      await book.press(r => {
        r.play();
        r.pause();
        if (move) r.seekTo(1);
      });
      expect(book.status).toMatchObject({ playing: false, buffering: false });
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.play();
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual([move ? 'Second.' : 'First.']);
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: move ? 1 : 0 });
    } finally { await book.close(); }
  });

  it('honours an immediate second Play while the build settles', async () => {
    const book = await open(1);
    try {
      await book.report(blocks(0, ['First.']), 0);
      await book.press(r => {
        r.play();
        r.pause();
        queueMicrotask(() => r.play());
      });
      expect(world.synthesize).toHaveBeenCalledTimes(1);
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: 0 });
    } finally { await book.close(); }
  });
});

describe('the refusal shown at a stop (#532)', () => {
  it.each([0, 1])('keeps the first missing sentence’s failure when request %i answers first', async (first) => {
    const book = await open(1);
    try {
      const reject: ((error: Error) => void)[] = [];
      for (let i = 0; i < 2; i++) {
        world.synthesize.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject.push(fail); }));
      }
      await book.report(book.text(), 0);
      await book.play();
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['First paragraph.', 'Second paragraph.']);
      await book.press(() => reject[first]!(new Error(`Failure ${first}`)));
      const stopped = { playing: false, utterance: 0, note: 'Failure 0' };
      if (first === 0) expect(book.status).toMatchObject(stopped);
      await book.press(() => reject[1 - first]!(new Error(`Failure ${1 - first}`)));
      expect(book.status).toMatchObject(stopped);

      await book.play();
      expect(book.status).toMatchObject({ playing: true, utterance: 0, note: null });
      expect(world.synthesize.mock.calls.slice(2).map(([text]) => text)).toEqual(['First paragraph.', 'Second paragraph.']);
    } finally { await book.close(); }
  });
});

it.each(['switch', 'late refusal', 'seek', 'cancel', 'newer note'])('retires only the obsolete Clip refusal after %s (#1062)', async action => {
  const book = await open(1);
  const second = Promise.withResolvers<never>();
  const selected = vi.fn();
  try {
    world.synthesize.mockResolvedValueOnce({ audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 })
      .mockImplementationOnce(() => second.promise);
    await book.report(blocks(0, ['First.', 'Refused.', 'Third.']), 0);
    await book.play();
    const choose = () => book.press(r => r.chooseVoice('local', 'replacement', selected));
    if (action === 'late refusal') await choose();
    await book.press(() => second.reject(new Error('Old Voice failed.')));
    if (action !== 'late refusal') expect(book.status.note).toBe('Old Voice failed.');
    if (action === 'newer note') {
      await book.press(() => world.onProblem!({ type: PROBLEM_MESSAGE, utterance: 0, detail: 'Missing range.' }));
    }
    if (action === 'seek') await book.press(r => r.skip('next-sentence'));
    else {
      if (action !== 'late refusal') await choose();
      if (action === 'cancel') await book.press(r => r.chooseVoice('local', READY.voice, selected));
      const node = world.nodes.at(-1)!;
      await book.press(() => node.onBufferEnded!({ bufferId: node.queue.shift()!, isLastBufferInQueue: !node.queue.length }));
    }
    if (action === 'cancel') {
      expect(book.status).toMatchObject({ playing: false, utterance: 1, note: 'Old Voice failed.' });
      expect(selected).not.toHaveBeenCalled();
    } else {
      if (action !== 'seek') expect(selected).toHaveBeenCalledOnce();
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: 1 });
      if (action === 'newer note') expect(book.status.note).toContain('Missing range.');
      else expect(book.status.note).toBeNull();
    }
  } finally { await book.close(); }
});

it('releases a stopped Voice’s refusal on a paused Voice change (#1062)', async () => {
  const book = await open(1);
  try {
    world.synthesize.mockRejectedValueOnce(new Error('Unavailable Voice.'));
    await book.report(blocks(0, ['First.']), 0);
    await book.play();
    expect(book.status).toMatchObject({ playing: false, note: 'Unavailable Voice.' });
    await book.changeVoice();
    expect(book.status).toMatchObject({ playing: false, note: null });
    expect(world.synthesize).toHaveBeenCalledOnce();
  } finally { await book.close(); }
});

it.each(['Word Lookup', 'earlier section', 'changed text'])('preserves only the same refusal through %s (#1072)', async action => {
  const book = await open(2);
  try {
    const here = blocks(1, ['First.', 'Missing.']);
    world.synthesize.mockResolvedValueOnce({ audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 })
      .mockRejectedValueOnce(new Error('Missing response.'));
    await book.report(here, 1);
    await book.play();
    expect(book.status).toMatchObject({ playing: true, utterance: 0, note: 'Missing response.' });
    if (action === 'Word Lookup') {
      let resume: (() => void) | undefined;
      await book.press(r => { resume = r.pauseForSelection(r.carryOn); });
      expect(book.status.playing).toBe(false);
      await book.press(() => resume!());
    } else if (action === 'earlier section') await book.report([...blocks(0, ['Earlier.']), ...here], 0);
    else await book.report(blocks(1, ['First.', 'Changed.']), 1);
    const requests = () => world.synthesize.mock.calls.map(([text]) => text);
    if (action === 'changed text') {
      expect(requests()).toEqual(['First.', 'Missing.', 'Changed.']);
      expect(book.status).toMatchObject({ playing: true, note: null });
      return;
    }
    expect(requests()).toEqual(['First.', 'Missing.']);
    expect(book.status).toMatchObject({ playing: true, note: 'Missing response.' });
    await book.hearAll();
    const utterance = action === 'earlier section' ? 2 : 1;
    expect(book.status).toEqual({ playing: false, buffering: false, utterance, note: 'Missing response.' });
    await book.play();
    expect(requests()).toEqual(['First.', 'Missing.', 'Missing.']);
    expect(book.status).toEqual({ playing: true, buffering: false, utterance, note: null });
  } finally { await book.close(); }
});

it.each(['refusal', 'success', 'changed text'])('tracks a late %s across a renumbering during Word Lookup (#1072)', async result => {
  const book = await open(2);
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof world.synthesize>>>();
  const clip = { audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 };
  try {
    const here = blocks(1, ['First.', 'Missing.']);
    world.synthesize.mockResolvedValueOnce(clip).mockImplementationOnce(() => reply.promise);
    await book.report(here, 1);
    await book.play();
    let resume: (() => void) | undefined;
    await book.press(r => { resume = r.pauseForSelection(r.carryOn); });
    const next = result === 'changed text' ? blocks(1, ['First.', 'Replacement.']) : here;
    await book.report([...blocks(0, ['Earlier.']), ...next], 0);
    await book.press(() => {
      if (result === 'success') reply.resolve(clip);
      else reply.reject(new Error('Missing response.'));
    });
    const requests = () => world.synthesize.mock.calls.map(([text]) => text);
    expect(requests()).toEqual(['First.', 'Missing.']);
    await book.press(() => resume!());
    expect(requests()).toEqual(result === 'changed text' ? ['First.', 'Missing.', 'Replacement.'] : ['First.', 'Missing.']);
    expect(book.status).toMatchObject({ playing: true, utterance: 1, note: result === 'refusal' ? 'Missing response.' : null });
    await book.hearAll();
    if (result === 'refusal') {
      expect(book.status).toEqual({ playing: false, buffering: false, utterance: 2, note: 'Missing response.' });
      await book.play();
      expect(requests()).toEqual(['First.', 'Missing.', 'Missing.']);
      expect(book.status).toEqual({ playing: true, buffering: false, utterance: 2, note: null });
    } else expect(book.status).toMatchObject({ playing: false, utterance: 2, note: expect.stringContaining(ENDED) });
  } finally { await book.close(); }
});

it.each(['refusal', 'success', 'cancel', 'changed text', 'already queued'])('tracks a pending Voice through Word Lookup and a renumbering, %s (#1072)', async result => {
  const book = await open(2);
  const selected = vi.fn();
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof world.synthesize>>>();
  const requests = () => world.synthesize.mock.calls.filter(([, options]) => options.voice === 'replacement').map(([text]) => text);
  try {
    const here = blocks(1, ['First.', 'Following.']);
    await book.report(here, 1);
    await book.play();
    if (result === 'already queued') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    else world.synthesize.mockImplementationOnce(() => reply.promise);
    await book.press(r => r.chooseVoice('local', 'replacement', selected));
    expect(requests()).toEqual(['Following.']);
    let resume: (() => void) | undefined;
    await book.press(r => { resume = r.pauseForSelection(r.carryOn); });
    const next = result === 'changed text' ? blocks(1, ['First.', 'Revised.']) : here;
    await book.report([...blocks(0, ['Earlier.']), ...next], 0);
    if (result === 'cancel') await book.press(r => r.chooseVoice('local', READY.voice, selected));
    if (result === 'already queued') {
      await book.press(() => vi.advanceTimersByTime(121_000));
      vi.useRealTimers();
    } else await book.press(() => {
      if (result === 'success') reply.resolve({ audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 });
      else reply.reject(new Error('Payment required.'));
    });
    expect(book.status.playing).toBe(false);
    await book.press(() => resume!());
    expect(requests()).toEqual(result === 'changed text' ? ['Following.', 'Revised.'] : ['Following.']);
    expect(book.reading.status.voiceError).toBe(result === 'refusal' ? 'Payment required.' : null);
    expect(selected).not.toHaveBeenCalled();
    await book.hearAll();
    expect(book.reading.status.pendingVoice).toBeNull();
    expect(selected).toHaveBeenCalledTimes(result === 'refusal' || result === 'cancel' ? 0 : 1);
    expect(book.status).toMatchObject({ playing: false, utterance: 2, note: expect.stringContaining(ENDED) });
  } finally { vi.useRealTimers(); await book.close(); }
});

it('stays stopped if the first Clip fails during Word Lookup (#1072)', async () => {
  const book = await open(1);
  const first = Promise.withResolvers<never>();
  try {
    world.synthesize.mockImplementationOnce(() => first.promise);
    await book.report(blocks(0, ['Missing.']), 0);
    await book.play();
    expect(book.status).toMatchObject({ playing: true, buffering: true });
    await book.pause();
    await book.press(() => first.reject(new Error('Missing response.')));
    await book.press(r => r.carryOn());
    expect(world.synthesize).toHaveBeenCalledOnce();
    expect(book.status).toEqual({ playing: false, buffering: false, utterance: 0, note: 'Missing response.' });
    await book.play();
    expect(world.synthesize).toHaveBeenCalledTimes(2);
    expect(book.status).toEqual({ playing: true, buffering: false, utterance: 0, note: null });
  } finally { await book.close(); }
});

describe('Play before the chosen Contents start arrives (#623)', () => {
  it.each([true, false])('waits for a newer Sync position across a Voice change, old report first=%s (#892)', async oldFirst => {
    const book = await open(3);
    try {
      const first = blocks(0, ['Opening.']);
      const stale = blocks(1, ['Previous choice.']);
      const adopted = blocks(2, ['Desktop.']);
      const place = readingPlaceAt(createLocator('epub', adopted[0].cfi), adopted[0].text, 0, adopted[0].text.length);
      await book.report(first, 0);
      await book.press(r => r.goToSection(1));
      await book.changeVoice();
      await book.press(r => { r.resumeAt(place); r.play(); });
      if (oldFirst) await book.report([...first, ...stale], 1);
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.report([...first, ...(oldFirst ? stale : []), ...adopted], 2);
      if (!oldFirst) await book.report([...first, ...stale, ...adopted], 1);
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Desktop.']);
      expect(book.reading.readingPosition()).toBeNull();
    } finally { await book.close(); }
  });

  it.each(['already empty', 'reports empty', 'building', 'known next'] as const)('sends only the chosen start when the engine or page is late (%s)', async order => {
    const book = await open(3);
    try {
      const earlier = blocks(0, ['Earlier.']);
      const next = [...earlier, ...blocks(2, ['Later.'])];
      await book.report(earlier, 0);
      if (order === 'building') {
        await book.press(r => { r.play(); r.goToSection(1); });
      } else {
        if (order === 'already empty') await book.report(earlier, 1);
        await book.press(r => r.goToSection(1));
        if (order !== 'already empty') await book.report(earlier, 1);
        if (order === 'known next') await book.report(next, 2);
        expect(world.synthesize).not.toHaveBeenCalled();
        await book.play();
      }
      if (order !== 'known next') {
        expect(world.synthesize).not.toHaveBeenCalled();
        if (order === 'building') await book.report(earlier, 1);
        await book.report(next, 2);
      }
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Later.']);
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Later.');
    } finally { await book.close(); }
  });

  it('stays stopped when an empty final row has already reported', async () => {
    const book = await open(2);
    try {
      const earlier = blocks(0, ['Earlier.']);
      await book.report(earlier, 0);
      await book.report(earlier, 1);
      await book.press(r => r.goToSection(1));
      await book.play();
      await book.play();
      expect(book.status).toMatchObject({ playing: false, buffering: false });
      expect(book.status.note).toContain('Nothing after this point');
      expect(world.synthesize).not.toHaveBeenCalled();
    } finally { await book.close(); }
  });

  it.each(['text', 'empty', 'Pause'] as const)('holds speech for the selected section: %s', async action => {
    const book = await open(4);
    try {
      const earlier = blocks(0, ['Earlier.']);
      const prefix = [...earlier, ...blocks(1, ['Unrelated.'])];
      await book.report(earlier, 0);
      await book.press(r => r.goToSection(2));
      await book.play();
      await book.report(prefix, 1);
      expect(world.synthesize).not.toHaveBeenCalled();
      expect(book.reading.readingPosition()).toBeNull();
      if (action === 'Pause') await book.pause();
      if (action === 'empty') await book.report(prefix, 2);
      const target = action === 'empty' ? 3 : 2;
      await book.report([...prefix, ...blocks(target, ['Chosen.'])], target);
      if (action === 'Pause') {
        expect(world.synthesize).not.toHaveBeenCalled();
        await book.play();
      }
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Chosen.']);
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Chosen.');
    } finally { await book.close(); }
  });
});

it.each(['browse', 'failure', 'pause', 'browse during Play'] as const)('preserves a completed sentence after a pending Skip ends via %s (#932)', async how => {
  const book = await open(2);
  try {
    const here = blocks(1, ['Here.', 'Next.']);
    await book.report(here, 1);
    await book.press(r => r.stopAt({ kind: 'sentence' }));
    await book.play();
    await book.hearAll();
    expect(book.status).toMatchObject({ utterance: 0, playing: false });
    await book.press(r => r.skip('previous-sentence'));
    expect(world.prepareSection).toHaveBeenCalledWith(0);
    if (how === 'failure') await book.press(() => world.onTextError!(0, 'timeout'));
    if (how === 'browse') await book.press(r => r.goToSection(1));
    if (how === 'pause') { await book.play(); await book.pause(); }
    if (how === 'browse during Play') {
      await book.play();
      await book.press(r => r.goToSection(1));
    } else await book.play();
    expect(book.status).toMatchObject({ utterance: 1, playing: true });
    expect(world.nodes.at(-1)?.queue).toHaveLength(1);
  } finally { await book.close(); }
});

it.each(['same Voice', 'new Voice', 'Document end'])('keeps completion when Sync cancels Previous at its origin, %s (#932)', async scenario => {
  const book = await open(2);
  try {
    const end = scenario === 'Document end';
    const here = blocks(1, end ? ['Here.'] : ['Here.', 'Next.']);
    await book.report(here, 1);
    if (!end) await book.press(r => r.stopAt({ kind: 'sentence' }));
    await book.play();
    await book.hearAll();
    expect(book.status).toMatchObject({ playing: false, utterance: 0 });
    const adopted = book.reading.readingPosition()!;
    await book.press(r => r.skip('previous-sentence'));
    expect(world.prepareSection).toHaveBeenCalledWith(0);
    if (scenario === 'new Voice') await book.changeVoice();
    world.synthesize.mockClear();
    await book.press(r => r.resumeAt(adopted));
    expect(book.reading.readingPosition()).toBeNull();
    await book.play();
    expect(book.status).toMatchObject({ playing: !end, utterance: end ? 0 : 1 });
    expect(world.nodes.at(-1)?.queue).toHaveLength(end ? 0 : 1);
    expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(end ? [] : ['Next.']);
  } finally { await book.close(); }
});

it('keeps the Document end after Previous fails (#932)', async () => {
  const book = await open(2);
  try {
    await book.report(blocks(1, ['Final.']), 1);
    await book.play();
    await book.hearAll();
    expect(book.status.note).toContain(ENDED);
    await book.press(r => r.skip('previous-sentence'));
    await book.press(() => world.onTextError!(0, 'timeout'));
    await book.play();
    expect(book.status).toMatchObject({ playing: false, buffering: false });
    expect(book.status.note).toContain(ENDED);
    expect(world.nodes.at(-1)?.queue).toHaveLength(0);
  } finally { await book.close(); }
});

describe('completed text survives a Reading reload (#788)', () => {
  it('waits for Previous after a Voice rebuild at the end', async () => {
    const book = await open(2);
    try {
      const here = blocks(1, ['Final.']);
      await book.report(here, 1);
      await book.play();
      await book.hearAll();
      await book.press(r => r.skip('previous-sentence'));
      await book.changeVoice();
      await book.play();
      expect(book.status).toMatchObject({ playing: true, buffering: true });
      expect(world.synthesize).toHaveBeenCalledTimes(1);
      await book.report([...blocks(0, ['Earlier.']), ...here], 0);
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: 0 });
      expect(world.synthesize.mock.calls[1]?.[0]).toBe('Earlier.');
    } finally { await book.close(); }
  });

  it('keeps waiting when a section before the completed sentence reports', async () => {
    const book = await open(3);
    try {
      const here = blocks(1, ['Middle.']);
      await book.report(here, 1);
      await book.play();
      await book.hearAll();
      expect(book.status.note).toContain(WAITING);
      const more = [...blocks(0, ['Earlier.']), ...here];
      await book.report(more, 0);
      expect(book.status).toMatchObject({ playing: true, buffering: true, utterance: 1 });
      expect(book.status.note).toContain(WAITING);
      expect(world.nodes.at(-1)?.queue).toHaveLength(0);
      await book.report([...more, ...blocks(2, ['Last.'])], 2);
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: 2, note: null });
      expect(world.nodes.at(-1)?.queue).toHaveLength(1);
      expect(world.synthesize.mock.calls.map(([text]) => text)).toEqual(['Middle.', 'Last.']);
    } finally { await book.close(); }
  });

  it.each(['prepend', 'Voice'] as const)('keeps the Document end until an explicit move after a %s change', async change => {
    const book = await open(2);
    try {
      const here = blocks(1, ['Final.']);
      await book.report(here, 1);
      await book.play();
      await book.hearAll();
      expect(book.status.note).toContain(ENDED);
      if (change === 'prepend') await book.report([...blocks(0, ['Earlier.']), ...here], 0);
      else await book.changeVoice();
      await book.play();
      expect(book.status).toMatchObject({ playing: false, buffering: false });
      expect(book.status.note).toContain(ENDED);
      expect(world.synthesize).toHaveBeenCalledTimes(1);
      await book.press(r => r.seekTo(change === 'prepend' ? 1 : 0));
      await book.play();
      expect(book.status).toMatchObject({ playing: true, buffering: false, note: null });
      expect(world.nodes.at(-1)?.queue).toHaveLength(1);
    } finally { await book.close(); }
  });
});

describe('the last readable text disappears (#1032)', () => {
  it.each(['playing', 'paused', 'waiting for the first Clip'])('retires the old text while %s', async state => {
    const book = await open(1);
    const first = Promise.withResolvers<void>();
    try {
      if (state === 'waiting for the first Clip') {
        world.synthesize.mockImplementationOnce(async () => {
          await first.promise;
          return { audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24000 };
        });
      }
      await book.report(book.text(), 0);
      await book.play();
      if (state === 'paused') await book.pause();
      const source = world.nodes.at(-1);
      if (state !== 'waiting for the first Clip') expect(source?.queue).toHaveLength(2);
      await book.report([], 0);
      await book.press(() => first.resolve());
      expect(book.reading.status).toMatchObject({
        known: 0, playing: false, buffering: false, utterance: null, section: null, block: null,
      });
      if (state !== 'waiting for the first Clip') expect(source?.queue).toHaveLength(0);
      await book.play();
      expect(book.status).toMatchObject({ playing: false, buffering: false, utterance: null });
      expect(book.status.note).toContain('nothing here that can be read aloud');
      await book.report(blocks(0, ['Replacement.']), 0);
      await book.play();
      expect(book.status).toMatchObject({ playing: true, buffering: false, utterance: 0 });
      expect(world.synthesize).toHaveBeenLastCalledWith('Replacement.', expect.anything());
    } finally {
      first.resolve();
      await book.close();
    }
  });
});

describe('the last spine item holds no text', () => {
  it('reporting after the last sentence was spoken: the Reading stops at the end of the book', async () => {
    const book = await open();
    await book.report(book.text(), 0);
    await book.play();
    await book.hearAll();
    expect(book.status.note).toContain(WAITING);

    // The last spine item is laid out and holds no text: the same Blocks, under its index.
    await book.report(book.text(), 1);
    await book.wait(500);
    expect(book.status.playing).toBe(false);
    expect(book.status.note).toContain(ENDED);
    await book.close();
  });

  it('control: reporting before the last sentence was spoken, the Reading stops at the end of the book', async () => {
    const book = await open();
    await book.report(book.text(), 0);
    await book.report(book.text(), 1);
    await book.play();
    await book.hearAll();
    expect(book.status.playing).toBe(false);
    expect(book.status.note).toContain(ENDED);
    await book.close();
  });

  it('control: a last spine item with text, reporting late, is read and then the Reading stops at the end of the book', async () => {
    const book = await open();
    await book.report(book.text(), 0);
    await book.play();
    await book.hearAll();
    expect(book.status.note).toContain(WAITING);

    await book.report([...book.text(), ...blocks(1, ['Third paragraph.'])], 1);
    for (let turn = 0; turn < 40 && book.status.playing; turn++) await book.hearAll();
    expect(book.status).toMatchObject({ playing: false, utterance: 2 });
    expect(book.status.note).toContain(ENDED);
    await book.close();
  });

  it('a repeated empty last-section report does not restart a finished Reading', async () => {
    const book = await open();
    await book.report(book.text(), 0);
    await book.play();
    await book.hearAll();
    await book.report(book.text(), 1);
    await book.report(book.text(), 1);
    expect(book.status).toMatchObject({ playing: false, buffering: false });
    expect(book.status.note).toContain(ENDED);
    await book.close();
  });
});

it.each(['arrives', 'Pause', 'failure', 'Browse', 'new selection'])('a Voice chosen during Previous survives its resolution: %s (#1051)', async action => {
  const book = await open(2);
  const selected = vi.fn();
  const sent = () => world.synthesize.mock.calls.filter(([, options]) => options.voice === 'replacement').map(([text]) => text);
  try {
    const here = blocks(1, ['Current. Following.']);
    await book.report(here, 1);
    await book.play();
    await book.press(r => r.skip('previous-paragraph'));
    expect(book.status).toMatchObject({ playing: true, buffering: true });
    await book.press(r => r.chooseVoice('local', 'replacement', selected));
    expect(book.reading.status.pendingVoice?.voice).toBe('replacement');
    expect(sent()).toEqual([]);
    if (action === 'arrives') await book.report([...blocks(0, ['Earlier. Adjacent.']), ...here], 0);
    if (action === 'Browse') await book.press(r => r.goToSection(1));
    if (action === 'new selection') await book.press(r => r.seekTo(0));
    if (action === 'failure') await book.press(() => world.onTextError!(0, 'timeout'));
    if (action === 'Pause') await book.pause();
    if (action === 'Pause' || action === 'failure') {
      expect(sent()).toEqual([]);
      await book.play();
    }
    expect(selected).not.toHaveBeenCalled();
    expect(book.status).toMatchObject({ playing: true, utterance: 0, buffering: false });
    const node = world.nodes.at(-1)!;
    await book.press(() => node.onBufferEnded!({ bufferId: node.queue.shift()!, isLastBufferInQueue: !node.queue.length }));
    if (action === 'new selection') {
      expect(selected).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    } else {
      expect(selected).toHaveBeenCalledOnce();
      expect(sent()).toContain(action === 'arrives' ? 'Adjacent.' : 'Following.');
    }
    expect(book.reading.status.pendingVoice).toBeNull();
  } finally { await book.close(); }
});

describe('a Voice change while a chosen section is still being prepared (#618)', () => {
  it.each(['next-sentence', 'previous-sentence', 'Contents', 'new selection'] as const)('keeps the latest target: %s', async target => {
    const book = await open(3);
    try {
      const earlier = blocks(0, ['Earlier.']);
      const later = blocks(2, ['Later.']);
      await book.report(earlier, 0);
      await book.report([...earlier, ...later], 2);
      if (target === 'Contents') await book.press(r => r.goToSection(1));
      else {
        await book.press(r => r.seekTo(target === 'previous-sentence' ? 1 : 0));
        await book.press(r => r.skip(target === 'new selection' ? 'next-sentence' : target));
      }
      await book.changeVoice();
      if (target === 'new selection') await book.press(r => r.seekTo(1));
      await book.report([...earlier, ...blocks(1, ['Adjacent.']), ...later], 1);
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.play();
      const expected = target === 'new selection' ? 'Later.' : 'Adjacent.';
      expect(world.synthesize.mock.calls[0]?.[0]).toBe(expected);
      expect(book.reading.readingPosition()?.anchor.exact).toBe(expected);
    } finally { await book.close(); }
  });
});

it.each([
  ['next-sentence', true], ['next-sentence', false],
  ['previous-paragraph', true], ['previous-paragraph', false],
] as const)('Sync retires an older %s at the same sentence, Play before report=%s (#910)', async (target, playFirst) => {
  const book = await open(2);
  try {
    const from = target === 'next-sentence' ? 0 : 1;
    const here = blocks(from, ['Desktop.']);
    const other = blocks(1 - from, ['Stale.']);
    const adopted = readingPlaceAt(createLocator('epub', here[0].cfi), here[0].text, 0, here[0].text.length);
    await book.report(here, from);
    await book.press(r => r.skip(target));
    expect(world.prepareSection).toHaveBeenCalledWith(1 - from);
    await book.press(r => r.resumeAt(adopted));
    expect(book.reading.status.section).toBe(from);
    if (playFirst) {
      await book.play();
      expect(world.synthesize.mock.calls[0]?.[0]).toBe('Desktop.');
    }
    await book.report(from ? [...other, ...here] : [...here, ...other], 1 - from);
    expect(book.reading.readingPosition()).toBeNull();
    if (!playFirst) await book.play();
    expect(book.reading.status.section).toBe(from);
    expect(world.synthesize.mock.calls[0]?.[0]).toBe('Desktop.');
  } finally { await book.close(); }
});

describe('manual Previous at a section boundary (#488)', () => {
  it.each([
    ['previous-sentence', 'Ending.'],
    ['previous-paragraph', 'Opening.'],
  ] as const)('%s waits for the adjacent text before saving the paused choice', async (target, expected) => {
    const book = await open(4, { ...READY, savePositionWhilePaused: true });
    try {
      const far = blocks(0, ['Earlier.']);
      const here = blocks(3, ['Current.']);
      await book.report(far, 0);
      await book.report([...far, ...here], 3);
      await book.press((r) => r.seekTo(1));
      await book.press((r) => r.skip(target));
      expect(book.reading.status).toMatchObject({ section: 3, playing: false });
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Current.');
      expect(world.prepareSection.mock.calls).toEqual([[2]]);
      await book.report([...far, ...here], 2); // Empty.
      expect(world.prepareSection.mock.calls).toEqual([[2], [1]]);
      await book.report([...far, ...blocks(1, ['Opening. Ending.']), ...here], 1);
      expect(book.reading.status).toMatchObject({ section: 1, playing: false });
      expect(book.reading.readingPosition()?.anchor.exact).toBe(expected);
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.play();
      expect(world.synthesize.mock.calls[0]?.[0]).toBe(expected);
    } finally { await book.close(); }
  });

  it.each(['previous-sentence', 'previous-paragraph'] as const)('%s interrupts speech while waiting and resumes at the adjacent section', async (target) => {
    const book = await open(3);
    try {
      const far = blocks(0, ['Earlier.']);
      const here = blocks(2, ['Current.']);
      await book.report(far, 0);
      await book.report([...far, ...here], 2);
      await book.press((r) => r.seekTo(1));
      await book.play();
      world.synthesize.mockClear();
      await book.press((r) => r.skip(target));
      expect(book.reading.status).toMatchObject({ section: 2, playing: true, buffering: true });
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.report([...far, ...blocks(1, ['Adjacent.']), ...here], 1);
      expect(book.reading.status).toMatchObject({ section: 1, playing: true, buffering: false });
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Adjacent.');
    } finally { await book.close(); }
  });

  it('restarts the current paragraph locally and clamps only at the known start', async () => {
    const book = await open(2);
    try {
      const here = blocks(1, ['Opening. Ending.']);
      await book.report(here, 1);
      await book.press((r) => r.seekTo(1));
      await book.press((r) => r.skip('previous-paragraph'));
      expect(book.reading.status.utterance).toBe(0);
      expect(world.prepareSection).not.toHaveBeenCalled();
      await book.press((r) => r.skip('previous-sentence'));
      expect(world.prepareSection.mock.calls).toEqual([[0]]);
      await book.report(here, 0); // Empty cover.
      await book.press((r) => r.skip('previous-paragraph'));
      expect(world.prepareSection.mock.calls).toEqual([[0]]);
      await book.play();
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Opening.');
    } finally { await book.close(); }
  });

  it('can retry a failed Previous and cancel it with Next before the section arrives', async () => {
    const book = await open(2);
    try {
      const here = blocks(1, ['Opening. Ending.']);
      await book.report(here, 1);
      await book.press((r) => r.seekTo(0));
      await book.press((r) => r.skip('previous-sentence'));
      await book.press(() => world.onTextError!(0, 'timeout'));
      expect(book.reading.status.note).toContain('previous section');
      await book.press((r) => r.skip('previous-sentence'));
      expect(world.prepareSection.mock.calls).toEqual([[0], [0]]);
      await book.press((r) => r.skip('next-sentence'));
      await book.report([...blocks(0, ['Previous.']), ...here], 0);
      await book.play();
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Ending.');
    } finally { await book.close(); }
  });
});

describe('manual Next at a section boundary (#453)', () => {
  it.each(['next-sentence', 'next-paragraph'] as const)('%s waits for each missing section, then points while paused', async (target) => {
    const book = await open(40);
    try {
      const here = blocks(1, ['Opening.', 'Ending.']);
      const far = blocks(39, ['Far away.']);
      await book.report(here, 1);
      await book.report([...here, ...far], 39);
      await book.press((r) => r.seekTo(1));
      await book.press((r) => r.skip(target));
      expect(world.prepareSection.mock.calls).toEqual([[2]]);
      expect(book.reading.status).toMatchObject({ section: 1, utterance: 1, playing: false });

      const prefix = [...blocks(0, ['Introduction.']), ...here];
      await book.report([...prefix, ...far], 0);
      expect(world.prepareSection.mock.calls).toEqual([[2]]);
      await book.report([...prefix, ...far], 2); // Empty.
      expect(world.prepareSection.mock.calls).toEqual([[2], [3]]);
      await book.report([...prefix, ...blocks(3, ['Adjacent.']), ...far], 3);
      expect(book.reading.status).toMatchObject({ section: 3, block: 0, playing: false });
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.play();
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Adjacent.');
    } finally { await book.close(); }
  });

  it.each(['before Next', 'during the wait'] as const)('plays from the requested section when Play was pressed %s', async (when) => {
    const book = await open(3);
    try {
      const here = blocks(0, ['Last sentence.']);
      const far = blocks(2, ['Far away.']);
      await book.report(here, 0);
      await book.report([...here, ...far], 2);
      if (when === 'before Next') await book.play();
      world.synthesize.mockClear();
      await book.press((r) => r.skip('next-sentence'));
      if (when === 'during the wait') await book.play();
      expect(book.reading.status).toMatchObject({ playing: true, buffering: true });
      expect(world.synthesize).not.toHaveBeenCalled();
      await book.report([...here, ...blocks(1, ['Adjacent.']), ...far], 1);
      expect(book.reading.status).toMatchObject({ playing: true, buffering: false, section: 1 });
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Adjacent.');
    } finally { await book.close(); }
  });

  it.each(['seek', 'previous', 'browse', 'pause', 'output loss'] as const)('a newer %s cancels the pending skip', async (action) => {
    const book = await open(3);
    try {
      const here = blocks(0, ['First.', 'Last.']);
      const far = blocks(2, ['Far away.']);
      await book.report(here, 0);
      await book.report([...here, ...far], 2);
      await book.press((r) => r.seekTo(1));
      const wasPlaying = action === 'pause' || action === 'output loss';
      if (wasPlaying) await book.play();
      await book.press((r) => r.skip('next-paragraph'));
      expect(world.prepareSection.mock.calls).toEqual([[1]]);
      await book.press((r) => {
        if (action === 'output loss') world.routeChange!({ reason: 'OldDeviceUnavailable' });
        if (action === 'pause') r.pause();
        if (action === 'seek') r.seekTo(0);
        if (action === 'previous') r.skip('previous-sentence');
        if (action === 'browse') r.goToSection(2);
      });
      await book.report([...here, ...blocks(1, ['Adjacent.']), ...far], 1);
      expect(book.reading.status).toMatchObject({ section: 0, playing: false, utterance: wasPlaying || action === 'browse' ? 1 : 0 });
      await book.play();
      expect(book.reading.readingPosition()?.anchor.exact).toBe(wasPlaying || action === 'browse' ? 'Last.' : 'First.');
    } finally { await book.close(); }
  });

  it('keeps ordinary in-section skips and clamps only at the confirmed end', async () => {
    const book = await open(2);
    try {
      const here = blocks(0, ['One. Two.', 'Three. Four.']);
      await book.report(here, 0);
      await book.press((r) => r.skip('next-sentence'));
      expect(book.reading.status.utterance).toBe(1);
      await book.press((r) => r.skip('next-paragraph'));
      expect(book.reading.status.utterance).toBe(2);
      expect(world.prepareSection).not.toHaveBeenCalled();
      await book.press((r) => r.skip('next-paragraph'));
      expect(world.prepareSection.mock.calls).toEqual([[1]]);
      expect(book.reading.status.utterance).toBe(2);
      await book.report(here, 1); // No next paragraph. Clamp to the final sentence.
      expect(book.reading.status).toMatchObject({ utterance: 3, playing: false });
      await book.press((r) => r.skip('next-sentence'));
      expect(book.reading.status.utterance).toBe(3);
      expect(world.prepareSection.mock.calls).toEqual([[1]]);
    } finally { await book.close(); }
  });

  it('saves a paused choice only once the adjacent sentence has been found', async () => {
    const book = await open(3, { ...READY, savePositionWhilePaused: true });
    try {
      const here = blocks(0, ['One.']);
      const far = blocks(2, ['Three.']);
      await book.report(here, 0);
      await book.report([...here, ...far], 2);
      await book.press((r) => r.skip('next-sentence'));
      expect(book.reading.readingPosition()).toBeNull();
      await book.report([...here, ...blocks(1, ['Two.']), ...far], 1);
      expect(book.reading.readingPosition()?.anchor.exact).toBe('Two.');
      expect(book.reading.status.playing).toBe(false);
    } finally { await book.close(); }
  });

  it('releases a failed preparation so it can be retried', async () => {
    const book = await open();
    try {
      const here = blocks(0, ['One.']);
      await book.report(here, 0);
      await book.press((r) => r.seekTo(0));
      await book.press((r) => r.skip('next-sentence'));
      await book.press(() => world.onTextError!(1, 'timeout'));
      expect(book.reading.status).toMatchObject({ playing: false, section: 0, note: 'The next section could not be prepared: timeout' });
      await book.press((r) => r.skip('next-sentence'));
      expect(world.prepareSection.mock.calls).toEqual([[1], [1]]);
      await book.report([...here, ...blocks(1, ['Two.'])], 1);
      expect(book.reading.status).toMatchObject({ section: 1, playing: false, note: null });
    } finally { await book.close(); }
  });
});
