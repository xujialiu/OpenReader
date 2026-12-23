import { endsMidSentence } from '../segmenter/rejoin';
import type { PdfPage } from './pdf';
import { type Line, middle } from './pdf-layout-order';

export const CAPTION = /^(?:(?:fig(?:ure)?\.?|table|plate)\s*[A-Z]?\d+|[图圖表]\s*\d+|table(?:\.|\s+[IVXLCDM]+\.?)$)/iu;
// A prose reference like "Table 3 shows ..." does not open a table.
export function tableLabel(text: string): boolean {
  const label = /^(?:table\s*(?:[a-z]?\d+|[ivxlcdm]+)|表\s*\d+)/iu.exec(text);
  return label ? /^(?:$|[.:—–|]|\s+[\p{Lu}\d|])/u.test(text.slice(label[0].length)) : /^table\.$/iu.test(text);
}

// A numbered table can be a single list, or contain whole paragraphs
// in each cell. Follow its compact rows within the title's column. A
// full-width grid can start under a short title at the left margin.
export function markTableText(lines: Line[], width: number) {
  for (const [index, title] of lines.entries()) {
    const h = title.height;
    if (!h || title.height > title.width || !tableLabel(title.text)) continue;
    const number = /^(?:table|表)\s*(?:[a-z]\.?\s*)?\d+(?:\.\d+)*/iu.exec(title.text);
    if (!number || !/^(?:[.:：—–]|\s+[\p{Lu}\p{Script=Han}(])/u.test(title.text.slice(number[0].length))) continue;
    // A line can wrap just before "Table 3.4. However, ...".
    let prior: Line | undefined;
    for (let j = index - 1; j >= 0 && title.y - lines[j].y < h * 1.5; j--) {
      if (Math.abs(lines[j].x - title.x) < h * 1.6) { prior = lines[j]; break; }
    }
    if (prior && Math.abs(prior.height - h) < h * 0.1 &&
        /\b(?:see|in|from|of|to|and|or|with)\s*$/iu.test(prior.text)) continue;
    const nearby = lines.slice(index + 1, index + 10).filter(l => l.y - title.y < h * 2);
    if (nearby.filter(l => Math.abs(l.y - title.y) < h * 0.4 && !CAPTION.test(l.text)).length >= 2) continue;
    title.tableText = true;
    const half = width / 2;
    const full = title.x < half && (title.x + title.width > half ||
      (!lines.some(l => l.x >= half && Math.abs(l.y - title.y) < h && CAPTION.test(l.text)) &&
        nearby.some(l => l.x + l.width > half && l.y > title.y + h && Math.abs(l.height - h) < h * 0.04)));
    const cells: Line[] = [], notes: Line[] = [];
    let last = title, rows = 0, tight = 0, cellHeight = h;
    for (let j = index + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!full && (line.x >= half) !== (title.x >= half)) continue;
      const dy = middle(line) - middle(last);
      // A numbered list can use larger type than its title.
      if (!cells.length && /^\d+[.)]\s/u.test(line.text) && line.height <= h * 1.45 &&
          Math.abs(line.x - title.x) < h) cellHeight = line.height;
      if (dy > cellHeight * 1.8 || CAPTION.test(line.text) || line.diagramCaption) break;
      // A smaller, tightly set explanation can follow the last row.
      // Require the same margin and a separate return to body type.
      if (rows >= 3 && Math.abs(line.x - title.x) < h && line.height < h * 0.85 &&
          (!notes.length || (dy < line.height * 1.5 && Math.abs(last.height - line.height) < h * 0.1))) {
        notes.push(line);
        last = line;
        continue;
      }
      const bullet = /^[•◦▪]/u.test(last.text) && line.text[0] === last.text[0] &&
        Math.abs(line.x - last.x) < h * 0.3 && dy < h * 1.2;
      if (notes.length || Math.abs(line.height - cellHeight) > cellHeight * (bullet ? 0.1 : 0.05) || line.x < title.x - h) break;
      if (dy > h * 0.5) {
        rows++;
        if (dy < cellHeight * 1.1) tight++;
      }
      cells.push(line);
      last = line;
    }
    // Repeated compact leading or repeated columns distinguish a table
    // from an ordinary paragraph following a mention.
    if (rows >= 3 && (tight >= 2 || cells.length >= rows * 2)) {
      for (const cell of cells) cell.tableText = true;
      if (notes.length >= 2 && notes[0].width > h * 12) {
        for (const note of notes) note.tableText = true;
      }
    } else if (cells[0] && Math.abs(cells[0].y - title.y) < h * 0.4 &&
        cells[0].x - title.x - title.width < h * 1.5) cells[0].tableText = true;
  }
}

