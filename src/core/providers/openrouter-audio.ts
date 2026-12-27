import { alignWordsToText, type TimedWord } from '../align';
import { base64ToBytes, declaredRate, readClip } from './audio';
import { SynthesisError } from './errors';
import type { SpeechRoute } from './openrouter-catalog';
import { openRouterJSON } from './openrouter-http';
import { responseBytes } from './response';
import type { SynthesisResult } from './types';

const ENCODED = { mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/opus', flac: 'audio/flac' };
const essence = (value: string | null) => value?.split(';')[0].trim().toLowerCase();

function audioClip(bytes: Uint8Array<ArrayBuffer>, mediaType: string | null, format: SpeechRoute['format']): SynthesisResult {
  if (!bytes.length) throw new SynthesisError('decode-failed', 'OpenRouter returned no audio.');
  const type = essence(mediaType);
  if (!type || type === 'application/octet-stream') {
    if (format !== 'pcm') mediaType = ENCODED[format];
  } else if (!type.startsWith('audio/')) {
    throw new SynthesisError('decode-failed', 'OpenRouter returned a non-audio response.');
  }
  const clip = readClip(bytes, mediaType);
  if (clip.audio === 'encoded') return clip;
  const rate = declaredRate(mediaType);
  if (rate) return { ...clip, sampleRate: rate };
  // Only HeyGen Voice 1 is routed to raw PCM. For any other adapter a
  // surprise PCM reply needs an explicit rate to play at the right speed.
  if (format !== 'pcm') throw new SynthesisError('decode-failed', 'OpenRouter returned PCM without a sample rate.');
  return { ...clip, sampleRate: 44_100 };
}

function timedWords(words: unknown): TimedWord[] {
  if (!Array.isArray(words)) return [];
  const result: TimedWord[] = [];
  for (const item of words) {
    if (typeof item?.text !== 'string' || !item.text.trim()) continue;
    const { text, start, end } = item;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    if (result.length && start < result[result.length - 1].start) return [];
    result.push({ text, start, end });
  }
  return result;
}

type TimedAudio = { audio?: unknown; media_type?: unknown; words?: unknown };

/** Accept the Clip the service actually returned, even when a timed request
 * yields only audio. Missing or unusable words never justify another POST. */
export async function openRouterClip(reply: Response, route: SpeechRoute, text: string, signal: AbortSignal): Promise<SynthesisResult> {
  const type = reply.headers.get('Content-Type');
  if (essence(type) !== 'application/json') {
    return audioClip(await responseBytes(reply, 'OpenRouter speech', signal), type, route.format);
  }
  const body = await openRouterJSON<TimedAudio | null>(reply, signal);
  if (typeof body?.audio !== 'string') throw new SynthesisError('decode-failed', 'OpenRouter returned no audio.');
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = base64ToBytes(body.audio); }
  catch { throw new SynthesisError('decode-failed', 'OpenRouter returned invalid base64 audio.'); }
  const clip = audioClip(bytes, typeof body.media_type === 'string' ? body.media_type : null, route.format);
  const words = timedWords(body.words);
  const timestamps = words.length ? alignWordsToText(words, text) : [];
  return timestamps.length ? { ...clip, timestamps } : clip;
}
