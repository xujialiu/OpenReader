import type { Block, Utterance } from '../segmenter';
import { segmentNarration } from '../segmenter/sentencex';
import type { PdfLayout } from './pdf';

// One completed PDF reports one continuous section. Its Blocks can serve
// Reader, Library and Download until the last holder releases the array.
interface Narration {
  language: string;
  utterances: readonly Utterance[];
}

const published = new WeakMap<readonly Block[], Narration | null>();

export function publishPdfBlocks(blocks: PdfLayout['blocks']) {
  for (const block of blocks) {
    if (block.pdfExtraOffsets) Object.freeze(block.pdfExtraOffsets);
    if (block.lineBreaks) Object.freeze(block.lineBreaks);
    Object.freeze(block);
  }
  Object.freeze(blocks);
  published.set(blocks, null);
}

export function pdfNarration(blocks: readonly Block[], language: string): readonly Utterance[] {
  const snapshot = published.get(blocks);
  if (snapshot === undefined) return segmentNarration(blocks, language);
  if (snapshot?.language === language) return snapshot.utterances;
  const utterances = segmentNarration(blocks, language);
  for (const utterance of utterances) {
    for (const span of utterance.spans) Object.freeze(span);
    Object.freeze(utterance.spans);
    Object.freeze(utterance);
  }
  published.set(blocks, { language, utterances: Object.freeze(utterances) });
  return utterances;
}