// A small line is weak evidence. Identify a whole run set apart from the
// preceding prose in its own column and look for independent note signals.
export function authorNotes(lines: Line[], page: PdfPage, body: number): Set<Line> {
  const excluded = new Set<Line>();
  if (!body) return excluded;
  for (let i = 1; i < lines.length; i++) {
    const first = lines[i];
    const prev = lines[i - 1];
    const usual = Math.max(body, Math.min(prev.height, body * 1.3));
    if (first.column !== prev.column || first.y < page.height * 0.5 ||
        first.y - prev.y < usual * 2 || !first.height || first.height > usual * 0.91 ||
        !/^(?:from\s+(?:the\s+)?[*†‡§]|[*†‡§]\s*\p{L}|\d{1,2}\s+\p{Lu})/iu.test(first.text)) continue;

    let end = i;
    while (end < lines.length) {
      const line = lines[end];
      if (line.column !== first.column || CAPTION.test(line.text) ||
          line.height > usual * 0.98 || (end > i && line.y - lines[end - 1].y > usual * 2.2)) break;
      end++;
    }
    const group = lines.slice(i, end);
    const text = group.map(l => l.text).join(' ');
    const institution = /\b(?:department|university|institute|hospital|faculty|school of)\b/iu.test(text);
    const contact = /\b(?:reprint requests|correspondence|e-?mail)\b|\S@\S/iu.test(text);
    if (group.length >= 3 && institution && contact) {
      for (const line of group) excluded.add(line);
      i = end - 1;
    }
  }
  return excluded;
}

export interface TableRegion {
  anchor: Line;
  cells: Line[];
  description: Line[];
  above?: boolean;
}

// Rotated rows run bottom-to-top. Repeated starts in separate rows
// distinguish an aligned text grid from paragraphs of vertical prose.
function alignedRows(cells: Line[], tolerance: number) {
  const columns = new Map<number, Set<number>>();
  const rows = new Set<number>();
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (i && Math.abs(cell.x - cells[i - 1].x) < tolerance / 2) rows.add(Math.round(cell.x / tolerance));
    const key = Math.round((cell.y + cell.height) / tolerance);
    const matches = columns.get(key) ?? new Set<number>();
    matches.add(Math.round(cell.x / tolerance));
    columns.set(key, matches);
  }
  return rows.size >= 3 && [...columns.values()].filter(matches => matches.size >= 3).length >= 2;
}

export function sidewaysTables(lines: Line[]): TableRegion[] {
  const vertical = lines.filter(l => l.width > 0 && l.height >= 2 * l.width)
    .sort((a, b) => a.x - b.x || b.y - a.y);
  const regions: TableRegion[] = [];
  const claimed = new Set<Line>();
  for (const [i, anchor] of vertical.entries()) {
    if (claimed.has(anchor) || !(tableLabel(anchor.text) ||
        /^table\s*\d+[a-z]?\s+(?:[–—-]|\(continued\))/iu.test(anchor.text))) continue;
    for (const step of [1, -1]) {
      const cells: Line[] = [], description: Line[] = [];
      for (let j = i + step; j >= 0 && j < vertical.length; j += step) {
        const line = vertical[j];
        if (claimed.has(line) || Math.abs(line.x - vertical[j - step].x) > 4 * anchor.width ||
            CAPTION.test(line.text)) break;
        const offset = Math.abs(line.x - anchor.x);
        const continuation = step === 1 && !description.length && !cells.length && offset < anchor.width * 2 &&
          anchor.text.length <= 12 && line.text.length > 30 && !/\d[.,]\d/u.test(line.text) &&
          (offset < anchor.width * 1.6 || line.width > anchor.width);
        if (offset < anchor.width / 2 || continuation) description.push(line);
        else cells.push(line);
      }
      if (cells.length < 4) continue;
      if (step === -1) cells.reverse();
      if (cells.filter(l => /\d[.,]\d/u.test(l.text)).length < 2 && !alignedRows(cells, anchor.width)) continue;
      // A single letter or digit may be wider than it is tall. Include
      // it only within the established band and at the grid's type size.
      const left = cells[0].x, right = cells[cells.length - 1].x;
      const top = cells.reduce((y, l) => Math.min(y, l.y), Infinity);
      const bottom = cells.reduce((y, l) => Math.max(y, l.y + l.height), -Infinity);
      const candidates = lines.filter(l => !claimed.has(l) && l.x >= left && l.x <= right &&
        l.height < 2 * l.width && l.width > 0 && l.width < anchor.width * 1.6 && l.text.length <= 6);
      const short = candidates.filter(l =>
        (middle(l) >= top - anchor.width * 2 && middle(l) <= bottom + anchor.width * 2) ||
        candidates.some(other => Math.abs(other.x - l.x) > anchor.width &&
          Math.abs(other.y + other.height - l.y - l.height) < anchor.width));
      if (short.length) {
        cells.push(...short);
        cells.sort((a, b) => a.x - b.x || b.y - a.y);
      }
      for (const line of [anchor, ...description, ...cells]) claimed.add(line);
      regions.push({ anchor, cells, description });
      break;
    }
  }
  return regions;
}

