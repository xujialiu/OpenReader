import type { Utterance } from '../segmenter';
import { compareMatches, createTextAnchor, normalizeAnchorText, searchTextAnchor, type TextAnchor } from './anchor';
import type { PdfLayout, PdfRange } from './pdf';
import { selectionText } from './pdf-excerpt';
import { createLocator, readingPlaceAt, readLocator, type Place, type PlaceReader, type ReadingPlace } from './position';

/** The shared spec reserves "pdf" for a future cross-product dialect (ADR 0031).
 * Older readers preserve this OpenReader-only format as an opaque item. */
export const PDF_POSITION_FORMAT = 'openreader-pdf-v1';

export function pdfLocator(text: string): { page: number; start: number } | { page: number; block: number } | null {
  const match = /^pdf:(1|sdt):(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(text);
  if (!match) return null;
  const page = Number(match[2]), value = Number(match[3]);
  if (!Number.isSafeInteger(page) || !Number.isSafeInteger(value)) return null;
  return match[1] === '1' ? { page, start: value } : { page, block: value };
}

/** SDT can locate speech on a page even when neither occurrence in its columns
 * can be painted. Fully mapped layouts can derive membership from their runs. */
export function pdfSpanPages(layout: PdfLayout, block: number, start: number, end: number,
  ranges: (layout: PdfLayout, block: number, start: number, end: number) => PdfRange[]) {
  const pages = layout.pages[block];
  if (!pages || !(end > Math.max(0, start)) || start >= layout.blocks[block].text.length) return [];
  if (pages.length === 1) return pages;
  const spans = layout.pageSpans?.[block];
  return [...new Set(spans ? spans.filter(s => s.start < end && start < s.end).map(s => s.page)
    : ranges(layout, block, start, end).map(r => r.page))];
}

/** A source locator names the start of its old Block. Verify the quotation
 * within the excluded original text containing that start before advancing. */
export function pdfSilentResume(layout: PdfLayout, position: ReadingPlace, utterances: readonly Utterance[]) {
  const loc = pdfLocator(readLocator(position.locator, 'pdf') ?? '');
  if (!loc || !('start' in loc)) return null;
  const page = layout.source.pages[loc.page];
  if (!page) return null;
  const regions = layout.silentRegions?.filter(r => r.page === loc.page).sort((a, b) => a.start - b.start);
  if (!regions?.length) return null;
  const at = regions.findIndex(r => r.start <= loc.start && loc.start < r.end);
  if (at < 0) return null;
  const { next } = regions[at];
  let end = regions[at].end;
  // Several verified lines can describe a single region. Never cross printed
  // intervening material or silently choose between conflicting successors.
  for (const region of regions.slice(at + 1)) {
    const same = next?.block === region.next?.block && next?.offset === region.next?.offset;
    if (!same && region.start < end) return null;
    if (!same || /\S/u.test(page.text.slice(end, region.start))) break;
    end = Math.max(end, region.end);
  }
  // A previous SDT Reading may have followed the figure text in a different
  // order from PDFPage.string. Require its Block start and complete context.
  const formerText = regions[at].start === loc.start ? regions[at].formerText : undefined;
  if (!formerText || !matchesFormerText(formerText, position.anchor)) {
    const text = page.text.slice(loc.start, end);
    if (!matchesRegion(text, position.anchor)) {
      // The old quotation can include verified letters and gaps absent
      // from PDFPage.string. Recheck only this same original interval.
      const printed = selectionText(layout.source, [{ page: loc.page, start: loc.start, end }]);
      if (printed === text || !matchesRegion(printed, position.anchor)) return null;
    }
  }
  // A continuation can start inside an Utterance. Its first source unit
  // can also precede the next spoken span (padding or a silent divider).
  const utterance = next ? utterances.findIndex(u => u.speakable && u.spans.some(s =>
    s.block > next.block || (s.block === next.block && next.offset < s.end))) : -1;
  return { page: loc.page, utterance };
}

function matchesRegion(text: string, anchor: TextAnchor) {
  const match = searchTextAnchor(anchor, text, { approximate: false });
  if (!match || match === 'uncertain' || match.ambiguous) return false;
  const normalize = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (normalize(text.slice(match.start, match.end)) !== normalize(anchor.exact)) return false;
  const before = normalize(text.slice(0, match.start));
  const prefix = normalize(anchor.prefix);
  return prefix ? before.endsWith(prefix) : !before;
}

function matchesFormerText(text: string, anchor: TextAnchor) {
  const match = searchTextAnchor(anchor, text, { approximate: false });
  if (!match || match === 'uncertain' || match.ambiguous) return false;
  const stored = createTextAnchor(text, match.start, match.end);
  return anchor.exact === stored.exact && anchor.prefix === stored.prefix && anchor.suffix === stored.suffix;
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

  function place(block: PositionBlock, quote: Quotation) {
    return {
      locator: createLocator('pdf', block.cfi), blockId: block.id, text: quote.text,
      match: (anchor: TextAnchor) => matchQuotation(anchor, quote, block.text.length),
    };
  }
  function* places(locator?: string) {
    for (const [index, block] of blocks.entries()) {
      if (locator !== undefined && block.cfi !== locator) continue;
      if (!pdfLocator(block.cfi)) continue;
      yield place(block, joined.get(index) ?? block);
    }
  }
  return {
    at(locator) {
      const cfi = readLocator(locator, 'pdf');
      return cfi ? [...places(cfi)] : [];
    },
    places,
    *exactCandidates(literal) {
      for (const [index, block] of blocks.entries()) {
        const quote = joined.get(index) ?? block;
        const possible = normalizeAnchorText(quote.text).includes(literal) ||
          (quote.pdfOriginalText && normalizeAnchorText(quote.pdfOriginalText).includes(literal));
        yield possible && pdfLocator(block.cfi) ? place(block, quote) : null;
      }
    },
  };
}
