import { afterEach, describe, expect, it, vi } from 'vitest';

import { segmentDocument } from '../../src/app/segment';
import type { SynthesisResult } from '../../src/core/providers/types';
import type { ClipProvider } from '../../src/playback/clips';
import { SupersededClip } from '../../src/playback/synthesis-demand';
import { createPlaybackEngine, type PlaybackEngine } from '../../src/playback/engine';

const engines: PlaybackEngine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.dispose();
  Object.assign(audio.flags, { sessionRefuses: false, holdDecode: false });
  audio.held.splice(0);
});

/**
 * The audio thread of `react-native-audio-api`, with a clock the test turns,
 * on the rules `engine-starvation.test.ts` read from the patched 0.13.5 source:
 * an empty queue renders nothing and so sends no event, a position event comes
 * once more than the interval has been rendered, and a buffer's end event comes
 * once its content has been output, the last one after the stretcher's tail.
 *
 * Added here: `dequeueBuffer` sends no end event, as the patched node does not;
 * `decodeAudioData` refuses bytes that begin with 0xff and can be held by the
 * test; and the audio session can refuse to activate.
 */
const audio = vi.hoisted(() => {
  const QUANTUM = 128;
  const TAIL_SECONDS = 0.025;
  interface Source {
    queue: { id: string; frames: number }[];
    read: number;
    content: number;
    tail: { id: string; left: number } | null;
    rate: number;
    running: boolean;
    interval: number;
    counted: number;
    onPositionChanged: ((event: { value: number }) => void) | null;
    onBufferEnded: ((event: { bufferId: string; isLastBufferInQueue: boolean }) => void) | null;
  }
  const world = { hz: 0, source: null as Source | null, suspended: false, frames: 0, ids: 0 };
  const flags = { sessionRefuses: false, holdDecode: false };
  /** Decodes the test is holding, released in the order they were asked for. */
  const held: (() => void)[] = [];

  function quantum(): boolean {
    world.frames += QUANTUM;
    const source = world.source;
    if (!source || world.suspended || !source.running) return false;
    if (source.queue.length === 0 && !source.tail) return false;
    let fired = false;
    if (source.tail) {
      source.tail.left -= QUANTUM;
      if (source.tail.left <= 0) {
        const { id } = source.tail;
        source.tail = null;
        fired = true;
        source.onBufferEnded?.({ bufferId: id, isLastBufferInQueue: source.queue.length === 0 });
      }
    } else {
      let want = source.rate * QUANTUM;
      while (want > 0 && source.queue.length > 0) {
        const front = source.queue[0]!;
        const take = Math.min(want, front.frames - source.read);
        source.read += take;
        source.content += take;
        want -= take;
        if (source.read < front.frames) break;
        source.queue.shift();
        source.read = 0;
        if (source.queue.length === 0) {
          source.tail = { id: front.id, left: TAIL_SECONDS * world.hz };
          break;
        }
        fired = true;
        source.onBufferEnded?.({ bufferId: front.id, isLastBufferInQueue: false });
      }
    }
    if (source.counted > source.interval) {
      source.counted = 0;
      fired = true;
      source.onPositionChanged?.({ value: source.content / world.hz });
    }
    source.counted += QUANTUM;
    return fired;
  }

  class AudioContext {
    sampleRate: number;
    destination = {};
    constructor(options: { sampleRate: number }) {
      this.sampleRate = options.sampleRate;
      world.hz = options.sampleRate;
    }
    createBufferQueueSource() {
      const source: Source = { queue: [], read: 0, content: 0, tail: null, rate: 1, running: false, interval: 0, counted: 0, onPositionChanged: null, onBufferEnded: null };
      world.source = source;
      return {
        playbackRate: { get value() { return source.rate; }, set value(rate: number) { source.rate = rate; } },
        set onPositionChangedInterval(ms: number) { source.interval = Math.trunc(ms * 0.001 * world.hz); },
        set onPositionChanged(callback: Source['onPositionChanged']) { source.onPositionChanged = callback; },
        set onBufferEnded(callback: Source['onBufferEnded']) { source.onBufferEnded = callback; },
        connect() {},
        disconnect() {},
        stop() { source.running = false; source.queue = []; source.tail = null; },
        enqueueBuffer(buffer: { length: number }) {
          const id = String(++world.ids);
          source.queue.push({ id, frames: buffer.length });
          return id;
        },
        dequeueBuffer(id: string) {
          if (source.queue[0]?.id === id) source.read = 0;
          source.queue = source.queue.filter((buffer) => buffer.id !== id);
        },
        pause() { source.running = false; },
        node: { start() { source.running = true; } },
      };
    }
    createBuffer(_channels: number, length: number) { return { length, copyToChannel() {} }; }
    decodeAudioData(data: ArrayBuffer) {
      const frames = Math.round(SPEECH * world.hz);
      const decode = () => new Uint8Array(data)[0] === 0xff
        ? Promise.reject(new Error('decode failed'))
        : Promise.resolve({ length: frames, getChannelData: () => new Float32Array(frames) });
      if (!flags.holdDecode) return decode();
      return new Promise((resolve, reject) => held.push(() => decode().then(resolve, reject)));
    }
    async resume() { world.suspended = false; }
    async suspend() { world.suspended = true; }
    async close() {}
  }
  /** Each Clip is this long, in seconds. */
  const SPEECH = 0.5;
  const AudioManager = {
    setAudioSessionOptions() {},
    setAudioSessionActivity: async (active: boolean) => {
      if (active && flags.sessionRefuses) throw new Error('The audio session could not be activated');
    },
    getDevicePreferredSampleRate: () => 24_000,
    observeAudioInterruptions() {},
    addSystemEventListener: () => ({ remove() {} }),
  };
  return { world, flags, held, quantum, SPEECH, module: { AudioContext, AudioManager } };
});
vi.mock('react-native-audio-api', () => audio.module);

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** What a Provider sends for one sentence. */
type Reply =
  | 'pcm' // 0.5 s of PCM
  | 'timed' // Three words in the first sentence of THREE
  | 'short' // 0.1 s of PCM
  | 'mp3' // an MP3 that decodes
  | 'broken' // an MP3 that does not decode
  | 'empty' // a 200 that carried no audio
  | 'refuse'; // a refusal