// A table may be narrower than the text columns around it. Use the next
// prose margin to bound a side table, keeping neighbouring paragraphs out
// of the evidence for a grid.
function tableBand(rows: Line[][], index: number, title: Line, width: number) {
  // A centred title can start well inside the first data column.
  const centred = /^table$/iu.test(title.text) && title.x > width * 0.35 && title.x < width * 0.45;
  const left = title.x < width * 0.3 || centred ? 0 : Math.min(width * 0.5, title.x - title.height * 2);
  let right = width;
  const edge = title.x + title.width;
  if (edge < width * 0.5) {
    const adjacent = rows.slice(index, index + 6).flat()
      .filter(l => l.x > width * 0.48 && l.width > width * 0.22 && l.text.length > 32);
    if (adjacent.length >= 2 && adjacent[0].y - title.y < title.height * 2) right = width * 0.5;
  } else if (title.x < width * 0.25 && edge < width * 0.72) {
    // A table can span the first two columns of a three-column article.
    // Look for a recurring prose margin beyond the end of its caption.
    const beside = rows.slice(index, index + 8).flat().filter(l =>
      l.x > edge && l.width >= width * 0.2 && l.text.length >= 16);
    if (beside.length >= 2 && beside[0].y - title.y < title.height * 2 &&
        Math.abs(beside[0].x - beside[1].x) < title.height) {
      right = Math.min(beside[0].x, beside[1].x);
    }
  }
  return (line: Line) => line.x >= left && line.x + line.width / 2 < right;
}

