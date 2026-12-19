import { continuesSentence, endsMidSentence } from '../segmenter/rejoin';
import type { PdfLayout, PdfRange, PdfSource } from './pdf';
import {
  bibliography, bodyHeight, CAPTION, runningMargins, type SpokenLine, spokenLine,
  withoutFootnotes, withoutTablesAndEquations,
} from './pdf-layout-filter';
import { type Line, pageLines, readingOrder } from './pdf-layout-order';

interface ReadingLine extends SpokenLine {
  role: PdfLayout['blocks'][number]['role'];
}

const LIST = /^(?:[•◦▪‣]|\d{1,3}[.)])\s+/u;

function lineRole(line: Line, body: number, titles: Set<string>): ReadingLine['role'] {
  if (CAPTION.test(line.text)) return 'other';
  if (titles.has(line.text.toLowerCase()) || (body && line.height > body * 1.2)) return 'heading';
  if (/^(?:abstract|introduction|methods|results|discussion|conclusions?|摘要|引言|结论)$/iu.test(line.text)) {
    return 'heading';
  }
  return 'paragraph';
}

function sameParagraph(a: ReadingLine, b: ReadingLine): boolean {
  if (a.role === 'heading' || b.role !== 'paragraph' || LIST.test(b.text)) return false;
  const midSentence = endsMidSentence(a.text);
  // Only moving from left to right resets the margins within a page. A line
  // that spans both columns (often the title) introduces a separate Block.
  if (a.page !== b.page) return b.page === a.page + 1 && midSentence && a.role === 'paragraph';
  if (a.column !== b.column) return a.column === 'left' && b.column === 'right' && midSentence && a.role === 'paragraph';
  if (!a.height || !b.height) return midSentence;
  const height = Math.max(a.height, b.height);
  const advance = b.y - a.y;
  if (advance < height * 0.4 || advance > height * 2) return false;
  if (b.x - a.x > height * 0.85 && !(midSentence && continuesSentence(b.text))) return false;
  if (midSentence) return true;
  // A short final line or extra leading separates paragraphs. A full line
  // ending at a sentence boundary can still be in the middle of a paragraph.
  return a.role === 'paragraph' && advance < height * 1.65 && a.x + a.width >= b.x + b.width - height;
}

const CJK_END = /[\p{Script=Han}\u3040-\u30ff，。、；：！？「『（]$/u;
const CJK_START = /^[\p{Script=Han}\u3040-\u30ff，。、；：！？」』）]/u;

function separator(a: string, b: string): string {
  if (/[-‐‑]$/u.test(a) || /^[,.;:!?%)\]]/u.test(b)) return '';
  if (CJK_END.test(a) && CJK_START.test(b)) return '';
  return ' ';
}

function append(layout: PdfLayout, line: ReadingLine, previous?: ReadingLine): number {
  if (!previous || !sameParagraph(previous, line)) {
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
    if (/\p{L}[-‐]$/u.test(previous.text) && /^\p{Ll}/u.test(line.text)) {
      // A printed line-break hyphen has no character in the joined word.
      block.text = block.text.slice(0, -1);
      const last = runs[runs.length - 1];
      if (--last.end === last.start) runs.pop();
    } else if (!previous.softBreak) {
      block.text += separator(previous.text, line.text);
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
}

function outlineBlock(lines: Destination[], title: string, y?: number): number | undefined {
  // Matching the actual heading distinguishes columns at the same height.
  const matches = lines.filter(({ line }) => line.text.toLowerCase() === title);
  const candidates = matches.length ? matches : lines;
  if (y === undefined) return candidates[0]?.block;
  let best: Destination | undefined;
  for (const candidate of candidates) {
    if (!best || Math.abs(candidate.line.y - y) < Math.abs(best.line.y - y)) best = candidate;
  }
  return best?.block;
}

/** Build the one Block sequence used by both Reading and Download (ADR 0103). */
export function buildPdfLayout(source: PdfSource): PdfLayout {
  const anchors = new Map<string, number>();
  const layout: PdfLayout = {
    source, language: source.language?.trim() || 'en', blocks: [], anchors, pages: [], runs: [],
  };
  const outlines = source.pages.map(() => new Map<number, string>());
  source.outline.forEach(({ page, title }, i) => outlines[page]?.set(i, title.trim().toLowerCase()));
  const inMargin = runningMargins(source);
  const inBibliography = bibliography(source);
  let previous: ReadingLine | undefined;
  for (const [page, data] of source.pages.entries()) {
    const titles = new Set(outlines[page].values());
    const visible = pageLines(data, page).filter(line => !inMargin(line, data, titles));
    const lines = withoutTablesAndEquations(visible);
    const body = bodyHeight(lines, data);
    const ordered = withoutFootnotes(readingOrder(lines, data.width), data, body);
    const destinations: Destination[] = [];
    for (const [index, line] of ordered.entries()) {
      const role = lineRole(line, body, titles);
      if (inBibliography(line, role === 'heading', ordered[index + 1])) continue;
      const spoken = spokenLine(line);
      if (!spoken) continue;
      const next = { ...spoken, role };
      const block = append(layout, next, previous);
      destinations.push({ line, block });
      previous = next;
    }
    if (destinations.length) anchors.set('p' + page, destinations[0].block);
    for (const [i, title] of outlines[page]) {
      const block = outlineBlock(destinations, title, source.outline[i].y);
      if (block !== undefined) anchors.set('h' + i, block);
    }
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
