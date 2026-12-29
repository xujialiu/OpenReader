import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAudioGraph, createNativeAudioContext } from '../../src/playback/audio-graph';
import { createPronunciationController } from '../../src/translation/pronunciation';
import { playPronunciation } from '../../src/translation/pronunciation-audio';

const fake = vi.hoisted(() => {
  const source = { onEnded: null as (() => void) | null, connect: vi.fn(), stop: vi.fn(), buffer: null,
    start: vi.fn(() => { source.onEnded?.(); }) };
  const context = { sampleRate: 24000, destination: {},
    createBufferQueueSource: () => ({ connect() {}, disconnect() {}, stop() {} }), createBufferSource: () => source, decodeAudioData: vi.fn(async () => ({})),
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const construct = vi.fn(function () { return context; });
  return { context, source, construct };
});
vi.mock('react-native-audio-api', () => ({
  AudioContext: fake.construct,
  AudioManager: {
    addSystemEventListener: () => ({ remove() {} }), observeAudioInterruptions() {},
    getDevicePreferredSampleRate: () => 24000, setAudioSessionOptions() {}, setAudioSessionActivity: async () => {},
  },
}));
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

it('opts out explicitly for both explicit-rate narration and device-rate contexts', () => {
  expect(createNativeAudioContext(24000)).toBe(fake.context);
  expect(createNativeAudioContext()).toBe(fake.context);
  expect(fake.construct.mock.calls).toEqual([
    [{ sampleRate: 24000, enableWorklets: false }], [{ sampleRate: undefined, enableWorklets: false }],
  ]);
});

it.each([1, 2])('keeps speech from every decoded channel in the mono Clip (%i channels, #946)', async count => {
  const clip = { utterance: 0, audio: 'encoded' as const, mediaType: 'audio/wav', bytes: Uint8Array.of(1), words: null };
  const channels = [Float32Array.of(0, 1, -0.5, 1), Float32Array.of(0.5, 0, 0.5, 1)].slice(0, count);
  fake.context.decodeAudioData.mockResolvedValueOnce({
    numberOfChannels: count, getChannelData: (index: number) => channels[index],
  });
  const graph = await createAudioGraph(clip, {
    onPosition() {}, onBufferEnded() {}, onOutputLost() {}, onInterrupted() {}, onInterruptionEnded() {},
    onError(error) { throw error; },
  });
  try {
    const { samples, duration } = await graph.prepare(clip);
    expect([...samples]).toEqual(count === 1 ? [0, 1, -0.5, 1] : [0.25, 0.5, 0, 1]);
    expect(duration).toBe(4 / 24000);
    expect(samples.buffer).not.toBe(channels[0].buffer);
    expect([...channels[0]]).toEqual([0, 1, -0.5, 1]);
  } finally {
    await graph.dispose();
  }
});

it('pronunciation really constructs a native-only graph and closes it after the source ends', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) })));
  await playPronunciation('https://example.test/pronunciation.wav', new AbortController().signal, vi.fn());
  expect(fake.construct).toHaveBeenCalledExactlyOnceWith({ sampleRate: undefined, enableWorklets: false });
  expect(fake.context.decodeAudioData).toHaveBeenCalledOnce();
  expect(fake.context.resume).toHaveBeenCalledOnce();
  expect(fake.source.start).toHaveBeenCalledOnce();
  expect(fake.context.close).toHaveBeenCalledOnce();
});

it.each(['timeout', 'manual stop'] as const)('handles a %s while decoding pronunciation (#458)', async (reason) => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('fetch', () => new Promise(resolve => setTimeout(() => resolve(new Response(new ArrayBuffer(4))), 14900)));
    fake.context.decodeAudioData.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({}), 300)));
    const pause = vi.fn(), resume = vi.fn(), failed = vi.fn();
    const controller = createPronunciationController({
      playing: () => true, pause, resume, failed, changed: vi.fn(),
      audio: (url, signal) => playPronunciation(url, signal, vi.fn()),
    });

    const playing = controller.play('https://example.test/pronunciation.wav');
    await vi.advanceTimersByTimeAsync(14900);
    expect(fake.context.decodeAudioData).toHaveBeenCalledOnce();
    if (reason === 'manual stop') controller.stop(false);
    await vi.advanceTimersByTimeAsync(300);
    await playing;

    expect(fake.source.start).not.toHaveBeenCalled();
    expect(fake.context.close).toHaveBeenCalledOnce();
    expect(pause).toHaveBeenCalledOnce();
    if (reason === 'timeout') {
      expect(failed).toHaveBeenCalledExactlyOnceWith('Pronunciation could not be played. Try again.');
      expect(resume).toHaveBeenCalledOnce();
    } else {
      expect(failed).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
    }
  } finally {
    vi.useRealTimers();
  }
});