const pcm = (seconds = audio.SPEECH): SynthesisResult => ({ audio: 'pcm', samples: new Uint8Array(Math.round(seconds * 24_000) * 2), sampleRate: 24_000 });

/** A Provider that answers each sentence as `replies` says, holding the ones in `slow` until the test releases them. */
function scripted(lines: readonly string[], id: 'compatible' | 'fish', replies: Record<number, Reply> = {}, slow: readonly number[] = []) {
  const asked: number[] = [];
  const held = new Map<number, () => void>();
  const provider: ClipProvider = {
    id, capabilities: { wordTimestamps: replies[0] === 'timed' }, listVoices: async () => [],
    async synthesize(text) {
      const index = lines.indexOf(text);
      asked.push(index);
      if (slow.includes(index) && !held.has(index)) await new Promise<void>((resolve) => held.set(index, resolve));
      const reply = replies[index] ?? 'pcm';
      if (reply === 'refuse') throw new Error('refused by the server');
      if (reply === 'empty') return { audio: 'pcm', samples: new Uint8Array(0), sampleRate: 24_000 };
      if (reply === 'timed') return { ...pcm(), timestamps: [
        { start: 0, end: 0.1, charStart: 0, charEnd: 5 },
        { start: 0.12, end: 0.25, charStart: 6, charEnd: 9 },
        { start: 0.26, end: 0.5, charStart: 10, charEnd: 14 },
      ] };
      if (reply === 'short') return pcm(0.1);
      if (reply === 'pcm') return pcm();
      return { audio: 'encoded', mediaType: 'audio/mpeg', bytes: new Uint8Array([reply === 'broken' ? 0xff : 0x01, 2, 3, 4]) };
    },
  };
  return { provider, asked, release: (index: number) => held.get(index)?.() };
}

interface Options {
  replies?: Record<number, Reply>;
  slow?: number[];
  from?: number;
  stopLineAt?(from: number): number | null;
  onStopLine?(at: number): void;
}

