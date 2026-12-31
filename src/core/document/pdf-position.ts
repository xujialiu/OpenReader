import { tokenize } from '../align';
import type { Utterance } from '../segmenter';
import { compareMatches, createTextAnchor, normalizeAnchorText, searchTextAnchor, type AnchorEvidence, type TextAnchor } from './anchor';
import type { PdfLayout, PdfRange, PdfSpelling } from './pdf';
import { selectionText } from './pdf-excerpt';
import { createLocator, readingPlaceAt, readLocator, type Place, type PlaceReader, type ReadingPlace } from './position';

/** ADR 0107 extends the existing format. The bare "pdf" value stays reserved. */
export const PDF_POSITION_FORMAT = 'openreader-pdf-v1';

type PdfLocator = { page: number; start: number } | { page: number; block: number } | { page: number; quotation: true };

export function pdfLocator(text: string): PdfLocator | null {
  const physical = /^pdf:page:(0|[1-9]\d*)$/.exec(text);
  if (physical) {
    const page = Number(physical[1]);
    return Number.isSafeInteger(page) ? { page, quotation: true } : null;
  }
  const match = /^pdf:(1|sdt):(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(text);
  if (!match) return null;
  const page = Number(match[2]), value = Number(match[3]);
  if (!Number.isSafeInteger(page) || !Number.isSafeInteger(value)) return null;
  return match[1] === '1' ? { page, start: value } : { page, block: value };
}

/** The page of the first character, unlike the opening page of a Block. */
export function pdfQuotationPage(place: ReadingPlace): number | null {
  const text = readLocator(place.locator, 'pdf');
  const at = text && pdfLocator(text);
  return at && 'quotation' in at ? at.page : null;
}

/** SDT supplies the page even when glyphs cannot be painted. For older
 * layouts use their mapped runs, including a Block continued on a later page. */
export function pdfPositionSpans(layout: PdfLayout): PdfLayout['pageSpans'] {
  if (layout.pageSpans) return layout.pageSpans;
  return layout.blocks.map((block, i) => {
    const spans: NonNullable<PdfLayout['pageSpans']>[number] = [];
    for (const run of layout.runs[i]) {
      const last = spans.at(-1);
      const end = run.offset + (run.expandedLength ?? run.end - run.start);
      if (last?.page === run.page) last.end = Math.max(last.end, end);
      else spans.push({ start: run.offset, end, page: run.page });
    }
    if (!spans.length && layout.pages[i]?.length === 1) {
      spans.push({ page: layout.pages[i][0], start: 0, end: block.text.length });
    }
    return spans;
  });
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
      // Recheck the same interval with native corrections and with the
      // original PDFKit spelling from before a blank was repaired (#696).
      const printed = selectionText(layout.source, [{ page: loc.page, start: loc.start, end }]);
      const original = page.originalText?.slice(loc.start, end);
      const verified = [printed, original].some(s => s && s !== text && matchesRegion(s, position.anchor));
      if (!verified) return null;
    }
  }
  // A continuation can start inside an Utterance. Its first source unit
  // can also precede the next spoken span (padding or a silent divider).
  const utterance = next ? utterances.findIndex(u => u.speakable && u.spans.some(s =>
    s.block > next.block || (s.block === next.block && next.offset < s.end))) : -1;
  return { page: loc.page, utterance };
}

function matchesRegion(text: string, anchor: TextAnchor) {
  if (matchesRegionSpelling(text, anchor)) return true;
  // SDT expands Latin ligatures even when PDFKit has one UTF-16 unit.
  // Match only the same glyphs as pageAlignment, keeping other symbols exact.
  const expanded = text.replace(/[ﬀ-ﬆ]/gu, glyph => glyph.normalize('NFKD'));
  return expanded !== text && matchesRegionSpelling(expanded, anchor);
}