// A single range can hold several measurements, sometimes with the
// row label. An entire row needs more evidence than a pair of cells.
function measurementCount(line: Line) {
  return line.text.match(/\d+(?:[.,]\d+)?\s*(?:±|\(\s*[−+-]?\d)/gu)?.length ?? 0;
}

function gridRow(row: Line[], previous: Line[], tolerance: number): boolean {
  if (row.length < 2) return false;
  const aligned = previous.length > 1 && Math.abs(row[0].x - previous[0].x) < tolerance &&
    Math.abs(row[1].x - previous[1].x) < tolerance;
  const value = row.some(l => l.text.length < 35 && /\d/u.test(l.text) &&
    (l.text.match(/\p{L}/gu)?.length ?? 0) < 5);
  if (value && (row.length >= 3 || aligned)) return true;
  return (aligned || row.length >= 3) &&
    row.every(l => l.text.length <= 50 && !/[.!?。]$/u.test(l.text));
}

function belowCaption(rows: Line[][], index: number, title: Line, width: number): TableRegion | undefined {
  const inside = tableBand(rows, index, title, width);
  const start = rows[index].filter(inside);
  if (start[0] !== title) return;
  if (title.text.length > 15 && start.slice(1).some(l => l.text.length > 24)) return;
  const description = start.slice(1);
  let anchor = start.at(-1)!;
  let last = 0, lastRow = index, support = 0, unsupported = 0;
  let lastY = middle(title);
  let previous: Line[] = [];
  const cells: Line[] = [];
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i].filter(inside);
    if (!row.length) continue;
    const [first] = row;
    const y = middle(first);
    // A side table can give way to two ordinary columns with matching
    // baselines. Do not let that later alignment extend a confirmed grid.
    const leading = support < 2 ? 4.5 : row.length >= 3 ? 3 : 2.5;
    const gap = Math.max(title.height, first.height) * leading;
    if (row.some(l => CAPTION.test(l.text)) || y - lastY > gap) break;
    const spanningHeader = !support && row.length >= 3 && row.filter(l => l.width < width * 0.22).length >= 2;
    if (!spanningHeader && row.filter(l => l.width > width * 0.22 && l.text.length > 24).length >= 2) break;
    lastY = y;
    // Wrapped caption lines precede the first header row.
    const aligned = Math.abs(first.x - title.x) < title.height ||
      Math.abs(first.x + first.width / 2 - title.x - title.width / 2) < title.height;
    if (!cells.length && row.length === 1 && aligned && y - middle(anchor) < title.height * 1.75 &&
        (first.height >= title.height * 0.9 || (first.height >= title.height * 0.8 && /[.。]$/u.test(first.text)))) {
      description.push(first);
      anchor = first;
      continue;
    }
    // A single long header can span several columns. Broad lines of
    // prose with scattered short fragments must not be read as cells.
    const counts = row.map(measurementCount);
    const merged = counts.some(n => n >= (row.length > 1 ? 2 : 3)) ||
      (row.length >= 3 && counts.filter(n => n > 0).length >= 2);
    const wideProse = row.some((l, j) => !(merged && counts[j]) && (l.text.length > 55 ||
      (l.width >= width * 0.32 && l.height < title.height * 2 && /\p{L}/u.test(l.text))));
    if (wideProse && !spanningHeader) break;
    if (merged || gridRow(row, previous, title.height * 2)) {
      support++;
      last = cells.length + row.length;
      lastRow = i;
      unsupported = 0;
    } else if (support >= 2 && row.length === 2 && /^P[*†‡§]?\s*[=<>]/u.test(row[1].text) &&
        previous.some(l => Math.abs(l.x - row[1].x) < title.height)) {
      last = cells.length + row.length;
      lastRow = i;
    } else if (previous.length && row.length === 1 &&
        (previous.slice(1).some(l => Math.abs(l.x - first.x) < title.height * 1.4) ||
          (/^\d+\.\s/u.test(previous[0].text) && first.x > previous[0].x &&
            first.x - previous[0].x < title.height * 1.4 && first.x + first.width < previous[1].x))) {
      // A wrapped cell can have a hanging indent in either column.
      if (support >= 2) {
        last = cells.length + 1;
        lastRow = i;
      }
    } else if (++unsupported > 6) break;
    if (row.length > 1) previous = row;
    cells.push(...row);
  }
  if (support < 2) return;
  cells.length = last;
  // A key or statistical note can be as tall as its caption. Require
  // explicit note syntax and stop at a new line of ordinary prose.
  let prior = cells[last - 1];
  let continuation = false;
  let credit = false;
  for (let i = lastRow + 1; i < rows.length; i++) {
    const row = rows[i].filter(inside);
    if (!row.length) continue;
    const [line] = row;
    if (row.length !== 1 || line.height > title.height * 1.35 || CAPTION.test(line.text) ||
        line.y - prior.y > Math.max(prior.height, title.height) * 2.6 ||
        Math.abs(line.x - title.x) > title.height * 2) break;
    const key = /^(?:[*†‡§¶]|[A-Za-z]{2,8}\s*=|[A-Z]{2,8}, [a-z].*;|Boldface values |Data are (?:mean|median))/u;
    // A short note can share the small type and leading of a source
    // attribution immediately beneath it, including a hanging indent.
    const next = rows[i + 1]?.find(inside);
    if (credit && /[.!?]$/u.test(prior.text) && line.x < title.x + title.height * 0.5 &&
        !/^adapted from\b/iu.test(line.text)) break;
    if (!credit && (/^adapted from\b/iu.test(line.text) ||
        (next && /^adapted from\b/iu.test(next.text) && next.y - line.y < title.height * 1.5))) credit = true;
    if (credit) {
      if (line.height > title.height * 1.1 || line.y - prior.y > title.height * 1.8) break;
    } else if (!key.test(line.text) && !(continuation && /^\p{Ll}/u.test(line.text))) break;
    continuation = !/[.!?。]$/u.test(line.text);
    cells.push(line);
    prior = line;
  }
  // A narrow caption can run down the side of the grid. Its first
  // line ends inside a word and the following lines share its margin
  // and measure, while aligned measurements recur to their right.
  if (title.width < width * 0.25 && /\p{L}[-‐]$/u.test(title.text)) {
    const side: Line[] = [];
    let previous = title;
    for (let i = index + 1; i < rows.length; i++) {
      const line = rows[i].find(l => Math.abs(l.x - title.x) < title.height * 0.5);
      if (!line) continue;
      if (line.width > title.width + title.height || Math.abs(line.height - title.height) > title.height * 0.2 ||
          line.y - previous.y > title.height * 1.6 || CAPTION.test(line.text)) break;
      side.push(line);
      previous = line;
    }
    if (side.length >= 3 && /^\p{Ll}/u.test(side[0].text) &&
        side.slice(0, 3).every(l => cells.includes(l) && l.width > title.width * 0.85) &&
        cells.filter(l => l.x > title.x + title.width && /^\d+[.,]\d/u.test(l.text)).length >= 4) {
      const caption = new Set(side);
      return { anchor: title, cells: cells.filter(l => !caption.has(l)), description: side };
    }
  }
  return { anchor: title, cells, description };
}

