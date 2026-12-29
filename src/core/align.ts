import { caseFold } from 'unicode-case-folding';
import { graphemeSegments } from 'unicode-segmenter/grapheme';
import type { Timestamp } from './providers/types';

export type TimedWord = {
  text: string;
  /** seconds */
  start: number;
  /** seconds */
  end: number;
};

/**
 * What aligning a server's word list to the text produced, for the debug
 * line: the timestamps, and how they came about.
 */
export type AlignReport = {
  timestamps: Timestamp[];
  /** Server words paired with a word of the text — their own span, their own time. */
  paired: number;
  /** Timestamps laid over the text between two paired words, for the words the server spelled differently. */
  bridged: number;
  /** Server words that ended in no timestamp: a run with no text between its neighbors, or a list with no pair at all. */
  dropped: number;
};

/**
 * Align the word text produced by the TTS engine back to the source text,
 * deriving character offsets.
 *
 * The engine only tells us "the word spoken at 1.2 s is quick", not where
 * quick sits in the original text — and what it says is not always what it
 * was given. Kokoro-FastAPI rewrites its input before speaking it (issue
 * #86): `29.83` becomes `twenty-nine point eight three`, `3` becomes
 * `three`, a typographic apostrophe is straightened, and the comma and the
 * period come back as words of their own. A substring search from a cursor
 * lost every such word, and worse: the `point` of a decimal matched inside
 * a later `branchpoints`, the cursor moved past it, and the highlight
 * jumped two lines down and never came back.
 *
 * So the pairing is done on tokens, by longest common subsequence — the
 * pairing with the most equal tokens in order, walked from the front so
 * every pair lands as early as it can. A word that also occurs later cannot
 * pull the pairing ahead: a pair that would forfeit the pairs between it
 * loses. A run of server words with no pair, between two paired ones, is
 * bridged: one timestamp with the server's own start and end over the text
 * between the two neighbors, which is exactly what was spoken then. Nothing
 * is estimated — the time is the server's, the text lies between two words
 * that are certainly right — and a run with no text between its neighbors
 * is dropped, a list with no pair at all returns nothing (the utterance-level
 * highlight of ADR 0005 then applies). A server word made of
 * punctuation extends the word before it rather than lighting a comma.
 */
export function alignWordsToText(words: TimedWord[], sourceText: string): Timestamp[] {
  return alignWords(words, sourceText).timestamps;
}

/** The parenthetical for the debug line — `5 bridged, 1 dropped` — or null when every word paired. */
export function describeAlignment(report: AlignReport): string | null {
  const parts: string[] = [];
  if (report.bridged) parts.push(`${report.bridged} bridged`);
  if (report.dropped) parts.push(`${report.dropped} dropped`);
  return parts.length ? parts.join(', ') : null;
}

