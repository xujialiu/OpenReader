import type { PdfPage, PdfRun } from './pdf';
import { coincides, displayRect, pageTransform, type Box, type SdtPage, type TextPiece } from './pdf-sdt-geometry';

interface Spelling {
  text: string;
  // For each UTF-16 unit in the comparison string, its unmodified offset.
  offsets: number[];
}

function spelling(raw: string, expansions?: Map<number, string>, base = 0): Spelling {
  let text = '';
  const offsets: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const glyph = raw[i];
    if (/[\s\u00ad]/u.test(glyph)) continue;
    // SDT may keep the accent as a separate unit where PDFKit composed it.
    // Compare the full decomposition and retain the source offset of every unit.
    const letters = expansions?.get(base + i) ?? (glyph < '\u0080' ? glyph :
      glyph.normalize(/[ﬀ-ﬆ]/u.test(glyph) ? 'NFKD' : 'NFD'));
    text += letters;
    for (let j = 0; j < letters.length; j++) offsets.push(base + i);
  }
  return { text, offsets };
}

// Within a measured line SDT can keep one private glyph and expand the
// next. Each native unit has a unique choice at the current SDT offset.
function mixedSpelling(raw: Spelling, text: string, expansions: Map<number, string>): Spelling | undefined {
  if (text.length <= raw.text.length || !/[\ue000-\uf8ff]/u.test(text)) return;
  const offsets: number[] = [];
  let retained = false;
  for (let i = 0; i < raw.text.length; i++) {
    const at = raw.offsets[i];
    if (raw.text[i] === text[offsets.length]) {
      if (expansions.has(at)) retained = true;
      offsets.push(at);
    } else {
      const letters = expansions.get(at);
      if (!letters || !text.startsWith(letters, offsets.length)) return;
      for (let j = 0; j < letters.length; j++) offsets.push(at);
    }
  }
  if (retained && offsets.length === text.length) return { text, offsets };
}

interface NativeLine {
  box: Box;
  spelling: Spelling;
  original?: boolean;
  wholeLine?: boolean;
}

export interface SdtAlignment {
  transform?: number[];
  /** Native offsets already expanded in the previous SDT spelling. */
  alreadyExpanded: Set<number>;
  align(pieces: TextPiece[]): PdfRun[];
}