const APPENDIX_TABLE = /^table\s+[a-z]\.\d+[:.]\s/iu;

// Stacked panels can share a long caption above the grid (#725). Each
// panel repeats the percentile headings. Count measurements, not ranges:
// PDFKit can put several values into the same selection on one row.
function stackedMeasurements(rows: Line[][], index: number, title: Line): TableRegion | undefined {
  if (rows[index].length !== 1 || !APPENDIX_TABLE.test(title.text)) return;
  const description: Line[] = [];
  let start = index + 1;
  const h = title.height;
  while (rows[start]?.length === 1) {
    const line = rows[start][0];
    if (Math.abs(line.x - title.x) > h || line.y - rows[start - 1][0].y > h * 1.8 ||
        !/^\p{Ll}/u.test(line.text)) break;
    description.push(line);
    start++;
  }
  function inset(i: number) {
    return rows[i] && rows[i][0].y - rows[i - 1][0].y < h * 3.5 &&
      rows[i].every(l => l.x > title.x + h && l.x + l.width < title.x + title.width - h &&
        l.width < title.width * 0.6 && !CAPTION.test(l.text));
  }
  let panels = 0, end = start;
  while (inset(end)) {
    let header = end;
    // A few inset labels can precede the headings. Do not scan past a
    // paragraph or sweep it into the next panel.
    while (header - end < 4 && inset(header) && rows[header].length <= 2 &&
        rows[header].every(l => l.text.length <= 40 && !measurementCount(l))) header++;
    const labels = rows[header];
    if (!inset(header) || labels.length < 3 || !labels.every(l => /^\d+%$/u.test(l.text))) break;
    const first = header + 1;
    let next = first;
    while (inset(next)) {
      const [label, ...values] = rows[next];
      if (!values.length || !/\p{L}/u.test(label.text) ||
          Math.abs(label.x - rows[first][0].x) > h || Math.abs(values[0].x - rows[first][1].x) > h ||
          values.reduce((n, line) => n + measurementCount(line), 0) !== labels.length) break;
      next++;
    }
    if (next - first < 3) break;
    panels++;
    end = next;
  }
  if (panels >= 2) return { anchor: title, cells: rows.slice(start, end).flat(), description };
}

// Two appendix tables can end at different heights. Work up from each
// caption inside its own width, checking the facing edges of the cells.
function aboveAppendixCaption(rows: Line[][], index: number, title: Line): TableRegion | undefined {
  if (!APPENDIX_TABLE.test(title.text)) return;
  const grid: Line[][] = [];
  let previous = title;
  for (let i = index - 1; i >= 0; i--) {
    const pair = rows[i].filter(l => l.x >= title.x && l.x + l.width <= title.x + title.width);
    if (!pair.length) continue;
    const [left, right] = pair;
    if (pair.length !== 2 || previous.y - left.y > title.height * (grid.length ? 1.8 : 3) ||
        left.width > title.width * 0.25 || right.x - left.x - left.width < title.height * 0.5 ||
        left.height > title.height || right.height > title.height || !/\p{L}/u.test(left.text)) break;
    if (grid.length && (Math.abs(right.x - grid[0][1].x) > title.height * 0.5 ||
        Math.abs(left.x + left.width - grid[0][0].x - grid[0][0].width) > title.height * 0.5)) break;
    grid.push(pair);
    previous = left;
  }
  if (grid.length >= 4) {
    const description = rows[index + 1]?.find(l => Math.abs(l.x - title.x) < title.height &&
      l.y - title.y < title.height * 1.5 && /^\p{Ll}/u.test(l.text));
    if (description && /[-‐]$/u.test(title.text)) description.tableText = true;
    return { anchor: title, cells: grid.reverse().flat(), description: [], above: true };
  }
}

export function tableRegions(rows: Line[][], width: number): TableRegion[] {
  const regions: TableRegion[] = [];
  const used = new Set<Line>();
  for (const [i, row] of rows.entries()) {
    for (const [j, title] of row.entries()) {
      if (used.has(title) || !title.height) continue;
      const next = row[j + 1];
      const split = /^table$/iu.test(title.text) && next && next.x - title.x - title.width < 2 * title.height &&
        /^\d+[.:](?:\s|$)/u.test(next.text);
      const region = aboveAppendixCaption(rows, i, title) ?? stackedMeasurements(rows, i, title) ??
        (split || tableLabel(title.text) ? belowCaption(rows, i, title, width) : undefined);
      if (region && ![...region.description, ...region.cells].some(l => used.has(l))) {
        used.add(region.anchor);
        for (const cell of [...region.description, ...region.cells]) used.add(cell);
        regions.push(region);
      }
    }
  }
  return regions;
}

