import { isSpeakable } from '../segmenter/speakable';
import type { PdfLine, PdfPage, PdfRun, PdfSource } from './pdf';
import { type Line, middle } from './pdf-layout-order';

// A number in the prose is never enough. Require citation syntax, leaving
// parenthesised amounts, dates, exponents and uncertain cases in the Reading.
const OMIT = /\u00ad|[[［]\s*\d{1,3}(?:\s*[,;，、–—−-]\s*\d{1,3})*\s*[\]］]|\(\p{Lu}[\p{L}'’-]+ et al\.,?\s*(?:19|20)\d\d[a-z]?\)/gu;

export interface SpokenLine extends Line {
  runs: PdfRun[];
  softBreak: boolean;
}

export function spokenLine(line: Line): SpokenLine | null {
  const { text, page } = line;
  const runs: PdfRun[] = [];
  let spoken = '';
  let from = 0;
  let citation = false;
  function keep(to: number) {
    const raw = text.slice(from, to);
    const part = raw.trim();
    if (!part) return;
    const start = line.start + from + raw.length - raw.trimStart().length;
    if (citation && spoken && !/^[,.;:!?%)\]，。；：！？）]/u.test(part) &&
        !/[\p{Script=Han}（(]$/u.test(spoken)) spoken += ' ';
    runs.push({ page, start, end: start + part.length, offset: spoken.length });
    spoken += part;
    citation = false;
  }
  for (const match of text.matchAll(OMIT)) {
    keep(match.index);
    if (match[0] !== '\u00ad') citation = true;
    from = match.index + match[0].length;
  }
  keep(text.length);
  if (!isSpeakable(spoken)) return null;
  return { ...line, text: spoken, runs, softBreak: text.endsWith('\u00ad') };
}

export const CAPTION = /^(?:(?:fig(?:ure)?\.?|table|plate)\s*[A-Z]?\d+|[图圖表]\s*\d+)/iu;
const PAGE_NUMBER = /^(?:[-–—·]\s*)?(?:(?:page|p\.)\s*)?(?:\d{1,5}|x{0,3}(?:ix|iv|v?i{1,3}|v)|x{1,3})(?:\s*(?:\/|of)\s*\d+)?(?:\s*[-–—·])?$/iu;
const SECTION = /^(?:part|chapter|section|appendix|book|volume)\s+\S+$/iu;

function margin(line: PdfLine, page: PdfPage) {
  if (!line.height || !page.height) return;
  const position = middle(line) / page.height;
  if (position < 0.11) return 'top';
  if (position > 0.89) return 'bottom';
}

// Count a running head only once per page. The same words in the body, or
// in an outlined heading, retain their own ranges.
export function runningMargins(source: PdfSource) {
  const first = new Map<string, number>();
  const repeated = new Set<string>();
  function key(edge: string, text: string, page: number) {
    const name = text.toLowerCase().replace(/\s+/gu, ' ')
      .replace(/(?:page|p\.)\s*\d+\s+of\s+\d+$/u, '')
      .replace(/^\d{1,5}\s+|\s+\d{1,5}$/gu, match => {
        const number = match.trim();
        return number === String(page + 1) || number === source.pages[page].label ? '' : match;
      });
    return edge + ':' + name;
  }
  for (const [i, page] of source.pages.entries()) {
    for (const line of page.lines) {
      const edge = margin(line, page);
      if (!edge) continue;
      const id = key(edge, page.text.slice(line.start, line.end).trim(), i);
      if (!first.has(id)) first.set(id, i);
      else if (first.get(id) !== i) repeated.add(id);
    }
  }
  return (line: Line, page: PdfPage, titles: Set<string>) => {
    const edge = margin(line, page);
    if (!edge || titles.has(line.text.toLowerCase())) return false;
    if (PAGE_NUMBER.test(line.text)) return true;
    if (CAPTION.test(line.text) || SECTION.test(line.text)) return false;
    return repeated.has(key(edge, line.text, line.page));
  };
}

const NUMBER = /^[+−–-]?[$€£]?(?:\d+(?:[.,]\d+)*|\.\d+)%?$/u;
const CELL_GAP = /\S(?:\t| {2,}|\|)\s*\S/u;

function dataRow(text: string, cells = 1): boolean {
  const fields = text.split(/[\s|]+/u).filter(Boolean);
  const numbers = fields.filter(field => NUMBER.test(field)).length;
  if (numbers < 2 || numbers < fields.length - 1) return false;
  // "12 May 2024" can stand alone. Two numbers and a label need spacing
  // evidence before counting them as three cells.
  return numbers === fields.length || numbers > 2 || cells > 1 || CELL_GAP.test(text);
}

function equation(text: string): boolean {
  if (!/[=≈≡≤≥∑∏∫√]/u.test(text)) return false;
  // A relation embedded in a sentence is prose. Allow common functions
  // alongside the short variable names of a displayed equation.
  const rest = text.replace(/\b(?:sin|cos|tan|log|exp|lim|max|min|sqrt)\b/giu, '');
  return !/\p{L}{4}/u.test(rest) && (rest.match(/\p{L}+/gu)?.length ?? 0) <= 8;
}

function labelsAbove(row: Line[], above: Line[]): boolean {
  if (row[0].y - above[0].y > row[0].height * 2.2) return false;
  if (above.some(cell => CAPTION.test(cell.text) || /[.!?。]$/u.test(cell.text))) return false;
  if (above.length === 1) return CELL_GAP.test(above[0].text);
  return row.length === above.length && row.every((cell, j) => Math.abs(cell.x - above[j].x) < cell.height * 2);
}

// A caption plus consecutive rows of short cells is stronger evidence than
// the numbers alone. This also covers tables of names and single counts.
function captionedGrid(rows: Line[][], caption: number, excluded: Set<Line>) {
  const title = rows[caption][0];
  if (!CAPTION.test(title.text) || !/^(?:table|表)/iu.test(title.text)) return;
  let columns = 0;
  let i = caption + 1;
  for (; i < rows.length; i++) {
    const row = rows[i];
    const previous = rows[i - 1][0];
    if (row[0].y - previous.y > Math.max(row[0].height, previous.height) * 3) break;
    const cells = row.length === 1 ? row[0].text.split(/\t+| {2,}|\|/u) : row.map(line => line.text);
    if (cells.length < 2 || (columns && columns !== cells.length)) break;
    if (cells.some(text => text.length > 32 || CAPTION.test(text) || /[.!?。]$/u.test(text))) break;
    columns = cells.length;
  }
  if (i <= caption + 2) return;
  for (let j = caption + 1; j < i; j++) {
    for (const cell of rows[j]) excluded.add(cell);
  }
}

// PDFKit can give us one string per row or one per cell. Work on physical
// rows before inferring columns so a grid of numbers cannot create a gutter.
export function withoutTablesAndEquations(lines: Line[]): Line[] {
  const rows: Line[][] = [];
  for (const line of lines) {
    const row = rows[rows.length - 1];
    if (row && middle(line) - middle(row[0]) < line.height * 0.45) row.push(line);
    else rows.push([line]);
  }
  const excluded = new Set<Line>();
  for (const [i, row] of rows.entries()) {
    if (row.length === 1) captionedGrid(rows, i, excluded);
    const text = row.map(cell => cell.text).join(' ');
    if (!CAPTION.test(text) && dataRow(text, row.length)) {
      for (const cell of row) excluded.add(cell);
      // A data row provides evidence for the labels directly above it.
      const above = rows[i - 1];
      if (above && labelsAbove(row, above)) {
        for (const cell of above) excluded.add(cell);
      }
    } else {
      for (const cell of row) {
        if (!CAPTION.test(cell.text) && (equation(cell.text) || (row.length > 1 && dataRow(cell.text)))) {
          excluded.add(cell);
        }
      }
    }
  }
  return lines.filter(line => !excluded.has(line));
}

/** Keep small end matter out of the size estimate used to recognise it. */
export function bodyHeight(lines: Line[], page: PdfPage): number {
  const main = lines.filter(line => !CAPTION.test(line.text) &&
    (middle(line) < page.height * 0.7 || !FOOTNOTE.test(line.text)));
  const heights = (main.length ? main : lines).map(line => line.height).sort((a, b) => a - b);
  return heights[Math.floor((heights.length - 1) / 2)] ?? 0;
}

const FOOTNOTE = /^(?:[⁰¹²³⁴⁵⁶⁷⁸⁹*†‡§]|\d{1,3}[.)]?\s|\[\d{1,3}\]\s*|footnote\b)/iu;

