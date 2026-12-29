import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPronunciationController } from '../../src/translation/pronunciation';
import { playPronunciation } from '../../src/translation/pronunciation-audio';

const audio = vi.hoisted(() => {
  const source = { onEnded: null as (() => void) | null, connect: vi.fn(), stop: vi.fn(), start: vi.fn() };
  const context = {
    destination: {}, createBufferSource: () => source, decodeAudioData: vi.fn(async () => ({})),
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
  };
  const listeners = new Map<string, (event: object) => void>();
  return { source, context, activate: vi.fn(async () => {}), remove: vi.fn(), listeners };
});
vi.mock('react-native-audio-api', () => ({
  AudioContext: vi.fn(function () { return audio.context; }),
  AudioManager: {
    addSystemEventListener(name: string, listener: (event: object) => void) {
      audio.listeners.set(name, listener);
      return { remove() {
        audio.remove();
        if (audio.listeners.get(name) === listener) audio.listeners.delete(name);
      } };
    },
    observeAudioInterruptions() {},
    setAudioSessionOptions() {}, setAudioSessionActivity: audio.activate,
  },
}));

beforeEach(() => {
  audio.listeners.clear();
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(4)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function reader(playing = true) {
  const resume = vi.fn(), failed = vi.fn(), changed = vi.fn();
  const controller = createPronunciationController({
    playing: () => playing, pause: () => { playing = false; }, resume, failed, changed,
    audio: (url, signal) => playPronunciation(url, signal, () => controller.stop(false)),
  });
  return { controller, resume, failed, changed };
}

const url = 'https://example.test/word.wav';
it.each(['routeChange', 'interruption', 'unchanged'] as const)(
  'honors %s during a pending native close before resuming the Reading (#829)', async event => {
    const close = Promise.withResolvers<void>();
    audio.context.close.mockReturnValueOnce(close.promise);
    const t = reader();
    const playing = t.controller.play(url);
    await vi.advanceTimersByTimeAsync(1);
    audio.source.onEnded?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(audio.context.close).toHaveBeenCalledOnce();
    expect(t.resume).not.toHaveBeenCalled();
    if (event === 'routeChange') audio.listeners.get(event)?.({ reason: 'OldDeviceUnavailable' });
    if (event === 'interruption') audio.listeners.get(event)?.({ type: 'began' });
    close.resolve();
    await playing;
    expect(t.resume).toHaveBeenCalledTimes(event === 'unchanged' ? 1 : 0);
    expect(t.failed).not.toHaveBeenCalled();
    expect(audio.source.stop).not.toHaveBeenCalled();
    expect(audio.listeners.size).toBe(0);
    expect(audio.remove).toHaveBeenCalledTimes(2);
  });

it('does not resume after output loss during cleanup of a failed decode (#829)', async () => {
  const close = Promise.withResolvers<void>();
  audio.context.decodeAudioData.mockRejectedValueOnce(new Error('No frames'));
  audio.context.close.mockReturnValueOnce(close.promise);
  const t = reader();
  const playing = t.controller.play(url);
  await vi.advanceTimersByTimeAsync(1);
  expect(audio.context.close).toHaveBeenCalledOnce();
  audio.listeners.get('routeChange')?.({ reason: 'OldDeviceUnavailable' });
  close.reject(new Error('Close failed'));
  await playing;
  expect(t.resume).not.toHaveBeenCalled();
  expect(audio.listeners.size).toBe(0);
});

it('releases the Reading at the pronunciation deadline, before late decoding finishes (#458)', async () => {
  vi.stubGlobal('fetch', () => new Promise(resolve => setTimeout(() => resolve(new Response(new ArrayBuffer(4))), 14900)));
  audio.context.decodeAudioData.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({}), 300)));
  // Closing the native context is itself asynchronous.
  audio.context.close.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 200)));
  const t = reader();
  const playing = t.controller.play(url);
  await vi.advanceTimersByTimeAsync(14999);
  expect(audio.context.decodeAudioData).toHaveBeenCalledOnce();
  expect(t.changed).toHaveBeenLastCalledWith(true);
  expect(t.resume).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(t.changed).toHaveBeenLastCalledWith(false);
  expect(t.failed).toHaveBeenCalledExactlyOnceWith('Pronunciation could not be played. Try again.');
  expect(t.resume).toHaveBeenCalledOnce();
  expect(audio.remove).toHaveBeenCalledTimes(2);
  expect(audio.context.close).toHaveBeenCalledOnce();

  await vi.advanceTimersByTimeAsync(200);
  await playing;
  expect(audio.source.start).not.toHaveBeenCalled();
  expect(t.failed).toHaveBeenCalledOnce();
  expect(t.resume).toHaveBeenCalledOnce();
  expect(audio.context.close).toHaveBeenCalledOnce();
});