/** A Reading of `lines` from `from`, already playing. */
function reading(lines: readonly string[], options: Options = {}) {
  Object.assign(audio.world, { hz: 0, source: null, suspended: false, frames: 0, ids: 0 });
  const utterances = segmentDocument(lines.map((text) => ({ text, role: 'paragraph' as const })), 'en');
  const old = scripted(lines, 'compatible', options.replies, options.slow);
  const cues: number[] = [];
  const states: { playing: boolean; buffering: boolean }[] = [];
  const errors: string[] = [];
  const notes: string[] = [];
  /** How much content the audio thread had rendered at each stop of a Reading that had been playing. */
  const stoppedAt: number[] = [];
  let wasPlaying = false;
  const engine = createPlaybackEngine({
    provider: old.provider, voice: 'alloy', gap: { sentenceMs: 0, paragraphMs: 0 },
    clock: { onClip: (cue) => cues.push(cue.utterance), onPosition() {} },
    onError: (error) => errors.push(String(error)),
    onState: (state) => {
      states.push(state);
      if (wasPlaying && !state.playing) stoppedAt.push(audio.world.source?.content ?? 0);
      wasPlaying = state.playing;
    },
    onOutOfText: () => notes.push('out of text'),
    stopLineAt: options.stopLineAt, onStopLine: options.onStopLine,
  });
  engines.push(engine);
  engine.load(utterances, options.from ?? 0);
  engine.play();

  /** Turn the clock: the audio thread renders and the engine answers its events. */
  async function run(seconds: number) {
    await settle();
    const until = audio.world.frames + seconds * 24_000;
    while (audio.world.frames < until) if (audio.quantum()) await settle();
    await settle();
  }
  const told = () => JSON.stringify({ snapshot: engine.snapshot(), last: states.at(-1), cues, errors, notes, asked: old.asked });
  return { engine, old, cues, states, errors, notes, stoppedAt, run, told, lines };
}

const ONE = ['Only one sentence here.'];
const THREE = ['First one here.', 'Second one here.', 'Third one here.'];

it('finishes the resumed sentence when a section reports after the Sleep Timer expires (#978)', async () => {
  const stopped: number[] = [];
  let expired = false;
  const r = reading(THREE.slice(0, 2), {
    slow: [1], stopLineAt: from => expired ? from : null, onStopLine: at => stopped.push(at),
  });
  await r.run(0.7);
  expect(r.engine.snapshot().queued).toBe(0);
  r.engine.pause();
  r.old.release(1);
  await settle();
  expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 0, queued: 1 });

  r.engine.play();
  await r.run(0.1);
  expect(r.cues.at(-1)).toBe(1);
  expired = true;
  r.engine.stopAfter(1);
  r.engine.extend(segmentDocument(THREE.map(text => ({ text, role: 'paragraph' as const })), 'en'));
  expect(stopped).toEqual([]);
  expect(r.engine.snapshot()).toMatchObject({ playing: true, utterance: 1, queued: 1 });
  await r.run(1);
  expect(stopped).toEqual([1]);
  expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 1, queued: 0 });
  expect(r.old.asked).toEqual([0, 1]);
});