// Require a caption boundary after the number. A prose line can begin
// "Fig. 2 shows ..." or wrap to "Fig. 2.3B)." inside a reference.
function figureTitle(text: string) {
  const label = /^(?:fig(?:ure)?\.?|plate|[图圖])\s*[a-z]?\d+(?:[.-]\d+)*/iu.exec(text);
  if (!label) return false;
  const rest = text.slice(label[0].length);
  return !rest || /^[.:：—–]|^\s+(?:[(‘“'"\p{Lu}\p{Script=Han}\d]|\p{Co}[A-Z]\p{Co})/u.test(rest);
}

// Follow the caption's own margin past simultaneous text in another
// column. PDFKit may split the number or a later phrase on one baseline.
function captionLines(lines: Line[], index: number) {
  const title = lines[index], h = title.height;
  const parts = [title];
  let last = title, right = title.x + title.width;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i];
    const dy = middle(line) - middle(last);
    if (dy > h * 1.5) break;
    // A symbol can increase either line's bounds while the margin
    // and leading still agree across the wrap.
    const wrap = Math.abs(line.x - title.x) < h * 0.25 && dy < h * 1.25 &&
      (/^(?:\p{Ll}|\d)/u.test(line.text) && endsMidSentence(last.text) || /^\([A-Z]\)/u.test(line.text));
    if (Math.abs(line.height - h) > h * (wrap ? 0.36 : 0.12)) continue;
    if (dy < h * 0.4) {
      if (Math.abs(line.x - last.x - last.width) > h * 1.5) continue;
    } else if (Math.abs(line.x - title.x) > h &&
        Math.abs(line.x + line.width / 2 - (title.x + right) / 2) > h) continue;
    if (CAPTION.test(line.text)) break;
    // A detached figure number can end in a full stop. After a complete
    // description, require tight leading or an explicit panel continuation.
    if (dy > h * 1.1 && !endsMidSentence(last.text) && !/^\([A-Z]\)/u.test(line.text) &&
        !/^(?:fig(?:ure)?\.?|plate)\s*\d+(?:\.\d+)*\.$/iu.test(last.text)) break;
    parts.push(line);
    right = Math.max(right, line.x + line.width);
    last = line;
  }
  return parts;
}

// Keep a list of short lines at a common margin audible. A diagram
// can have longer callouts mixed with much smaller labels. Measure the
// spread across the whole group, including turned axes and stacked words.
function distributedLabels(labels: Line[], h: number, gap: number) {
  let minX = Infinity, maxX = 0, small = 0;
  for (const line of labels) {
    minX = Math.min(minX, line.x);
    maxX = Math.max(maxX, line.x);
    if (Math.min(line.height, line.width) <= h * 1.04) small++;
  }
  const spread = labels[0].y - labels.at(-1)!.y;
  if (labels.length === 2) {
    return small === 2 && maxX - minX > h * 6 && gap > h * 2 &&
      labels.every(l => l.width < h * 4) && Math.abs(spread) < h * 0.5;
  }
  if (small < labels.length * 0.5 && labels.length < 6) return false;
  return (maxX - minX > h * 5 && (spread >= h * 2 || gap >= h * 5)) ||
    (small === labels.length && spread > labels.length * h * 2);
}

function labelSize(line: Line, h: number, width: number, report: boolean) {
  // Very small legends can span an entire graph. A long ordinary line
  // in the caption's type needs the preceding evidence of a numeric grid.
  if (line.height < h * 0.75) return line.width <= width * 0.4;
  if (line.height < h * 0.95 || (report && line.height <= h * 1.1)) return line.width <= width * 0.31;
  if (line.height <= h * 1.06) return line.width <= width * 0.24;
  // PDFKit may give a rotated label or several tightly set words a
  // taller box. Never take an ordinary full line of body type with it.
  return line.width < h * 6 && line.height <= h * 1.55 && line.text.length <= 18;
}

// A few tightly wrapped lines can form the legend inside the frame.
// Require smaller type, a common inset and a clear gap above the legend.
function insetLegend(labels: Line[], title: Line, above?: Line) {
  if (labels.length < 2 || labels.length > 4) return false;
  const first = labels.at(-1)!, h = title.height;
  if (title.y - labels[0].y > 2 * h || (above && first.y - above.y < h * 4) ||
      first.x < title.x || first.x - title.x > h * 2 || first.width < h * 15) return false;
  return labels.every((line, i) => line.height < h * 0.9 && Math.abs(line.x - first.x) < h * 0.3 &&
    (!i || (labels[i - 1].y - line.y > h * 0.6 && labels[i - 1].y - line.y <= h)));
}

// Scan back within the caption's column. Keep simultaneous lines from
// adjacent prose out of the group, and stop at the preceding table.
function panelLabels(lines: Line[], index: number, parts: Line[], width: number, grouped: Set<Line>) {
  const title = lines[index], h = title.height;
  const right = title.x >= width / 2;
  const left = title.x < width * 0.18 && parts.every(l => l.x + l.width <= width / 2);
  const labels: Line[] = [];
  const letters = new Set<string>();
  let numbers = 0, charts = 0;
  let above: Line | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const line = lines[i];
    if ((right && line.x + line.width <= title.x) || (left && line.x >= width / 2)) continue;
    above = line;
    if (grouped.has(line) || line.diagramCaption || !line.height || line.marginHeading !== undefined) break;
    if (tableLabel(line.text)) return;
    if (CAPTION.test(line.text)) break;
    const gap = (labels.at(-1)?.y ?? title.y) - line.y;
    if (line.y < h * 5 && (line.height >= h || /^\d+$/u.test(line.text))) break;
    if (gap > h * 5 && line.height >= h * 0.95 && line.height < h * 1.2 && labels.length &&
        ((letters.has('A') && line.text.length > 1 && line.width >= h * 3) ||
          (numbers === 0 && !letters.size && labels.every(l => l.height < h * 0.95)))) break;
    if (/^(?:[A-Z]|I{2,3}|IV|VI{1,3})$/u.test(line.text) && line.height <= h * 1.5) letters.add(line.text);
    else if (/^[\d .−–-]+°?$/u.test(line.text) && line.height <= h * 2.5) numbers++;
    else if (/^chart\s+\d+$/iu.test(line.text)) charts++;
    else {
      const axis = line.width < h && line.height > 2 * h;
      const compact = line.height >= h * 1.4 && line.height <= h * 2 &&
        line.width < width * 0.26 && line.width < line.text.length * h * 0.4;
      const abbreviation = /^(?:[A-Za-z]{1,5}\.\s*){2,3}$/u.test(line.text) ||
        (line.height < h * 1.05 && /^[A-Za-z]{1,5}\.$/u.test(line.text));
      const wideLegend = labels.length > 0 && labels.length < 4 && line.height < h * 0.9 &&
        line.width < width * 0.4 && gap < h && Math.abs(line.x - labels.at(-1)!.x) < h * 0.3;
      const scale = (numbers >= 6 || letters.size >= 2) && line.width < h * 3 && line.text.length <= 5;
      if (!axis && !compact && !scale && !wideLegend && !labelSize(line, h, width, numbers >= 6)) break;
      if (!abbreviation && /[.!?。]$/u.test(line.text) && line.height > h * 0.8) break;
    }
    labels.push(line);
    above = undefined;
  }
  if (!labels.length) return;
  if (insetLegend(labels, title, above)) return labels.reverse();
  const gap = title.y - labels[0].y;
  if (gap > h * 24) return;
  if (labels.length === 1) {
    const [label] = labels;
    if (gap > h * 8 && label.x > title.x + h * 2 && label.x + label.width < title.x + title.width &&
        label.height < h * 0.8 && label.width < h * 3 && /^\p{L}+$/u.test(label.text)) return labels;
    return;
  }
  const caption = parts.map(line => line.text).join(' ');
  // Some fonts map parentheses to private-use characters.
  const keyed = /[(\p{Co}]A[)\p{Co}].*[(\p{Co}]B[)\p{Co}]|\(A[-–][B-Z]\)/u.test(caption);
  const pair = (letters.has('A') && letters.has('B')) ||
    (letters.has('I') && letters.has('II') && letters.has('III')) ||
    [...letters].filter(letter => caption.includes('(' + letter + ')')).length >= 2;
  const grid = charts >= 4 && charts === labels.length && /\bcharts?\b/iu.test(caption);
  const spread = labels[0].y - labels.at(-1)!.y;
  if (!pair && !distributedLabels(labels, h, gap) && !(spread >= h * 4 && (grid || keyed || numbers >= 6))) return;
  return labels.reverse();
}

