import { continuesSentence, endsMidSentence } from '../segmenter/rejoin';
import type { PdfLayout, PdfPage, PdfRange, PdfSource } from './pdf';
import {
  bibliography, bodyHeight, CAPTION, headingText, numberedReferences, separateMargins, type SpokenLine, spokenLine,
  withoutFootnotes, orderedLines,
} from './pdf-layout-filter';
import { type Line, numberedTitleText, uprightSource } from './pdf-layout-order';

interface ReadingLine extends SpokenLine {
  role: PdfLayout['blocks'][number]['role'];
  titleContinuation: boolean;
  indented: boolean;
}

const LIST = /^(?:[•◦▪‣]|\d{1,3}[.)])\s+/u;

function centeredOver(line: Line, next: Line, body: number) {
  return Math.abs(line.x + line.width / 2 - next.x - next.width / 2) < body * 0.5;
}

function lineRole(line: Line, body: number, titles: Set<string>, next?: Line): ReadingLine['role'] {
  if (line.diagramCaption || CAPTION.test(line.text)) return 'other';
  if (line.captionAfter !== undefined) return 'paragraph';
  if (titles.has(headingText(line.text)) || (body && !line.citations?.length && line.height > body * 1.35)) return 'heading';
  // A centered subheading can be only a point larger than body type.
  if (next && body && line.height > 1.05 * Math.max(body, next.height) && line.x - next.x > 2 * body &&
      next.y - line.y >= line.height * 1.35 && centeredOver(line, next, body) &&
      /^\p{Lu}/u.test(line.text) && endsMidSentence(line.text)) return 'heading';
  if (/^(?:abstract|introduction|methods|results|discussion|conclusions?|摘要|引言|结论)$/iu.test(line.text)) {
    return 'heading';
  }
  return 'paragraph';
}

function titlePair(first: string, second: string) {
  return first + (/[-‐‑]$/u.test(first) ? '' : ' ') + second;
}

function wrapsTitle(line: Line, next: Line, body: number, titles: Set<string>, continuesWord: boolean) {
  const first = headingText(line.text), second = headingText(next.text);
  if (titles.size) {
    const pair = titlePair(first, second);
    if (titles.has(pair) || titles.has(pair.replace(/[‐‑]/gu, '-'))) return true;
  }
  if (continuesWord || !body || line.height <= body * 1.35 || Math.abs(next.height - line.height) > body * 0.1 ||
      line.byline || next.byline || CAPTION.test(line.text) || CAPTION.test(next.text) ||
      titles.has(first) || titles.has(second) || !endsMidSentence(line.text)) return false;
  const leading = (next.y - line.y) / line.height;
  if (leading < 0.75 || leading > 1.4 || !/[a-z]{3}/iu.test(next.text)) return false;
  // A short centered title can wrap after a connective. A full display
  // line in a ragged-right title often continues at the same left edge.
  if (centeredOver(line, next, body) && /\b(?:and|of|the|to|for|in|on|with|a)$/iu.test(line.text)) return true;
  return Math.abs(next.x - line.x) < body * 0.3 && line.width > 14 * body &&
    /[a-z]{3}/iu.test(line.text) && (next.width < line.width * 0.8 || continuesSentence(next.text));
}

// A raised symbol can enlarge a numbered item's first line, sometimes
// split into two native selections. The next line hangs under the text.
function bodyFragments(lines: Line[], body: number) {
  const items = new Map<Line, Line['column']>();
  if (!body) return items;
  for (const [i, first] of lines.entries()) {
    // Inline symbols can divide both lines of a paragraph. Compare
    // the outer edges of the complete rows, not just the two fragments
    // containing the word, which may have no horizontal overlap.
    const lower = lines[i + 1];
    if (lower && first.height > body * 1.35 && /\p{Ll}{2}[-‐]$/u.test(first.text) &&
        /^\p{Ll}{2}/u.test(lower.text) && lower.column === first.column &&
        lower.y - first.y > body * 0.7 && lower.y - first.y < body * 1.8) {
      let from = i, to = i + 1;
      while (from && lines[from - 1].column === first.column &&
          Math.abs(lines[from - 1].y - first.y) < body * 0.4 &&
          Math.abs(lines[from].x - lines[from - 1].x - lines[from - 1].width) < body * 1.5) from--;
      while (lines[to + 1]?.column === first.column && Math.abs(lines[to + 1].y - lower.y) < body * 0.4 &&
          Math.abs(lines[to + 1].x - lines[to].x - lines[to].width) < body * 1.5) to++;
      const edge = first.x + first.width;
      if (from < i && Math.abs(lines[from].x - lower.x) < body &&
          Math.abs(lines[to].x + lines[to].width - edge) < body && edge - lower.x > body * 14) {
        for (let j = from; j <= to; j++) items.set(lines[j], first.column);
      }
    }
    if (first.height <= body * 1.35 || !/^\d{1,3}[.)]\s/u.test(first.text) ||
        first.width < body * 12 || !/[a-z]{3}/u.test(first.text)) continue;
    let last = first;
    const part = lines[i + 1];
    if (part && part.column === first.column && Math.abs(part.y - first.y) < body * 0.3 &&
        part.x >= first.x + first.width - 1 && part.x - first.x - first.width < body * 1.5 &&
        continuesSentence(part.text)) last = part;
    const next = lines[i + (last === first ? 1 : 2)];
    if (!next || !endsMidSentence(last.text) || !continuesSentence(next.text) ||
        next.x - first.x < body * 0.6 || next.x - first.x > body * 2.5 ||
        next.x + next.width > last.x + last.width + body ||
        next.y - first.y < body * 0.8 || next.y - first.y > body * 1.9 || next.height > body * 1.35) continue;
    items.set(first, first.column);
    items.set(last, first.column);
    items.set(next, first.column);
  }
  return items;
}