/** A token of a text: what it compares by, and where it sits (source tokens only). */
interface Token {
  key: string;
  start: number;
  end: number;
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const DIGIT = /\p{Nd}/u;
const SYMBOL = /\p{S}/u;
/** Scripts written without spaces between words: every character is a token, so a word is a run of them. */
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// These scripts also join words without spaces. Keep their decimal digits in
// numeric runs and let their punctuation separate words as before.
const SOUTHEAST_ASIAN_SCRIPT = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;
const APOSTROPHE = /['’‘ʼ′]/u;
// Joining and direction controls, excluding the U+200B word separator.
const WORD_CONTROL = /[\u00ad\u061c\u200c-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;

/**
 * Lowercase per code point (not the whole string: 'ΑΣ' would fold to 'ας'
 * as a word but 'ασ' letter by letter, and the two sides must agree),
 * after NFKC so a ligature or a full-width form compares as its letters;
 * apostrophes are dropped, so `authors'`, `authors’` and `authors` are one
 * key.
 */
function keyOf(token: string): string {
  let out = '';
  for (const ch of token.normalize('NFKC')) {
    if (APOSTROPHE.test(ch)) continue;
    out += ch.toLowerCase();
  }
  return out;
}

/**
 * The tokens of a text, in order, each with its char span (UTF-16 code units,
 * the offsets the renderer builds its ranges from). A token is a run of
 * letters, marks and digits — a `.` or `,` between two digits stays inside
 * (`29.83`, `1,000`), an apostrophe after a letter stays inside (`don't`, the
 * possessive `authors’`) — or one symbol (`×`, `−`, `$`), or, in a script
 * without spaces, one character. Punctuation and whitespace separate; a
 * hyphen separates too, so `pre-trained` pairs whether the server keeps
 * it whole or splits it.
 */
export function tokenize(text: string): Token[] {
  return tokensOf(Array.from(text));
}

// A Hangul syllable or voiced kana can span several code points. Keep those
// together for keyOf to normalize, measuring the span in the original text.
const JAMO_OR_VOICING_MARK = /[\u1100-\u11ff\u3099\u309a\uff9e\uff9f]/u;
function speechCharacters(text: string): string[] {
  if (!JAMO_OR_VOICING_MARK.test(text)) return Array.from(text);
  const chars: string[] = [];
  for (const { segment } of graphemeSegments(text)) {
    if (JAMO_OR_VOICING_MARK.test(segment) && SPACELESS.test(segment)) chars.push(segment);
    else for (const ch of segment) chars.push(ch);
  }
  return chars;
}

// Check punctuation against its visible neighbors in the alternate pass
// (#1018). Map back by UTF-16 unit, including internal controls in the
// original span while leaving leading and trailing controls outside it.
function speechTokens(text: string, joinAcrossControls: boolean): Token[] {
  if (!joinAcrossControls || !WORD_CONTROL.test(text)) return tokensOf(speechCharacters(text));
  let visible = '';
  const offsets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (WORD_CONTROL.test(text[i])) continue;
    offsets.push(i);
    visible += text[i];
  }
  return tokensOf(speechCharacters(visible)).map(({ key, start, end }) => ({
    key, start: offsets[start], end: offsets[end - 1] + 1,
  }));
}

function tokensOf(chars: string[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let runStart = -1;
  let runText = '';
  const flush = () => {
    if (runStart >= 0 && runText) tokens.push({ key: keyOf(runText), start: runStart, end: i });
    runStart = -1;
    runText = '';
  };
  let prev = '';
  for (let c = 0; c < chars.length; c++) {
    const ch = chars[c];
    const next = chars[c + 1] ?? '';
    if (SPACELESS.test(ch) || (SOUTHEAST_ASIAN_SCRIPT.test(ch) && LETTER_OR_MARK.test(ch))) {
      flush();
      tokens.push({ key: keyOf(ch), start: i, end: i + ch.length });
    } else if (WORD_CHAR.test(ch)) {
      if (runStart < 0) runStart = i;
      runText += ch;
    } else if (runStart >= 0 && (ch === '.' || ch === ',') && DIGIT.test(prev) && DIGIT.test(next)) {
      runText += ch;
    } else if (runStart >= 0 && APOSTROPHE.test(ch) && WORD_CHAR.test(prev)) {
      runText += ch;
    } else {
      flush();
      if (SYMBOL.test(ch)) tokens.push({ key: keyOf(ch), start: i, end: i + ch.length });
    }
    prev = ch;
    i += ch.length;
  }
  flush();
  return tokens;
}

/**
 * All minimal source spans that share at least `minimum` tokens in order
 * with the quotation, using inclusive token indices. Dropping either end of a
 * minimal span loses a pair. Two alignments inside the same span are one place.
 *
 * A streaming semi-local LCS. For every possible left edge s, imagine the
 * usual LCS table for source[s..end]. In the current column, adding quotation
 * token i increases the LCS length by one exactly for s <= edges[i]. Thus the
 * number of edges >= s is the LCS length for that suffix. One array encodes
 * the column for *all* left edges, without restarting a search at each hit.
 * Q quotation tokens and B block tokens take O(Q * B) time and O(Q) workspace.
 * Return null above the work budget so the caller can check contextual evidence.
 */
export function alignedTokenSpans(quotation: readonly string[], source: readonly Token[], minimum: number) {
  if (quotation.length * source.length > MAX_LCS_CELLS) return null;
  return localLcsSpans(quotation, source, minimum);
}

function* localLcsSpans(quotation: readonly string[], source: readonly Token[], minimum: number) {
  if (!quotation.length || minimum < 1 || minimum > Math.min(quotation.length, source.length)) return;
  const firstRow = new Map<string, number>();
  for (let i = 0; i < quotation.length; i++) {
    if (!firstRow.has(quotation[i])) firstRow.set(quotation[i], i);
  }
  const edges = new Int32Array(quotation.length).fill(-1);
  // Keep the same edges in descending order. starts[k-1] is the latest
  // left edge that still gives k pairs, or -1 when none does.
  const starts = new Int32Array(quotation.length).fill(-1);
  for (let end = 0; end < source.length; end++) {
    const key = source[end].key;
    const first = firstRow.get(key);
    if (first === undefined) continue;
    let carry = end;
    for (let i = first; i < quotation.length; i++) {
      // A match takes the diagonal plus one (exchange the two edges).
      // A mismatch takes max(top, left), leaving the smaller edge in the row.
      if (key === quotation[i] || carry < edges[i]) {
        const old = edges[i];
        edges[i] = carry;
        carry = old;
      }
    }
    // This column added end and evicted carry. An unchanged start
    // already qualified at an earlier end and would just widen a previous span.
    let start = end;
    for (let i = 0; i < starts.length && start !== carry; i++) {
      const old = starts[i];
      starts[i] = start;
      const paired = i + 1;
      if (paired >= minimum) yield { start, end, paired };
      start = old;
    }
  }
}

/** Above this many cells the LCS table is not built; the pairing walks a window instead. */
const MAX_LCS_CELLS = 4_000_000;
const GREEDY_WINDOW = 40;

/**
 * Pairs between the server's tokens and the source's, as a map from server
 * token index to source token index, monotonic in both. LCS when the table
 * fits; else a bounded forward search, which still pairs whole tokens only.
 */
function pairTokens(server: string[], source: string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const n = server.length;
  const m = source.length;
  if (!n || !m) return pairs;
  if (n * m > MAX_LCS_CELLS) {
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      const limit = Math.min(m, cursor + GREEDY_WINDOW);
      for (let j = cursor; j < limit; j++) {
        if (server[i] === source[j]) {
          pairs.set(i, j);
          cursor = j + 1;
          break;
        }
      }
    }
    return pairs;
  }
  // L[i][j] = the length of the longest common subsequence of server[i..] and source[j..]
  const width = m + 1;
  const L = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * width + j] = server[i] === source[j] ? L[(i + 1) * width + j + 1] + 1 : Math.max(L[(i + 1) * width + j], L[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const here = L[i * width + j];
    if (server[i] === source[j] && here === L[(i + 1) * width + j + 1] + 1) {
      pairs.set(i, j);
      i++;
      j++;
    } else if (L[i * width + j + 1] === here) {
      j++;
    } else {
      i++;
    }
  }
  return pairs;
}

// Each mark maps to one ASCII code unit. Normalizing an entire string here
// could move offsets (e.g. a ligature), and normalizing just the token keys
// is too late when a wide point already split the number in two (#806).
const WIDTH_PUNCTUATION = /[．，＇﹒﹐]/gu;

export function alignWords(words: TimedWord[], sourceText: string): AlignReport {
  const original = alignWithControls(words, sourceText);
  if (!original.dropped && !original.bridged) return original;
  if (sourceText.search(WIDTH_PUNCTUATION) < 0 && !words.some(w => w.text.search(WIDTH_PUNCTUATION) >= 0)) return original;

  const narrow = (text: string) => text.replace(WIDTH_PUNCTUATION, mark => mark.normalize('NFKC'));
  const alternate = alignWithControls(words.map(w => ({ ...w, text: narrow(w.text) })), narrow(sourceText));
  return alternate.paired > original.paired ? alternate : original;
}

function alignWithControls(words: TimedWord[], sourceText: string): AlignReport {
  const original = alignTokens(words, sourceText, false);
  if (!original.dropped && !original.bridged) return original;
  if (!WORD_CONTROL.test(sourceText) && !words.some(word => WORD_CONTROL.test(word.text))) return original;
  // Providers can time the two sides of a soft hyphen separately or return
  // the whole visible word. Prefer the original split on a tie.
  const joined = alignTokens(words, sourceText, true);
  return joined.paired > original.paired ? joined : original;
}

// A Provider can time 3 and 14 separately in 3.14. Require the full
// sequence of numbers to agree, so the first 3 cannot take a later 3's
// timing. A symbol between numbers may have no timing of its own (#984).
const NUMBER = /^\p{Nd}+(?:[.,]\p{Nd}+)*$/u;
function splitTimedNumbers(source: Token[], text: string, server: { key: string | null }[]): Token[] {
  if (!source.some(t => /[.,]/.test(t.key) && NUMBER.test(t.key))) return source;
  const split: Token[] = [];
  let next = 0;
  for (const token of source) {
    if (!NUMBER.test(token.key)) {
      split.push(token);
      continue;
    }
    while (next < server.length && !NUMBER.test(server[next].key ?? '')) next++;
    if (server[next]?.key === token.key) {
      split.push(token);
      next++;
      continue;
    }
    const parts = timedNumber(text.slice(token.start, token.end), token.start, server, next);
    if (!parts) return source;
    split.push(...parts);
    next += parts.length;
  }
  return server.slice(next).some(t => NUMBER.test(t.key ?? '')) ? source : split;
}

function timedNumber(whole: string, offset: number, server: { key: string | null }[], next: number): Token[] | null {
  if (!NUMBER.test(whole)) return null;
  const split: Token[] = [];
  // A timed part may itself be grouped (1,000 and 50 for 1,000.50).
  // Count groups, since a source digit can take two UTF-16 units.
  const groups = [...whole.matchAll(/\p{Nd}+/gu)];
  for (let i = 0; i < groups.length;) {
    const key = server[next++]?.key;
    if (!key || !NUMBER.test(key)) return null;
    const start = groups[i].index;
    i += key.split(/[.,]/).length;
    if (i > groups.length) return null;
    const last = groups[i - 1];
    const end = last.index + last[0].length;
    if (keyOf(whole.slice(start, end)) !== key) return null;
    split.push({ key, start: offset + start, end: offset + end });
  }
  return split;
}

// The number in 3.14kg can itself have several timings. Match ordinary
// numbers here too: the extra digits of a quantity can prevent the
// numbers-only pass from accounting for the full sequence (#1006).
function timedQuantity(whole: string, start: number, server: { word: number; key: string | null }[], next: number): Token[] | null {
  const parts = /^(\p{L}[\p{L}\p{M}]*)?(\p{Nd}+(?:[.,]\p{Nd}+)*)(\p{L}[\p{L}\p{M}]*)?$/u.exec(whole);
  if (!parts) return null;
  const [, prefix, digits, suffix] = parts;
  if (prefix && suffix) return null;
  const offset = start + (prefix?.length ?? 0);
  const number = timedNumber(digits, offset, server, next + (prefix ? 1 : 0));
  if (!number) return null;
  const letters = prefix ?? suffix;
  if (!letters) return number;
  const boundary = prefix ? prefix.length : digits.length;
  if (![...graphemeSegments(whole)].some(g => g.index === boundary)) return null;
  const at = next + (prefix ? 0 : number.length);
  const key = keyOf(letters);
  if (server[at]?.key !== key) return null;
  const left = prefix ? at : at - 1;
  if (server[left + 1].word !== server[left].word + 1) return null;
  return prefix
    ? [{ key, start, end: offset }, ...number]
    : [...number, { key, start: offset + digits.length, end: start + whole.length }];
}

// A Provider can time "do" and "n't", or "3" and "kg", separately.
// Only change token boundaries if every word then pairs in order.
// A partial match inside a longer word must never move the highlight
// past a later occurrence of the same word.
function splitTimedPairs(
  source: Token[], text: string, words: TimedWord[], server: { word: number; key: string | null }[],
): Token[] {
  if (server.length <= source.length || (!APOSTROPHE.test(text) && !DIGIT.test(text))) return source;
  const spelling = (s: string) => s.replace(/['’‘ʼ′]/gu, "'").toLowerCase();
  const split: Token[] = [];
  for (const token of source) {
    const first = server[split.length];
    if (!first) return source;
    if (first.key === token.key) {
      split.push(token);
      continue;
    }

    const whole = text.slice(token.start, token.end);
    if (!APOSTROPHE.test(whole)) {
      const parts = timedQuantity(whole, token.start, server, split.length);
      if (!parts) return source;
      split.push(...parts);
      continue;
    }

    const second = server[split.length + 1];
    if (!second || second.word !== first.word + 1) return source;
    // A timed piece can carry the opening quote or final comma. Keep
    // apostrophes inside the token, including a closing single quote.
    const left = words[first.word].text.trim().replace(/^\p{P}+/u, '');
    const right = words[second.word].text.trim();
    const length = whole.length - left.length;
    if (length <= 0 || length > right.length) return source;
    if (length < right.length && !/^\p{P}+$/u.test(right.slice(length))) return source;
    if (spelling(left + right.slice(0, length)) !== spelling(whole)) return source;
    const boundary = left.length;
    if (keyOf(whole.slice(0, boundary)) !== first.key || keyOf(whole.slice(boundary)) !== second.key) return source;
    if (![...graphemeSegments(whole)].some(g => g.index === boundary)) return source;
    const cut = token.start + boundary;
    split.push(
      { key: first.key, start: token.start, end: cut },
      { key: second.key, start: cut, end: token.end },
    );
  }
  return split.length === server.length ? split : source;
}

function alignTokens(words: TimedWord[], sourceText: string, joinAcrossControls: boolean): AlignReport {
  // The server's side, in order: every token of every word, carrying its
  // word's time (a word's tokens share it), and every word with no token —
  // punctuation — as a marker. Kokoro glues a symbol to the number after
  // it (`×three` for `×3`), so the pieces of one word are placed one by one
  // and put back together below.
  type Item = { word: number; key: string | null; start: number; end: number };
  const items: Item[] = [];
  const wordsWithTokens = new Set<number>();
  words.forEach((word, w) => {
    const keys = speechTokens(word.text, joinAcrossControls).map((t) => t.key);
    if (!keys.length) {
      items.push({ word: w, key: null, start: word.start, end: word.end });
      return;
    }
    wordsWithTokens.add(w);
    for (const key of keys) items.push({ word: w, key, start: word.start, end: word.end });
  });
  const tokenItems = items.filter((item) => item.key !== null);
  const tokens = speechTokens(sourceText, joinAcrossControls);
  const numbers = splitTimedNumbers(tokens, sourceText, tokenItems);
  const source = splitTimedPairs(numbers, sourceText, words, tokenItems);
  // Lowercasing alone leaves ς/σ and ß/ss distinct. Fold the comparison
  // keys only, since an expansion must never move the original UTF-16 spans.
  const pairs = pairTokens(
    tokenItems.map((item) => caseFold(item.key as string)),
    source.map((t) => caseFold(t.key)),
  );

  const report: AlignReport = { timestamps: [], paired: 0, bridged: 0, dropped: 0 };
  if (!pairs.size) {
    report.dropped = wordsWithTokens.size;
    return report;
  }

  // Each timestamp with the source tokens it covers, so pieces can be joined
  const out: { stamp: Timestamp; first: number; last: number }[] = [];
  const reached = new Set<number>();
  const pairedWords = new Set<number>();
  let consumed = -1;
  let run: { start: number; end: number; words: Set<number> } | null = null;
  const bridge = (upTo: number) => {
    if (!run) return;
    const from = consumed + 1;
    if (upTo > from) {
      out.push({ stamp: { start: run.start, end: run.end, charStart: source[from].start, charEnd: source[upTo - 1].end }, first: from, last: upTo - 1 });
      report.bridged += 1;
      for (const w of run.words) reached.add(w);
      consumed = upTo - 1;
    }
    run = null;
  };
  let index = 0;
  for (const item of items) {
    if (item.key === null) {
      // Punctuation belongs to what was just said
      if (run) run.end = Math.max(run.end, item.end);
      else if (out.length) out[out.length - 1].stamp.end = Math.max(out[out.length - 1].stamp.end, item.end);
      continue;
    }
    const j = pairs.get(index++);
    if (j === undefined) {
      if (run) {
        run.end = Math.max(run.end, item.end);
        run.words.add(item.word);
      } else run = { start: item.start, end: item.end, words: new Set([item.word]) };
      continue;
    }
    bridge(j);
    out.push({ stamp: { start: item.start, end: item.end, charStart: source[j].start, charEnd: source[j].end }, first: j, last: j });
    reached.add(item.word);
    pairedWords.add(item.word);
    consumed = j;
  }
  bridge(source.length);

  // The pieces of one spoken word back into one span: consecutive
  // timestamps that start together over adjacent tokens (`pre` + `trained`,
  // `×` + `3`, the characters of a Chinese word) are one highlight
  for (const entry of out) {
    const previous = report.timestamps.length ? out[report.timestamps.length - 1] : null;
    const joined = report.timestamps[report.timestamps.length - 1];
    if (previous && joined && entry.stamp.start === joined.start && entry.first === previous.last + 1) {
      joined.end = Math.max(joined.end, entry.stamp.end);
      joined.charEnd = entry.stamp.charEnd;
      previous.last = entry.last;
      continue;
    }
    report.timestamps.push(entry.stamp);
    out[report.timestamps.length - 1] = entry;
  }
  // The ends stay in order: a punctuation word the server times over the
  // word after it (a `]` spoken across the `A` that follows) would
  // otherwise leave a timestamp ending after the next one starts, and
  // resuming picks the active word by the first end past the offset
  for (let i = 0; i + 1 < report.timestamps.length; i++) {
    const stamp = report.timestamps[i];
    const next = report.timestamps[i + 1];
    if (stamp.end > next.start && next.start >= stamp.start) stamp.end = next.start;
  }
  report.paired = pairedWords.size;
  report.dropped = wordsWithTokens.size - reached.size;
  return report;
}