export function markFigures(lines: Line[], width: number) {
  const grouped = new Set<Line>();
  for (const [index, title] of lines.entries()) {
    if (!title.height || title.diagramCaption || !figureTitle(title.text)) continue;
    const parts = captionLines(lines, index);
    for (const part of parts) part.diagramCaption = true;
    const labels = panelLabels(lines, index, parts, width, grouped);
    if (!labels) continue;
    title.panelLabels = labels;
    for (const label of labels) grouped.add(label);
  }
  return grouped;
}

// A chart in the right column can extend into the gutter while the left
// column wraps around it. Require the caption, repeated rows of small
// labels and uninterrupted prose beside them before separating the chart.
export function sideDiagrams(rows: Line[][], width: number) {
  const diagrams = new Map<Line, Line[]>();
  const claimed = new Set<Line>();
  for (const [i, row] of rows.entries()) {
    for (const title of row) {
      // A narrow chart nested in the right column can sit beside
      // continuing prose. Bound it where the full column resumes.
      if (title.x > width * 0.67 && title.width < width * 0.25 && title.height &&
          /^fig(?:ure)?\.?\s*\d/iu.test(title.text)) {
        const labels: Line[][] = [];
        let prose = 0;
        for (let j = i - 1; j >= 0; j--) {
          const above = rows[j];
          if (middle(rows[j + 1][0]) - middle(above[0]) > title.height * 3) break;
          const right = above.filter(l => l.x + l.width > title.x);
          if (right.some(l => l.x < title.x - title.height || l.width > width * 0.12 ||
              l.height > title.height * 1.5 || l.text.length > 20 || CAPTION.test(l.text) || claimed.has(l))) break;
          if (above.some(l => l.x > width * 0.45 && l.width > width * 0.15 &&
              l.x + l.width <= title.x && l.text.length >= 20 && l.height > title.height)) prose++;
          if (right.length) labels.push(right);
        }
        if (prose >= 4 && labels.length >= 4) {
          const cells = labels.reverse().flat();
          for (const cell of cells) claimed.add(cell);
          diagrams.set(title, cells);
        }
        continue;
      }
      if (claimed.has(title) || !/^[图圖](?:\s|\d)/u.test(title.text) || !title.height ||
          title.x < width * 0.3 || title.x >= width * 0.5) continue;
      const left = title.x - title.height;
      let last = middle(title), wideRows = 0, beside = 0;
      const labels: Line[][] = [];
      for (let j = i - 1; j >= 0; j--) {
        const cells = rows[j].filter(l => l.x >= left);
        if (last - middle(rows[j][0]) > title.height * 3) break;
        if (rows[j].some(l => l.x + l.width <= left && l.width > width * 0.18)) beside++;
        if (!cells.length) continue;
        if (cells.some(l => claimed.has(l) || l.height > title.height * 0.8 || l.width > width * 0.12 ||
            l.text.length > 12 || /[。！？]$/u.test(l.text))) break;
        if (cells.length >= 3 && cells.at(-1)!.x - cells[0].x > width * 0.2) wideRows++;
        labels.push(cells);
        last = middle(cells[0]);
      }
      if (wideRows < 2 || beside < 2) continue;
      const cells = labels.reverse().flat();
      for (const cell of cells) claimed.add(cell);
      claimed.add(title);
      diagrams.set(title, cells);
    }
  }
  return diagrams;
}