describe('a Clip that cannot be played stops the Reading at it, whatever else is out at the Provider (#276)', () => {
  it.each(['refuse', 'broken'] as const)('reports the failure at the blocked sentence (%s) after queued audio despite a later failure (#532)', async (failure) => {
    const r = reading(THREE, { replies: { 1: failure, 2: 'empty' }, slow: [2] });
    await r.run(0.1);
    r.old.release(2);
    await r.run(3);
    expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 1 });
    expect(r.errors.at(-1)).toContain(failure === 'broken' ? 'decode failed' : 'refused by the server');
  });

  it('a Document of one sentence whose MP3 does not decode', async () => {
    const r = reading(ONE, { replies: { 0: 'broken' } });
    await r.run(5);
    expect(r.errors, r.told()).toContain('Error: decode failed');
    expect(r.states.at(-1), r.told()).toEqual({ playing: false, buffering: false });
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0, queued: 0, fetching: 0 });
  });

  it('a Reading left at the Document\'s last sentence, whose MP3 does not decode', async () => {
    const r = reading(THREE, { replies: { 2: 'broken' }, from: 2 });
    await r.run(5);
    expect(r.errors, r.told()).toContain('Error: decode failed');
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 2 });
  });

  it('a Document of one sentence while the audio session will not activate', async () => {
    audio.flags.sessionRefuses = true;
    const r = reading(ONE);
    await r.run(5);
    expect(r.errors, r.told()).toContain('Error: The audio session could not be activated');
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0 });
  });

  it('the first sentence is slow, the ones behind it have arrived, and its MP3 does not decode', async () => {
    const r = reading(THREE, { replies: { 0: 'broken' }, slow: [0] });
    await r.run(2);
    r.old.release(0);
    await r.run(10);
    expect(r.errors, r.told()).toContain('Error: decode failed');
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0 });
    expect(r.cues, r.told()).not.toContain(1);
  });

  it('lets the sentence already queued finish, then stops at the one that did not decode', async () => {
    const r = reading(['First one here.', 'Second one here.'], { replies: { 1: 'broken' } });
    await r.run(5);
    expect(r.stoppedAt.length, r.told()).toBe(1);
    expect(r.stoppedAt[0], r.told()).toBeGreaterThanOrEqual(Math.round(audio.SPEECH * 24_000));
    expect(r.cues, r.told()).toEqual([0, 1]);
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 1 });
  });

  it('Play asks again once the session can start, and the sentence is heard', async () => {
    audio.flags.sessionRefuses = true;
    const r = reading(ONE);
    await r.run(2);
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false });
    audio.flags.sessionRefuses = false;
    r.engine.play();
    await r.run(5);
    expect(audio.world.source?.content, r.told()).toBeGreaterThanOrEqual(Math.round(audio.SPEECH * 24_000));
    expect(r.notes, r.told()).toEqual(['out of text']);
  });

  it('Play on bytes that still do not decode stops again rather than spinning', async () => {
    const r = reading(ONE, { replies: { 0: 'broken' } });
    await r.run(2);
    r.engine.play();
    await r.run(5);
    expect(r.errors.filter((error) => error === 'Error: decode failed').length, r.told()).toBeGreaterThanOrEqual(2);
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0 });
  });

  it('a decode that fails after a seek away from it does not stop the new Reading', async () => {
    audio.flags.holdDecode = true;
    const r = reading(THREE, { replies: { 0: 'broken' } });
    await settle();
    expect(audio.held.length, r.told()).toBeGreaterThan(0);
    r.engine.seek(1);
    audio.flags.holdDecode = false;
    audio.held.splice(0).forEach((release) => release());
    await r.run(5);
    expect(r.errors, r.told()).not.toContain('Error: decode failed');
    expect(r.cues, r.told()).toContain(2);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });

  it('a decode that fails after the engine is disposed reports nothing', async () => {
    audio.flags.holdDecode = true;
    const r = reading(ONE, { replies: { 0: 'broken' } });
    await settle();
    await r.engine.dispose();
    const states = r.states.length;
    audio.held.splice(0).forEach((release) => release());
    await settle();
    expect(r.errors, r.told()).toEqual([]);
    expect(r.states.length, r.told()).toBe(states);
  });

  // The device shape of 2026-10-21 23:57, without the Voice switch that run also made:
  // two sections, a seek while paused, Play, and the last sentence's Clip cached undecodable.
  it.each([[1], [1.5], [2]])('at %sx, a Reading sought to while paused stops at its last sentence, which does not decode', async (rate) => {
    Object.assign(audio.world, { hz: 0, source: null, suspended: false, frames: 0, ids: 0 });
    const lines = Array.from({ length: 19 }, (_, i) => `Sentence number ${i} is here.`);
    const { provider } = scripted(lines, 'compatible', { 18: 'broken' });
    const notes: string[] = [];
    const engine = createPlaybackEngine({
      provider, voice: 'breeze', rate, clock: { onClip() {}, onPosition() {} },
      onError: (error) => notes.push(String(error)), onOutOfText: (report) => notes.push(`out of text, ${report.unspoken} unspoken`),
      sectionOf: (utterance) => (utterance < 10 ? 0 : 1), availableThrough: () => lines.length,
    });
    engines.push(engine);
    engine.load(segmentDocument(lines.map((text) => ({ text, role: 'paragraph' as const })), 'en'), 18, { quiet: true });
    await settle();
    engine.seek(10);
    await settle();
    engine.play();
    await settle();
    const until = audio.world.frames + 12 * 24_000;
    while (audio.world.frames < until) if (audio.quantum()) await settle();
    expect(notes.every((note) => note === 'Error: decode failed'), JSON.stringify(notes)).toBe(true);
    expect(engine.snapshot()).toMatchObject({ playing: false, utterance: 18, queued: 0 });
  });

  it('control: the same sentence refused by the server stops the Reading (ADR 0027)', async () => {
    const r = reading(ONE, { replies: { 0: 'refuse' } });
    await r.run(5);
    expect(r.errors, r.told()).toContain('Error: refused by the server');
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0 });
  });

  it('control: an MP3 that decodes is heard to the end', async () => {
    const r = reading(ONE, { replies: { 0: 'mp3' } });
    await r.run(5);
    expect(r.errors, r.told()).toEqual([]);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });
});

