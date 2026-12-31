/**
 * The **text anchor** half of a Reading Position (ADR 0008): a quotation of the
 * Utterance, with enough of the text around it to find it again, and the
 * matching that decides whether a locator landed where it claims.
 *
 * This file exists because of one failure mode. A CFI handed between this app
 * and the desktop plugin does not fail by raising an error — Zotero's CFI
 * generator and resolver disagree about text steps, and issues #3 and #4 showed
 * the result is a **silent resolution to the wrong node**. "A bookmark that
 * quietly lands three paragraphs away is worse than no bookmark." So text, not
 * the locator, is the arbiter of whether a place is the right place. The
 * renderer already works this way for the highlight; ADR 0008 makes it the rule
 * for positions too.
 *
 * ## Normalisation is load-bearing
 *
 * Anchors are normalised on **both** the storing and the matching side.
 *
 * Storing is NFC, because that is the form Zotero normalises EPUB text to, so
 * an anchor written here is directly comparable to one written there. The
 * plugin has already been bitten once by an exact comparison against a document
 * that happened to be NFD, and the failure was silent.
 *
 * Matching searches NFC as well, so that even a mixture of composed and
 * decomposed letters in one quotation takes part in context ranking. Only
 * the winner and clipped context checks need offsets in the original
 * text. Below the character search, matching falls to the
 * token keys of `core/align.ts`, which are NFKC-folded: NFKC subsumes canonical
 * composition, so an NFD document and an NFC anchor fold to the same key
 * without either side being rewritten. NFC, NFD and NFKC are all measured
 * working on this Hermes (notes/NOTES_2026-09-19.md).
 *
 * ## Why the aligner
 *
 * The token paths share the comparison keys of the word-timing aligner.
 * A reading position needs every plausible occurrence so saved context can
 * distinguish repeated text, even after the quotation has been edited.
 *
 * ## What is never used to find a place
 *
 * Counting Utterances. `sentencex` here and SDT in the desktop plugin segment
 * differently (ADR 0006), so "the 214th utterance" is a different place on each
 * side. Nothing in this directory takes an Utterance index.
 */

import { graphemeSegments } from 'unicode-segmenter/grapheme';
import { alignedTokenSpans, tokenize } from '../align';
import { boundedTokenSpans, occurrences } from './anchor-search';

type Token = ReturnType<typeof tokenize>[number];

/**
 * How many code units of the document either side of the quotation are kept.
 *
 * Enough to separate two occurrences of a repeated sentence — a chapter
 * epigraph, a refrain, "He said nothing." — and short enough that an anchor per
 * Document stays a few hundred bytes in a file the owner syncs.
 */
export const ANCHOR_CONTEXT = 32;

/**
 * A quotation of the Utterance and its surroundings, all NFC.
 *
 * `prefix` and `suffix` are **only** used to choose between places that match
 * the quotation equally well. They never make a match where `exact` did not,
 * which keeps one thing deciding whether the text agrees and a different thing
 * deciding which of two agreements is meant.
 */
export interface TextAnchor {
  /** The Utterance itself. */
  exact: string;
  /** The document's text immediately before it. Empty when the quotation starts the text it came from. */
  prefix: string;
  /** The document's text immediately after it. */
  suffix: string;
}

/** The normal form an anchor is stored in. NFC, because that is what Zotero writes (ADR 0008). */
export function normalizeAnchorText(text: string): string {
  return text.normalize('NFC');
}

/**
 * An anchor for the characters `[start, end)` of `text`.
 *
 * `text` is the enclosing text the quotation came out of — for EPUB the Block,
 * whose own text the renderer reports verbatim — and `start`/`end` are UTF-16
 * code-unit offsets into it, the same coordinates `UtteranceSpan` and a Word
 * Timing use. The context comes from that same text, which is why this takes
 * the enclosing text rather than the quotation alone: an anchor built from the
 * Utterance by itself has no context and cannot tell two identical paragraphs
 * apart.
 */
export function createTextAnchor(text: string, start: number, end: number, context: number = ANCHOR_CONTEXT): TextAnchor {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return {
    exact: normalizeAnchorText(text.slice(from, to)),
    // The context budget counts UTF-16 units. Drop a half-pair at an outer
    // cut without moving the quotation or extending the stored context.
    prefix: normalizeAnchorText(text.slice(Math.max(0, from - context), from).replace(/^[\uDC00-\uDFFF]/, '')),
    suffix: normalizeAnchorText(text.slice(to, Math.min(text.length, to + context)).replace(/[\uD800-\uDBFF]$/, '')),
  };
}

