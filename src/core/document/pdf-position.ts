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

type PositionBlock = Pick<PdfLayout['blocks'][number], 'text' | 'pdfOriginalText' | 'pdfExtraOffsets' | 'cfi' | 'id'>;
type Quotation = Pick<PositionBlock, 'text' | 'pdfOriginalText' | 'pdfExtraOffsets'>;

// Each additional letter is visible in the new spelling only. Project
// both ends of an old match back into the current Utterance coordinates.
export function pdfOriginalOffset(quote: Quotation, offset: number) {
  let original = offset;
  for (const at of quote.pdfExtraOffsets ?? []) {
    if (at >= offset) break;
    original--;
  }
  return original;
}

function printedOffset(quote: Quotation, offset: number) {
  for (const at of quote.pdfExtraOffsets ?? []) {
    if (at > offset) break;
    offset++;
  }
  return offset;
}

/** Keep offsets in the opening Block. Only the actual Utterance can extend
 * its text past that boundary, followed by context from the ending Block. */
function joinedText(utterance: Utterance, blocks: readonly PositionBlock[]): Quotation | null {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1)!;
  const extra: number[] = [];
  let original = '', from = 0;
  function earlier(block: PositionBlock, start: number, end: number, at: number) {
    for (const offset of block.pdfExtraOffsets ?? []) {
      if (offset >= start && offset < end) extra.push(at + offset - start);
    }
    return (block.pdfOriginalText ?? block.text).slice(pdfOriginalOffset(block, start), pdfOriginalOffset(block, end));
  }
  const opening = blocks[first.block], ending = blocks[last.block];
  if (!opening || !ending) return null;
  const prefix = earlier(opening, 0, first.start, 0);
  for (const { block, start, end, textOffset } of utterance.spans) {
    const part = blocks[block];
    if (part?.text.slice(start, end) !== utterance.text.slice(textOffset, textOffset + end - start)) return null;
    if (part.pdfOriginalText) {
      original += utterance.text.slice(from, textOffset) + earlier(part, start, end, first.start + textOffset);
      from = textOffset + end - start;
    }
  }
  // Only the stored anchor limits context. Truncating the searchable
  // Block can make Room 10 look complete inside Room 107 (#682).
  const text = opening.text.slice(0, first.start) + utterance.text + ending.text.slice(last.end);
  if (!from) return { text };
  const pdfOriginalText = prefix + original + utterance.text.slice(from) +
    earlier(ending, last.end, ending.text.length, first.start + utterance.text.length);
  return { text, pdfOriginalText, pdfExtraOffsets: extra };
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
  const end = single ? last.end : first.start + utterance.text.length;
  if (spelling === 'printed') return readingPlaceAt(locator, quote.text, first.start, end);
  return quote.pdfOriginalText === undefined ? null : readingPlaceAt(locator, quote.pdfOriginalText,
    pdfOriginalOffset(quote, first.start), pdfOriginalOffset(quote, end));
}

function matchQuotation(anchor: TextAnchor, quote: Quotation, startsBefore: number) {
  // Require consecutive words, including any continuation (#682). Rank
  // both spellings together so a literal copy cannot mask an earlier one.
  const options = { startsBefore, approximate: false };
  const printed = searchTextAnchor(anchor, quote.text, options);
  if (!quote.pdfOriginalText) return printed;
  const raw = searchTextAnchor(anchor, quote.pdfOriginalText, {
    ...options, startsBefore: pdfOriginalOffset(quote, startsBefore),
  });
  const earlier = raw && raw !== 'uncertain' ? {
    ...raw, start: printedOffset(quote, raw.start), end: printedOffset(quote, raw.end),
  } : raw;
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