it.each(['activation', 'resume'] as const)('ends a pending %s at the deadline and leaves a paused Reading paused', async (stage) => {
  const held = stage === 'activation' ? audio.activate : audio.context.resume;
  let reject!: (error: Error) => void;
  held.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  const t = reader(false);
  const playing = t.controller.play(url);
  await vi.advanceTimersByTimeAsync(15000);
  expect(held).toHaveBeenCalledOnce();
  expect(t.failed).toHaveBeenCalledOnce();
  expect(t.changed).toHaveBeenLastCalledWith(false);
  expect(audio.remove).toHaveBeenCalledTimes(2);
  expect(audio.context.close).toHaveBeenCalledTimes(stage === 'activation' ? 0 : 1);

  reject(new Error('late native failure'));
  await playing;
  expect(audio.source.start).not.toHaveBeenCalled();
  expect(t.resume).not.toHaveBeenCalled();
  expect(t.failed).toHaveBeenCalledOnce();
});

it('stops receiving a refused Pronunciation body and restores the Reading once (#570)', async () => {
  const response = new Response(new ReadableStream(), { status: 503 });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetcher);
  const t = reader();
  await t.controller.play(url);
  expect(t.failed).toHaveBeenCalledExactlyOnceWith('Pronunciation could not be played. Try again.');
  expect(t.resume).toHaveBeenCalledOnce();
  expect(audio.activate).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(response.bodyUsed).toBe(false);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('reports a decode error immediately and restores interrupted Reading once', async () => {
  audio.context.decodeAudioData.mockRejectedValueOnce(new Error('Failed to decode any frames'));
  const t = reader();
  await t.controller.play(url);
  expect(t.failed).toHaveBeenCalledOnce();
  expect(t.resume).toHaveBeenCalledOnce();
  expect(audio.source.start).not.toHaveBeenCalled();
  expect(audio.context.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('restarting releases a pending decode without a failure or an early resume', async () => {
  let finish!: (buffer: object) => void;
  audio.context.decodeAudioData.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const t = reader();
  const first = t.controller.play(url);
  await vi.advanceTimersByTimeAsync(10);
  const second = t.controller.play(url);
  await vi.advanceTimersByTimeAsync(10);
  expect(audio.remove).toHaveBeenCalledTimes(2);
  expect(audio.context.close).toHaveBeenCalledOnce();
  expect(audio.source.start).toHaveBeenCalledOnce();
  finish({});
  await first;
  expect(t.changed).toHaveBeenLastCalledWith(true);
  expect(t.resume).not.toHaveBeenCalled();
  expect(audio.source.start).toHaveBeenCalledOnce();
  audio.source.onEnded?.();
  await second;
  expect(t.resume).toHaveBeenCalledOnce();
  expect(t.failed).not.toHaveBeenCalled();
  expect(audio.context.close).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['ended', 'failed', 'cancelled'] as const)(
  'releases an unfinished native close after Pronunciation %s (#991)', async outcome => {
    const close = Promise.withResolvers<void>();
    audio.context.close.mockReturnValueOnce(close.promise);
    if (outcome === 'failed') {
      audio.context.decodeAudioData.mockImplementationOnce(() =>
        new Promise((_, reject) => setTimeout(() => reject(new Error('No frames')), 14900)));
    }
    const t = reader();
    const playing = t.controller.play(url);
    await vi.advanceTimersByTimeAsync(14900);
    if (outcome !== 'failed') audio.source.onEnded?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(audio.context.close).toHaveBeenCalledOnce();
    expect(t.resume).not.toHaveBeenCalled();
    if (outcome === 'cancelled') t.controller.stop(false);
    await vi.advanceTimersByTimeAsync(outcome === 'cancelled' ? 0 : 99);
    expect(t.changed).toHaveBeenLastCalledWith(false);
    expect(t.failed).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
    expect(t.resume).toHaveBeenCalledTimes(outcome === 'cancelled' ? 0 : 1);
    expect(audio.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    close.reject(new Error('Late close failure'));
    await playing;
    expect(audio.context.close).toHaveBeenCalledOnce();
    expect(t.failed).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
    expect(t.resume).toHaveBeenCalledTimes(outcome === 'cancelled' ? 0 : 1);
  });