/**
 * How well a place's text agrees with an anchor.
 *
 * `exact` — the same characters, once the two normal forms are accounted for.
 * `aligned` — the same words, or nearly, found through `core/align.ts`. The
 * distinction is kept rather than collapsed into a boolean because it is what a
 * debug line needs to say, and because a caller that wants to rewrite a stored
 * locator should know which kind of agreement it is acting on.
 */
export type AnchorAgreement = 'exact' | 'aligned';

/** Where an anchor was found in a text, and on what evidence. */
export interface AnchorMatch {
  /** UTF-16 code-unit offsets into the text that was searched, half-open. */
  start: number;
  end: number;
  agreement: AnchorAgreement;
  /** The fraction of the anchor's own words that were found. 1 whenever every one of them was. */
  matched: number;
  /** How many words of `prefix` and `suffix` also matched, either side. This is what chooses between repeated text. */
  context: number;
  /** Another place in the same text matched exactly as well. Nothing may choose between them (philosophy rule 1). */
  ambiguous: boolean;
}

/** A large approximate search could neither certify a winner nor rule one out. */
export type AnchorEvidence = AnchorMatch | 'uncertain' | null;

/**
 * Below this fraction of the anchor's words, the text is not called the same
 * Utterance. Chosen to be strict rather than generous: the cost of refusing is
 * that the owner resumes at the start of a document, and the cost of accepting
 * is the silent three-paragraph drift ADR 0008 exists to prevent.
 */
const MIN_MATCHED = 0.7;

/**
 * And of the matched region, this fraction has to be the anchor's own words.
 *
 * A longest common subsequence is a *subsequence*: without this, the handful of
 * common words in "and the of to" would pair across half a chapter and report a
 * span covering all of it. The density test is what makes an aligned match a
 * place rather than a smear.
 */
const MIN_DENSITY = 0.5;

/**
 * Where `anchor` sits in `text`, or null when it is not there.
 *
 * Tried in order — the same characters, then the same words in the same order,
 * then nearly the same words — and the first kind that finds anything is the
 * only kind considered, so a weaker match never outranks a stronger one
 * somewhere else in the same text.
 *
 * Returns null, and never a guess, when the text does not hold the anchor. An
 * anchor whose quotation contains no letter or digit — a scene break written
 * `* * *` is an Utterance and is not Speakable — can only ever match by
 * characters, because there is nothing for the aligner to pair.
 */
export function matchAnchor(anchor: TextAnchor, text: string): AnchorMatch | null {
  const result = searchTextAnchor(anchor, text);
  return result === 'uncertain' ? null : result;
}

/** Keeps inconclusive evidence distinct from absence when ranking other Blocks. */
export function searchTextAnchor(anchor: TextAnchor, text: string,
  options?: { startsBefore?: number; startsAt?: number; approximate?: boolean }): AnchorEvidence {
  if (!anchor.exact || !text) return null;
  const normalized = normalizeAnchorText(text);
  const limit = options?.startsBefore ?? text.length;
  const startsBefore = limit === text.length ? normalized.length : normalizeAnchorText(text.slice(0, limit)).length;
  const startsAt = options?.startsAt ? normalizeAnchorText(text.slice(0, options.startsAt)).length : 0;
  let offsets: Int32Array | undefined;
  const sourceOffset = (at: number) => {
    offsets ??= originalOffsets(text, normalized.length);
    return offsets[at];
  };
  const match = searchNormalized({
    exact: normalizeAnchorText(anchor.exact),
    prefix: normalizeAnchorText(anchor.prefix),
    suffix: normalizeAnchorText(anchor.suffix),
  }, normalized, startsAt, startsBefore, options?.approximate ?? true, normalized === text ? undefined : { text, sourceOffset });
  if (!match || match === 'uncertain' || normalized === text) return match;
  const start = sourceOffset(match.start), end = sourceOffset(match.end);
  return start < 0 || end < 0 ? 'uncertain' : { ...match, start, end };
}

/** NFC preserves grapheme boundaries. A boundary inside a rewritten cluster
 * has no safe source coordinate. Build the map only when a match needs it. */
function originalOffsets(text: string, length: number): Int32Array {
  const offsets = new Int32Array(length + 1).fill(-1);
  let offset = 0;
  for (const { segment, index } of graphemeSegments(text)) {
    const normalized = normalizeAnchorText(segment);
    offsets[offset] = index;
    if (segment === normalized) {
      for (let i = 1; i < segment.length; i++) offsets[offset + i] = index + i;
    }
    offset += normalized.length;
  }
  offsets[offset] = text.length;
  return offsets;
}

