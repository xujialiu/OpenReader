import type { Utterance } from '../segmenter';
import { searchTextAnchor, type TextAnchor } from './anchor';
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

type PositionBlock = { text: string; cfi: string; id: string };

/** Keep offsets in the opening Block. Only the actual Utterance can extend
 * its text past that boundary, followed by context from the ending Block. */
function joinedText(utterance: Utterance, blocks: readonly PositionBlock[]) {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1)!;
  for (const { block, start, end, textOffset } of utterance.spans) {
    if (blocks[block]?.text.slice(start, end) !== utterance.text.slice(textOffset, textOffset + end - start)) return null;
  }
  // Only the stored anchor limits context. Truncating the searchable
  // Block can make Room 10 look complete inside Room 107 (#682).
  return blocks[first.block].text.slice(0, first.start) + utterance.text
    + blocks[last.block].text.slice(last.end);
}

export function pdfReadingPlace(utterance: Utterance, blocks: readonly PositionBlock[]) {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1);
  if (!first || !last || !blocks[first.block] || !blocks[last.block]) return null;
  const block = blocks[first.block];
  const locator = createLocator('pdf', block.cfi);
  if (first.block === last.block) return readingPlaceAt(locator, block.text, first.start, last.end);
  const text = joinedText(utterance, blocks);
  return text === null ? null : readingPlaceAt(locator, text, first.start, first.start + utterance.text.length);
}

/** The same Block views verify both old first-fragment anchors and complete
 * quotations. Only the final Utterance starting in a Block can continue. */
export function pdfPlaces(utterances: readonly Utterance[], blocks: readonly PositionBlock[]): PlaceReader<Place & { blockId: string }> {
  const joined = new Map<number, string>();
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
      const text = joined.get(index) ?? block.text;
      yield {
        locator: createLocator('pdf', block.cfi), blockId: block.id, text,
        match(anchor: TextAnchor) {
          // A long matching opening can pass approximate alignment even
          // with a different ending. Require consecutive words (#682).
          return searchTextAnchor(anchor, text, { startsBefore: block.text.length, approximate: false });
        },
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