describe('a speakable sentence answered with no audio stops the Reading at it (#235)', () => {
  it('is not passed over as a silence', async () => {
    const r = reading(THREE, { replies: { 1: 'empty' } });
    await r.run(5);
    expect(r.errors.join(' '), r.told()).toMatch(/no audio/);
    expect(r.cues, r.told()).not.toContain(2);
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 1 });
  });

  it('control: text with nothing to say is a silence, with nothing asked of the Provider', async () => {
    const r = reading(['First one here.', '* * *', 'Third one here.']);
    await r.run(5);
    expect(r.errors, r.told()).toEqual([]);
    expect(r.old.asked, r.told()).toEqual([0, 2]);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });
});

describe('Voice preparation after Consent (#109)', () => {
  it('waits for the last answer before giving a pending replacement 120 seconds', async () => {
    const r = reading(THREE, { replies: { 0: 'timed' } });
    await r.run(0.05);
    const next = scripted(THREE, 'fish', { 1: 'mp3' });
    next.provider.capabilities.wordTimestamps = true;
    const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const ask = vi.fn((text: string) => answers[THREE.indexOf(text)].promise);
    next.provider.ensureConsent = ask;
    const selected = vi.fn(), failed = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      r.engine.switchVoice(next.provider, 'nova', selected, failed);
      await vi.advanceTimersByTimeAsync(121_000);
      expect(ask.mock.calls.map(([text]) => text)).toEqual(THREE.slice(0, 2));
      expect(next.asked).toEqual([]);
      expect(failed).not.toHaveBeenCalled();

      // The first Clip lacks a shared word cut. Only the next can land.
      answers[0].resolve();
      await vi.advanceTimersByTimeAsync(121_000);
      expect(next.asked).toEqual([0]);
      expect(failed).not.toHaveBeenCalled();
      audio.flags.holdDecode = true; // Synthesis ends inside its own 60-second limit.
      answers[1].resolve();
      await vi.advanceTimersByTimeAsync(119_999);
      expect(next.asked).toEqual([0, 1]);
      expect(audio.held).toHaveLength(1);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining('catch up') }));
      audio.held.shift()!();
      await r.run(2);
      expect(selected).not.toHaveBeenCalled();
      expect(r.cues).toEqual([0, 1, 2]);
    } finally { vi.useRealTimers(); }
  });

  it.each([true, false])('does not restart the deadline for a queued handover when renumbered, paused=%s (#1072)', async paused => {
    const r = reading(THREE);
    await r.run(0.05);
    const next = scripted(THREE, 'fish', { 1: 'short' });
    const selected = vi.fn(), failed = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(globalThis, 'setTimeout');
    const deadlines = () => clock.mock.calls.filter(([, ms]) => ms === 120_000);
    try {
      r.engine.switchVoice(next.provider, 'nova', selected, failed);
      await settle();
      expect(next.asked).toEqual([1]);
      expect(deadlines()).toHaveLength(1);
      expect(audio.world.source!.queue[1]?.frames).toBe(2400);
      if (paused) r.engine.pause();
      const moved = segmentDocument(['Earlier.', ...THREE].map(text => ({ text })), 'en');
      r.engine.load(moved, 1, { quiet: paused, carryFailure: at => at + 1 });
      await settle();
      if (!paused) r.engine.pause();
      await vi.advanceTimersByTimeAsync(121_000);
      expect(failed).not.toHaveBeenCalled();
      expect(selected).not.toHaveBeenCalled();
      r.engine.play('continue');
      await settle();
      expect(deadlines()).toHaveLength(1);
      expect(next.asked).toEqual([1]);
      await r.run(0.55);
      expect(selected).toHaveBeenCalledOnce();
      expect(r.engine.snapshot().utterance).toBe(2);
    } finally { clock.mockRestore(); vi.useRealTimers(); }
  });
});

