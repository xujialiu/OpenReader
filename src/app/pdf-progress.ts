import type { ReadingPlace } from '../core/document';
import type { PdfLayout } from '../core/document/pdf';
import { pdfPositionSpans, pdfSilentResume } from '../core/document/pdf-position';
import { pdfNarration } from '../core/document/pdf-narration';
import type { Utterance } from '../core/segmenter';
import { resolveResume, type Resume } from '../renderer/cursor';

/** Measure the sentence the Reading would resume, once in reading order even
 * when several pages claim its Clip. Use the same non-space weight as EPUB. */
export function pdfReadingPercentage(layout: PdfLayout, place: ReadingPlace): number | null;
export function pdfReadingPercentage(layout: PdfLayout, place: ReadingPlace, signal: AbortSignal): number | null | Promise<number | null>;
export function pdfReadingPercentage(layout: PdfLayout, place: ReadingPlace, signal?: AbortSignal) {
  if (signal?.aborted) return null;
  const utterances = pdfNarration(layout.blocks, layout.language);
  const silent = pdfSilentResume(layout, place, utterances);
  if (silent) return percentage(utterances, silent.utterance);
  const rendered = { spine: 1, reported: new Set([0]), pdfPageSpans: pdfPositionSpans(layout), pdfOmittedText: layout.omittedText };
  const result = resolveResume(place, utterances, layout.blocks, rendered, signal);
  const verified = (found: Resume | null) => found?.outcome === 'resumed' && found.agreement === 'exact'
    ? percentage(utterances, found.utterance) : null;
  return result instanceof Promise ? result.then(verified) : verified(result);
}

function percentage(utterances: readonly Utterance[], at: number): number | null {
  if (!utterances[at]?.speakable) return null;

  let before = 0;
  let total = 0;
  for (const [index, utterance] of utterances.entries()) {
    if (!utterance.speakable) continue;
    if (index === at) before = total;
    total += utterance.text.replace(/\s/gu, '').length;
  }
  return total ? Math.round(100 * before / total) : null;
}
