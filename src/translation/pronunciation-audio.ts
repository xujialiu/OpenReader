import { AudioManager, type AudioContext, type AudioBufferSourceNode } from 'react-native-audio-api';
import { createNativeAudioContext } from '../playback/audio-graph';

/** A selection can interrupt Play before an audio graph even exists. */
export function watchAudioLoss(onAudioLost: () => void): () => void {
  const route = AudioManager.addSystemEventListener('routeChange', (event) => {
    if (event.reason === 'OldDeviceUnavailable') onAudioLost();
  });
  AudioManager.observeAudioInterruptions(true);
  const interruption = AudioManager.addSystemEventListener('interruption', (event) => {
    if (event.type === 'began') onAudioLost();
  });
  return () => { route?.remove(); interruption?.remove(); };
}

/**
 * A short-lived graph for dictionary-supplied audio; no lock-screen ownership.
 *
 * `onAudioLost` is called when the sound cannot go on: the headphones came out,
 * or iOS took the audio away (#303). Interruptions are observed in JavaScript
 * since #303 (`audio-graph.ts`), so the library no longer resumes this graph by
 * itself; an interrupted Pronunciation ends here instead of running to its deadline.
 */
export async function playPronunciation(url: string, signal: AbortSignal, onAudioLost: () => void): Promise<void> {
  let context: AudioContext | undefined;
  let source: AudioBufferSourceNode | undefined;
  const abort = new AbortController();
  let end: (() => void) | null = null;
  const stop = () => {
    if (abort.signal.aborted) return;
    abort.abort();
    if (source) { source.onEnded = null; try { source.stop(); } catch { /* May still be decoding. */ } }
    end?.();
  };
  signal.addEventListener('abort', stop);
  const unwatch = watchAudioLoss(() => {
    if (signal.aborted) return; // A newer Pronunciation can own the pause during close.
    onAudioLost();
    stop();
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    if (!abort.signal.aborted) { timedOut = true; stop(); }
  }, 15000);
  // Native setup cannot be aborted. A late completion must not start the
  // source or revive a graph already closed by stop (#458).
  const start = async (finished: () => void) => {
    const response = await fetch(url, { signal: abort.signal });
    if (abort.signal.aborted) return;
    if (!response.ok) {
      abort.abort(); // Stop the unused error body without cancelling the controller's failure report.
      throw new Error('Pronunciation unavailable.');
    }
    const bytes = await response.arrayBuffer();
    if (abort.signal.aborted) return;
    AudioManager.setAudioSessionOptions({ iosCategory: 'playback', iosMode: 'spokenAudio' });
    await AudioManager.setAudioSessionActivity(true);
    if (abort.signal.aborted) return;
    context = createNativeAudioContext();
    const buffer = await context.decodeAudioData(bytes);
    if (abort.signal.aborted) return;
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onEnded = finished;
    await context.resume();
    if (abort.signal.aborted) return;
    source.start();
  };
  try {
    if (signal.aborted) return;
    // Stop must finish the wait even while start is still pending.
    await new Promise<void>((resolve, reject) => {
      end = resolve;
      void start(resolve).catch(reject);
    });
    if (timedOut) throw new Error('Pronunciation timed out.');
  } finally {
    try {
      if (source) { source.onEnded = null; source = undefined; }
      const closing = context?.close();
      // Stop can also arrive after playback or decoding finished. Bound the
      // close wait without replacing that outcome with a late error (#991).
      if (abort.signal.aborted) void closing?.catch(() => {});
      else if (closing) await Promise.race([closing, new Promise<void>(resolve => { end = resolve; })]);
    } finally {
      // The controller can still resume the Reading until this wait ends (#829).
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      unwatch();
    }
  }
}