describe('a Voice change requests only reachable speech (#953)', () => {
  it.each(['untimed source', 'untimed target', 'last word'] as const)('starts at the next sentence with %s', async scenario => {
    const r = reading(THREE, { replies: { 0: scenario === 'untimed source' ? 'pcm' : 'timed' } });
    await r.run(scenario === 'last word' ? 0.18 : 0.05);
    const next = scripted(THREE, 'fish', { 0: 'refuse' });
    next.provider.capabilities.wordTimestamps = scenario !== 'untimed target';
    const selected = vi.fn(), failed = vi.fn();
    r.engine.switchVoice(next.provider, 'nova', selected, failed);
    await settle();
    expect(next.asked).toEqual([1]);
    expect(selected).not.toHaveBeenCalled();
    await r.run(0.6);
    expect(failed).not.toHaveBeenCalled();
    expect(selected).toHaveBeenCalledOnce();
    expect(r.cues).toEqual([0, 1]);
  });

  it('sends nothing during an untimed final sentence', async () => {
    const r = reading(ONE);
    await r.run(0.05);
    const next = scripted(ONE, 'fish');
    r.engine.switchVoice(next.provider, 'nova', vi.fn(), vi.fn());
    await r.run(1);
    expect(next.asked).toEqual([]);
    expect(r.notes).toEqual(['out of text']);
  });

  it('restores the word cut after two earlier reports before the queue refills (#292, #1072)', async () => {
    const r = reading(THREE, { replies: { 0: 'timed' } });
    await r.run(0.05);
    const next = scripted(THREE, 'fish', { 0: 'timed' });
    const selected = vi.fn(), failed = vi.fn();
    r.engine.switchVoice(next.provider, 'nova', selected, failed);
    await settle();
    expect(next.asked).toEqual([0, 1]);
    const moved = segmentDocument(['Earlier.', 'Before.', ...THREE].map(text => ({ text })), 'en');
    r.engine.load(moved.slice(1), 1, { carryFailure: at => at + 1 });
    r.engine.load(moved, 2, { carryFailure: at => at + 1 });
    await r.run(0.05);
    expect(r.cues).toEqual([0, 2]);
    expect(selected).not.toHaveBeenCalled();
    await r.run(0.25);
    expect(selected).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    expect(r.cues).toEqual([0, 2, 2]);
    expect(next.asked.filter(at => at === 0 || at === 1)).toEqual([0, 1]);
  });

  it('still hands over inside the current sentence at a shared word boundary', async () => {
    const r = reading(THREE, { replies: { 0: 'timed' } });
    await r.run(0.05);
    const next = scripted(THREE, 'fish', { 0: 'timed' });
    const selected = vi.fn();
    r.engine.switchVoice(next.provider, 'nova', selected, vi.fn());
    await settle();
    expect(next.asked).toEqual([0, 1]);
    expect(selected).not.toHaveBeenCalled();
    await r.run(0.25);
    expect(selected).toHaveBeenCalledOnce();
    expect(r.cues).toEqual([0, 0]);
  });
});

it.each(['Consent', 'reply'])('refills a Voice change after the Reading outruns a pending %s (#959)', async wait => {
  const lines = [...THREE, 'Fourth sentence.'];
  const r = reading(lines, { slow: [3] });
  const allow = Promise.withResolvers<void>();
  const next = scripted(lines, 'fish', {}, wait === 'reply' ? [1, 2] : []);
  if (wait === 'Consent') next.provider.ensureConsent = () => allow.promise;
  const selected = vi.fn(), failed = vi.fn();
  try {
    await r.run(0.1);
    r.engine.switchVoice(next.provider, 'nova', selected, failed);
    await r.run(2);
    expect(r.cues).toEqual([0, 1, 2]);
    expect(r.engine.snapshot()).toMatchObject({ playing: true, queued: 0 });
    expect(next.asked).toEqual(wait === 'Consent' ? [] : [1, 2]);

    // No more old buffers can end. One freed request slot must suffice.
    allow.resolve();
    next.release(1);
    await settle();
    expect(next.asked).toEqual(wait === 'Consent' ? [3] : [1, 2, 3]);
    expect(r.engine.snapshot().queued).toBe(1);
    await r.run(1);
    expect(selected).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    expect(r.cues).toEqual([0, 1, 2, 3]);
    expect(r.notes).toEqual(['out of text']);
  } finally {
    allow.resolve();
    next.release(1);
    next.release(2);
    r.old.release(3);
    await settle();
  }
});

