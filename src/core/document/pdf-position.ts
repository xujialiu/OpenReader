import type { Utterance } from '../segmenter';
import { compareMatches, searchTextAnchor, type TextAnchor } from './anchor';
import type { PdfLayout } from './pdf';
import { createLocator, readingPlaceAt, readLocator, type Place, type PlaceReader } from './position';

/** The shared spec reserves "pdf" for a future cross-product dialect (ADR 0031).
 * Older readers preserve this OpenReader-only format as an opaque item. */
export const PDF_POSITION_FORMAT = 'openreader-pdf-v1';

export function pdfLocator(text: string): { page: number; start: number } | null {
  const match = /^pdf:1:(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(text);
  if (!match) return null;
  const page = Number(match[1]);
  const start = Number(match[2]);
  return Number.isSafeInteger(page) && Number.isSafeInteger(start) ? { page, start } : null;
}

type PositionBlock = Pick<PdfLayout['blocks'][number], 'text' | 'pdfOriginalText' | 'cfi' | 'id'>;
type Quotation = Pick<PositionBlock, 'text' | 'pdfOriginalText'>;

/** Keep offsets in the opening Block. Only the actual Utterance can extend
 * its text past that boundary, followed by context from the ending Block. */
function joinedText(utterance: Utterance, blocks: readonly PositionBlock[]): Quotation | null {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1)!;
  let original = '', from = 0;
  for (const { block, start, end, textOffset } of utterance.spans) {
    if (blocks[block]?.text.slice(start, end) !== utterance.text.slice(textOffset, textOffset + end - start)) return null;
    const raw = blocks[block].pdfOriginalText;
    if (raw) {
      original += utterance.text.slice(from, textOffset) + raw.slice(start, end);
      from = textOffset + end - start;
    }
  }
  // Only the stored anchor limits context. Truncating the searchable
  // Block can make Room 10 look complete inside Room 107 (#682).
  const opening = blocks[first.block], ending = blocks[last.block];
  const text = opening.text.slice(0, first.start) + utterance.text + ending.text.slice(last.end);
  if (!from) return { text };
  const pdfOriginalText = (opening.pdfOriginalText ?? opening.text).slice(0, first.start) +
    original + utterance.text.slice(from) + (ending.pdfOriginalText ?? ending.text).slice(last.end);
  return { text, pdfOriginalText };
}

export function pdfReadingPlace(utterance: Utterance, blocks: readonly PositionBlock[], spelling: 'printed' | 'original' = 'printed') {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1);
  if (!first || !last || !blocks[first.block] || !blocks[last.block]) return null;
  const block = blocks[first.block];
  const locator = createLocator('pdf', block.cfi);
  const single = first.block === last.block;
  const quote = single ? block : joinedText(utterance, blocks);
  if (!quote) return null;
  const text = spelling === 'original' ? quote.pdfOriginalText : quote.text;
  return text === undefined ? null : readingPlaceAt(locator, text, first.start, single ? last.end : first.start + utterance.text.length);
}

function matchQuotation(anchor: TextAnchor, quote: Quotation, startsBefore: number) {
  // Require consecutive words, including any continuation (#682). Rank
  // both spellings together so a literal copy cannot mask an earlier one.
  const options = { startsBefore, approximate: false };
  const printed = searchTextAnchor(anchor, quote.text, options);
  if (!quote.pdfOriginalText) return printed;
  const earlier = searchTextAnchor(anchor, quote.pdfOriginalText, options);
  if (!printed || earlier === 'uncertain') return earlier;
  if (!earlier || printed === 'uncertain') return printed;
  const order = compareMatches(printed, earlier);
  if (order) return order < 0 ? printed : earlier;
  const ambiguous = printed.ambiguous || earlier.ambiguous || printed.start !== earlier.start || printed.end !== earlier.end;
  return { ...printed, ambiguous };
}

/** The same Block views verify both old first-fragment anchors and complete
 * quotations. Only the final Utterance starting in a Block can continue. */
export function pdfPlaces(utterances: readonly Utterance[], blocks: readonly PositionBlock[]): PlaceReader<Place & { blockId: string }> {
  const joined = new Map<number, Quotation>();
  for (const utterance of utterances) {
    const first = utterance.spans[0];
    if (!first || first.block === utterance.spans.at(-1)?.block) continue;
    const text = joinedText(utterance, blocks);
    if (text !== null) joined.set(first.block, text);
  }

  function* places(locator?: string) {
    for (const [index, block] of blocks.entries()) {
      if (locator !== undefined && block.cfi !== locator) continue;
      if (!pdfLocator(block.cfi)) continue;
      const quote = joined.get(index) ?? block;
      yield {
        locator: createLocator('pdf', block.cfi), blockId: block.id, text: quote.text,
        match: (anchor: TextAnchor) => matchQuotation(anchor, quote, block.text.length),
      };
    }
  }
  return {
    at(locator) {
      const cfi = readLocator(locator, 'pdf');
      return cfi ? [...places(cfi)] : [];
    },
    places,
  };
}