function matchesRegionSpelling(text: string, anchor: TextAnchor) {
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

type Quotation = PdfSpelling & { text: string; pdfLegacy?: PdfSpelling };
type PositionBlock = Pick<PdfLayout['blocks'][number], 'cfi' | 'id'> & Quotation;

// Map through the units shared by both spellings. Expanded letters are
// indexed in the current text and omitted markers in the earlier one.
export function pdfOriginalOffset(quote: PdfSpelling, offset: number) {
  if (!offset) return 0;
  let original = offset;
  for (const at of quote.pdfExtraOffsets ?? []) {
    if (at >= offset) break;
    original--;
  }
  for (const at of quote.pdfOmittedOffsets ?? []) {
    if (at > original) break;
    original++;
  }
  return original;
}

function printedOffset(quote: PdfSpelling, offset: number) {
  const original = offset;
  for (const at of quote.pdfOmittedOffsets ?? []) {
    if (at >= original) break;
    offset--;
  }
  for (const at of quote.pdfExtraOffsets ?? []) {
    if (at > offset) break;
    offset++;
  }
  return offset;
}

/** Keep offsets in the opening Block. Only the actual Utterance can extend
 * its text past that boundary, followed by context from the ending Block. */
function joinedText(utterance: Utterance, blocks: readonly PositionBlock[], legacy = false): Quotation | null {
  const first = utterance.spans[0];
  const last = utterance.spans.at(-1)!;
  // A citation in a continuation may follow expanded glyphs in the
  // opening Block. Recreate each edition consistently across the join.
  const cited = !legacy && utterance.spans.some(s => blocks[s.block]?.pdfOmittedOffsets);
  const extra: number[] = [], omitted: number[] = [];
  let original = '', from = 0;
  function earlier(block: PositionBlock, start: number, end: number, at: number) {
    if (cited && !block.pdfOmittedOffsets) return block.text.slice(start, end);
    const spelling = legacy && block.pdfLegacy ? block.pdfLegacy : block;
    const begin = pdfOriginalOffset(spelling, start);
    const stop = pdfOriginalOffset(spelling, end);
    const before = at - extra.length + omitted.length;
    for (const offset of spelling.pdfOmittedOffsets ?? []) {
      if (offset >= begin && offset < stop) omitted.push(before + offset - begin);
    }
    for (const offset of spelling.pdfExtraOffsets ?? []) {
      if (offset >= start && offset < end) extra.push(at + offset - start);
    }
    return (spelling.pdfOriginalText ?? block.text).slice(begin, stop);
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
  const quote: Quotation = { text, pdfOriginalText, pdfExtraOffsets: extra, pdfOmittedOffsets: omitted };
  if (cited && utterance.spans.some(({ block }) => blocks[block].pdfLegacy ||
      (blocks[block].pdfOriginalText && !blocks[block].pdfOmittedOffsets))) {
    quote.pdfLegacy = joinedText(utterance, blocks, true) ?? undefined;
  }
  return quote;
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

// Zotero collapses each run of whitespace in a PDF Segment to one space.
// Compare every occurrence in that spelling before ranking by context,
// including skipped text. Keep the page bounds and result in source units.
function matchText(anchor: TextAnchor, text: string, startsAt: number, startsBefore: number, page: boolean) {
  const collapsed = page && anchor.exact.includes(' ') && anchor.exact.replace(/\s+/gu, ' ') === anchor.exact
    ? text.replace(/\s+/gu, ' ') : text;
  if (collapsed === text) return searchTextAnchor(anchor, text, { startsAt, startsBefore, approximate: false });
  const offset = (at: number) => text.slice(0, at).replace(/\s+/gu, ' ').length;
  const match = searchTextAnchor(anchor, collapsed, {
    startsAt: offset(startsAt), startsBefore: offset(startsBefore), approximate: false,
  });
  if (!match || match === 'uncertain') return match;
  let { start, end } = match;
  for (const gap of text.matchAll(/\s{2,}/gu)) {
    if (gap.index >= end) break;
    if (gap.index < start) start += gap[0].length - 1;
    end += gap[0].length - 1;
  }
  return { ...match, start, end };
}

function matchQuotation(anchor: TextAnchor, quote: Quotation, startsBefore: number, startsAt: number, page: boolean) {
  // Require consecutive words, including any continuation (#682). Rank
  // all spellings together so a literal copy cannot mask an earlier one.
  const printed = matchText(anchor, quote.text, startsAt, startsBefore, page);
  const best = compareEarlier(printed, anchor, quote, startsBefore, startsAt, page);
  return quote.pdfLegacy ? compareEarlier(best, anchor, quote.pdfLegacy, startsBefore, startsAt, page) : best;
}

function compareEarlier(printed: AnchorEvidence, anchor: TextAnchor, quote: PdfSpelling, startsBefore: number, startsAt: number, page: boolean) {
  if (!quote.pdfOriginalText) return printed;
  const raw = matchText(anchor, quote.pdfOriginalText, pdfOriginalOffset(quote, startsAt),
    pdfOriginalOffset(quote, startsBefore), page);
  const earlier = raw && raw !== 'uncertain' ? {
    ...raw, start: printedOffset(quote, raw.start), end: printedOffset(quote, raw.end),
  } : raw;
  // A marker alone has no spoken destination.
  if (earlier && earlier !== 'uncertain' && earlier.start === earlier.end) return printed;
  if (!printed || earlier === 'uncertain') return earlier;
  if (!earlier || printed === 'uncertain') return printed;
  const order = compareMatches(printed, earlier);
  if (order) return order < 0 ? printed : earlier;
  const ambiguous = printed.ambiguous || earlier.ambiguous || printed.start !== earlier.start || printed.end !== earlier.end;
  return { ...printed, ambiguous };
}

/** The same Block views verify both old first-fragment anchors and complete
 * quotations. Only the final Utterance starting in a Block can continue. */
export function pdfPlaces(utterances: readonly Utterance[], blocks: readonly PositionBlock[],
  page: number | null = null, pageSpans?: PdfLayout['pageSpans'],
  omittedText?: PdfLayout['omittedText']): PlaceReader<Place & { blockId: string | null }> {
  const joined = new Map<number, Quotation>();
  const ends = new Map<number, number>();
  for (const utterance of utterances) {
    const first = utterance.spans[0];
    if (!first || first.block === utterance.spans.at(-1)?.block) continue;
    const text = joinedText(utterance, blocks);
    if (text !== null) {
      joined.set(first.block, text);
      ends.set(first.block, utterance.spans.at(-1)!.block);
    }
  }

  function place(block: PositionBlock, quote: Quotation, start = 0, end = block.text.length) {
    return {
      locator: createLocator('pdf', block.cfi), blockId: block.id, text: quote.text,
      match: (anchor: TextAnchor) => matchQuotation(anchor, quote, end, start, page !== null),
    };
  }
  // A shared Locator names the page containing the quotation's first
  // character. The Block can start earlier and the quotation can end later.
  // Never let a missing quotation fall through to a copy on a different page.
  if (page !== null) {
    function* onPage(page: number) {
      // A tie is ambiguous even when only one occurrence can be spoken.
      // A winning omitted occurrence has no target in the local Reading.
      for (const text of omittedText?.[page] ?? []) {
        yield {
          locator: createLocator('pdf', 'pdf:page:' + page), blockId: null, text,
          match: (anchor: TextAnchor) => matchText(anchor, text, 0, text.length, true),
        };
      }
      for (const [index, block] of blocks.entries()) {
        const spans = pageSpans?.[index];
        const ranges = spans ? spans.filter(s => s.page === page)
          : pdfLocator(block.cfi)?.page === page ? [{ start: 0, end: block.text.length }] : [];
        for (const { start, end } of ranges) {
          const quote = joined.get(index) ?? block;
          const candidate = place(block, quote, start, end);
          yield { ...candidate, match(anchor: TextAnchor) {
            // Zotero can keep reading past a local sentence break. Include
            // continuation and context, but admit starts in this span only.
            // Source length alone can cut off the ending after a run of
            // spaces, decomposed accents or punctuation. Allow enough
            // continuation for both literal and consecutive-word matches.
            let text = quote.text;
            let characters = anchor.exact.length + anchor.suffix.length;
            let words = tokenize(anchor.exact).length + tokenize(anchor.suffix).length;
            const count = (part: string) => {
              const normalized = normalizeAnchorText(part).replace(/\s+/gu, ' ').trim();
              characters -= normalized.length;
              words -= tokenize(normalized).length;
            };
            count(text.slice(end));
            for (let i = (ends.get(index) ?? index) + 1; i < blocks.length && (characters > 0 || words > 0); i++) {
              text += ' ' + blocks[i].text;
              count(blocks[i].text);
            }
            if (text === quote.text) return candidate.match(anchor);
            const tail = text.slice(quote.text.length);
            const extend = (q: PdfSpelling) => q.pdfOriginalText === undefined ? q :
              { ...q, pdfOriginalText: q.pdfOriginalText + tail };
            return matchQuotation(anchor, { ...extend(quote), text,
              pdfLegacy: quote.pdfLegacy && extend(quote.pdfLegacy) }, end, start, true);
          } };
        }
      }
    }
    return { at: () => [...onPage(page)], places: () => [] };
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
          (quote.pdfOriginalText && normalizeAnchorText(quote.pdfOriginalText).includes(literal)) ||
          (quote.pdfLegacy?.pdfOriginalText && normalizeAnchorText(quote.pdfLegacy.pdfOriginalText).includes(literal));
        yield possible && pdfLocator(block.cfi) ? place(block, quote) : null;
      }
    },
  };
}
