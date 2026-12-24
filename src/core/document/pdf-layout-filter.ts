import { isSpeakable } from '../segmenter/speakable';
import { endsMidSentence } from '../segmenter/rejoin';
import type { PdfLine, PdfPage, PdfRange, PdfRun, PdfSource } from './pdf';
import { type Line, middle, pageLines, readingOrder } from './pdf-layout-order';
import {
  authorNotes, CAPTION, markFigures, markTableText, markWideTables, sideDiagrams, sidewaysTables, tableLabel, tableRegions,
} from './pdf-layout-regions';

export { CAPTION };

// A number in the prose is never enough. Require citation syntax, leaving
// parenthesised amounts, dates, exponents and uncertain cases in the Reading.
const OMIT = /\u00ad|[[［]\s*\d{1,3}(?:\s*[,;，、–—−-]\s*\d{1,3})*\s*[\]］]|\(\p{Lu}[\p{L}'’-]+ et al\.,?\s*(?:19|20)\d\d[a-z]?\)/gu;

// Some text layers flatten the type of every character, including reference
// numbers. Only use punctuation as evidence when the paper also has a separate
// column of consecutive reference numbers and repeatedly cites those entries.
const FLAT_MARKER = /\p{Ll}{3}[.,]([1-9]\d{0,2}(?:[,’–-][1-9]\d{0,2})*)(?=\s|$)/gu;

function flatMarkers(text: string, count: number) {
  const ranges = [];
  for (const match of text.matchAll(FLAT_MARKER)) {
    if (match[1].split(/[,’–-]/u).some(number => Number(number) > count)) continue;
    const end = match.index + match[0].length;
    ranges.push({ start: end - match[1].length, end });
  }
  return ranges;
}

export function numberedReferences(source: PdfSource): number {
  const first = source.pages.findIndex(p => /(?:^|\n)References\s+1\.\s+2\.\s+3\.\s/iu.test(p.text));
  if (first < 0) return 0;
  let count = 0;
  for (let i = first; i < source.pages.length; i++) {
    for (const entry of source.pages[i].text.matchAll(/^(\d{1,3})\.[ \t]*$/gmu)) {
      if (Number(entry[1]) === count + 1) count++;
    }
  }
  const seen = new Set<string>();
  for (let i = 0; i <= first; i++) {
    const text = source.pages[i].text;
    for (const { start, end } of flatMarkers(text, count)) seen.add(text.slice(start, end));
    if (seen.size >= 3) return count;
  }
  return 0;
}

export interface SpokenLine extends Line {
  runs: PdfRun[];
  softBreak: boolean;
}

export function spokenLine(line: Line, data: PdfPage, references: number): SpokenLine | null {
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
    const end = start + part.length;
    let cursor = start;
    for (const insertion of data.insertions ?? []) {
      if (insertion.at <= start || insertion.at >= end) continue;
      runs.push({ page, start: cursor, end: insertion.at, offset: spoken.length });
      spoken += data.text.slice(cursor, insertion.at) + insertion.text;
      cursor = insertion.at;
    }
    runs.push({ page, start: cursor, end, offset: spoken.length });
    spoken += data.text.slice(cursor, end);
    citation = false;
  }
  const omissions = [];
  for (const match of text.matchAll(OMIT)) {
    const start = match.index, end = start + match[0].length;
    // A numeric array can continue a paired assignment on the next line.
    if (match[0].startsWith('[') && (/=\s*$/u.test(text.slice(0, start)) ||
        (start === 0 && /^\s*;\s*\p{L}+\s*=\s*\[/u.test(text.slice(end))))) continue;
    omissions.push({ start, end });
  }
  if (references) omissions.push(...flatMarkers(text, references));
  for (const range of line.citations ?? []) {
    omissions.push({ start: range.start - line.start, end: range.end - line.start });
  }
  for (const { start, end } of omissions.sort((a, b) => a.start - b.start)) {
    if (start >= from) keep(start);
    if (text[start] !== '\u00ad') citation = true;
    from = Math.max(from, end);
  }
  keep(text.length);
  if (!isSpeakable(spoken) && !(line.byline && spoken === '&')) return null;
  return { ...line, text: spoken, runs, softBreak: text.endsWith('\u00ad') };
}

const PAGE_NUMBER = /^(?:[-–—·]\s*)?(?:(?:page|p\.)\s*)?(?:\d{1,5}|x{0,3}(?:ix|iv|v?i{1,3}|v)|x{1,3})(?:\s*(?:\/|of)\s*\d+)?(?:\s*[-–—·])?$/iu;
const SECTION = /^(?:part|chapter|section|appendix|book|volume)\s+\S+$/iu;
const PREPRINT = /^arXiv:\d{4}\.\d{4,5}(?:v\d+)?\s+\[[\w.-]+\]\s+\d{1,2}\s+[a-z]{3}\s+\d{4}$/iu;

function margin(line: PdfLine, page: PdfPage) {
  if (!line.height || !page.height) return;
  if (line.height > 4 * line.width && line.height > page.height * 0.15 &&
      (line.x + line.width < page.width * 0.09 || line.x > page.width * 0.91)) return 'side';
  const position = middle(line) / page.height;
  if (position < 0.11) return 'top';
  if (position > 0.89) return 'bottom';
}

// Printed page numbers need not agree with PDF labels. A title and
// number can share a range, or sit at opposite ends of a running head.
function numberedRow(row: Line[], width: number) {
  const first = row[0], last = row[row.length - 1];
  if (row.some(l => CAPTION.test(l.text))) return;
  const fused = /^(\d{1,5})(chapter\s+\d+)$/iu.exec(first.text);
  if (fused) return { number: fused[1], pattern: fused[2] + ':' + Math.round(first.x) };
  if (row.length === 1) {
    const parts = first.text.split(/\s+([/•|])\s+/u);
    if (parts.length !== 3) return;
    const leading = PAGE_NUMBER.test(parts[0]);
    const number = leading ? parts[0] : parts[2];
    if (!PAGE_NUMBER.test(number) || !/\p{L}/u.test(leading ? parts[2] : parts[0])) return;
    const edge = leading ? first.x : first.x + first.width;
    return { number, pattern: parts[1] + Math.round(edge) };
  }
  // A broken font mapping can leave control characters among the digits.
  const folio = [first, last].find(l => /^[\d\p{Cc}]{1,5}$/u.test(l.text));
  if (!folio || last.x + last.width - first.x < width * 0.3 || !row.some(l => /\p{L}/u.test(l.text))) return;
  return { number: folio.text, pattern: row.map(l => l === folio ? '#' : l.text).join('\n') };
}

function bookMargins(source: PdfSource) {
  const body = new Map<number, Set<number>>();
  const groups = new Map<string, { page: number; row: Line[]; number: string }[]>();
  for (const [index, page] of source.pages.entries()) {
    const lines = page.lines.filter(l => middle(l) < page.height * 0.2 || middle(l) > page.height * 0.75);
    if (!lines.length) continue;
    const rows = physicalRows(pageLines({ ...page, lines }, index));
    // The same title can also be printed below the running head. A
    // separate section number and the page outline identify that row.
    for (const row of rows) {
      if (row.length !== 2 || row[0].y >= page.height * 0.11 ||
          !/^\d+(?:\.\d+)+$/u.test(row[0].text) || !beside(row[0], row[1])) continue;
      const title = row[0].text + ' ' + row[1].text;
      if (source.outline.some(o => o.page === index &&
          o.title.trim().replace(/\s+/gu, ' ').toLowerCase() === title.toLowerCase())) {
        body.set(index, new Set([...body.get(index) ?? [], ...row.map(l => l.start)]));
      }
    }
    for (const top of [true, false]) {
      const row = top ? rows[0] : rows.at(-1);
      if (!row?.[0].height) continue;
      const y = middle(row[0]), height = row[0].height;
      if (top ? y > page.height * 0.11 : y < page.height * 0.83) continue;
      const next = top ? rows[1] : rows.at(-2);
      if (next && Math.abs(middle(next[0]) - y) < height * 1.7) continue;
      const label = numberedRow(row, page.width);
      // The first line of prose can repeat below a separate running head.
      // A section number next to its heading is not a second page number.
      if (top && next && margin(next[0], page) === 'top' &&
          (label || row.some(l => PAGE_NUMBER.test(l.text))) &&
          (next.length === 1 || (next.length === 2 && /^\d{1,3}$/u.test(next[0].text) &&
            next[1].x - next[0].x - next[0].width < next[0].height * 2)) &&
          /\p{L}{3}/u.test(next.at(-1)!.text)) {
        body.set(index, new Set([...body.get(index) ?? [], ...next.map(l => l.start)]));
      }
      if (!label) continue;
      const key = [page.width, Math.round(y), Math.round(height), label.pattern].join(':');
      const group = groups.get(key) ?? [];
      group.push({ page: index, row, number: label.number });
      groups.set(key, group);
    }
    // A repeated row label or a count can otherwise be lost to the
    // running-head pass before selection has a chance to see the grid.
    if (/\btable\s*\d/iu.test(page.text) && rows.some(r => r.length >= 2)) {
      const all = physicalRows(pageLines(page, index));
      const cells = new Set<Line>();
      for (const i of all.keys()) measurementsAbove(all, i, cells);
      if (/\badapted from\b/iu.test(page.text)) {
        for (const region of tableRegions(all, page.width)) for (const cell of region.cells) cells.add(cell);
      }
      if (cells.size) body.set(index, new Set([...body.get(index) ?? [], ...Array.from(cells, l => l.start)]));
    }
  }
  const running = new Map<number, Set<number>>();
  const first = source.pages[0];
  if (first && source.pages.length > 1) {
    const foot = physicalRows(pageLines(first, 0).filter(l => l.y > first.height * 0.92));
    const row = foot.at(-2), doi = foot.at(-1);
    if (row && row.length >= 3 && doi?.length === 1 && /^https?:\/\/doi\.org\//iu.test(doi[0].text) &&
        doi[0].y - row[0].y < 2 * row[0].height && row.some(l => /^www\./iu.test(l.text)) &&
        row.at(-1)!.text.replace(/\s/gu, '').toLowerCase() === '1of' + source.pages.length &&
        row.at(-1)!.x - row[0].x > first.width * 0.7) {
      running.set(0, new Set([...row, ...doi].map(l => l.start)));
    }
  }
  for (const group of groups.values()) {
    // Require recurrence and numbers advancing with the physical pages.
    if (group.length < 3) continue;
    const offsets = group.map(g => Number(g.number) - g.page).filter(Number.isFinite);
    if (new Set(offsets).size === offsets.length) continue;
    for (const { page, row } of group) {
      const starts = running.get(page) ?? new Set<number>();
      for (const line of row) starts.add(line.start);
      running.set(page, starts);
    }
  }
  return { running, body };
}

// Expand ligatures only for comparison. Keep the page's original offsets.
export function headingText(text: string) {
  return text.toLowerCase().replace(/[\ufb00-\ufb06]/gu, glyph => glyph.normalize('NFKC'));
}

// Two tables often repeat the same explanation after different labels.
// Follow a full-width caption into the bottom margin only while its type,
// left edge and line spacing agree. An ending can be much shorter.
function continuesCaption(previous: Line, line: Line, page: PdfPage) {
  if (previous.y < page.height * 0.8 || previous.width < page.width * 0.6 ||
      (previous.captionAfter === undefined && !tableLabel(previous.text)) || !endsMidSentence(previous.text)) return false;
  const height = previous.height;
  return Math.abs(line.x - previous.x) < height * 0.5 && Math.abs(line.height - height) < height * 0.15 &&
    line.y - previous.y >= height && line.y - previous.y <= height * 1.8 &&
    (previous.captionAfter === undefined ? /^\p{Ll}/u : /^\p{L}/u).test(line.text) && !CAPTION.test(line.text);
}

/** A heading identified by the outline belongs in both Reading and
 * selection even when a running head repeats it on other pages. */
export function separateMargins(source: PdfSource) {
  const outlines = source.pages.map(() => new Map<number, string>());
  source.outline.forEach(({ page, title }, i) => {
    outlines[page]?.set(i, headingText(title.trim().replace(/[\s\u0080-\u009f]+/gu, ' ')));
  });
  const inMargin = runningMargins(source);
  function content(page: number, outside?: PdfRange[]) {
    const data = source.pages[page];
    const titles = new Set(outlines[page].values());
    const lines = pageLines(data, page, titles);
    // A panel letter near the bottom can recur on many unrelated plates.
    const panels = markFigures(lines, data.width);
    markTableText(lines, data.width);
    const visible = lines.filter((line, i, all) => {
      if (panels.has(line)) return false;
      if (line.diagramCaption || line.taggedObject) return true;
      if (i && margin(line, data) === 'bottom' && continuesCaption(all[i - 1], line, data)) {
        line.captionAfter = all[i - 1].start;
        return true;
      }
      if (line.tableText || !inMargin(line, data, titles)) return true;
      // A repeated ending can complete the same sentence on two pages.
      // Find its own column even if the next column shares this baseline.
      if (margin(line, data) === 'bottom' && /^\p{Ll}/u.test(line.text) && line.width > line.height * 6) {
        for (let j = i - 1; j >= 0; j--) {
          const prior = all[j], h = line.height, dy = middle(line) - middle(prior);
          if (dy > h * 1.45) break;
          if (dy < h * 0.8 || Math.abs(line.x - prior.x) > h * 1.5) continue;
          if (!prior.diagramCaption && !panels.has(prior) && prior.width >= line.width &&
              Math.abs(prior.height - h) < h * 0.1 && endsMidSentence(prior.text)) return true;
          break;
        }
      }
      outside?.push({ page, start: line.start, end: line.end });
      return false;
    });
    return { titles, visible };
  }
  return { outlines, content };
}

// Count a running head only once per page. The same words in the body, or
// in an outlined heading, retain their own ranges.
function runningMargins(source: PdfSource) {
  const { running, body } = bookMargins(source);
  const first = new Map<string, number>();
  const repeated = new Set<string>();
  function key(edge: string, text: string, page: number) {
    const name = text.toLowerCase().replace(/\s+/gu, ' ')
      .replace(/(?:page|p\.)\s*\d+\s+of\s+\d+$/u, '')
      .replace(/^\d{1,5}\s+|\s+\d{1,5}$/gu, match => {
        const number = match.trim();
        return number === String(page + 1) || number === source.pages[page].label ? '' : match;
      });
    return edge + ':' + (edge === 'side' ? name.replace(/\d+/gu, '#') : name);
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
    // Vertical printer marks at the extreme edge can sit next to body text.
    if (line.height > 3 * line.width && (line.x + line.width < page.width * 0.05 ||
        line.x > page.width * 0.95) && /^[\d\p{P}]+$/u.test(line.text)) return true;
    const edge = margin(line, page);
    if (line.marginHeading !== undefined || (titles.size && titles.has(headingText(line.text)))) return false;
    if (edge === 'side' && line.page === 0 && PREPRINT.test(line.text)) return true;
    if (running.get(line.page)?.has(line.start)) return true;
    if (!edge || body.get(line.page)?.has(line.start)) return false;
    if (PAGE_NUMBER.test(line.text) || /^\|\s*\d+\s*of\s*\d+$/iu.test(line.text) ||
        (edge === 'bottom' && /^e\d{3,6}$/u.test(line.text))) return true;
    if (CAPTION.test(line.text) || SECTION.test(line.text) ||
        (edge === 'bottom' && NOTE_NUMBER.test(line.text))) return false;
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
  if (/\)\.\s+\p{Lu}\p{Ll}/u.test(text)) return false;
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

// Merged column headings, group labels and confidence intervals make a
// numerical table irregular. Require two rows with at least two values each
// and retain all prose after the last such row.
function numericGrid(rows: Line[][], caption: number, excluded: Set<Line>, step: 1 | -1) {
  const title = rows[caption][0];
  let matches = 0, last = caption;
  for (let i = caption + step; i >= 0 && i < rows.length; i += step) {
    const row = rows[i];
    const previous = rows[i - step][0];
    if (Math.abs(row[0].y - previous.y) > Math.max(row[0].height, previous.height) * 3 ||
        row.some(cell => cell.text.length > 48 || CAPTION.test(cell.text) || /[.!?。]$/u.test(cell.text))) break;
    const values = row.filter(cell => /\d/u.test(cell.text) && !/\p{L}/u.test(cell.text));
    if (row.length >= 3 && values.length >= 2) {
      matches++;
      last = i;
    } else if (Math.abs(i - last) > 4) break;
  }
  if (matches < 2) return;
  if (step === -1) {
    // Include header tiers immediately above the first data row.
    while (last > 0) {
      const above = rows[last - 1];
      if (above.some(l => l.text.length > 36 || CAPTION.test(l.text) || (above.length < 4 && /[.!?。]$/u.test(l.text))) ||
          rows[last][0].y - above[0].y > rows[last][0].height * (above.length >= 2 ? 3 : 2)) break;
      last--;
    }
    for (let i = last; i < caption; i++) for (const cell of rows[i]) excluded.add(cell);
    return;
  }
  // Notes immediately under a confirmed grid are set in smaller type and
  // aligned with its caption. Stop at the first change of margin or leading.
  const height = rows[last][0].height;
  for (let i = last + 1; i < rows.length; i++) {
    const [line] = rows[i];
    if (rows[i].length !== 1 || CAPTION.test(line.text) || line.height >= title.height ||
        Math.abs(line.x - title.x) > height || line.y - rows[i - 1][0].y > height * 2.5) break;
    last = i;
  }
  for (let i = caption + 1; i <= last; i++) {
    for (const cell of rows[i]) excluded.add(cell);
  }
}

// A narrower grid may sit above a full-width caption. Missing values
// change the row lengths, but paired measurements keep a common margin.
function measurementsAbove(rows: Line[][], caption: number, excluded: Set<Line>) {
  const title = rows[caption][0];
  if (!tableLabel(title.text) || !title.height) return;
  let first = caption;
  const values: Line[] = [];
  for (let i = caption - 1; i >= 0; i--) {
    const row = rows[i];
    const above = rows[i - 1], below = rows[i + 1];
    const group = row.length === 1 && above?.length > 1 && below.length > 1 &&
      (above.length >= 3 || Math.abs(above[0].x - row[0].x) < title.height) &&
      Math.abs(below[0].x - row[0].x) < title.height &&
      row[0].y - above[0].y < title.height * 1.8;
    if ((!group && row.length < 2) || below[0].y - row[0].y > title.height * 2.4 ||
        row.some(l => l.text.length > 80 || CAPTION.test(l.text) ||
          (/[.!?]$/u.test(l.text) && !(row.length >= 3 && l.text.length <= 5)))) break;
    const value = row.slice(1).find(l => /^\d+(?:[.,]\d+)?\s*(?:±\s*\d|\(\d)/u.test(l.text));
    if (value) values.push(value);
    first = i;
  }
  values.sort((a, b) => a.x - b.x);
  if (!values.some((l, i) => i >= 2 && l.x - values[i - 2].x < title.height)) return;
  for (let i = first; i < caption; i++) for (const cell of rows[i]) excluded.add(cell);
}

// A caption plus consecutive rows of short cells is stronger evidence than
// the numbers alone. This also covers tables of names and single counts.
function captionedGrid(rows: Line[][], caption: number, excluded: Set<Line>) {
  const title = rows[caption][0];
  if (!tableLabel(title.text)) return;
  measurementsAbove(rows, caption, excluded);
  numericGrid(rows, caption, excluded, 1);
  numericGrid(rows, caption, excluded, -1);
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
function physicalRows(lines: Line[]): Line[][] {
  const rows: Line[][] = [];
  for (const line of lines) {
    const row = rows[rows.length - 1];
    if (row && middle(line) - middle(row[0]) < Math.min(row[0].height, line.height) * 0.45) row.push(line);
    else rows.push([line]);
  }
  // PDFKit sometimes assigns slightly different heights to pieces of
  // one baseline. Put them back in horizontal order within that row.
  for (const row of rows) if (row.length > 1) row.sort((a, b) => a.x - b.x);
  return rows;
}

/** Keep the cells of a confirmed table beside its caption in selection.
 * The anchor and its description also stay outside Reading. */
export function orderedLines(lines: Line[], page: PdfPage, selection = false): Line[] {
  const inserts = new Map<Line, Line[]>();
  const before = new Map<Line, Line[]>();
  const grouped = new Set<Line>();
  for (const { anchor, cells, description } of sidewaysTables(lines)) {
    anchor.tableText = true;
    for (const line of description) line.tableText = true;
    for (const line of [...cells, ...description]) grouped.add(line);
    const below = cells[0].x < anchor.x;
    if (selection && below) before.set(anchor, cells);
    inserts.set(anchor, selection && !below ? [...description, ...cells] : description);
    // Project the rotated table to the top of its own column for sorting.
    anchor.y = cells.reduce((y, l) => Math.min(y, l.y), anchor.y);
    anchor.height = anchor.width;
    anchor.width = Math.max(anchor.x, cells[cells.length - 1].x) - Math.min(anchor.x, cells[0].x);
    if (below) anchor.x = cells[0].x;
  }
  const horizontal = !grouped.size ? lines : lines.filter(l => !grouped.has(l))
    .sort((a, b) => middle(a) - middle(b) || a.x - b.x);
  let rows = physicalRows(horizontal);
  const diagrams = sideDiagrams(rows, page.width);
  for (const [title, labels] of diagrams) {
    for (const label of labels) grouped.add(label);
    if (selection) before.set(title, labels);
    title.diagramCaption = true;
    title.column = 'right';
  }
  if (diagrams.size) rows = physicalRows(horizontal.filter(l => !grouped.has(l)));
  for (const { anchor, cells, description, above } of tableRegions(rows, page.width)) {
    anchor.tableText = true;
    for (const line of description) line.tableText = true;
    for (const cell of [...description, ...cells]) grouped.add(cell);
    if (selection && above) before.set(anchor, cells);
    else inserts.set(anchor, selection ? [...description, ...cells] : description);
  }
  markWideTables(rows, page.width);
  const table = new Set<Line>();
  if (selection) {
    for (const [i, row] of rows.entries()) {
      if (!table.has(row[0])) captionedGrid(rows, i, table);
    }
  }
  const retained = selection ? rows.flat() : withoutTablesAndEquations(rows, lines);
  const ordered = readingOrder(retained.filter(line => !grouped.has(line)), page.width, table);
  if (selection) {
    for (const line of ordered) {
      if (line.panelLabels) before.set(line, [...line.panelLabels, ...(before.get(line) ?? [])]);
    }
  }
  if (!inserts.size && !before.size) return ordered;
  return ordered.flatMap(line => [...(before.get(line) ?? []), line, ...(inserts.get(line) ?? [])]);
}

function withoutTablesAndEquations(rows: Line[][], lines: Line[]): Line[] {
  const excluded = new Set<Line>();
  if (lines[0]?.page === 0 && /^article$/iu.test(lines[0].text) &&
      /^https?:\/\/doi\.org\/\S+$/iu.test(lines[1]?.text ?? '') && /^open$/iu.test(lines[2]?.text ?? '') &&
      lines[3]?.height > lines[1].height) {
    for (const line of lines.slice(0, 3)) excluded.add(line);
  }
  for (const [i, row] of rows.entries()) {
    captionedGrid(rows, i, excluded);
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
  return rows.flat().filter(line => !excluded.has(line));
}

/** Keep small end matter out of the size estimate used to recognise it. */
export function bodyHeight(lines: Line[], page: PdfPage): number {
  const main = lines.filter(line => !CAPTION.test(line.text) &&
    (middle(line) < page.height * 0.7 || !FOOTNOTE.test(line.text)));
  const heights = (main.length ? main : lines).map(line => line.height).sort((a, b) => a - b);
  return heights[Math.floor((heights.length - 1) / 2)] ?? 0;
}

const FOOTNOTE = /^(?:[⁰¹²³⁴⁵⁶⁷⁸⁹*†‡§]|\d{1,3}[.)]?\s|\[\d{1,3}\]\s*|footnote\b)/iu;

// Only strip numbered byline markers when a separate affiliation group
// corroborates them. A normal author name remains selectable verbatim.
function markAffiliations(lines: Line[], page: PdfPage) {
  const marker = /(\p{L}|^)\d{1,2}(?:,\d{1,2})*✉?(?=, |$| &)/gu;
  const byline = lines.find(line => line.y < page.height * 0.35 && /\p{Ll}\d{1,2},/u.test(line.text));
  if (!byline) return;
  for (const line of lines) {
    if (line.y < byline.y - 1 || line.y > page.height * 0.35 || line.height < byline.height * 0.9) continue;
    line.byline = true;
    for (const match of line.text.matchAll(marker)) {
      const offset = line.start + match.index;
      line.citations = [...line.citations ?? [], { start: offset + match[1].length, end: offset + match[0].length }];
    }
  }
}

const NOTE_NUMBER = /^\d{1,3}\.$/u;
const ITEM = /^(\d{1,3})[.)]\s/u;

function beside(left: Line, right: Line) {
  const gap = right.x - left.x - left.width;
  return Math.abs(middle(left) - middle(right)) < left.height * 0.4 &&
    gap >= -1 && gap < left.height * 2;
}

// The page median can be inflated by mixed fonts and raised characters.
// Do not drop the next item of a list already in progress at the same margin.
function continuesList(lines: Line[], index: number) {
  const line = lines[index];
  const number = ITEM.exec(line.text);
  if (!number) {
    const prev = lines[index - 1];
    return prev && /^\d+\s/u.test(line.text) && ITEM.test(prev.text) && prev.column === line.column &&
      line.x > prev.x && line.x - prev.x < line.height * 2.5 && line.y - prev.y < line.height * 2;
  }
  for (let i = index - 1; i >= 0; i--) {
    const prior = lines[i];
    if (line.y < prior.y || lines[i + 1].y - prior.y > line.height * 4) break;
    const item = ITEM.exec(prior.text);
    if (item) return Number(number[1]) === Number(item[1]) + 1 && Math.abs(prior.x - line.x) < line.height &&
      !/\bet al\./iu.test(prior.text) && (middle(lines[i + 1]) - middle(prior) > line.height * 0.5 ||
        beside(prior, lines[i + 1]));
  }
  return false;
}

function hasRaisedCall(lines: Line[], page: PdfPage, above: Line, numbers: string[]) {
  return lines.some(line => line.y < above.y && line.citations?.some(
    r => numbers.includes(page.text.slice(r.start, r.end))));
}

// An inline formula can stretch several selections across the same two
// lines of a note. The superscript in the body identifies the note, even
// when PDFKit reports its second line first.
function formulaNote(marker: Line, lower: Line[], lines: Line[], page: PdfPage, body: number, notes: Set<Line>) {
  if (marker.y < page.height * 0.8 || marker.height < body * 2 || !marker.text.includes('=')) return;
  const number = /^([1-9]\d{0,2})\p{Lu}\p{Ll}/u.exec(marker.text)?.[1];
  if (!number || !hasRaisedCall(lines, page, marker, [number])) return;
  // The formula can create a false column break. Limit the group to
  // boxes that start on the text or within one line height of either end.
  const group = lower.filter(line => line.x >= marker.x - body * 2 && line.x <= marker.x + marker.width + body &&
    line.y >= marker.y - body * 0.25 && line.y + line.height <= marker.y + marker.height + body * 0.25);
  if (!group.some(l => l !== marker && l.height > body * 2 && l.x < marker.x && l.x + l.width > marker.x) ||
      !group.some(l => l.height < body * 0.9 && l.x >= marker.x + marker.width)) return;
  for (const line of group) notes.add(line);
}

// A detached marker and its text can be assigned different columns.
// Follow the hanging indent only within a separated run at the foot.
function detachedNotes(lines: Line[], page: PdfPage, body: number, notes: Set<Line>) {
  const lower = lines.filter(l => l.y > page.height * 0.7).sort((a, b) => middle(a) - middle(b) || a.x - b.x);
  for (const line of lower) formulaNote(line, lower, lines, page, body, notes);
  const foot = physicalRows(lower).flat();
  for (let i = 0; i + 1 < foot.length; i++) {
    const marker = foot[i], first = foot[i + 1], prev = foot[i - 1];
    if (marker.y < page.height * 0.8 || !NOTE_NUMBER.test(marker.text) || !beside(marker, first) ||
        (prev && marker.y - prev.y < body * 2.3) || first.height > body * 1.05) continue;
    const group = [marker, first];
    for (let j = i + 2; j < foot.length; j++) {
      const line = foot[j], last = foot[j - 1];
      if (beside(last, line)) {
        group.push(line);
        continue;
      }
      if (middle(line) - middle(last) > body * 1.8 || line.height > body * 1.05 || CAPTION.test(line.text)) break;
      if (Math.abs(line.x - first.x) > body * 0.5 &&
          !(/^\d{1,3}\./u.test(line.text) && Math.abs(line.x - marker.x) < body * 0.5)) break;
      group.push(line);
    }
    // A link can inflate a footnote, but a URL is also ordinary prose
    // in full-size instructions with consecutive labels at this indent.
    const number = marker.text.slice(0, -1);
    const next = Number(number) + 1;
    const linked = group.some(l => /https?:\/\//u.test(l.text));
    const list = linked && group.some((line, j) => {
      if (Math.abs(line.x - marker.x) > body * 0.5) return false;
      if (Number(ITEM.exec(line.text)?.[1]) === next) return true;
      const text = group[j + 1];
      return line.text === next + '.' && text && beside(line, text) &&
        Math.abs(text.x - first.x) <= body * 0.5;
    });
    const callout = new RegExp('[.!?,)]' + number + '(?:\\s|$)', 'u');
    // An earlier call can be unmeasured. The next raised number still
    // distinguishes a pair of bare source links from linked instructions.
    const called = list && /^https?:\/\/\S+$/u.test(first.text) &&
      hasRaisedCall(lines, page, marker, [number, String(next)]);
    if ((linked && !list) || called || group.some(l => l.height < body * 0.9) ||
        lines.some(l => l.y < marker.y && (callout.test(l.text) || (l.text === number && l.height < marker.height * 0.8)))) {
      for (const line of group) notes.add(line);
      i += group.length - 1;
    }
  }
}

export function withoutFootnotes(lines: Line[], page: PdfPage, body: number): Line[] {
  // Affiliation notes often begin with a raised number that inflates the
  // line bounds. Require a separate full-width numbered group at the foot.
  const affiliations = lines.findIndex((line, i) => line.y > page.height * 0.78 &&
    line.width > page.width * 0.75 && /^1\s/u.test(line.text) && /\.\s+2\s/u.test(line.text) &&
    i > 0 && line.y - lines[i - 1].y > body * 3);
  if (affiliations >= 0) markAffiliations(lines, page);
  const notes = authorNotes(lines, page, body);
  detachedNotes(lines, page, body, notes);
  let note: Line | undefined;
  let inAffiliations = false;
  return lines.filter((line, index) => {
    if (index === affiliations) inAffiliations = true;
    else if (inAffiliations && (CAPTION.test(line.text) || line.y - lines[index - 1].y > body * 2 ||
        line.height > body * 1.35 || Math.abs(line.x - lines[affiliations].x) > body)) {
      inAffiliations = false;
    }
    if (inAffiliations || notes.has(line)) return false;
    const small = line.height > 0 && line.height < body * 0.9 && middle(line) > page.height * 0.7;
    const prev = lines[index - 1];
    const continuation = note && note.column === line.column && line.y - note.y < line.height * 2.2;
    const inline = prev && /^\d/u.test(line.text) && beside(prev, line) &&
      prev.text.lastIndexOf('(') > prev.text.lastIndexOf(')');
    // Tall measurements above a paragraph can inflate the page median.
    // A count out of a total still belongs to the sentence below them.
    note = small && !CAPTION.test(line.text) && (continuation ||
      (FOOTNOTE.test(line.text) && !/^\d+ out of (?:the )?\d+\s+\p{L}/iu.test(line.text) &&
        !inline && !continuesList(lines, index))) ? line : undefined;
    return !note;
  });
}

const REFERENCES = /^(?:\d+\.?\s*)?(?:references|bibliography|literature cited|works cited|参考文献|參考文獻)\s*[:：]?$/iu;
const ENTRY = /^(?:\[\d+\]|\d+[.)、]\s*|\p{Lu}[\p{L}'’-]+,\s*\p{Lu})|(?:18|19|20)\d\d|doi:|https?:\/\//u;
const AFTER_REFERENCES = /^(?:appendi(?:x|ces)|acknowledg(?:e)?ments?|supplement(?:ary)?|chapter)\b|^index\s*[:.]?$|^(?:附录|附錄|致谢|致謝)/iu;

// A reference title can contain a section word in a separate range.
// A tall glyph can also inflate one box despite regular line spacing.
function withinEntry(line: Line, page: PdfPage, previous?: Line, following?: Line) {
  function nearby(other: Line | undefined): other is Line {
    return !!other && other.page === line.page && other.column === line.column && other.height > 0;
  }
  if (!line.height) return false;
  // PDFKit can return one enlarged glyph separately, inside the
  // horizontal span of the reference that owns the baseline.
  if (line.text.length === 1 && nearby(previous) && line.x >= previous.x &&
      line.x + line.width <= previous.x + previous.width &&
      Math.abs(middle(line) - middle(previous)) < previous.height * 0.5) return true;
  // At the page break we can lose the preceding baseline or even get
  // the chapter tab in the same box. Require citation syntax and a series.
  const entry = /^(?:\d{1,4}\s+)?(\d{1,4})\.(?:\s|$)/u.exec(line.text);
  // A new section can happen to take the next reference number (#719).
  // A large heading after a clear gap need not belong to that series.
  if (entry && nearby(previous) && line.height > previous.height * 1.35 && line.y - previous.y > line.height * 2.5) {
    const title = line.text.slice(entry[0].length);
    if (/\p{L}{3}/u.test(title) && !ENTRY.test(title)) return false;
  }
  const wrapped = nearby(previous) && middle(line) > middle(previous) &&
    middle(line) - middle(previous) < line.height * 1.3;
  const continued = nearby(following) && /^\p{Ll}/u.test(line.text) &&
    middle(following) - middle(line) < line.height * 1.3;
  if (entry || wrapped || continued) {
    const text = page.text.slice(Math.max(0, line.start - 900), line.end + 900);
    if (/\b(?:18|19|20)\d\d\s*[,;:)]\s*\d|\bdoi:|\bet al\./iu.test(text)) {
      const numbers = new Set(Array.from(text.matchAll(/^(?:\d{1,4} )?(\d{1,4})\.(?:\s|$)/gmu), m => Number(m[1])));
      for (const n of numbers) {
        if (entry && Math.abs(n - Number(entry[1])) > 1) continue;
        if (numbers.has(n - 1) && numbers.has(n + 1)) return true;
      }
    }
  }
  if (nearby(previous) && Math.abs(middle(line) - middle(previous)) < previous.height * 0.4 &&
      Math.abs(line.x - previous.x - previous.width) < previous.height * 2.5) return true;
  if (!nearby(previous) || !nearby(following) || line.text.length < 36 ||
      line.height < Math.max(previous.height, following.height) * 1.25) return false;
  const height = Math.min(previous.height, following.height);
  const before = middle(line) - middle(previous), after = middle(following) - middle(line);
  return Math.abs(line.x - previous.x) < height * 2.5 && Math.abs(line.x - following.x) < height * 2.5 &&
    before > height * 0.8 && after > height * 0.8 && Math.max(before, after) < height * 1.8;
}

// Books sometimes follow the final entry with a portrait and a
// biography. A name alone is common inside the bibliography too.
function startsBiography(line: Line, previous?: Line, following?: Line) {
  if (!previous || !line.height || (line.page === previous.page && line.column === previous.column &&
      line.y - previous.y < line.height * 2.5)) return false;
  const beside = following && following.page === line.page && following.column === line.column &&
    Math.abs(middle(following) - middle(line)) < line.height * 0.4 &&
    Math.abs(following.x - line.x - line.width) < line.height;
  const text = beside ? line.text + ' ' + following.text : line.text;
  return /^(?:\p{Lu}[\p{L}'’-]+ ){1,3}\p{Lu}[\p{L}'’-]+(?: (?:is|was|received|holds) |, (?:Master|Doctor|Professor) of )/u.test(text);
}

// A new chapter can open with an attributed quotation above its title.
function opensWithQuote(line: Line, page: PdfPage) {
  if (!line.height || line.y > page.height * 0.2 || ENTRY.test(line.text)) return false;
  const opening = pageLines(page, line.page).filter(l => l.y >= line.y && l.y < page.height * 0.35);
  const title = opening.findIndex(l => l.height > line.height * 2.5 && /\p{L}{3}/u.test(l.text));
  if (title < 2 || title > 6) return false;
  const credit = opening[title - 1];
  return /^[\p{Pd}\p{So}]\s*\p{Lu}/u.test(credit.text) && opening[title].y - credit.y > line.height * 2 &&
    opening.slice(0, title).every(l => !ENTRY.test(l.text));
}

/** The bibliography may occupy both columns and continue on following pages. */
export function bibliography(source: PdfSource) {
  let inside = false;
  let last: Line | undefined;
  return (line: Line, heading: boolean, following?: Line, numberedHeading = false) => {
    const previous = last;
    last = line;
    if (REFERENCES.test(line.text)) {
      // A wrapped line can consist of just "references". Require heading
      // geometry, an outline match or a following entry before skipping pages.
      const next = following?.text ?? source.pages[line.page + 1]?.text.trimStart().slice(0, 256);
      inside = heading || (next !== undefined && ENTRY.test(next));
    } else if (inside) {
      const section = heading && (numberedHeading || !withinEntry(line, source.pages[line.page], previous, following) ||
        source.outline.some(o => o.page === line.page && o.title.trim().toLowerCase() === line.text.toLowerCase()));
      if (section || AFTER_REFERENCES.test(line.text) || startsBiography(line, previous, following) ||
          /^(?:conflicts? of interest\s*:|©\s*\d{4}\s+by the authors\b|publisher['’]s\s*note)/iu.test(line.text) ||
          /^(?:fig(?:ure)?\.?|plate|table)\s*[a-z]?\d+[.:]?$/iu.test(line.text) ||
          (previous?.page !== line.page && opensWithQuote(line, source.pages[line.page]))) inside = false;
    }
    return inside;
  };
}
