import type { ReadingPlace } from '../core/document';
import type { PdfLayout } from '../core/document/pdf';
import { pdfSilentResume } from '../core/document/pdf-position';
import { pdfNarration } from '../core/document/pdf-narration';
import { resolveResume } from '../renderer/cursor';

/** Measure the sentence the Reading would resume, once in reading order even
 * when several pages claim its Clip. Use the same non-space weight as EPUB. */
export function pdfReadingPercentage(layout: PdfLayout, place: ReadingPlace): number | null {
  const utterances = pdfNarration(layout.blocks, layout.language);
  let at = pdfSilentResume(layout, place, utterances)?.utterance;
  if (at === undefined) {
    const found = resolveResume(place, utterances, layout.blocks, { spine: 1, reported: new Set([0]) });
    if (found.outcome !== 'resumed' || found.agreement !== 'exact') return null;
    at = found.utterance;
  }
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