// Raised text can extend a PDFKit selection upward without moving the
// baseline. Much taller symbol boxes can enclose both neighbouring lines.
// Check for a normal line advance at the bottom or centre of the box
// and corroborate it with overlap or a word wrapping from the line above.
function proseBounds(line: Line, before: Line | undefined, after: Line | undefined, body: number,
                     spellings: Set<string>, page: PdfPage): Line {
  if (!body || line.height <= body * 1.35 || line.diagramCaption || CAPTION.test(line.text)) return line;
  // An inflated final fragment can be too short to establish a margin
  // or overlap its neighbour. An attested word still connects their lines.
  if (after && printedWrap(line, after, spellings, page)) {
    const y = after.y - line.y > body * 2.25 ? after.y - body : line.y;
    return { ...line, y, height: body };
  }
  if (before && printedWrap(before, line, spellings, page)) return { ...line, height: body };
  // Require word evidence as well. Display capitals and isolated formula
  // symbols also have large boxes on title pages and in equations.
  if (!/[a-z]{3}/u.test(line.text) || /^https?:\/\//iu.test(line.text)) return line;
  const tall = line.height > 2 * body;
  const y = line.y + (line.height - body) * (tall ? 0.5 : 1);
  let aligned = false;
  for (const adjacent of [before, after]) {
    if (!adjacent || adjacent.column !== line.column || adjacent.width < body * 8 ||
        Math.abs(adjacent.x - line.x) > body * 1.8) continue;
    // Some text layers instead extend the box downwards. Two aligned
    // lines can retain their usual top edges, even across consecutive
    // oversized runs with no normal-height neighbour.
    const [a, b] = adjacent === before ? [adjacent, line] : [line, adjacent];
    const leading = (b.y - a.y) / body;
    if (!tall && leading >= 0.8 && leading <= 2 && Math.abs(a.x + a.width - b.x - b.width) < body &&
        endsMidSentence(a.text) && /^[a-z]/u.test(b.text)) aligned = true;
    if (Math.abs(adjacent.height - body) > body * 0.2) continue;
    const advance = adjacent === before ? y - adjacent.y : adjacent.y - y;
    if (advance < body * 0.7 || advance > body * 2) continue;
    const continuation = adjacent === before && endsMidSentence(adjacent.text);
    const lower = continuation && /^\p{Ll}/u.test(line.text);
    const wrapped = lower && /\p{L}[-‐]$/u.test(adjacent.text);
    const overlap = Math.min(adjacent.y + adjacent.height, line.y + line.height) - Math.max(adjacent.y, line.y);
    if (tall && overlap < body * 0.5) continue;
    if (!wrapped && overlap < body * (lower ? -0.1 : 0.05)) continue;
    if (!tall && !continuation && !/[-‐]$/u.test(line.text)) continue;
    if (line.width < body * 8 && !lower) continue;
    return { ...line, y, height: body };
  }
  return aligned ? { ...line, height: body } : line;
}

// Two successive one-line paragraphs can start at exactly the same x.
// Find a repeated left edge in substantial body lines in their own column.
function bodyMargins(lines: Line[], body: number) {
  const margins = new Map<Line['column'], number>();
  const previous = new Map<Line['column'], number>();
  for (const line of [...lines].sort((a, b) => a.x - b.x)) {
    if (margins.has(line.column) || line.width < body * 8 || Math.abs(line.height - body) > body * 0.15) continue;
    const left = previous.get(line.column);
    if (left !== undefined && line.x - left < body * 0.2) margins.set(line.column, left);
    previous.set(line.column, line.x);
  }
  return margins;
}

// A short fragment beside an inset can be assigned a different column
// from the wide line below. Require an overlapping, normally spaced pair
// with either spelling evidence or substantive prose at a shared margin.
function printedWrap(a: Line, b: Line, spellings: Set<string>, page?: PdfPage): boolean {
  if (!/[-‐]$/u.test(a.text)) return false;
  if (a.page !== b.page || a.x + a.width <= b.x || b.x + b.width <= a.x) return false;
  const height = Math.min(a.height, b.height);
  const advance = b.y - a.y;
  if (!height || advance < height * 0.6) return false;
  // Measure the same words as Reading. A missing space in the page
  // string can otherwise make the continuation include the next word.
  const printed = (line: Line) => page?.insertions?.length && !('runs' in line)
    ? spokenLine(line, page, 0)?.text ?? line.text : line.text;
  const start = /(\p{L}{2,})[-‐]$/u.exec(printed(a));
  const end = /^\p{Ll}\p{L}+/u.exec(printed(b));
  if (!start || !end) return false;
  const left = spelling(start[1]), right = spelling(end[0]);
  const attested = spellings.has(left + right) || spellings.has(left + '-' + right);
  if (advance > height * 2.25) {
    // A large initial raises the top of the first box but leaves its
    // lower edge near the next line. Some titles have two shallow boxes.
    if (!attested || Math.abs(a.x - b.x) > height || a.width < height * 20) return false;
    const lower = advance + b.height - a.height;
    return a.height > b.height * 2 ? lower > 0 && lower < height * 1.7 :
      Math.abs(a.height - b.height) < height * 0.1 && a.width > height * 40 && advance < height * 3;
  }
  if (attested) return true;
  if (CAPTION.test(b.text)) return false;
  if (Math.abs(a.x - b.x) > 1.6 * height && Math.abs(a.x + a.width - b.x - b.width) > height) return false;
  if (/https?:\/\/\S+[-‐]$/iu.test(a.text) && /^\p{Ll}+\/\S/u.test(b.text)) return true;
  const centers = advance + (b.height - a.height) / 2;
  return centers > height * 0.7 && centers < height * 2 && left.length >= 4 && right.length >= 4 &&
    Math.max(a.width, b.width) > height * 16 && /\b[a-z]{2,}\s+[a-z]{2,}\b/iu.test(a.text + ' ' + b.text);
}

function sameParagraph(a: ReadingLine, b: ReadingLine, spellings: Set<string>): boolean {
  // A short caption ending can fit wholly in one inferred column.
  if (a.page === b.page && b.captionAfter === a.start) return true;
  if (b.titleContinuation || (a.byline && b.byline && a.page === b.page)) return true;
  // A parenthesis can wrap at "(vege-" before "table 1, ...".
  // Only override the caption when the PDF also spells the whole word.
  if (a.role === 'paragraph' && b.role === 'other' && /^table\s*\d/u.test(b.text) &&
      /\(\p{L}+[-‐]$/u.test(a.text) && printedWrap(a, b, spellings)) return true;
  if (a.role === 'heading' || b.role !== 'paragraph') return false;
  if (LIST.test(b.text) && !(/^[0-9]+\)/u.test(b.text) && a.text.lastIndexOf('(') > a.text.lastIndexOf(')'))) return false;
  const personalTitle = /\b(?:Mr|Mrs|Ms|Dr|Prof)\.$/u.test(a.text) && /^\p{Lu}\p{Ll}/u.test(b.text);
  const midSentence = endsMidSentence(a.text) || personalTitle;
  // Only moving from left to right resets the margins within a page. A line
  // that spans both columns (often the title) introduces a separate Block.
  if (a.page !== b.page) return b.page === a.page + 1 && midSentence && a.role === 'paragraph';
  const height = Math.max(a.height, b.height);
  const advance = b.y - a.y;
  const wordWrap = /\p{L}[-‐‑]$/u.test(a.text) || a.softBreak;
  if (wordWrap && (a.column !== b.column || advance > height * 2) && printedWrap(a, b, spellings)) return true;
  if (height && advance >= height * 0.6 && midSentence && continuesSentence(b.text)) {
    // The centered last line of a quotation or caption can fall entirely
    // on one side of a detected gutter.
    if (advance <= 2 * height && b.width < a.width && centeredOver(a, b, height)) return true;
    if (wordWrap && advance <= height * 2.25) {
      if (a.column === b.column && Math.abs(a.x - b.x) < height * 2) return true;
      if (a.column === 'full' && b.column === 'left' && b.x < a.x) return true;
    }
  }
  if (a.column === 'full' && b.column === 'left' && midSentence && continuesSentence(b.text) &&
      b.y - a.y <= Math.max(a.height, b.height) * 2 && Math.abs(b.x - a.x) < b.height) return true;
  if (a.column !== b.column) {
    const forward = (a.column === 'left' && b.column === 'middle') ||
      ((a.column === 'left' || a.column === 'middle') && b.column === 'right');
    return forward && midSentence && a.role === 'paragraph';
  }
  if (!a.height || !b.height) return midSentence;
  if (Math.abs(advance) < height * 0.4 && b.x >= a.x + a.width - 1 &&
      b.x - a.x - a.width < height * 1.5) return true;
  if (advance < height * 0.4 || advance > height * 2) return false;
  const quotation = /^["'‘“]/u.test(b.text);
  // Two inset lines can also be the continuation of a hanging indent.
  if (b.indented) {
    if (quotation && /[,:—]$/u.test(a.text)) return false;
    if (!midSentence && (b.x - a.x > height * 0.2 || quotation || /[”’"']$/u.test(a.text))) return false;
  }
  if (b.x - a.x > height * 0.85 && !(midSentence && continuesSentence(b.text))) return false;
  if (midSentence) return true;
  // A short final line or extra leading separates paragraphs. A full line
  // ending at a sentence boundary can still be in the middle of a paragraph.
  return a.role === 'paragraph' && advance < height * 1.65 && a.x + a.width >= b.x + b.width - height;
}

const CJK_END = /[\p{Script=Han}\u3040-\u30ff，。、；：！？「『（]$/u;
const CJK_START = /^[\p{Script=Han}\u3040-\u30ff，。、；：！？」』）]/u;

function separator(a: string, b: string): string {
  if (/https?:\/\/\S+\/$/u.test(a)) return '';
  if (/[-‐‑]$/u.test(a) || /^[,.;:!?%)\]]/u.test(b)) return '';
  if (CJK_END.test(a) && CJK_START.test(b)) return '';
  return ' ';
}

function spelling(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

// Preserve the space in a suspended compound ("two- or three-day").
// A closed spelling elsewhere can also confirm a wrap in capitals.
function hyphenBreak(a: string, b: string, spellings: Set<string>): 'keep' | 'remove' | 'space' {
  if (/(?:https?:\/\/|www\.)\S+$/iu.test(a)) return 'keep';
  const start = a.match(/(\p{L}+)[-‐]$/u)?.[1];
  const end = b.match(/^\p{L}+/u)?.[0];
  if (!start || !end) return 'keep';
  const left = spelling(start), right = spelling(end);
  if (/^(?:and|or)\s+\p{L}+[-‐‑]\p{L}/u.test(b)) return 'space';
  if (spellings.has(left + '-' + right)) return 'keep';
  if (spellings.has(left + right)) return 'remove';
  if (!/^\p{Ll}/u.test(end)) return 'keep';
  if (/\p{L}[-‐‑](?:of|to|in|and|on|the)[-‐]$/iu.test(a)) return 'keep';
  if (/^(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/u.test(left) &&
      /^(?:one|two|three|four|five|six|seven|eight|nine|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)$/u.test(right)) return 'keep';
  if ((left === 'ex' && spellings.has('non-' + right)) ||
      /^(?:self|alpha|beta|gamma)$/u.test(left) ||
      (/^(?:non|multi)$/u.test(left) && right.length >= 5)) return 'keep';
  // Require evidence of hyphenation on both sides. The components of a
  // closed word such as "newspaper" can both occur as separate words.
  const prefix = spellings.has(left + '-') || /\p{L}[-‐‑]\p{L}+[-‐]$/u.test(a);
  const suffix = spellings.has('-' + right) || /^\p{L}+[-‐‑]\p{L}/u.test(b);
  return prefix && suffix ? 'keep' : 'remove';
}

function append(layout: PdfLayout, line: ReadingLine, spellings: Set<string>, previous?: ReadingLine): number {
  if (!previous || !sameParagraph(previous, line, spellings)) {
    const first = line.runs[0];
    layout.blocks.push({
      id: 'b' + layout.blocks.length, section: 'document.pdf', sectionIndex: 0,
      cfi: 'pdf:1:' + first.page + ':' + first.start, role: line.role, text: '',
    });
    layout.pages.push([]);
    layout.runs.push([]);
  }
  const index = layout.blocks.length - 1;
  const block = layout.blocks[index];
  const runs = layout.runs[index];
  const pages = layout.pages[index];
  if (pages[pages.length - 1] !== line.page) pages.push(line.page);
  if (previous && block.text) {
    const hyphen = /[-‐]$/u.test(previous.text) ? hyphenBreak(previous.text, line.text, spellings) : undefined;
    if (hyphen === 'remove') {
      // A printed line-break hyphen has no character in the joined word.
      block.text = block.text.slice(0, -1);
      const last = runs[runs.length - 1];
      if (--last.end === last.start) runs.pop();
    } else if (!previous.softBreak) {
      block.text += hyphen === 'space' ? ' ' : separator(previous.text, line.text);
    }
  }
  for (const run of line.runs) {
    run.offset += block.text.length;
    runs.push(run);
  }
  block.text += line.text;
  return index;
}

interface Destination {
  line: Line;
  block: number;
  numbered?: string;
}

// Retain every component of the number. A final stop or vertical bar
// before the title can appear in only one of the two text sources.
function numberedKey(text: string) {
  const parts = /^(\d+(?:\.\d+)*)\.?(?:\s*\|\s*|\s+)(.+)$/u.exec(headingText(text));
  if (!parts || !/\p{L}/u.test(parts[2])) return;
  const words = numberedTitleText(parts[2]);
  return parts[1] + ' ' + words;
}

function numberedHeadings(lines: Line[], titles: Set<string>) {
  const keys = new Set<string>();
  const starts = new Map<Line, string>();
  const continuations = new Set<Line>();
  for (const title of titles) {
    const key = numberedKey(title);
    if (key) keys.add(key);
  }
  if (!keys.size) return { starts, continuations };
  const labels = [...keys];
  for (const [i, first] of lines.entries()) {
    if (!/^\d/u.test(first.text) || continuations.has(first)) continue;
    // The number can be a separate fragment. Continue through tight
    // wraps only while the printed prefix agrees with an outline label.
    let text = first.text;
    for (let j = i; j < lines.length; j++) {
      if (j > i) {
        const line = lines[j], previous = lines[j - 1];
        if (line.column !== first.column || Math.abs(line.y - previous.y) > previous.height * 1.6) break;
        text += ' ' + line.text;
      }
      const key = numberedKey(text);
      if (j === i && !key) continue;
      if (!key || !labels.some(label => label.startsWith(key))) break;
      if (!keys.has(key)) continue;
      starts.set(first, key);
      for (let k = i + 1; k <= j; k++) continuations.add(lines[k]);
      break;
    }
  }
  return { starts, continuations };
}

function inlineTitle(text: string): string | undefined {
  return /^(.+?)[.:]\s/u.exec(text)?.[1];
}

function outlineMatches(lines: Destination[], title: string): Destination[] {
  // Matching the actual heading distinguishes columns at the same height.
  const normalized = title.replace(/[‐‑]/gu, '-');
  const withoutNumber = normalized.replace(/^\d+\.\s+/u, '');
  const matches = lines.filter(({ line }, i) => {
    const text = headingText(line.text);
    if (text === title || inlineTitle(text) === title) return true;
    const next = lines[i + 1];
    if (!next || text.length >= title.length) return false;
    const joined = titlePair(text, headingText(next.line.text)).replace(/[‐‑]/gu, '-');
    return joined === normalized || joined === withoutNumber;
  });
  const key = !matches.length && numberedKey(title);
  return key ? lines.filter(line => line.numbered === key) : matches;
}

function nearestBlock(candidates: Destination[], y?: number): number | undefined {
  if (y === undefined) return candidates[0]?.block;
  let best: Destination | undefined;
  for (const candidate of candidates) {
    if (!best || Math.abs(candidate.line.y - y) < Math.abs(best.line.y - y)) best = candidate;
  }
  return best?.block;
}

function anchorOutline(anchors: Map<string, number>, outline: PdfSource['outline'],
  titles: Map<number, string>, lines: Destination[]) {
  const groups = new Map<string, { indices: number[]; matches: Destination[] }>();
  let previousUnique: { index: number; block: number } | undefined;
  const preceding = new Map<number, { index: number; block: number }>();
  for (const [i, title] of titles) {
    if (anchors.has('h' + i)) continue; // Silent destination already recorded.
    const group = groups.get(title) ?? { indices: [], matches: outlineMatches(lines, title) };
    groups.set(title, group);
    group.indices.push(i);
    if (group.matches.length === 1) previousUnique = { index: i, block: group.matches[0].block };
    else if (previousUnique !== undefined) preceding.set(i, previousUnique);
  }
  for (const [title, { indices, matches }] of groups) {
    // A prose line beginning "Overview. ..." can share a page with the
    // actual Overview heading. Keep coordinate and repeated-entry choices.
    if (indices.length === 1 && matches.length > 1 && !outline[indices[0]].y) {
      const full = matches.filter(({ line }) => headingText(line.text) === title);
      if (full.length === 1 && matches.every(m => m === full[0] || inlineTitle(headingText(m.line.text)) === title)) {
        anchors.set('h' + indices[0], full[0].block);
        continue;
      }
    }
    // Page-only destinations often all have y=0. Distinguish repeats only
    // when every pair brackets a uniquely matched intervening section.
    // Otherwise two bookmarks may intentionally name the same passage.
    const ordered = indices.length > 1 && indices.length === matches.length && indices.every((i, n) => {
      if (outline[i].y) return false;
      const between = preceding.get(i);
      return n === 0 || (between !== undefined && indices[n - 1] < between.index &&
        matches[n - 1].block < between.block && between.block < matches[n].block);
    });
    indices.forEach((i, n) => {
      const block = ordered ? matches[n].block : nearestBlock(matches.length ? matches : lines, outline[i].y);
      if (block !== undefined) anchors.set('h' + i, block);
    });
  }
}

function documentSpellings(source: PdfSource): Set<string> {
  const spellings = new Set<string>();
  function collect(text: string) {
    for (const match of spelling(text).matchAll(/\p{L}+(?:[-‐]\p{L}+)*/gu)) {
      const word = match[0];
      if (!/[-‐]/u.test(word)) {
        spellings.add(word);
        continue;
      }
      const parts = word.split(/[-‐]/u);
      for (let i = 1; i < parts.length; i++) {
        spellings.add(parts[i - 1] + '-' + parts[i]);
        spellings.add(parts[i - 1] + '-');
        spellings.add('-' + parts[i]);
      }
    }
  }
  for (const page of source.pages) collect(page.text);
  for (const entry of source.outline) collect(entry.title);
  return spellings;
}

const FIGURE = /^(?:fig(?:ure)?\.?|plate)\s*[a-z]?\d/iu;

function separated(a: Line, b: Line) {
  const advance = b.y - a.y;
  return advance > Math.max(a.height, b.height) * 2 ||
    (a.column !== b.column && advance > Math.max(a.height, b.height) * 1.5);
}

function figureEnd(lines: Line[], start: number) {
  let end = start + 1;
  for (; end < lines.length; end++) {
    const last = lines[end - 1], line = lines[end];
    if (line.y < last.y - last.height || separated(last, line) || CAPTION.test(line.text)) break;
    // A short final caption line can sit wholly inside the left column
    // even when the label and the preceding lines span the page.
    if (line.column !== lines[start].column && !endsMidSentence(last.text) &&
        line.y - last.y > last.height * 1.5) break;
  }
  return endsMidSentence(lines[end - 1].text) ? start : end;
}

// Keep floats on their own physical page. A figure before an unfinished
// paragraph is safe to move only if that paragraph begins here too.
function placeCaptions(lines: Line[], previous?: ReadingLine, next?: Line) {
  if (!lines.length) return;
  const unfinished = previous && previous.page + 1 === lines[0].page && endsMidSentence(previous.text);
  if (next && /^[a-z]{2}/u.test(next.text)) {
    let caption = lines.length - 1;
    while (caption > 0 && !FIGURE.test(lines[caption].text)) caption--;
    // The illustration can be a single object placeholder before its
    // caption. Measure the gap to the nearest actual text.
    const figure = lines[caption - 1]?.text === '\ufffc' ? caption - 1 : caption;
    if (figure > 0 && separated(lines[figure - 1], lines[caption]) &&
        endsMidSentence(lines[figure - 1].text) && figureEnd(lines, caption) === lines.length) {
      let start = figure - 1;
      while (start) {
        const a = lines[start - 1], b = lines[start];
        if (separated(a, b) || a.column !== b.column || (!endsMidSentence(a.text) && b.x - a.x > b.height * 0.6)) break;
        start--;
      }
      const startsHere = start ? separated(lines[start - 1], lines[start]) || !endsMidSentence(lines[start - 1].text) : !unfinished;
      if (startsHere && /^[A-Z][a-z]/u.test(lines[start].text) &&
          !lines.slice(start, figure).some(line => CAPTION.test(line.text))) {
        const group = lines.splice(figure);
        lines.splice(start, 0, ...group);
        return;
      }
    }
  }
  if (!unfinished) return;
  // A caption at the top of the next page can occupy several tightly
  // spaced lines before a gap and a return to lowercase body text.
  const label = lines[0].text === '\ufffc' ? 1 : 0;
  if (!lines[label]) return;
  const figure = FIGURE.test(lines[label].text);
  const first = figure ? figureEnd(lines, label) : lines.findIndex(line => !/^table\s*\d/iu.test(line.text));
  if (first <= 0 || first >= lines.length || !continuesSentence(lines[first].text)) return;
  if (figure && (previous.role !== 'paragraph' || !/^[a-z]{2}/u.test(lines[first].text))) return;
  let end = first;
  while (end < lines.length && endsMidSentence(lines[end].text)) {
    if (figure && lines[end + 1] && separated(lines[end], lines[end + 1])) break;
    end++;
  }
  if (end < lines.length) {
    const group = lines.splice(0, first);
    lines.splice(end + 1 - first, 0, ...group);
  }
}

// Retain the earlier spelling for position verification only. The runs
// already account for omissions, inserted spaces and line-break hyphens.
function retainPdfKitSpelling(layout: PdfLayout) {
  if (!layout.source.pages.some(page => page.originalText !== undefined)) return;
  for (const [index, block] of layout.blocks.entries()) {
    let original = '', from = 0;
    for (const { page, start, end, offset } of layout.runs[index]) {
      const raw = layout.source.pages[page].originalText;
      if (!raw) continue;
      const slice = block.text.slice(offset, offset + end - start);
      const before = slice.replace(/[ﬁﬂ]/gu, (glyph, at) => raw[start + at] === ' ' ? ' ' : glyph);
      if (before === slice) continue;
      original += block.text.slice(from, offset) + before;
      from = offset + slice.length;
    }
    if (from) block.pdfOriginalText = original + block.text.slice(from);
  }
}

/** Build the one Block sequence used by both Reading and Download (ADR 0103). */
export function buildPdfLayout(source: PdfSource): PdfLayout {
  const anchors = new Map<string, number>();
  const layout: PdfLayout = {
    source, language: source.language?.trim() || 'en', blocks: [], anchors, pages: [], runs: [],
  };
  source = uprightSource(source);
  const silentHeadings = new Map<string, PdfRange>();
  const { outlines, content } = separateMargins(source);
  const spellings = documentSpellings(source);
  const inBibliography = bibliography(source);
  const references = numberedReferences(source);
  function prepare(page: number) {
    const data = source.pages[page];
    if (!data?.text.trim()) return;
    const { titles, visible } = content(page);
    const lines = orderedLines(visible, data);
    const body = bodyHeight(lines, data);
    const ordered = withoutFootnotes(lines, data, body);
    // Small chart labels can outnumber the body lines below a figure.
    // Require a run of substantial prose before overriding the estimate
    // for heading and paragraph decisions. Filtering keeps its own scale.
    const prose = ordered.filter(line => line.text.length >= 35 && line.width > body * 12 && /[a-z]{3}/u.test(line.text));
    const typical = prose.length >= 6 ? bodyHeight(prose, data) : body;
    const readingHeight = typical > body * 1.35 && typical <= body * 2.1 ? typical : body;
    return { titles, body: readingHeight, filterHeight: body, ordered };
  }
  let previous: ReadingLine | undefined;
  let pending = prepare(0);
  for (const [page, data] of source.pages.entries()) {
    const current = pending;
    pending = prepare(page + 1);
    if (!current) continue;
    const { titles, body, ordered } = current;
    const margins = bodyMargins(ordered, body);
    placeCaptions(ordered, previous, pending?.ordered[0]);
    const numbered = numberedHeadings(ordered, titles);
    const items = bodyFragments(ordered, body);
    const destinations: Destination[] = [];
    let nextTitleLine: Line | undefined;
    for (const [index, original] of ordered.entries()) {
      const following = ordered[index + 1];
      const item = items.get(original);
      const line = item ? { ...original, column: item, height: body } :
        proseBounds(original, previous?.page === page ? previous : undefined, following, body, spellings, data);
      // A drop capital encloses the next line vertically. Its bounding
      // box is neither a heading nor the line height for paragraph joins.
      const dropCap = following && body && line.height > body * 2 && line.column === following.column &&
        following.y > line.y && following.y < line.y + line.height && following.x > line.x &&
        Math.abs(line.x + line.width - following.x - following.width) < body;
      const after = ordered[index + 2];
      const wrappedTitle = following && wrapsTitle(line, following, body, titles,
        !!after && line.height > body * 1.35 && printedWrap(following, after, spellings, data));
      const inline = inlineTitle(headingText(line.text));
      const number = numbered.starts.get(original);
      const titleContinuation = numbered.continuations.has(original) || (!number && original === nextTitleLine);
      nextTitleLine = wrappedTitle ? following : undefined;
      const role = number || titleContinuation || wrappedTitle ? 'heading' : dropCap ? 'paragraph' : lineRole(line, body, titles, following);
      const section = role === 'heading' ||
        (body !== current.filterHeight && lineRole(original, current.filterHeight, titles) === 'heading');
      if (inBibliography(line, section, following, number !== undefined)) {
        for (const [i, title] of outlines[page]) {
          if (headingText(line.text) !== title) continue;
          silentHeadings.set('h' + i, { page, start: line.start, end: line.end });
          anchors.set('h' + i, layout.blocks.length);
        }
        continue;
      }
      // A superscript can leave the sentence terminator alone in a second
      // native range. Attach it only when it touches the preceding line.
      if (previous && previous.page === page && /^[.,;:!?]+$/u.test(line.text) &&
          Math.abs(previous.x + previous.width - line.x) < line.height * 0.5 &&
          Math.abs(previous.y - line.y) < line.height * 0.5) {
        const block = layout.blocks.length - 1;
        layout.runs[block].push({ page, start: line.start, end: line.end, offset: layout.blocks[block].text.length });
        layout.blocks[block].text += line.text;
        previous.text += line.text;
        continue;
      }
      const spoken = spokenLine(line, data, references);
      // A small inline object can occupy the gap between two text runs.
      // Extend only the line used to measure the next fragment.
      if (!spoken && line.text === '\ufffc' && previous?.page === page && line.width <= 2 * previous.height &&
          Math.abs(line.y - previous.y) < previous.height * 0.4 &&
          Math.abs(line.x - previous.x - previous.width) < previous.height * 0.5) {
        previous.width = line.x + line.width - previous.x;
      }
      if (!spoken) continue;
      const left = margins.get(line.column) ?? (line.column === 'left' ? margins.get('full') : undefined);
      const inset = line.x - (left ?? line.x);
      const indented = inset > body * 0.6 && inset < body * 2.5;
      const next = { ...spoken, role, titleContinuation, indented };
      if (dropCap) {
        next.height = body;
        next.y = following.y - body * 1.25;
        next.x = following.x;
      }
      const block = append(layout, next, spellings, inline && titles.has(inline) ? undefined : previous);
      // A large list item can also look like a heading. Only the complete
      // outline match establishes that this number belongs to the title.
      if (number) {
        const prefix = /^\d+(?:\.\d+)*\.(?=\s|$)/u.exec(next.text);
        if (prefix) layout.blocks[block].headingNumberEnd = prefix[0].length;
      }
      destinations.push({ line: original, block, numbered: number });
      previous = next;
    }
    if (destinations.length) anchors.set('p' + page, destinations[0].block);
    anchorOutline(anchors, source.outline, outlines[page], destinations);
  }
  // On an empty page Play looks forward. After the last readable page the
  // one-past-end ordinal leaves no sentence to play.
  let next = layout.blocks.length;
  for (let page = source.pages.length - 1; page >= 0; page--) {
    next = anchors.get('p' + page) ?? next;
    anchors.set('p' + page, next);
  }
  source.outline.forEach(({ page }, i) => {
    if (!anchors.has('h' + i)) anchors.set('h' + i, anchors.get('p' + page) ?? layout.blocks.length);
  });
  if (silentHeadings.size) layout.silentHeadings = silentHeadings;
  retainPdfKitSpelling(layout);
  return layout;
}

/** Clip a Block range to the exact original slices. Synthetic spaces have no range. */
export function pdfRanges(layout: PdfLayout, block: number, start: number, end: number): PdfRange[] {
  const ranges: PdfRange[] = [];
  const runs = layout.runs[block];
  if (!runs || !(end > start)) return ranges;
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const run = runs[mid];
    if (run.offset + run.end - run.start <= start) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < runs.length && runs[i].offset < end; i++) {
    const run = runs[i];
    ranges.push({
      page: run.page,
      start: run.start + Math.max(0, start - run.offset),
      end: Math.min(run.end, run.start + end - run.offset),
    });
  }
  return ranges;
}

/** A single Utterance can touch fewer pages than the paragraph that contains it. */
export function pdfPages(layout: PdfLayout, block: number, start: number, end: number): number[] {
  return [...new Set(pdfRanges(layout, block, start, end).map(range => range.page))];
}

/** A tap on material excluded from speech leaves the Reading untouched. */
export function pdfHit(layout: PdfLayout, page: number, offset: number): { block: number; offset: number } | null {
  const first = layout.anchors.get('p' + page);
  if (first === undefined || !Number.isInteger(offset) || offset < 0) return null;
  // Source offsets can go backwards within a page (two interleaved columns).
  for (let block = first; block < layout.runs.length; block++) {
    for (const run of layout.runs[block]) {
      if (run.page > page) return null;
      if (run.page === page && run.start <= offset && offset < run.end) {
        return { block, offset: run.offset + offset - run.start };
      }
    }
  }
  return null;
}
