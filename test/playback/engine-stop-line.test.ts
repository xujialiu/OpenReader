import { afterEach, describe, expect, it, vi } from 'vitest';

import { segmentDocument } from '../../src/app/segment';
import type { ClipProvider } from '../../src/playback/clips';
import { createPlaybackEngine, type PlaybackEngine } from '../../src/playback/engine';

/**
 * **The stop line (#326).** The Sleep Timer asks the engine to pause by itself
 * once speech has finished one sentence: the one being spoken when a length
 * runs out, or the last of a chapter. The read-ahead has usually queued the
 * sentences after it already, so they are taken off; the next Play then reads
 * on from the sentence after the line, and nothing is said twice.
 *
 * The audio thread is `engine-missing-audio.test.ts`'s, copied: an empty
 * queue renders nothing, a buffer's end event comes once its content has been
 * output, and `dequeueBuffer` sends no end event.
 */
const engines: PlaybackEngine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.dispose();
  audio.flags.holdDecode = false;
  audio.held.length = 0;
});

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

const LINES = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} is here.`);

it.each([true, false])('starts no more speech after the front fails, first reply refused first=%s (#579)', async refusedFirst => {
  const front = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const sent: number[] = [];
  const afterStop: number[] = [];
  const onError = vi.fn();
  const provider: ClipProvider = {
    id: 'compatible', capabilities: { wordTimestamps: false }, listVoices: async () => [],
    async synthesize(text) {
      const index = LINES.indexOf(text);
      if (!engine.snapshot().playing) afterStop.push(index);
      const firstTry = !sent.includes(index);
      sent.push(index);
      if (firstTry && index === 0) await front.promise;
      if (firstTry && index === 1) await second.promise;
      return { audio: 'pcm', samples: new Uint8Array(24_000), sampleRate: 24_000 };
    },
  };
  const engine = createPlaybackEngine({
    provider, voice: 'fixture', clock: { onClip() {}, onPosition() {} }, onError,
  });
  engines.push(engine);
  engine.load(segmentDocument(LINES.slice(0, 4).map(text => ({ text, role: 'paragraph' as const })), 'en'));
  engine.play();
  await settle();
  expect(sent).toEqual([0, 1]);
  if (!refusedFirst) { second.resolve(); await settle(); }
  const refused = Error('No audio');
  front.reject(refused);
  await settle();
  expect(engine.snapshot().playing).toBe(false);
  expect(onError).toHaveBeenLastCalledWith(refused);
  second.resolve();
  await settle();
  expect(afterStop).toEqual([]);
  if (refusedFirst) expect(sent).toEqual([0, 1]);
  engine.play();
  await settle();
  expect(sent.slice().sort()).toEqual([0, 0, 1, 2, 3]);
  expect(engine.snapshot()).toMatchObject({ playing: true, queued: 4 });
});

describe('Reading requests waiting for Consent (#576)', () => {
  function gated(texts = LINES.slice(0, 6)) {
    const answer = Promise.withResolvers<void>();
    const sent: string[] = [];
    const ensureConsent = vi.fn(() => answer.promise);
    const onError = vi.fn();
    const onClip = vi.fn();
    const provider: ClipProvider = {
      id: 'compatible', capabilities: { wordTimestamps: false }, listVoices: async () => [],
      ensureConsent,
      async synthesize(text) {
        sent.push(text);
        return { audio: 'pcm', samples: new Uint8Array(24_000), sampleRate: 24_000 };
      },
    };
    const engine = createPlaybackEngine({ provider, voice: 'fixture', clock: { onClip, onPosition() {} }, onError });
    engines.push(engine);
    engine.load(segmentDocument(texts.map(text => ({ text, role: 'paragraph' as const })), 'en'));
    engine.play();
    return { engine, answer, sent, ensureConsent, onError, onClip };
  }

  it('waits for another Play after the answer arrives while paused', async () => {
    const r = gated();
    await settle();
    expect(r.ensureConsent).toHaveBeenCalledTimes(2);
    r.engine.pause();
    r.answer.resolve();
    await settle();
    expect(r.sent).toEqual([]);
    expect(r.engine.snapshot()).toMatchObject({ playing: false, fetching: 0 });
    expect(r.onClip).not.toHaveBeenCalled();
    expect(r.onError).not.toHaveBeenCalled();
    r.engine.play();
    await settle();
    expect(r.sent).toEqual(LINES.slice(0, 4));
    expect(r.onClip).toHaveBeenCalledTimes(1);
  });

  it.each(['dispose', 'seek', 'silence', 'stop', 'resume'] as const)(
    'rechecks the active location and limit after %s', async action => {
      const r = gated();
      await settle();
      expect(r.sent).toEqual([]);
      if (action === 'dispose') await r.engine.dispose();
      if (action === 'seek') r.engine.seek(5);
      if (action === 'silence') r.engine.silence();
      if (action === 'stop') r.engine.stopAfter(0);
      if (action === 'resume') { r.engine.pause(); r.engine.play(); }
      r.answer.resolve();
      await settle();
      const expected = action === 'resume' ? LINES.slice(0, 4)
        : action === 'seek' ? [LINES[5]] : action === 'stop' ? [LINES[0]] : [];
      expect(r.sent).toEqual(expected);
      expect(r.onError).not.toHaveBeenCalled();
    },
  );

  it('serves the new occurrence when the former caller is stale and the words are the same', async () => {
    const r = gated([LINES[0], LINES[1], LINES[0]]);
    await settle();
    r.engine.seek(2);
    r.answer.resolve();
    await settle();
    expect(r.sent).toEqual([LINES[0]]);
    expect(r.onClip).toHaveBeenCalledWith(expect.objectContaining({ utterance: 2 }));
    expect(r.onError).not.toHaveBeenCalled();
  });

  it('a cache miss at a new paused position waits for Play without repeating Consent', async () => {
    const r = gated();
    await settle();
    r.engine.pause();
    r.engine.seek(5);
    r.answer.resolve();
    await settle();
    expect(r.sent).toEqual([]);
    expect(r.ensureConsent).toHaveBeenCalledTimes(2);
    expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 5, fetching: 0 });
    r.engine.play();
    await settle();
    expect(r.sent).toEqual([LINES[5]]);
    expect(r.onError).not.toHaveBeenCalled();
  });

  it('does not dispatch a pending replacement Voice after cancellation', async () => {
    const r = gated();
    r.answer.resolve();
    await settle();
    const permitted = Promise.withResolvers<void>();
    const ensureConsent = vi.fn(() => permitted.promise);
    const synthesize = vi.fn<ClipProvider['synthesize']>();
    const failed = vi.fn();
    r.engine.switchVoice({ id: 'compatible', capabilities: { wordTimestamps: false }, listVoices: async () => [],
      ensureConsent, synthesize }, 'next', vi.fn(), failed);
    await settle();
    expect(ensureConsent).toHaveBeenCalled();
    r.engine.cancelVoiceSwitch();
    permitted.resolve();
    await settle();
    expect(synthesize).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(r.engine.snapshot().playing).toBe(true);
  });
});

/** A Reading of `LINES` from the first sentence, already playing, with every Provider answer immediate. */
function reading(encodedAt?: number) {
  Object.assign(audio.world, { hz: 0, source: null, suspended: false, frames: 0, ids: 0 });
  const utterances = segmentDocument(LINES.map((text) => ({ text, role: 'paragraph' as const })), 'en');
  const asked: number[] = [];
  const provider: ClipProvider = {
    id: 'compatible', capabilities: { wordTimestamps: false }, listVoices: async () => [],
    async synthesize(text) {
      const index = LINES.indexOf(text);
      asked.push(index);
      if (index === encodedAt) return { audio: 'encoded', mediaType: 'audio/mpeg', bytes: Uint8Array.of(1) };
      return { audio: 'pcm', samples: new Uint8Array(Math.round(audio.SPEECH * 24_000) * 2), sampleRate: 24_000 };
    },
  };
  const cues: number[] = [];
  const states: boolean[] = [];
  const lines: number[] = [];
  const notes: string[] = [];
  const engine = createPlaybackEngine({
    provider, voice: 'alloy', gap: { sentenceMs: 0, paragraphMs: 0 },
    clock: { onClip: (cue) => cues.push(cue.utterance), onPosition() {} },
    onError: (error) => notes.push(`error ${String(error)}`),
    onState: (state) => states.push(state.playing),
    onOutOfText: () => notes.push('out of text'),
    onStopLine: (utterance) => lines.push(utterance),
  });
  engines.push(engine);
  engine.load(utterances, 0);
  engine.play();

  /** Turn the clock: the audio thread renders and the engine answers its events. */
  async function run(seconds: number) {
    await settle();
    const until = audio.world.frames + seconds * 24_000;
    while (audio.world.frames < until) if (audio.quantum()) await settle();
    await settle();
  }
  /** The buffers on the native queue, by how many there are. */
  const queued = () => audio.world.source?.queue.length ?? 0;
  const told = () => JSON.stringify({ snapshot: engine.snapshot(), cues, states, lines, notes, asked, queued: queued() });
  return { engine, cues, states, lines, notes, asked, run, queued, told };
}

describe('a stop line set while its sentence is being spoken (#326)', () => {
  it('takes the sentences queued after it off, and pauses when it ends', async () => {
    const r = reading();
    await r.run(0.2);
    expect(r.queued(), r.told()).toBeGreaterThan(1); // the read-ahead is on the queue
    r.engine.stopAfter(0);
    expect(r.queued(), r.told()).toBe(1);
    await r.run(3);
    expect({ lines: r.lines, cues: r.cues, playing: r.states.at(-1), notes: r.notes }, r.told())
      .toEqual({ lines: [0], cues: [0], playing: false, notes: [] });
    expect(r.engine.snapshot(), r.told()).toMatchObject({ playing: false, utterance: 0, queued: 0 });
  });

  it('is followed by a Play that reads on from the next sentence', async () => {
    const r = reading();
    await r.run(0.2);
    r.engine.stopAfter(0);
    await r.run(3);
    const asked = r.asked.length;
    r.engine.play();
    await r.run(0.2);
    expect({ cues: r.cues, playing: r.states.at(-1), lines: r.lines }, r.told()).toEqual({ cues: [0, 1], playing: true, lines: [0] });
    // The sentences taken off the queue were kept: nothing is asked for twice.
    expect(new Set(r.asked).size, r.told()).toBe(r.asked.length);
    expect(r.asked.length, r.told()).toBeGreaterThanOrEqual(asked);
  });

  it('behind the sentence being spoken is that sentence', async () => {
    const r = reading();
    await r.run(1.2); // into the third sentence
    const speaking = r.engine.snapshot().utterance;
    expect(speaking, r.told()).toBeGreaterThan(0);
    r.engine.stopAfter(0);
    await r.run(3);
    expect(r.lines, r.told()).toEqual([speaking]);
    expect(r.cues.at(-1), r.told()).toBe(speaking);
  });
});

describe('a stop line further on', () => {
  it('fetches nothing past it, and the Reading stops at its end', async () => {
    const r = reading();
    r.engine.stopAfter(2);
    await r.run(5);
    expect({ lines: r.lines, cues: r.cues, playing: r.states.at(-1) }, r.told()).toEqual({ lines: [2], cues: [0, 1, 2], playing: false });
    expect(Math.max(...r.asked), r.told()).toBe(2);
  });

  it('at the last sentence of the text is a stop, not running out of text', async () => {
    const r = reading();
    r.engine.stopAfter(LINES.length - 1);
    await r.run(10);
    expect({ lines: r.lines, notes: r.notes }, r.told()).toEqual({ lines: [LINES.length - 1], notes: [] });
  });
});

describe('a stop line taken back or overtaken', () => {
  it('null lets the Reading read on', async () => {
    const r = reading();
    await r.run(0.2);
    r.engine.stopAfter(0);
    r.engine.stopAfter(null);
    await r.run(2.2);
    expect({ lines: r.lines, playing: r.states.at(-1) }, r.told()).toEqual({ lines: [], playing: true });
    expect(r.cues.length, r.told()).toBeGreaterThan(2);
  });

  it('goes with a seek, which the caller states again', async () => {
    const r = reading();
    await r.run(0.2);
    r.engine.stopAfter(1);
    r.engine.seek(5);
    await r.run(2.2);
    expect(r.lines, r.told()).toEqual([]);
    expect(r.cues.at(-1), r.told()).toBeGreaterThan(5);
  });

  it('whose sentence was finished when the Reading paused is dropped by the next Play', async () => {
    const r = reading();
    await r.run(0.2);
    r.engine.stopAfter(0);
    await r.run(3);
    // Paused at the end of sentence 0; a new line on the finished sentence.
    r.engine.stopAfter(0);
    r.engine.play();
    await r.run(1.2);
    expect({ lines: r.lines, playing: r.states.at(-1) }, r.told()).toEqual({ lines: [0], playing: true });
    expect(r.cues.at(-1), r.told()).toBeGreaterThan(1);
  });
});

describe('the stop line moves while a Clip is decoding (#434)', () => {
  it.each([false, true])('holds the next Clip for Play (decode finishes after the pause: %s)', async (afterPause) => {
    audio.flags.holdDecode = true;
    const r = reading(1);
    await r.run(0.1);
    expect(audio.held).toHaveLength(1);
    expect(r.queued()).toBe(1);
    r.engine.stopAfter(0);
    if (afterPause) {
      await r.run(1);
      expect(r.lines).toEqual([0]);
      r.engine.stopAfter(null); // The Reading clears the timer that just fired.
    }
    audio.flags.holdDecode = false;
    audio.held.shift()!();
    await settle();
    expect(r.queued()).toBe(afterPause ? 0 : 1);
    await r.run(1);
    expect(r.cues).toEqual([0]);
    expect(r.lines).toEqual([0]);
    expect(r.engine.snapshot()).toMatchObject({ playing: false, utterance: 0, queued: 0 });

    r.engine.play();
    await r.run(0.7);
    expect(r.cues).toEqual([0, 1, 2]);
    expect(r.asked.filter((index) => index === 1)).toEqual([1]);
  });

  it.each([1, 2])('cancelling the line before sentence %i finishes decoding preserves book order', async (encodedAt) => {
    audio.flags.holdDecode = true;
    const r = reading(encodedAt);
    await r.run(0.1);
    expect(audio.held).toHaveLength(1);
    expect(r.queued()).toBe(encodedAt);
    r.engine.stopAfter(0);
    r.engine.stopAfter(null);
    audio.flags.holdDecode = false;
    audio.held.shift()!();
    await r.run(1.2);
    expect(r.lines).toEqual([]);
    expect(r.cues).toEqual([0, 1, 2]);
  });
});
