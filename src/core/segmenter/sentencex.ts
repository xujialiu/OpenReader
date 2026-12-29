import segment from 'sentencex';

import { LANGUAGE_ALIASES } from '../locale-name-table';
import { type Block, segmentBlocks, type Utterance } from './index';
import { locate, type SplitSentences } from './sentences';

/**
 * Upstream `sentencex`, bound to this directory's `SplitSentences` seam
 * (ADR 0006). This is the only file that names the package.
 *
 * ## Why the pin is at 0.4.2
 *
 * `package.json` says `^0.4.2`, and the caret is bounded by the major: 0.4.2 is
 * the last 0.x, and 1.0.0 is where the project became Node bindings to a Rust
 * library. That cutover is why the pin exists. Read from 1.0.31 as installed,
 * none of which its README mentions:
 *
 * - `index.cjs` is `module.exports = require('sentencex-' + process.platform +
 *   '-' + process.arch)`, and `node_modules/sentencex-darwin-arm64/index.node`
 *   is a 3.4 MB `Mach-O 64-bit dynamically linked shared library arm64`. The
 *   five published binaries are darwin, linux and win32; there is no iOS or
 *   Android one to resolve.
 * - `index.mjs` imports `node:module` and `node:url` to do the same thing.
 * - Hermes cannot load a native addon and Metro cannot bundle a `.node`, so the
 *   1.x line cannot run in the app at all. It runs under vitest on a developer's
 *   macOS and nowhere the book is read.
 *
 * ADR 0006's decision — upstream `sentencex` rather than a copy of SDT — is
 * untouched by which release is loadable, which is why the answer was a pin
 * rather than a port.
 *
 * ## What the pin costs
 *
 * Fixes made upstream after 0.4.2 do not arrive. The abbreviation and
 * sentence-starter lists are the part of `sentencex` that improves with time and
 * they are frozen here at 0.4.2's, and the 1.x line will keep moving without us.
 * 0.4.2 also knows 30 languages where 1.0.31 claimed ~244; everything else falls
 * back through the package's `fallbacks.json` and finally to English, so a
 * Chinese or Romanian book is split by the English rules over a terminator list
 * that does include `。` and its relatives. That is a real reduction in quality
 * and it is the open half of notes/NOTES.md item 7.
 *
 * The owner-written patch-package repairs for #240/#245/#241 narrow that
 * cost: CJK stops before digits/Latin, ambiguous English sentence-final words
 * and continuing ASCII ellipses. #183/#244/#243 pair brackets by type and stop
 * an inch mark or a clipped word ('em) from passing for a quotation mark. Both exports and the readable source are
 * patched; ADR 0006 records the limits. Raise SEGMENTATION in revision.ts when
 * changed rules alter saved texts.
 *
 * ## What it gives
 *
 * A default export, `segment(language, text) => string[]` — no named export and
 * no types; see `sentencex-module.d.ts` for the shape read out of the
 * package. Its pieces do **not** concatenate back to the input: the whitespace between
 * sentences is dropped, so `segment('en', 'One. Two.').join('')` is
 * `'One.Two.'`. `sentences.ts` locates each piece from a forward-only cursor
 * instead of trusting concatenation, which is what makes that harmless — and is
 * also what made the 1.x offsets unnecessary, since they were Unicode scalar
 * indices rather than UTF-16 code units (`A \u{1F600} emoji. ` ended at their 11
 * and at our 12).
 *
 * ## The language it is told
 *
 * The package finds a language's rules only by an exact key: one of the 30 bare
 * lowercase codes in `src/languages/index.js`, or one of the 241 lowercase keys
 * of `fallbacks.json`, which it walks recursively and otherwise ends at English
 * (`getLanguageClass`, `src/index.js:5-17`). An EPUB's `dc:language` arrives as
 * written, and a tag with a region, in capitals or with an underscore (`de-DE`,
 * `DE`, `de_DE`, `el-GR`) is none of those keys, so a German book was split by
 * the English rules: "Er wurde am 3." and "Oktober 1990 in Berlin geboren." as
 * two sentences (#182). And the walk keeps no record of where it has been:
 * `nan` falls back to `cdo` first and `cdo` to `nan`, so either tag ran the
 * stack out on every split, `One. Two.` included (#185).
 *
 * So the tag is resolved here, once per tag, before the package sees it
 * (`sentencexLanguage`). This reads the tag's form and never the text, so it is
 * not the language detector ADR 0006 keeps out; its amendment for #182 and #185
 * records the rule. The core segmenter still hands the tag through untouched:
 * mapping a tag onto one package's keys is this file's business.
 */