export function pageAlignment(page: PdfPage, info: SdtPage, pageIndex: number): SdtAlignment {
  const transform = pageTransform(page, info);
  const expansions = new Map(page.expansions?.map(g => [g.at, g.text]));
  const alreadyExpanded = new Set<number>();
  // PDFKit sometimes collapses a repeated letter. A verified correction
  // belongs to its preceding character even if a space follows at the same
  // offset. The complete SDT spelling must corroborate the measured line.
  const repeats = new Map<number, string>();
  for (const { at, text } of page.insertions ?? []) {
    const letter = text.trimEnd();
    if (letter.length !== 1 || page.text[at - 1] !== letter || !/\p{L}/u.test(letter)) continue;
    repeats.set(at - 1, letter + letter);
    alreadyExpanded.add(at - 1);
  }
  const repaired = repeats.size ? new Map([...expansions, ...repeats]) : undefined;
  const lines: NativeLine[] = [];
  for (const l of page.lines) {
    if (l.end > page.text.length || l.start < 0 || l.end <= l.start || !(l.width > 0 && l.height > 0)) continue;
    const box = { left: l.x, top: l.y, right: l.x + l.width, bottom: l.y + l.height };
    const raw = page.text.slice(l.start, l.end);
    const s = spelling(raw, expansions, l.start);
    if (s.text) lines.push({ box, spelling: s });
    const repeat = repaired && s.offsets.some(at => repeats.has(at));
    if (repeat) lines.push({ box, spelling: spelling(raw, repaired, l.start), wholeLine: true });
    // The processor can retain the same private code as PDFKit. Only its
    // original location can say which of several fonts supplied that code.
    if (expansions.size && /[\ue000-\uf8ff]/u.test(raw)) {
      const original = spelling(raw, undefined, l.start);
      if (original.text === s.text) continue;
      lines.push({ box, spelling: original, original: true });
      // SDT may restore the repeated letter but retain some or all private
      // codes. Verify the same complete line before expanding those codes.
      if (repeat) lines.push({ box, spelling: spelling(raw, repeats, l.start), original: true, wholeLine: true });
    }
  }

  function align(pieces: TextPiece[]): PdfRun[] {
    const text = pieces.map(p => p.text).join('');
    const quote = text.trim();
    if (!quote) return [];
    if (!transform) {
      // Without a common coordinate system only a unique verbatim quote
      // on this page is evidence. It must still belong to measured lines.
      const first = page.text.indexOf(quote);
      if (first < 0 || page.text.indexOf(quote, first + 1) >= 0) return [];
      const offset = text.indexOf(quote), end = first + quote.length;
      const ranges: PdfRun[] = [];
      for (const line of page.lines) {
        const start = Math.max(first, line.start), stop = Math.min(end, line.end);
        if (stop > start && line.width > 0 && line.height > 0) ranges.push({
          page: pageIndex, start, end: stop, offset: offset + start - first,
        });
      }
      return ranges.sort((a, b) => a.offset - b.offset);
    }
    const windows = new Map<NativeLine, { start: number; end: number }[]>();
    let offset = 0;
    for (const piece of pieces) {
      const start = offset;
      offset += piece.text.length;
      if (!piece.text.trim()) continue;
      const rects = piece.rects.filter(r => r[0] === pageIndex).map(r => displayRect(r, transform));
      for (const line of lines) {
        if (!rects.some(r => coincides(line.box, r))) continue;
        const spans = windows.get(line);
        if (!spans) windows.set(line, [{ start, end: offset }]);
        else {
          const last = spans[spans.length - 1];
          if (!text.slice(last.end, start).trim()) last.end = offset;
          else spans.push({ start, end: offset });
        }
      }
    }

    // Every candidate must agree on the original occurrence. In particular,
    // never choose the first of two identical lines intersecting a broad box.
    const hits = new Int32Array(text.length).fill(-1);
    // One composed SDT character can cover a base and combining marks in
    // PDFKit. Keep the last native unit only for these wider matches.
    const tails = new Map<number, number>();
    const assign = (at: number, first: number, last: number) => {
      if (hits[at] === -1) {
        hits[at] = first;
        if (last > first) tails.set(at, last);
      } else if (hits[at] !== first || (tails.get(at) ?? first) !== last) hits[at] = -2;
    };
    for (const [line, spans] of windows) {
      for (const { start, end } of spans) {
        const sdt = spelling(text.slice(start, end), undefined, start);
        if (!sdt.text) continue;
        const mixed = line.original && mixedSpelling(line.spelling, sdt.text, expansions);
        const native = mixed || line.spelling;
        if (mixed) for (let i = 1; i < mixed.offsets.length; i++) {
          const at = mixed.offsets[i];
          if (at === mixed.offsets[i - 1] && expansions.has(at)) alreadyExpanded.add(at);
        }
        let lineText = native.text;
        if (lineText.endsWith('-') && lineText.length > 1 && !sdt.text.includes(lineText) &&
            sdt.text.includes(lineText.slice(0, -1))) lineText = lineText.slice(0, -1);
        const matchLine = sdt.text.length >= lineText.length;
        if (line.wholeLine && !matchLine) continue;
        const haystack = matchLine ? sdt.text : lineText;
        const needle = matchLine ? lineText : sdt.text;
        if (line.original && !/[\ue000-\uf8ff]/u.test(needle)) continue;
        const found = haystack.indexOf(needle);
        if (found < 0) continue;
        const repeated = haystack.indexOf(needle, found + 1) >= 0;
        for (let m = found; m >= 0; m = repeated ? haystack.indexOf(needle, m + 1) : -1) {
          const si = matchLine ? m : 0, ni = matchLine ? 0 : m;
          if (!matchLine) {
            const left = native.offsets[ni], right = native.offsets[ni + needle.length - 1] + 1;
            const word = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
            if ((!word(text[sdt.offsets[0] - 1]) && word(page.text[left]) && word(page.text[left - 1])) ||
                (!word(text[sdt.offsets.at(-1)! + 1]) && word(page.text[right - 1]) && word(page.text[right]))) continue;
          }
          // A single letter inside an expanded ligature cannot verify that
          // glyph. A complete match can map several letters to one offset.
          if (native.offsets[ni] === native.offsets[ni - 1] ||
              native.offsets[ni + needle.length] === native.offsets[ni + needle.length - 1] ||
              sdt.offsets[si] === sdt.offsets[si - 1] ||
              sdt.offsets[si + needle.length] === sdt.offsets[si + needle.length - 1] ||
              /\p{M}/u.test(haystack[m + needle.length] ?? '')) continue;
          for (let k = 0; k < needle.length; k++) {
            const at = sdt.offsets[si + k], first = native.offsets[ni + k];
            while (k + 1 < needle.length && sdt.offsets[si + k + 1] === at) k++;
            const last = native.offsets[ni + k];
            // Spelling ignores whitespace and soft hyphens. Neither may
            // intervene inside a verified original character.
            if (repeated || (last > first && page.text.slice(first, last + 1).normalize('NFC') !== text[at])) hits[at] = -2;
            else assign(at, first, last);
          }
        }
      }
    }

    // Whitespace has a range only when both adjoining matches enclose the
    // very same characters in PDFKit. Inserted spaces have no native offset.
    for (const m of text.matchAll(/\s+/gu)) {
      const at = m.index, stop = at + m[0].length, after = hits[stop];
      if (!at || hits[at - 1] < 0) continue;
      const before = tails.get(at - 1) ?? hits[at - 1];
      if (after === before + m[0].length + 1 &&
          page.text.slice(before + 1, after) === m[0]) {
        for (let i = at; i < stop; i++) hits[i] = before + 1 + i - at;
      }
    }

    const result: PdfRun[] = [];
    for (let i = 0; i < hits.length;) {
      const at = i++, native = hits[at];
      if (native < 0) continue;
      while (i < hits.length && hits[i] === native) i++;
      const run: PdfRun = { page: pageIndex, start: native, end: (tails.get(at) ?? native) + 1, offset: at };
      if (i - at > 1 || run.end > native + 1) run.expandedLength = i - at;
      else {
        while (i < hits.length && hits[i] === run.end && hits[i + 1] !== hits[i] && !tails.has(i)) {
          i++;
          run.end++;
        }
      }
      result.push(run);
    }
    return result;
  }
  return { transform, align, alreadyExpanded };
}

