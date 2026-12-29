import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AudioContext } from 'react-native-audio-api';
import { readClip } from '../../src/core/providers/audio';
import { createAudioGraph } from '../../src/playback/audio-graph';
import { prepareClip } from '../../src/playback/clips';

// Keep the real constructor's rate checks while doubling its native dependencies.
vi.mock('react-native-audio-api', async () => ({
  AudioContext: (await vi.importActual<{ default: typeof AudioContext }>(
    '../../node_modules/react-native-audio-api/src/core/AudioContext',
  )).default,
  AudioManager: {
    setAudioSessionOptions() {}, async setAudioSessionActivity() {},
    observeAudioInterruptions() {}, addSystemEventListener() {},
  },
}));

const native = vi.hoisted(() => ({
  worker: {}, createAudioRuntime: vi.fn(), createAudioContext: vi.fn(),
  close: vi.fn(), resume: vi.fn(), suspend: vi.fn(),
}));
vi.mock('../../node_modules/react-native-audio-api/src/AudioAPIModule', () => ({ default: { createAudioRuntime: native.createAudioRuntime } }));
vi.mock('../../node_modules/react-native-audio-api/src/system', () => ({ default: { getDevicePreferredSampleRate: () => 48000 } }));
vi.mock('../../node_modules/react-native-audio-api/src/core/BaseAudioContext', () => ({ default: class {
  constructor(readonly context: { sampleRate: number }) {}
  get sampleRate() { return this.context.sampleRate; }
  createBufferQueueSource() { return { connect() {}, disconnect() {}, stop() {} }; }
} }));
vi.mock('../../node_modules/react-native-audio-api/src/core/MediaElementAudioSourceNode', () => ({ default: class {} }));

beforeEach(() => {
  vi.clearAllMocks();
  native.createAudioRuntime.mockReturnValue(native.worker);
  native.createAudioContext.mockImplementation((sampleRate: number) => ({
    sampleRate, close: native.close, resume: native.resume, suspend: native.suspend,
  }));
  vi.stubGlobal('createAudioContext', native.createAudioContext);
});
afterEach(() => vi.unstubAllGlobals());

it('the actual patched constructor can create and close native-only contexts without any Worklets runtime (#333)', async () => {
  const options = { sampleRate: 24000, enableWorklets: false };
  for (let i = 0; i < 10; i++) {
    const context = new AudioContext(options);
    await context.resume(); await context.suspend(); await context.close();
  }
  expect(native.createAudioRuntime).not.toHaveBeenCalled();
  expect(native.createAudioContext).toHaveBeenCalledTimes(10);
  expect(native.createAudioContext).toHaveBeenLastCalledWith(24000, null);
  expect(native.resume).toHaveBeenCalledTimes(10);
  expect(native.suspend).toHaveBeenCalledTimes(10);
  expect(native.close).toHaveBeenCalledTimes(10);
});

it.each([24_000, 96_000, 192_000])('prepares a one-second first Clip at %i Hz (#948)', async hz => {
  const clip = prepareClip(0, readClip(new Uint8Array(2 * hz), `audio/pcm;rate=${hz}`));
  const graph = await createAudioGraph(clip, {
    onPosition() {}, onBufferEnded() {}, onOutputLost() {}, onInterrupted() {}, onInterruptionEnded() {},
    onError(error) { throw error; },
  });
  try {
    const audio = await graph.prepare(clip);
    expect(graph.sampleRate).toBe(Math.min(hz, 96_000));
    expect(audio.samples.length).toBe(graph.sampleRate);
    expect(audio.duration).toBe(1);
  } finally {
    await graph.dispose();
  }
});

it('keeps upstream worker-enabled defaults and sample-rate validation unchanged', () => {
  new AudioContext();
  expect(native.createAudioRuntime).toHaveBeenCalledOnce();
  expect(native.createAudioContext).toHaveBeenCalledExactlyOnceWith(48000, native.worker);
  expect(() => new AudioContext({ sampleRate: 1 })).toThrow('sampleRate');
  expect(native.createAudioContext).toHaveBeenCalledTimes(1);
});