export const splitWithSentencex: SplitSentences = (language, text) => {
  const rule = sentencexLanguage(language);
  const pieces = sentencePieces(rule, text);
  const title = (piece: string) => rule === 'en' && PREFIXED_TITLE.test(piece);
  if (pieces.length < 2 || !pieces.some(piece => title(piece) || DECIMAL_POINT.test(piece))) return pieces;

  // The splitter drops spaces. Inspect the original gap to keep a title with
  // its name (#662) or a decimal point directly between two digits (#797).
  const spans = locate(text, pieces);
  if (!spans || spans.length !== pieces.length) return pieces;
  const result: string[] = [];
  for (const [i, piece] of pieces.entries()) {
    if (i) {
      const previous = pieces[i - 1];
      const following = text.slice(spans[i].start, spans[i].end);
      if ((title(previous) && nameAfterTitle(following)) ||
          (DECIMAL_POINT.test(previous) && FRACTION.test(following))) {
        result[result.length - 1] += following;
        continue;
      }
    }
    result.push(piece);
  }
  return result;
};

// These three rule sets and their fallbacks use a character class without
// the Unicode flag. One half of 🙂 can be mistaken for punctuation (#1086).
const GREEK_RULES = new Set(['el', 'pnt']);
const CODE_UNIT_RULES = new Set([...GREEK_RULES, 'hy', 'my', 'hyw', 'kjp', 'mnw']);

function sentencePieces(rule: string, text: string): string[] {
  // Greek sentencex recognizes U+003B but misses its equivalent U+037E (#994).
  let sample = GREEK_RULES.has(rule) ? text.replace(/\u037e/g, ';') : text;
  // The halfwidth and small forms also end a sentence immediately before
  // a digit or a lowercase Latin word. Leave decimal points alone (#240).
  if (/[｡﹗﹖]/u.test(sample)) sample = sample.replace(/｡/g, '。').replace(/﹗/g, '！').replace(/﹖/g, '？');
  // Some rules recognize only contiguous dots, others only ASCII spaces.
  // Make each complete ellipsis one punctuation run for the splitter (#241).
  if (/\.[\t\p{Zs}]+\./u.test(sample)) {
    sample = sample.replace(/\.(?:[\t\p{Zs}]*\.){2,}/gu, run => '.'.repeat(run.length));
  }
  if (CODE_UNIT_RULES.has(rule)) {
    sample = sample.replace(/[\u{10000}-\u{10ffff}]/gu, ch => {
      // Only supplementary punctuation can be a real stop. Check it with
      // sentencex's Unicode-aware base rule and keep both UTF-16 units.
      if (/\p{P}/u.test(ch) && segment('en', ch + ' X').length === 2) return ch;
      return '\ufffc\ufffc';
    });
  }
  // sentencex can return an empty piece after a final space. Keep one
  // piece per located span so earlier repairs still apply (#1085).
  const pieces = segment(rule, sample).filter(Boolean);
  if (sample === text) return pieces;
  // Only borrow the boundaries. Retain the original text at each offset.
  const spans = locate(sample, pieces);
  if (!spans) return segment(rule, text).filter(Boolean);
  return spans.map(({ end }, i) => text.slice(end - pieces[i].length, end));
}