export function withoutFootnotes(lines: Line[], page: PdfPage, body: number): Line[] {
  let note: Line | undefined;
  return lines.filter(line => {
    const small = line.height > 0 && line.height < body * 0.9 && middle(line) > page.height * 0.7;
    const continuation = note && note.column === line.column && line.y - note.y < line.height * 2.2;
    note = small && !CAPTION.test(line.text) && (continuation || FOOTNOTE.test(line.text)) ? line : undefined;
    return !note;
  });
}

const REFERENCES = /^(?:\d+\.?\s*)?(?:references|bibliography|literature cited|works cited|参考文献|參考文獻)\s*[:：]?$/iu;
const ENTRY = /^(?:\[\d+\]|\d+[.)、]\s*|\p{Lu}[\p{L}'’-]+,\s*\p{Lu})|(?:18|19|20)\d\d|doi:|https?:\/\//u;
const AFTER_REFERENCES = /^(?:appendi(?:x|ces)|acknowledg(?:e)?ments?|supplement(?:ary)?|index|chapter)\b|^(?:附录|附錄|致谢|致謝)/iu;

/** The bibliography may occupy both columns and continue on following pages. */
export function bibliography(source: PdfSource) {
  let inside = false;
  return (line: Line, heading: boolean, following?: Line) => {
    if (REFERENCES.test(line.text)) {
      // A wrapped line can consist of just "references". Require heading
      // geometry, an outline match or a following entry before skipping pages.
      const next = following?.text ?? source.pages[line.page + 1]?.text.trimStart().slice(0, 256);
      inside = heading || (next !== undefined && ENTRY.test(next));
    } else if (heading || AFTER_REFERENCES.test(line.text)) inside = false;
    return inside;
  };
}