function searchNormalized(anchor: TextAnchor, text: string, startsAt: number, startsBefore: number, approximate: boolean,
  source?: { text: string; sourceOffset(at: number): number }): AnchorEvidence {
  const tokens = tokenize(text);
  // Treat wide and Arabic number separators like their ASCII equivalents
  // for word edges only. Each replacement preserves the original offsets.
  const narrowed = text.replace(/[．﹒٫]/g, '.').replace(/[，﹐٬]/g, ',').replace(/＇/g, "'");
  const boundaries = narrowed === text ? tokens : tokenize(narrowed);

  const prefixKeys = tokenize(anchor.prefix).map((token) => token.key);
  const suffixKeys = tokenize(anchor.suffix).map((token) => token.key);
  const units = { prefix: anchor.prefix.normalize('NFD').length, suffix: anchor.suffix.normalize('NFD').length };

  // A full context can end inside a word. NFC can also join a letter and
  // accent across the original cut, and dropping a split surrogate leaves
  // just 31 units (#528). Recreate the actual cut in those cases (#775).
  function sameCut(side: 'prefix' | 'suffix', edge: number): boolean {
    if (units[side] < ANCHOR_CONTEXT - 1) return false;
    if (units[side] >= ANCHOR_CONTEXT && anchor[side].length <= ANCHOR_CONTEXT) {
      if (side === 'prefix' ? text.endsWith(anchor.prefix, edge) : text.startsWith(anchor.suffix, edge)) return true;
      if (!source) return false;
    }
    const at = source ? source.sourceOffset(edge) : edge;
    return at >= 0 && createTextAnchor(source?.text ?? text, at, at)[side] === anchor[side];
  }

  function bestOf(spans: Iterable<Span>, agreement: AnchorAgreement, equallyRanked = false): AnchorMatch | null {
    let best: AnchorMatch | null = null;
    for (const span of spans) {
      // A PDF continuation can finish the quotation or supply context. A
      // quotation starting there belongs to that later Block instead (#682).
      if (span.start < startsAt || span.start >= startsBefore) continue;
      if (best && span.matched < best.matched) continue;
      if (!quotationEdgesAgree(anchor, text, boundaries, span)) continue;
      if (best && equallyRanked) return { ...best, ambiguous: true };
      const context = contextScore(tokens, prefixKeys, suffixKeys, span,
        agreement === 'exact' && sameCut('prefix', span.start),
        agreement === 'exact' && sameCut('suffix', span.end));
      const candidate = { ...span, agreement, context, ambiguous: false };
      const order = best ? compareMatches(candidate, best) : -1;
      if (order < 0) best = candidate;
      else if (order === 0 && best) best.ambiguous = true;
    }
    return best;
  }

  const characters = characterSpans(text, anchor.exact);
  const exact = bestOf(characters, 'exact');
  if (exact) return exact;
  const keys = tokenize(anchor.exact).map((token) => token.key);
  if (!keys.length) return null;
  const blockKeys = tokens.map(token => token.key);
  const run = bestOf(runSpans(tokens, blockKeys, keys), 'aligned');
  if (run || !approximate) return run;

  // Approximation must not rescue a rejected character substring (#282), or
  // turn a bare whole-Block heading "Volume One Chapter 1" into "Volume One Chapter 10".
  if (characters.length || (!anchor.prefix && !anchor.suffix && WORD_END.test(anchor.exact))) return null;
  const minimum = Math.ceil(keys.length * MIN_MATCHED);
  const aligned = alignedTokenSpans(keys, tokens, minimum);
  if (aligned) return bestOf(approximateSpans(tokens, keys.length, aligned), 'aligned');
  const bounded = boundedTokenSpans(keys, blockKeys, prefixKeys, suffixKeys, minimum, MIN_DENSITY);
  if (bounded === null) return null;
  // Every certified span attains the same upper bounds on coverage and context.
  return bestOf(approximateSpans(tokens, keys.length, bounded), 'aligned', true) ?? 'uncertain';
}

/**
 * Whether the quotation holds anything the word matching can work with — which
 * is the same question as whether it is **Speakable** (CONTEXT.md).
 *
 * An anchor that is not can still be found by an exact character match, and can
 * never be found by anything else, so a failed search on one means something
 * different from a failed search on an ordinary sentence. `resolveReadingPosition`
 * reports the difference rather than calling both "not found".
 */
export function anchorHasWords(anchor: TextAnchor): boolean {
  return tokenize(anchor.exact).length > 0;
}

/**
 * Which of two matches is the better place, for `Array.prototype.sort` —
 * negative when `a` is better.
 *
 * Stronger agreement first, then more of the anchor found, then more of the
 * context around it. Zero means nothing distinguishes them, which is the answer
 * that makes a position ambiguous rather than resolved.
 */
export function compareMatches(a: AnchorMatch, b: AnchorMatch): number {
  if (a.agreement !== b.agreement) return a.agreement === 'exact' ? -1 : 1;
  if (a.matched !== b.matched) return b.matched - a.matched;
  return b.context - a.context;
}

