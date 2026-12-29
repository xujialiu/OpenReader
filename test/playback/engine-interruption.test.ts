import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ClipProvider } from '../../src/playback/clips';
import { createPlaybackEngine, type PlaybackEngine } from '../../src/playback/engine';

/**
 * iOS takes the Reading's audio away (#303): another app starts playing sound,
 * Siri, a call, an alarm. Does the engine say it has stopped, and does it carry
 * on only when iOS says it may?
 *
 * On the owner's iPhone the native engine stopped at `interruption.began` and
 * nothing told JavaScript, so the engine kept publishing `playing: true` and
 * the Player kept its Pause button over silence. When iOS ended the interruption
 * without `shouldResume`, or never ended it, the first press of the button
 * paused and only the second played.
 *
 * Real: the playback engine and its audio graph (`audio-graph.ts`).
 * Doubled: `react-native-audio-api`, as far as the graph can tell: the context's
 * resume and suspend, the source's queue, and the system events the
 * `AudioManager` sends, which the test sends as iOS would.
 */
const audio = vi.hoisted(() => {
  const world = {
    /** Whether the graph last asked the context to run: whether sound is coming out. */
    running: false,
    observing: false,
    nextResume: null as Promise<void> | null,
    listeners: new Map<string, Set<(event: unknown) => void>>(),
  };
  class AudioContext {
    sampleRate: number;
    destination = {};
    // A new context runs, as `audio-graph.ts` assumes (`let running = true`).
    constructor(options: { sampleRate: number }) { this.sampleRate = options.sampleRate; world.running = true; }
    createBufferQueueSource() {
      let ids = 0;
      return {
        playbackRate: { value: 1 },
        onPositionChangedInterval: 0,
        set onPositionChanged(_callback: unknown) {},
        set onBufferEnded(_callback: unknown) {},
        connect() {}, disconnect() {}, stop() {}, pause() {},
        enqueueBuffer: () => String(++ids),
        node: { start() {} },
      };
    }
    createBuffer(_channels: number, length: number) { return { length, copyToChannel() {} }; }
    async resume() {
      const pending = world.nextResume;
      world.nextResume = null;
      await pending;
      world.running = true;
    }
    async suspend() { world.running = false; }
    async close() {}
  }
  const AudioManager = {
    setAudioSessionOptions() {},
    setAudioSessionActivity: async (_active: boolean) => {},
    observeAudioInterruptions(enabled: boolean) { world.observing = enabled; },
    addSystemEventListener(name: string, listener: (event: unknown) => void) {
      const set = world.listeners.get(name) ?? new Set();
      set.add(listener);
      world.listeners.set(name, set);
      return { remove() { set.delete(listener); } };
    },
  };
  /** iOS's interruption notification, as the library hands it to JavaScript once interruptions are observed. */
  function interruption(type: 'began' | 'ended', shouldResume = false) {
    // Unobserved, the library sends nothing to JavaScript (`SystemNotificationManager.handleInterruption`).
    if (!world.observing) return;
    for (const listener of world.listeners.get('interruption') ?? []) listener({ type, shouldResume });
  }
  return { world, interruption, module: { AudioContext, AudioManager } };
});
vi.mock('react-native-audio-api', () => audio.module);

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const sentences = Array.from({ length: 6 }, (_, i) => {
  const text = `Sentence number ${i}.`;
  return { text, speakable: true, spans: [{ block: i, start: 0, end: text.length, textOffset: 0 }] };
});
const provider: ClipProvider = {
  id: 'local', capabilities: { wordTimestamps: false }, listVoices: async () => [],
  synthesize: async () => ({ audio: 'pcm', samples: new Uint8Array(24000), sampleRate: 24000 }),
};

const engines: PlaybackEngine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.dispose();
  audio.world.running = false;
  audio.world.observing = false;
  audio.world.listeners.clear();
  vi.restoreAllMocks();
});

/** A Reading that is playing and sounding; `published()` is the last state the engine told the Reading. */
async function playing(onError: (error: unknown) => void = (error) => { throw error; }) {
  let state = { playing: false, buffering: false };
  const engine = createPlaybackEngine({
    provider, voice: 'v',
    clock: { onClip: () => {}, onPosition: () => {} },
    onError, onState: (next) => { state = next; }, onOutOfText: () => {},
  });
  engines.push(engine);
  engine.load(sentences, 0);
  engine.play();
  await settle();
  expect(state).toEqual({ playing: true, buffering: false });
  expect(audio.world.running).toBe(true);
  return { engine, published: () => state };
}