it.each([
  ['Consent', false], ['Consent', true], ['dispatch', false], ['dispatch', true],
] as const)('holds the previous Voice after a queued switch, waiting for %s, cancel=%s (#962)', async (wait, cancel) => {
  const lines = THREE.slice(0, 2);
  const text = segmentDocument(lines.map(text => ({ text, role: 'paragraph' as const })), 'en');
  const old = scripted(lines, 'compatible');
  const next = scripted(lines, 'fish');
  const gate = Promise.withResolvers<void>();
  const send = old.provider.synthesize;
  if (wait === 'Consent') old.provider.ensureConsent = async sentence => {
    if (sentence === lines[1]) await gate.promise;
  };
  else old.provider.synthesize = async (sentence, options) => {
    if (sentence === lines[1]) await gate.promise;
    if (!options.wanted?.()) throw new SupersededClip();
    return send(sentence, options);
  };
  const selected = vi.fn(), onError = vi.fn();
  const engine = createPlaybackEngine({
    provider: old.provider, voice: 'alloy', clock: { onClip() {}, onPosition() {} }, onError,
  });
  engines.push(engine);
  engine.load(text);
  engine.play();
  await settle();
  expect(old.asked).toEqual([0]);
  engine.switchVoice(next.provider, 'nova', selected, onError);
  await settle();
  expect(next.asked).toEqual([1]);
  expect(engine.snapshot().queued).toBe(2);
  gate.resolve();
  await settle();
  expect(old.asked).toEqual([0]);
  expect(selected).not.toHaveBeenCalled();
  if (cancel) engine.cancelVoiceSwitch();
  await settle();
  const source = audio.world.source!;
  source.onBufferEnded?.({ bufferId: source.queue.shift()!.id, isLastBufferInQueue: false });
  await settle();
  expect(engine.snapshot()).toMatchObject({ playing: true, utterance: 1, queued: 1 });
  expect(old.asked).toEqual(cancel ? [0, 1] : [0]);
  expect(selected).toHaveBeenCalledTimes(cancel ? 0 : 1);
  expect(onError).not.toHaveBeenCalled();
});

/**
 * The Reading plays sentence 0 in the old Voice, with 1 and 2 still out at the
 * Provider, so the queue runs empty. Another Voice is chosen and its first Clip,
 * for sentence 1, is queued on the empty queue. While it waits to be heard the
 * old Voice's 1 and 2 arrive.
 */
async function armedOnEmptyQueue(newReplies: Record<number, Reply> = {}, newSlow: number[] = []) {
  const lines = ['First sentence.', 'Second sentence.', 'Third sentence.', 'Fourth sentence.'];
  const r = reading(lines, { slow: [1, 2] });
  await r.run(0.7);
  expect(r.cues, r.told()).toEqual([0]);
  expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: true, queued: 0, fetching: 2 });
  const next = scripted(lines, 'fish', newReplies, newSlow);
  const outcome = { selected: 0, failed: [] as string[] };
  r.engine.switchVoice(next.provider, 'nova', () => { outcome.selected++; }, (error) => { outcome.failed.push(String(error)); });
  await settle();
  expect(r.engine.snapshot().queued, r.told()).toBeGreaterThan(0);
  expect(outcome.selected).toBe(0);
  r.old.release(1);
  r.old.release(2);
  await settle();
  return { ...r, next, outcome };
}

