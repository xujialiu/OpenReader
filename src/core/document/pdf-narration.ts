import type { Block, Utterance } from '../segmenter';
import { segmentNarration } from '../segmenter/sentencex';
import type { PdfCacheEntry, PdfLayout } from './pdf';

// One completed PDF reports one continuous section. Its Blocks can serve
// Reader, Library and Download until the last holder releases the array.
export interface PdfNarration {
  language: string;
  utterances: readonly Utterance[];
}

const published = new WeakMap<readonly Block[], { value?: PdfNarration; cache?: PdfCacheEntry<PdfNarration> }>();

export function publishPdfBlocks(blocks: PdfLayout['blocks'], cache?: PdfCacheEntry<PdfNarration>) {
  for (const block of blocks) {
    if (block.pdfExtraOffsets) Object.freeze(block.pdfExtraOffsets);
    if (block.pdfOmittedOffsets) Object.freeze(block.pdfOmittedOffsets);
    if (block.pdfLegacy) {
      Object.freeze(block.pdfLegacy.pdfExtraOffsets);
      Object.freeze(block.pdfLegacy.pdfOmittedOffsets);
      Object.freeze(block.pdfLegacy);
    }
    if (block.lineBreaks) Object.freeze(block.lineBreaks);
    Object.freeze(block);
  }
  Object.freeze(blocks);
  published.set(blocks, { cache });
}

function freezeNarration({ language, utterances }: PdfNarration): PdfNarration {
  for (const utterance of utterances) {
    for (const span of utterance.spans) Object.freeze(span);
    Object.freeze(utterance.spans);
    Object.freeze(utterance);
  }
  return { language, utterances: Object.freeze(utterances) };
}

export function pdfNarration(blocks: readonly Block[], language: string): readonly Utterance[] {
  const state = published.get(blocks);
  if (!state) return segmentNarration(blocks, language);
  if (state.value?.language === language) return state.value.utterances;
  const saved = state.cache?.read();
  if (saved?.language === language && Array.isArray(saved.utterances)) {
    try {
      state.value = freezeNarration(saved);
      state.cache = undefined;
      return state.value.utterances;
    } catch { /* Rebuild an incomplete saved split. */ }
  }
  state.value = freezeNarration({ language, utterances: segmentNarration(blocks, language) });
  state.cache?.write(state.value);
  state.cache = undefined;
  return state.value.utterances;
}