describe('the shared Reading session (#967)', () => {
  it.each(['close', 'deactivation'] as const)('keeps the new Reading active after a delayed %s', async wait => {
    const hold = Promise.withResolvers<void>();
    const changes: boolean[] = [];
    vi.spyOn(audio.module.AudioManager, 'setAudioSessionActivity').mockImplementation(async active => {
      if (!active && wait === 'deactivation') await hold.promise;
      changes.push(active);
    });
    if (wait === 'close') vi.spyOn(audio.module.AudioContext.prototype, 'close').mockReturnValueOnce(hold.promise);
    const old = await playing();
    const closing = old.engine.dispose();
    await settle();
    const current = createPlaybackEngine({
      provider, voice: 'v', clock: { onClip() {}, onPosition() {} }, onError: error => { throw error; },
    });
    engines.push(current);
    current.load(sentences);
    current.play();
    await settle();
    hold.resolve();
    await closing;
    await settle();
    expect(current.snapshot()).toMatchObject({ playing: true, queued: 4 });
    expect(changes).toEqual(wait === 'close' ? [true, true] : [true, false, true]);
    await current.dispose();
    expect(changes.at(-1)).toBe(false);
  });

  it.each(['activation', 'source'] as const)('releases the session after Play recovers from failed %s setup', async step => {
    const error = new Error('Graph unavailable');
    const activity = vi.spyOn(audio.module.AudioManager, 'setAudioSessionActivity');
    const close = vi.spyOn(audio.module.AudioContext.prototype, 'close');
    if (step === 'activation') activity.mockRejectedValueOnce(error);
    else vi.spyOn(audio.module.AudioContext.prototype, 'createBufferQueueSource').mockImplementationOnce(() => { throw error; });
    const onError = vi.fn();
    const engine = createPlaybackEngine({
      provider, voice: 'v', clock: { onClip() {}, onPosition() {} }, onError,
    });
    engines.push(engine);
    engine.load(sentences);
    engine.play();
    await settle();
    expect(onError).toHaveBeenCalledWith(error);
    engine.play();
    await settle();
    expect(engine.snapshot()).toMatchObject({ playing: true, queued: 4 });
    await engine.dispose();
    expect(activity.mock.calls).toEqual(step === 'activation' ? [[true], [true], [false]] : [[true], [false], [true], [false]]);
    expect(close).toHaveBeenCalledTimes(step === 'activation' ? 1 : 2);
  });
});