describe('a Voice choice cancelled after its first Clip was queued on an empty queue (#252)', () => {
  it('choosing the current Voice again goes on with the sentences fetched in the old Voice', async () => {
    const r = await armedOnEmptyQueue();
    r.engine.cancelVoiceSwitch();
    await r.run(10);
    expect(r.cues, r.told()).toEqual([0, 1, 2, 3]);
    expect(r.old.asked.filter((index) => index === 1), r.told()).toEqual([1]);
    expect(r.outcome.selected).toBe(0);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });

  it('a second fetch that fails after the first was queued goes on in the old Voice too', async () => {
    const r = await armedOnEmptyQueue({ 2: 'refuse' }, [2]);
    r.next.release(2);
    await r.run(10);
    expect(r.outcome.failed, r.told()).toEqual(['Error: refused by the server']);
    expect(r.cues, r.told()).toEqual([0, 1, 2, 3]);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });

  it('a cancel while paused stays paused, and Play goes on in the old Voice', async () => {
    const r = await armedOnEmptyQueue();
    r.engine.pause();
    const heard = audio.world.source!.content;
    r.engine.cancelVoiceSwitch();
    await r.run(3);
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false });
    expect(audio.world.source!.content, r.told()).toBe(heard);
    expect(r.cues, r.told()).not.toContain(2);
    r.engine.play();
    await r.run(10);
    // Play cues the front of the queue again, which was cued as it was queued.
    expect([...new Set(r.cues)], r.told()).toEqual([0, 1, 2, 3]);
    expect(r.notes, r.told()).toEqual(['out of text']);
  });

  it('control: left to land, the new Voice is heard from sentence 1', async () => {
    const r = await armedOnEmptyQueue();
    await r.run(10);
    expect(r.outcome.selected, r.told()).toBe(1);
    expect(r.cues, r.told()).toEqual([0, 1, 2, 3]);
    expect(r.next.asked, r.told()).toContain(3);
  });
});

it('finishes a replacement already speaking on a drained queue when the Sleep Timer expires (#1057)', async () => {
  const r = await armedOnEmptyQueue();
  const source = audio.world.source!;
  const first = source.queue[0]!;
  await r.run(0.1);
  expect(source.read).toBeGreaterThan(0);
  expect(source.read).toBeLessThan(first.frames);
  expect(r.outcome.selected).toBe(0);
  expect(r.cues).toEqual([0]);

  // The Reading uses the later of the last cue and the engine's cursor.
  r.engine.stopAfter(Math.max(r.cues.at(-1)!, r.engine.snapshot().utterance));
  expect(source.queue[0]).toBe(first);
  expect(r.outcome.selected).toBe(0);
  await r.run(1);
  expect(r.stoppedAt).toEqual([2 * audio.SPEECH * audio.world.hz]);
  expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 1, queued: 0 });
  expect(r.outcome).toEqual({ selected: 1, failed: [] });
  r.engine.play();
  await r.run(2);
  expect(r.cues).toEqual([0, 1, 2, 3]);
  expect(r.notes).toEqual(['out of text']);
});

describe('a short replacement on an empty native queue (#432)', () => {
  it('lands at its end before a position report and reads on in the new Voice', async () => {
    const r = await armedOnEmptyQueue({ 1: 'short' }, [2]);
    await r.run(0.15);
    expect(r.outcome.selected).toBe(1);
    expect(r.engine.snapshot().utterance).toBe(1);
    expect(r.cues).toEqual([0, 1]);

    r.next.release(2);
    await r.run(5);
    expect(r.cues).toEqual([0, 1, 2, 3]);
    expect(r.next.asked).toContain(3);
    expect(r.notes).toEqual(['out of text']);
    expect(r.outcome).toEqual({ selected: 1, failed: [] });
  });

  it('ignores an old end notification while the unheard replacement can still be cancelled', async () => {
    const r = await armedOnEmptyQueue({ 1: 'short' });
    const source = audio.world.source!;
    source.onBufferEnded?.({ bufferId: '1', isLastBufferInQueue: true });
    expect(r.outcome.selected).toBe(0);
    r.engine.cancelVoiceSwitch();
    await r.run(5);
    expect(r.outcome.selected).toBe(0);
    expect(r.cues).toEqual([0, 1, 2, 3]);
    expect(r.notes).toEqual(['out of text']);
  });
});

it.each([true, false])('holds an armed Voice at a new stop line, keep replacement: %s (#432, #434)', async (keep) => {
  const r = reading(THREE);
  await r.run(0.1);
  const next = scripted(THREE, 'fish');
  const selected = vi.fn();
  r.engine.switchVoice(next.provider, 'nova', selected, () => {});
  await settle();
  expect(next.asked).toContain(1);
  expect(selected).not.toHaveBeenCalled();

  r.engine.stopAfter(0);
  await r.run(3);
  expect(r.cues).toEqual([0]);
  expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 0, queued: 0 });
  expect(selected).not.toHaveBeenCalled();

  if (!keep) r.engine.cancelVoiceSwitch();
  r.engine.play();
  await r.run(3);
  expect(selected).toHaveBeenCalledTimes(keep ? 1 : 0);
  expect(r.cues).toEqual([0, 1, 2]);
  expect(new Set(r.old.asked).size).toBe(r.old.asked.length);
});