// Keep one source line wrap inside the name, but never cross a blank
// line. Include initials and names such as D’Arcy and A + acute + lvarez.
function nameAfterTitle(following: string): boolean {
  const name = following.trimStart();
  const gap = following.slice(0, following.length - name.length);
  return gap.length > 0 && /^[\t\p{Zs}]*(?:(?:\r\n?|\n)[\t\p{Zs}]*)?$/u.test(gap) &&
    /^(?:\p{Lu}\.[\t\p{Zs}]+)*(?:\p{Lu}['’])?\p{Lu}\p{M}*\p{Ll}/u.test(name);
}

// Direction and joining controls do not separate digits from their decimal
// point (#1092). A space or a zero-width word separator still does.
const DECIMAL_POINT = /\p{Nd}[\u061c\u200c-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]*[.．﹒]$/u;
const FRACTION = /^[\u061c\u200c-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]*\p{Nd}/u;
const PREFIXED_TITLE = /[‘“'"—](?:Mr|Mrs|Ms|Dr|Prof)\.$/u;

/**
 * The app's shared cut for Reading and Offline Narration. A section has one
 * preparation, independent of the Voice that will speak it. The safety ceiling
 * is sized for OpenAI speech's 4,096-character input limit (#290); Providers
 * with stricter limits still handle them at their own boundary. Ordinary
 * sentence cuts stay as they are, and the fallback keeps source coordinates.
 */
export function segmentNarration(blocks: readonly Block[], language: string): Utterance[] {
  return segmentBlocks(blocks, language, { splitSentences: splitWithSentencex, maxLength: 4096 });
}

/**
 * The 30 languages 0.4.2 has rules of its own for: the keys of the package's
 * `src/languages/index.js`, which `test/core/segmenter/language.test.ts` checks
 * this list against. Written out because the package exports only its splitter.
 */
const RULES: ReadonlySet<string> = new Set([
  'am', 'ar', 'bg', 'bn', 'ca', 'da', 'de', 'el', 'en', 'es', 'fi', 'fr', 'gu', 'hi', 'hy',
  'ja', 'kk', 'kn', 'ml', 'mr', 'my', 'nl', 'or', 'pa', 'pl', 'pt', 'ru', 'sk', 'ta', 'te',
]);

/**
 * The fallback keys whose walk never ends: `fallbacks.json` gives `nan` the
 * fallbacks `["cdo", "zh-hant"]` and `cdo` `["nan", "zh-hant"]`. Their next
 * entry, `zh-hant`, has no rules and ends at English, so English is the answer
 * the table means. The test walks the whole table and finds no other cycle.
 */
const CYCLING: ReadonlySet<string> = new Set(['nan', 'cdo']);

const resolved = new Map<string, string>();

/**
 * The key the package is given for a declared language tag.
 *
 * Trimmed, lowercased and with `_` read as `-`. Then: the whole tag when it has
 * rules; else its primary subtag when that has (`de-DE` is `de`, `el-GR` is
 * `el`, `pt-BR` is `pt`); else a three-letter primary's alias when that names
 * rules of its own (`deu`/`ger` are `de`, #242); else English for cycling keys;
 * else the tag itself, which the package walks through `fallbacks.json` as
 * before (`gsw` reaches `de`, `zh` ends at English).
 *
 * The primary subtag is tried before the table, and that differs from the
 * table's own answer for five keys only: `kk-arab`, `kk-cn`, `kk-kz`, `kk-latn`
 * and `kk-tr` fall back to `kk-cyrl`, which 0.4.2 has no rules under, so the
 * table ends them at English; here they get the Kazakh rules, which is what
 * `kk-cyrl` points at.
 *
 * A tag the package still cannot resolve without throwing is English: its
 * lookup tests keys with `in`, so `constructor` or `toString` finds a member of
 * `Object.prototype` and fails as a class. Asked once per tag with an empty
 * text, so a split never throws.
 */
export function sentencexLanguage(declared: string): string {
  const known = resolved.get(declared);
  if (known !== undefined) return known;
  const tag = declared.trim().toLowerCase().replace(/_/g, '-');
  const primary = tag.split('-')[0];
  // #242: ISO 639-2/3 names such as deu/ger are not package fallback keys.
  // Resolve only aliases of rules it actually has, not unrelated ICU rewrites
  // of regions/scripts or the package's own low-resource-language fallbacks.
  const alias = primary.length === 3 && Object.hasOwn(LANGUAGE_ALIASES, primary) ? LANGUAGE_ALIASES[primary] : undefined;
  let language: string;
  if (RULES.has(tag)) language = tag;
  else if (RULES.has(primary)) language = primary;
  else if (alias && RULES.has(alias)) language = alias;
  else if (CYCLING.has(tag)) language = 'en';
  else {
    try {
      segment(tag, '');
      language = tag;
    } catch {
      language = 'en';
    }
  }
  resolved.set(declared, language);
  return language;
}