// SDT can put text from outside a Form XObject's clip back in a paragraph.
// Compare a complete omitted line, including any adjacent style runs. A
// missing visible alignment by itself is never evidence of clipping.
export function visiblePieces(page: PdfPage, transform: number[] | undefined, pieces: TextPiece[]) {
  if (!transform || !page.clippedLines?.length) return pieces;
  const boxes = pieces.map(p => p.rects.length === 1 ? displayRect(p.rects[0], transform) : undefined);
  const omit = new Set<number>();
  const key = (text: string) => text.normalize('NFC').replace(/\s+/gu, '');
  for (const line of page.clippedLines) {
    // SDT and PDFKit use slightly different font ascents. Check all four
    // edges so a smaller clipped copy over a printed line stays distinct.
    const tolerance = Math.min(line.width, line.height) * 0.2;
    const right = line.x + line.width, bottom = line.y + line.height;
    const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
    let text: string | undefined;
    for (let i = 0; i < pieces.length; i++) {
      const first = boxes[i];
      if (!first || first.left < line.x - tolerance || first.top < line.y - tolerance ||
          first.right > right + tolerance || first.bottom > bottom + tolerance) continue;
      if (text === undefined) {
        if (page.lines.some(v => near(v.x, line.x) && near(v.y, line.y) &&
            near(v.x + v.width, right) && near(v.y + v.height, bottom))) break;
        text = key(page.text.slice(line.start, line.end));
        if (!text) break;
      }
      let { left, top, right: end, bottom: base } = first;
      let value = '';
      for (let j = i; j < pieces.length; j++) {
        const box = boxes[j];
        if (!box && pieces[j].text.trim()) break;
        if (box) {
          left = Math.min(left, box.left);
          top = Math.min(top, box.top);
          end = Math.max(end, box.right);
          base = Math.max(base, box.bottom);
        }
        value += key(pieces[j].text);
        if (!text.startsWith(value)) break;
        if (value !== text) continue;
        if (near(left, line.x) && near(top, line.y) && near(end, right) && near(base, bottom)) {
          for (let k = i; k <= j; k++) omit.add(k);
        }
        break;
      }
    }
  }
  if (!omit.size) return pieces;
  const kept = pieces.filter((_, i) => !omit.has(i));
  if (kept.length && omit.has(0)) kept[0] = { ...kept[0], text: kept[0].text.trimStart() };
  return kept;
}

// Align the complete printed line before removing an inline citation. Both
// sides of the marker can then retain their verified offsets on that line.
export function spokenFragment(pieces: TextPiece[], alignment: SdtAlignment) {
  const aligned = alignment.align(pieces);
  if (!pieces.some(p => p.omit)) return { text: pieces.map(p => p.text).join(''), runs: aligned };
  let text = '', at = 0, index = 0;
  let omitted = false;
  const citations: { at: number; text: string; gap: boolean }[] = [];
  const runs: PdfRun[] = [];
  for (const piece of pieces) {
    const end = at + piece.text.length;
    if (piece.omit) {
      if (piece.omit === 'citation') {
        const last = citations.at(-1);
        if (last?.at === text.length) last.text += piece.text;
        else citations.push({ at: text.length, text: piece.text, gap: false });
      }
      omitted = true;
    } else if (piece.text) {
      // A raised marker can be the only gap between two printed words.
      // Keep the separator outside all source runs, including the next word.
      if (omitted && /[\p{Ll}\p{Lu}]\p{M}*$/u.test(text) && /^[\p{Ll}\p{Lu}]/u.test(piece.text)) {
        const last = citations.at(-1);
        if (last?.at === text.length) last.gap = true;
        else citations.push({ at: text.length, text: '', gap: true });
        text += ' ';
      }
      omitted = false;
      while (index < aligned.length) {
        const run = aligned[index];
        if (run.offset >= end) break;
        const runEnd = run.offset + (run.expandedLength ?? run.end - run.start);
        const left = Math.max(at, run.offset), right = Math.min(end, runEnd);
        if (left < right) runs.push({
          ...run, start: run.expandedLength ? run.start : run.start + left - run.offset,
          end: run.expandedLength ? run.end : run.start + right - run.offset,
          offset: text.length + left - at, expandedLength: run.expandedLength ? right - left : undefined,
        });
        if (runEnd > end) break;
        index++;
      }
      text += piece.text;
    }
    at = end;
  }
  return { text, runs, citations };
}