interface Span {
  start: number;
  end: number;
  matched: number;
}

function characterSpans(text: string, exact: string): Span[] {
  return Array.from(occurrences(text, exact), start => ({ start, end: start + exact.length, matched: 1 }));
}

const WORD_START = /^[\p{L}\p{M}\p{N}]/u;
const WORD_CONTROL = /[\u00ad\u200c\u200d\u2060\ufeff]/u;
const WORD_END = /[\p{L}\p{M}\p{N}]$/u;

/**
 * A quotation cannot cut a word/number unless its own stored context attests
 * that adjacency. Unlike ASCII word boundaries this also protects Han text,
 * combining marks and astral letters. Context permits legitimate adjacent text
 * in scripts without spaces; empty context never invents such a boundary.
 */
function quotationEdgesAgree(anchor: TextAnchor, text: string, tokens: readonly Token[], span: Pick<Span, 'start' | 'end'>): boolean {
  // A decimal separator or apostrophe can be inside a token. Keep a final
  // apostrophe eligible as a closing quote, as in ‘It’ versus It’s (#282).
  function insideToken(edge: number): boolean {
    const token = tokens[tokenBoundary(tokens, t => t.end > edge)];
    return !!token && token.start < edge && (token.end > edge + 1 || WORD_START.test(text.slice(edge, edge + 2)));
  }
  const before = Array.from(text.slice(Math.max(0, span.start - 2), span.start)).at(-1) ?? '';
  const after = text.slice(span.end, span.end + 2);
  // A soft hyphen or joiner between letters does not end the word.
  // Compare the actual adjacent characters with the saved context below.
  let from = span.start, to = span.end;
  while (from > 0 && WORD_CONTROL.test(text[from - 1])) from--;
  while (to < text.length && WORD_CONTROL.test(text[to])) to++;
  const left = WORD_END.test(text.slice(Math.max(0, from - 2), from)) && WORD_START.test(text.slice(span.start, span.start + 2));
  const right = WORD_END.test(text.slice(Math.max(0, span.end - 2), span.end)) && WORD_START.test(text.slice(to, to + 2));
  if (!anchor.prefix.endsWith(before) && (left || insideToken(span.start))) return false;
  if (!anchor.suffix.startsWith(Array.from(after)[0] ?? '') && (right || insideToken(span.end))) return false;
  return true;
}

/** Every word-for-word quotation, including overlapping runs of the same words. */
function* runSpans(tokens: readonly Token[], blockKeys: readonly string[], keys: readonly string[]): Generator<Span> {
  for (const i of occurrences(blockKeys, keys)) {
    yield { start: tokens[i].start, end: tokens[i + keys.length - 1].end, matched: 1 };
  }
}

function* approximateSpans(tokens: readonly Token[], total: number, aligned: Iterable<{ start: number; end: number; paired: number }>): Generator<Span> {
  for (const { start, end, paired } of aligned) {
    if (paired / (end - start + 1) < MIN_DENSITY) continue;
    yield { start: tokens[start].start, end: tokens[end].end, matched: paired / total };
  }
}

/**
 * How many words of the stored context also match, immediately before and
 * immediately after the span — counted backwards from the quotation on one side
 * and forwards on the other, stopping at the first word that differs.
 *
 * Counted in words rather than characters so that a document whose whitespace,
 * punctuation or normalisation differs still scores; the keys are
 * `core/align.ts`'s, so this is the same comparison the match itself used.
 */
function contextScore(tokens: readonly Token[], prefixKeys: readonly string[], suffixKeys: readonly string[], span: Span,
  fullPrefix: boolean, fullSuffix: boolean): number {
  // Tokens are ordered in original-text coordinates. Find the two edges in
  // log time, then inspect only the stored context (32 code units per side).
  let score = 0;
  if (fullPrefix) score += prefixKeys.length;
  else {
    const before = tokenBoundary(tokens, (token) => token.end > span.start);
    for (let i = 1; i <= Math.min(before, prefixKeys.length); i++) {
      if (tokens[before - i].key !== prefixKeys[prefixKeys.length - i]) break;
      score++;
    }
  }
  if (fullSuffix) score += suffixKeys.length;
  else {
    const after = tokenBoundary(tokens, (token) => token.start >= span.end);
    for (let i = 0; i < Math.min(tokens.length - after, suffixKeys.length); i++) {
      if (tokens[after + i].key !== suffixKeys[i]) break;
      score++;
    }
  }
  return score;
}

/** First token satisfying a monotone predicate, or tokens.length. */
function tokenBoundary(tokens: readonly Token[], after: (token: Token) => boolean): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (after(tokens[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}