describe('iOS takes the audio away while the Reading plays (#303)', () => {
  it.each(['before', 'during'])('keeps a refusal from %s an interruption until explicit Play (#1072)', async when => {
    const second = Promise.withResolvers<never>();
    const sent: string[] = [];
    const error = new Error('Missing response.');
    const onError = vi.fn();
    const engine = createPlaybackEngine({
      provider: { ...provider, synthesize: async (text, options) => {
        const first = !sent.includes(text);
        sent.push(text);
        if (first && text === sentences[1].text) return second.promise;
        return provider.synthesize(text, options);
      } },
      voice: 'v', clock: { onClip() {}, onPosition() {} }, onError,
    });
    engines.push(engine);
    engine.load(sentences.slice(0, 2));
    engine.play();
    await settle();
    if (when === 'during') audio.interruption('began');
    second.reject(error);
    await settle();
    if (when === 'before') audio.interruption('began');
    await settle();
    expect(onError).toHaveBeenCalledWith(error);
    audio.interruption('ended', true);
    await settle();
    expect(sent).toEqual([sentences[0].text, sentences[1].text]);
    expect(engine.snapshot()).toMatchObject({ playing: true, queued: 1 });
    engine.pause();
    engine.play();
    await settle();
    expect(sent).toEqual([sentences[0].text, sentences[1].text, sentences[1].text]);
    expect(engine.snapshot()).toMatchObject({ playing: true, queued: 2 });
  });

  it('waits for permitted resume before requesting the next section (#579)', async () => {
    const synthesize = vi.fn(provider.synthesize);
    const engine = createPlaybackEngine({
      provider: { ...provider, synthesize }, voice: 'v',
      clock: { onClip() {}, onPosition() {} }, onError: error => { throw error; },
    });
    engines.push(engine);
    engine.load(sentences.slice(0, 1));
    engine.play();
    await settle();
    expect(synthesize).toHaveBeenCalledTimes(1);
    audio.interruption('began');
    await settle();
    expect(engine.snapshot().playing).toBe(false);
    engine.extend(sentences);
    await settle();
    expect(synthesize).toHaveBeenCalledTimes(1);
    audio.interruption('ended', true);
    await settle();
    expect(engine.snapshot().playing).toBe(true);
    expect(synthesize).toHaveBeenCalledTimes(4);
  });

  it('the engine stops and says so, and the sound is stopped on its side too', async () => {
    const { published } = await playing();
    audio.interruption('began');
    await settle();
    expect(published().playing).toBe(false);
    expect(audio.world.running).toBe(false);
  });

  it('iOS gives the audio back saying the Reading may resume, as after a call: the Reading carries on by itself', async () => {
    const { published } = await playing();
    audio.interruption('began');
    await settle();
    audio.interruption('ended', true);
    await settle();
    expect(published()).toEqual({ playing: true, buffering: false });
    expect(audio.world.running).toBe(true);
  });

  it('iOS gives the audio back without saying it may resume: the Reading stays paused, and one Play plays', async () => {
    const { engine, published } = await playing();
    audio.interruption('began');
    await settle();
    audio.interruption('ended', false);
    await settle();
    expect(published().playing).toBe(false);
    expect(audio.world.running).toBe(false);
    engine.play();
    await settle();
    expect(published()).toEqual({ playing: true, buffering: false });
    expect(audio.world.running).toBe(true);
  });

  it('a Pause pressed during the interruption is not undone when iOS says the Reading may resume', async () => {
    const { engine, published } = await playing();
    audio.interruption('began');
    await settle();
    engine.play();
    await settle();
    engine.pause();
    await settle();
    audio.interruption('ended', true);
    await settle();
    expect(published().playing).toBe(false);
    expect(audio.world.running).toBe(false);
  });

  it('an interruption that begins while the owner has the Reading paused leaves it paused when it ends', async () => {
    const { engine, published } = await playing();
    engine.pause();
    await settle();
    audio.interruption('began');
    await settle();
    audio.interruption('ended', true);
    await settle();
    expect(published().playing).toBe(false);
    expect(audio.world.running).toBe(false);
  });
});

describe('the context refuses a resume (#433)', () => {
  async function pendingResume() {
    const onError = vi.fn();
    const r = await playing(onError);
    r.engine.pause();
    await settle();
    expect(audio.world.running).toBe(false);
    const error = new Error('resume refused');
    let refuse!: () => void;
    audio.world.nextResume = new Promise<void>((_resolve, reject) => { refuse = () => reject(error); });
    r.engine.play();
    await settle();
    expect(audio.world.nextResume).toBeNull(); // The resume has reached the native context.
    return { ...r, onError, refuse, error };
  }

  it('publishes a pause, preserves the queue and retries on one Play', async () => {
    const r = await pendingResume();
    const queued = r.engine.snapshot().queued;
    r.refuse();
    await settle();
    expect(r.onError.mock.calls).toEqual([[r.error]]);
    expect(r.published()).toEqual({ playing: false, buffering: false });
    expect(r.engine.snapshot()).toMatchObject({ queued, utterance: 0 });
    expect(audio.world.running).toBe(false);

    r.engine.play();
    await settle();
    expect(audio.world.running).toBe(true);
    expect(r.published()).toEqual({ playing: true, buffering: false });
  });

  it.each([false, true])('honours the later Pause or Pause and Play (play again: %s)', async (playAgain) => {
    const r = await pendingResume();
    r.engine.pause();
    if (playAgain) r.engine.play();
    r.refuse();
    await settle();
    expect(r.published()).toEqual({ playing: playAgain, buffering: false });
    expect(audio.world.running).toBe(playAgain);
    expect(r.onError).not.toHaveBeenCalled();
  });

  it('ignores a refusal from a disposed graph', async () => {
    const r = await pendingResume();
    await r.engine.dispose();
    r.refuse();
    await settle();
    expect(r.onError).not.toHaveBeenCalled();
  });
});
