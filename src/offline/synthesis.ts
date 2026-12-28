import { SynthesisError } from '../core/providers/errors';
import type { SynthesisResult } from '../core/providers/types';
import { restoreSpeechOffsets } from '../core/speech-text';
import { withTimeout } from '../core/timeout';

/** A PDF Contents row can encode each printed dot as U+E020. Only collapse
 * a single repeated run separating a title from a final page number. A lone
 * private glyph can be part of a word, even in the same font. */
function pdfEntry(text: string) {
  if (!text.includes('\uE020\uE020')) return;
  const row = /^([^\uE020\r\n]+)\uE020{2,}[ \t]*(\d{1,5})$/u.exec(text);
  if (!row || !/\p{L}/u.test(row[1])) return;
  const title = row[1].trimEnd();
  const page = row[2];
  // The first unit in the gap becomes a space. All others are omitted.
  const removed: number[] = [];
  for (let i = title.length + 1; i < text.length - page.length; i++) removed.push(i);
  return { text: title + ' ' + page, removed };
}

/** The catalogue, memory cache and Reading share the original Speech Text
 * and its offsets. Adapt only a new request, after an exact Clip miss. */
export async function requestSpeech(
  text: string,
  { pdf, fishDownload, controller }: { pdf: boolean; fishDownload: boolean; controller: AbortController },
  send: (text: string, onAudioProgress?: () => void) => Promise<SynthesisResult>,
): Promise<SynthesisResult> {
  const entry = pdf ? pdfEntry(text) : undefined;
  const abort = () => controller.abort();
  const spoken = entry?.text ?? text;
  const result = fishDownload
    ? await waitForFishAudio(progress => send(spoken, progress), abort)
    : await withTimeout(send(spoken), 60_000, timeout, abort);
  return entry && result.timestamps
    ? { ...result, timestamps: restoreSpeechOffsets(result.timestamps, entry.removed) }
    : result;
}

const timeout = () => new SynthesisError('network', 'The speech service did not respond within 60 seconds.');

/** One idle timer per attempt. The outer deadline still bounds a stream
 * that trickles audio indefinitely. Neither timer changes iOS progress. */
async function waitForFishAudio(send: (progress: () => void) => Promise<SynthesisResult>, abort: () => void) {
  let idle: ReturnType<typeof setTimeout> | undefined;
  const request = new Promise<SynthesisResult>((resolve, reject) => {
    const expire = (error: SynthesisError) => { reject(error); abort(); };
    idle = setTimeout(() => expire(timeout()), 60_000);
    send(() => {
      clearTimeout(idle);
      idle = setTimeout(() => expire(new SynthesisError('network', 'No further audio arrived within 60 seconds.')), 60_000);
    }).then(resolve, reject);
  });
  try {
    return await withTimeout(
      request,
      120_000, () => new SynthesisError('network', 'The speech service did not finish within 120 seconds.'), abort,
    );
  } finally {
    clearTimeout(idle);
  }
}