// A centred table title can sit in the right column while its row labels
// extend well into the left. Look for the two short header cells, repeated
// row starts and a separate stack of prose ending at that new margin.
// Only set the order here. A missing table number leaves speech uncertain.
export function markWideTables(rows: Line[][], width: number) {
  for (const [i, row] of rows.entries()) {
    const title = row.find(l => /^表\s+\p{Script=Han}/u.test(l.text) && l.x >= width * 0.48);
    if (!title) continue;
    const header = rows.slice(i + 1, i + 4).find(r =>
      r.some(l => l.x >= width * 0.3 && l.x < width * 0.4 && l.width < width * 0.12) &&
      r.some(l => l.x > width * 0.55 && l.width < width * 0.12));
    if (!header || middle(header[0]) - middle(title) > title.height * 2) continue;
    const margin = header.find(l => l.x >= width * 0.3)!.x;
    let beside = 0, aligned = 0, last = middle(title);
    const cells: Line[] = [];
    for (let j = i + 1; j < rows.length; j++) {
      const next = rows[j];
      if (middle(next[0]) - last > title.height * 2.5 ||
          next.some(l => l.x < margin - title.height / 2 && l.x + l.width > margin + title.height)) break;
      for (const line of next) {
        if (line.x + line.width <= margin) {
          if (line.width > width * 0.12) beside++;
        } else {
          if (Math.abs(line.x - margin) <= title.height / 2) aligned++;
          cells.push(line);
          last = middle(line);
        }
      }
    }
    if (beside < 3 || aligned < 3) continue;
    title.tableText = true;
    for (const cell of cells) {
      cell.column = 'right';
      cell.tableText = true;
    }
  }
}
