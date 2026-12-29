import type { PdfLine, PdfPage, PdfSource } from './pdf';

// The displayed rectangles remain authoritative for gestures. Estimate
// margins, columns and paragraph breaks with the text baseline upright.
function uprightPage(page: PdfPage): PdfPage {
  if (!page.textRotation) return page;
  const { textRotation, width, height, ...rest } = page;
  const lines = page.lines.map(line => {
    const right = line.x + line.width, bottom = line.y + line.height;
    if (textRotation === 180) return { ...line, x: width - right, y: height - bottom };
    const x = textRotation === 90 ? line.y : height - bottom;
    const y = textRotation === 90 ? width - right : line.x;
    return { ...line, x, y, width: line.height, height: line.width };
  });
  const size = textRotation === 180 ? { width, height } : { width: height, height: width };
  return { ...rest, ...size, lines };
}

export function uprightSource(source: PdfSource): PdfSource {
  const pages = source.pages.map(uprightPage);
  if (pages.every((page, i) => page === source.pages[i])) return source;
  const outline = source.outline.map(entry => {
    const page: PdfPage | undefined = source.pages[entry.page];
    if (!page?.textRotation || entry.y === undefined) return entry;
    // After a quarter turn the displayed y measures distance along
    // the line. It cannot identify the closest baseline.
    return { ...entry, y: page.textRotation === 180 ? page.height - entry.y : undefined };
  });
  return { ...source, pages, outline };
}

export interface Line extends PdfLine {
  page: number;
  text: string;
  byline?: boolean;
  diagramCaption?: boolean;
  tableText?: boolean;
  /** Physical labels belonging to the panels described by this caption. */
  panelLabels?: Line[];
  /** Source start of the caption line immediately above this continuation. */
  captionAfter?: number;
  marginHeading?: number;
  column: 'left' | 'middle' | 'right' | 'full';
}

// Some figures embed nonprinting encoded elements in boxes measured in
// millionths of a point. A selection can include a visible letter too.
// Require both the complete payload and physically implausible density.
const ENCODED = /<([a-z][\w.-]*) [\w.-]+="[a-z0-9+/=]+">[a-z0-9+/=]{256,}<\/\1>/giu;

function visibleIntervals(line: PdfLine, text: string): PdfLine | PdfLine[] {
  const { start, end, width, height } = line;
  if (end - start < 256 || !(width > 0 && height > 0) || Math.max(width, height) >= (end - start) * 0.01) {
    return line;
  }
  const parts: PdfLine[] = [];
  let from = start;
  function keep(to: number) {
    if (from >= to) return;
    const citations = line.citations?.filter(r => r.start >= from && r.end <= to);
    parts.push({ ...line, start: from, end: to, citations });
  }
  for (const match of text.slice(start, end).matchAll(ENCODED)) {
    keep(start + match.index);
    from = start + match.index + match[0].length;
  }
  if (from === start) return line;
  keep(end);
  return parts;
}

function physicalLines(page: PdfPage): PdfLine[] {
  if (page.lines.length) {
    // Several PDFKit selections can cover the same characters. Claim
    // each offset once, even when a suffix arrived first (#638).
    const unique: PdfLine[] = [];
    let end = 0;
    const lines = page.lines.flatMap(line => visibleIntervals(line, page.text));
    for (const line of lines.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (line.end <= end) continue;
      unique.push(line.start >= end ? line : {
        ...line, start: end, citations: line.citations?.filter(range => range.start >= end),
      });
      end = line.end;
    }
    return unique;
  }
  if (page.allTextClipped === true) return [];
  // A text layer with no usable bounds can still be read in source order.
  // Zero height distinguishes this case from a measured line in the margins.
  const lines: PdfLine[] = [];
  for (const part of page.text.matchAll(/[^\r\n]+/g)) {
    lines.push({
      start: part.index, end: part.index + part[0].length,
      x: 0, y: lines.length, width: page.width, height: 0,
    });
  }
  return lines;
}

export function pageLines(page: PdfPage, index: number, titles?: Set<string>): Line[] {
  const lines: Line[] = [];
  for (const line of physicalLines(page)) {
    const raw = page.text.slice(line.start, line.end);
    const text = raw.trim();
    if (!text) continue;
    const start = line.start + raw.length - raw.trimStart().length;
    lines.push({ ...line, page: index, start, end: start + text.length, text, column: 'full' });
  }
  lines.sort((a, b) => middle(a) - middle(b) || a.x - b.x || a.start - b.start);
  if (titles?.size) markMarginHeadings(lines, page.width, titles);
  return lines;
}

// Compare the printed words with the outline only. The trademark and
// original punctuation stay in Reading and in selectable source ranges.
function numberedTitleText(text: string) {
  return text.replace(/[\s™]+/gu, '').replace(/&#x201[0-3];|[‐‑‒–]/gu, '-');
}

// Retain every component of the number. A final stop or vertical bar
// before the title can appear in only one of the two text sources.
export function numberedHeadingKey(text: string) {
  const parts = /^(\d+(?:\.\d+)*)\.?(?:\s*\|\s*|\s+)(.+)$/u.exec(text);
  if (!parts || !/\p{L}/u.test(parts[2])) return;
  const words = numberedTitleText(parts[2]);
  return parts[1] + ' ' + words;
}

// A narrow stack of numbered headings can look like a separate column.
// Require the whole title in the page outline, including the number, and
// a body column beside the stack. A running head stands above both.
function markMarginHeadings(lines: Line[], width: number, titles: Set<string>) {
  const body = lines.filter(l => l.x >= width * 0.25 && l.x < width * 0.42 && l.width > width * 0.25);
  const wide = body.filter(l => l.width > width * 0.45);
  if (wide.length < 2) return;
  const edge = dominantMargin(wide, width);
  const left = lines.filter(l => l.x + l.width <= edge);
  const key = (text: string) => numberedTitleText(text).normalize('NFKC').toLowerCase();
  const labels = Array.from(titles, key);
  for (const [i, first] of left.entries()) {
    if (!/^\d+(?:\.\d+)*\.?(?:\s|$)/u.test(first.text) || first.x > width * 0.2 || !first.height) continue;
    let text = '';
    for (let j = i; j < left.length; j++) {
      const line = left[j];
      if (j > i && middle(line) - middle(left[j - 1]) > first.height * 1.8) break;
      text += key(line.text);
      if (!labels.some(title => title.startsWith(text))) break;
      if (!labels.includes(text) || !/\p{L}/u.test(text)) continue;
      if (body.some(l => Math.abs(l.x - edge) < width * 0.05 && middle(l) >= middle(first) - first.height &&
          middle(l) <= middle(line) + first.height * 2.8)) {
        for (let k = i; k <= j; k++) left[k].marginHeading = first.start;
      }
      break;
    }
  }
}

export function middle(line: PdfLine): number {
  return line.y + line.height / 2;
}

// Project the left column onto the vertical axis. The right column must
// overlap that interval, even when no individual lines share a baseline.
// A spanning title contributes no evidence for either column.
function gutter(lines: Line[], width: number): number | undefined {
  const left = lines.filter(line => line.x < width * 0.35 && line.x + line.width < width * 0.8);
  if (!left.length) return;
  const top = middle(left[0]);
  const bottom = middle(left[left.length - 1]);
  const minEnd = left.reduce((end, line) => Math.min(end, line.x + line.width), width);
  const starts: Line[] = [];
  for (const line of lines) {
    if (line.x < width * 0.3 || line.x > width * 0.8 || line.x < minEnd + width * 0.01) continue;
    const y = middle(line);
    if (top - line.height <= y && y <= bottom + line.height) starts.push(line);
  }
  if (!starts.length) return;
  // A narrow sidebar can start well beyond two thirds of the page. Find
  // the most consistent margin, allowing for indents. Prefer lines of text
  // over scattered byline fragments and short cells in a selectable table.
  const long = starts.filter(line => line.width >= width * 0.15);
  const margin = dominantMargin(long.length >= 2 ? long : starts, width);
  // An indented text block can have a few isolated headings in the
  // left margin. A sidebar needs consecutive lines of its own.
  if (margin < width * 0.4 &&
      lines.filter(l => l.width > width * 0.5 && Math.abs(l.x - margin) < width * 0.04).length >= 3) {
    const side = left.filter(l => l.x + l.width < margin && l.width >= width * 0.05);
    if (!side.some((l, i) => i > 0 && middle(l) > middle(side[i - 1]) + l.height * 0.5 &&
        middle(l) - middle(side[i - 1]) < l.height * 2.2)) return;
  }
  let best = margin;
  if (margin > width * 0.6) {
    // Text wrapped around a portrait can outnumber the full lines
    // above and below it. Look for a shared outer edge and a clear
    // central gutter before moving the start of the right column.
    const outer = long.filter(l => Math.abs(l.x - margin) < width * 0.03)
      .reduce((end, l) => Math.max(end, l.x + l.width), 0);
    const full = long.filter(l => l.x >= width * 0.49 && l.x < width * 0.56 &&
      Math.abs(l.x + l.width - outer) < width * 0.02);
    const edge = dominantMargin(full, width);
    const facing = left.filter(l => l.x + l.width > width * 0.41 && l.x + l.width <= edge - width * 0.01);
    if (full.length >= 3 && facing.length >= 3 &&
        long.some(l => Math.abs(l.x - margin) < width * 0.03 &&
          middle(l) > middle(facing[0]) && middle(l) < middle(facing.at(-1)!)) &&
        !left.some(l => l.x + l.width > edge && l.x + l.width < margin)) best = edge;
  }
  // Short index terms and numbered Contents entries can hang outside
  // a stack of indented lines. Check that the earlier edge is clear.
  const numbered = starts.filter(l => l.x >= width * 0.48 && l.x < best && best - l.x <= width * 0.06 &&
    /^[1-9]\d{0,2}[.)]\d?(?:$|\s.*[a-z]{2})/i.test(l.text)).length >= 3;
  const terms = starts.filter(l => l.x < best - width * 0.01 && (
    (best - l.x <= width * 0.03 && l.width < width * 0.15 && /[a-z]{2}/i.test(l.text)) ||
    (numbered && best - l.x <= width * 0.06 && l.x >= width * 0.48 && /^(?:\d+[.)]|[a-z]{2})/i.test(l.text))));
  if (terms.length >= 3 && left.filter(l => l.x < width * 0.2 && l.width > width * 0.15).length >= 3) {
    const edge = terms.reduce((x, l) => Math.min(x, l.x), best);
    if (terms.filter(l => Math.abs(l.x - edge) < width * 0.005).length >= 3 &&
        !left.some(l => l.x + l.width > edge - width * 0.01 && l.x + l.width < best)) best = edge;
  }
  // Some bibliographies hang bare numbers beside their entries. Require
  // repeated labels on the same baseline as text at the established edge.
  const labels: Line[] = [];
  for (const [i, line] of starts.entries()) {
    if (line.x >= margin || margin - line.x > width * 0.03) continue;
    if (/^\d+[.)]$/u.test(line.text)) best = Math.min(best, line.x);
    const next = starts[i + 1];
    if (/^\d{1,3}$/u.test(line.text) && next && Math.abs(next.x - margin) <= width * 0.01 &&
        Math.abs(middle(line) - middle(next)) < line.height * 0.4 &&
        next.x >= line.x + line.width - 1 && next.x - line.x - line.width < line.height &&
        /[a-z]{2}/i.test(next.text)) labels.push(line);
  }
  if (labels.length >= 2) for (const label of labels) best = Math.min(best, label.x);
  return best - width * 0.01;
}

function dominantMargin(lines: Line[], width: number) {
  const candidates = lines.map(line => line.x).sort((a, b) => a - b);
  let best = 0, count = 0;
  const tolerance = lines.some(l => /\p{Script=Han}/u.test(l.text)) ? 0.065 : 0.03;
  for (let i = 0, end = 0; i < candidates.length; i++) {
    while (end < candidates.length && candidates[end] - candidates[i] <= width * tolerance) end++;
    if (end - i > count) {
      count = end - i;
      best = candidates[i];
    }
  }
  return best;
}

// A second gutter needs independent support from three stacks of long
// lines at recurring margins. Short justified fragments do not vote.
function threeColumns(lines: Line[], width: number, minimum = 3): number[] | undefined {
  const substantial = lines.filter(line => line.width >= width * 0.16 && line.width < width * 0.32);
  const groups = [[0, 0.2], [0.3, 0.45], [0.58, 0.76]].map(([min, max]) => {
    const band = substantial.filter(line => line.x >= width * min && line.x < width * max);
    const margin = dominantMargin(band, width);
    return band.filter(line => Math.abs(line.x - margin) <= width * 0.03);
  });
  if (groups.some(group => group.length < minimum)) return;
  const top = Math.max(...groups.map(group => middle(group[0])));
  const bottom = Math.min(...groups.map(group => middle(group[group.length - 1])));
  if (top >= bottom) return;
  const cuts = groups.slice(1).map(group => dominantMargin(group, width) - width * 0.01);
  if (cuts.some((cut, i) => groups[i].filter(l => l.x + l.width <= cut).length < minimum)) return;
  return cuts;
}

function adjacentFragments(a: Line, b: Line, width: number, next?: Line) {
  const height = Math.min(a.height, b.height);
  const gap = b.x - (a.x + a.width);
  const hanging = next && /^\d{1,3}[.)]\s/u.test(a.text) && a.width > width * 0.35 &&
    b.width < width * 0.1 && /^\p{Ll}/u.test(b.text) && /^\p{Ll}/u.test(next.text) &&
    next.x > a.x && next.x - a.x < height * 1.5 && next.y - a.y > height * 0.5 && next.y - a.y < height * 1.5;
  // Cap the gap independently of height. An oversized line box can
  // otherwise bridge a real column gutter.
  const limit = hanging ? Math.min(height * 0.65, width * 0.025) : Math.min(height / 2, width * 0.012);
  return a.column === b.column && gap >= -1 && gap <= limit &&
    Math.max(a.height, b.height) < height * 1.35 && Math.abs(middle(a) - middle(b)) < height * 0.4 &&
    /[a-z]{2}/i.test(a.text) && /[a-z]{2}/i.test(b.text);
}

/** Lines that span the gutter divide the page into independent pairs of columns. */
export function readingOrder(lines: Line[], width: number, table?: Set<Line>): Line[] {
  if (lines.some(l => l.marginHeading !== undefined)) {
    const headings = new Map<number, Line[]>();
    for (const line of lines) {
      if (line.marginHeading === undefined) continue;
      const group = headings.get(line.marginHeading) ?? [];
      group.push(line);
      headings.set(line.marginHeading, group);
    }
    const ordered = readingOrder(lines.filter(l => l.marginHeading === undefined), width, table);
    for (const group of headings.values()) {
      const first = group[0];
      const at = ordered.findIndex(l => middle(l) >= middle(first) - first.height * 0.6);
      ordered.splice(at < 0 ? ordered.length : at, 0, ...group);
    }
    return ordered;
  }
  // A font change can give the rest of a printed line a new left edge.
  // Count the combined width when looking for gutters, then restore the
  // individual ranges so taps and selections still use the page offsets.
  const joined: Line[] = [];
  const fragments = new Map<Line, Line[]>();
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    const first = lines[i];
    while (i + 1 < lines.length && !table?.has(lines[i]) && !table?.has(lines[i + 1]) &&
        adjacentFragments(lines[i], lines[i + 1], width, lines[i + 2])) i++;
    if (i === start) joined.push(first);
    else {
      const group = { ...first, width: lines[i].x + lines[i].width - first.x };
      fragments.set(group, lines.slice(start, i + 1));
      joined.push(group);
    }
  }
  const ordered = orderColumns(joined, width, table);
  const result = !fragments.size ? ordered : ordered.flatMap(line => {
    const parts = fragments.get(line);
    if (!parts) return [line];
    for (const part of parts) part.column = line.column;
    return parts;
  });
  // Taller inline selections can sort after their own word end. A
  // detached label beside a narrow inset can cause the same inversion.
  for (let i = 0; i + 2 < result.length; i++) {
    const end = result[i];
    // Two Unicode letters and the hyphen occupy at most five UTF-16 units.
    if (!end.height || !/\p{L}{2}[-‐]$/u.test(end.text.slice(-5)) || table?.has(end)) continue;
    let j = i + 1;
    while (j < result.length && result[j].x + result[j].width <= end.x + 1 &&
        (result[j].column === end.column || result[j].column === 'full') && !table?.has(result[j])) j++;
    const next = result[j];
    if (!next || j === i + 1 || (next.column !== end.column && next.column !== 'full') || !/^\p{Ll}/u.test(next.text) ||
        Math.abs(next.x + next.width - end.x - end.width) > end.height ||
        next.y - end.y < end.height * 0.5 || next.y - end.y > end.height * 1.8) continue;
    const between = result.slice(i + 1, j);
    const inline = between.every(l => Math.abs(middle(l) - middle(end)) < end.height * 0.5);
    const label = between.length === 1 && between[0].height < end.height && between[0].width < end.width &&
      Math.abs(between[0].y - next.y) < end.height * 0.4 && Math.abs(end.x - next.x) < end.height * 0.5;
    if (inline || label) {
      end.column = next.column;
      result.splice(i, j - i, ...between, end);
      i = j - 1;
    }
  }
  return result;
}

const FIGURE = /^fig(?:ure)?\.?\s*\d/iu;

// A single caption can run across two columns. A split word and
// matching first and last baselines establish the whole caption band.
function pairedCaption(lines: Line[], start: number, width: number) {
  const first = lines[start], next = lines[start + 1];
  if (start && middle(first) - middle(lines[start - 1]) < first.height * 1.8) return;
  if (!next || first.x > width * 0.2 || first.width < width * 0.3 || first.x + first.width > next.x ||
      next.x < width * 0.45 || next.width < width * 0.3 || !/^\p{Ll}/u.test(next.text) ||
      Math.abs(middle(first) - middle(next)) > first.height * 0.4) return;
  const left = [first], right = [next];
  let end = start + 2;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (middle(line) - middle(lines[end - 1]) > first.height * 1.7 || FIGURE.test(line.text)) break;
    if (line.x >= next.x - first.height) right.push(line);
    else if (line.x + line.width <= next.x) left.push(line);
    else return;
  }
  if (left.length < 2 || right.length < 2 || !/\p{L}[-‐]$/u.test(left.at(-1)!.text) ||
      Math.abs(middle(left.at(-1)!) - middle(right.at(-1)!)) > first.height * 0.5) return;
  return { end, columns: [left, right] };
}

// Three plots may have a narrower gap between their captions than
// ordinary text columns. Use the labels themselves as the margins,
// stopping at a gap, a spanning line or the next caption.
function captionStrip(lines: Line[], start: number, width: number) {
  const titles = lines.slice(start, start + 3);
  if (titles.length !== 3 || titles[0].x > width * 0.2 || titles[2].x < width * 0.58 ||
      titles.some((l, i) => !FIGURE.test(l.text) ||
        Math.abs(middle(l) - middle(titles[0])) > l.height * 0.4 ||
        l.width < width * 0.15 || (i && titles[i - 1].x + titles[i - 1].width >= l.x))) return;
  const columns = titles.map(l => [l]);
  let end = start + 3;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (/^(?:fig(?:ure)?|table)\.?\s*\d/iu.test(line.text)) break;
    let i = titles.length - 1;
    while (i >= 0 && line.x < titles[i].x - 1) i--;
    if (i < 0 || (i < 2 && line.x + line.width >= titles[i + 1].x)) break;
    const prev = columns[i].at(-1)!;
    if (middle(line) - middle(prev) > prev.height * 1.8) break;
    columns[i].push(line);
  }
  if (columns.some(col => col.length < 2)) return;
  return { end, columns };
}

function orderColumns(lines: Line[], width: number, table?: Set<Line>): Line[] {
  let start = 0;
  const sections: Line[][] = [];
  for (const [i, line] of lines.entries()) {
    if (i < start || !FIGURE.test(line.text)) continue;
    const strip = captionStrip(lines, i, width) ?? pairedCaption(lines, i, width);
    if (!strip) continue;
    sections.push(orderSections(lines.slice(start, i), width, table));
    for (const [j, column] of strip.columns.entries()) {
      for (const part of column) {
        part.column = j === 0 ? 'left' : j === strip.columns.length - 1 ? 'right' : 'middle';
        if (line.diagramCaption) part.diagramCaption = true;
      }
      sections.push(column);
    }
    start = strip.end;
  }
  if (!start) return orderSections(lines, width, table);
  sections.push(orderSections(lines.slice(start), width, table));
  return sections.flat();
}

function orderSections(lines: Line[], width: number, table?: Set<Line>): Line[] {
  // A bibliography can restart both columns below a clear gap even if
  // their margins don't change. The right column may begin a fraction
  // of a line above the heading on the left.
  const heading = lines.findIndex(l => l.x < width * 0.25 && /^(?:references|bibliography)$/iu.test(l.text));
  if (heading > 0) {
    const title = lines[heading];
    let start = heading;
    while (start && middle(title) - middle(lines[start - 1]) < title.height * 0.65) start--;
    const prev = lines[start - 1];
    if (prev && middle(title) - middle(prev) > (prev.height + title.height) * 1.2) {
      const below = lines.slice(start).filter(l => l !== title);
      const columns = below.filter(l => l.height < prev.height && l.width > width * 0.2);
      if (columns.filter(l => l.x + l.width <= width * 0.51).length >= 2 &&
          columns.filter(l => l.x >= width * 0.49).length >= 2) {
        return [...orderBands(lines.slice(0, start), width, table), title, ...orderBands(below, width, table)];
      }
    }
  }
  return orderBands(lines, width, table);
}

function orderBands(lines: Line[], width: number, table?: Set<Line>): Line[] {
  // A paper may switch from a narrow author column to two equal text
  // columns below the abstract. Re-estimate only across a clear gap.
  const bands: Line[][] = [];
  // Work upwards so a short paragraph after a modest gap stays with
  // the preceding columns. A new pair needs three lines on each side.
  let end = lines.length, count = 0;
  for (let i = lines.length - 1; i > 0; i--) {
    const prev = lines[i - 1], next = lines[i];
    // Measure the gap in both type sizes. A change to smaller print
    // can separate a compact author section from wider body columns.
    const height = (prev.height + next.height) / 2;
    if (next.width >= width * 0.15) count++;
    if (!next.height || next.y - prev.y <= height * (count >= 6 ? 2.1 : 3.5)) continue;
    bands.push(lines.slice(i, end));
    end = i;
    count = 0;
  }
  if (!bands.length) return orderBand(lines, width, table);
  bands.push(lines.slice(0, end));
  bands.reverse();
  const cuts = new Map<Line[], number[]>();
  const prose = lines.filter(l => !table?.has(l));
  const overall = gutter(prose, width);
  let interrupted = false;
  const margins = bands.map(band => {
    const substantial = band.filter(l => !table?.has(l) && l.width >= width * 0.15);
    // Two overlapping lines per column suffice within a separated
    // band when another band independently establishes a different margin.
    const three = threeColumns(substantial, width, 2);
    if (three) {
      cuts.set(band, three);
      return three[0];
    }
    const edge = gutter(substantial, width);
    if (!edge) return;
    const left = substantial.filter(l => l.x + l.width <= edge);
    const right = substantial.filter(l => l.x >= edge);
    if (left.length < 3 || right.length < 3) return;
    // An isolated caption or the labels in a figure may have no
    // counterpart across the page. Reassess the two prose columns if
    // those labels would put the page-wide cut through either stack.
    if (band !== bands[0] && middle(left[0]) < middle(right.at(-1)!) && middle(right[0]) < middle(left.at(-1)!) &&
        (!overall || left.filter(l => l.x + l.width > overall).length >= 3 ||
          right.filter(l => l.x < overall - width * 0.05).length >= 3)) interrupted = true;
    return edge;
  }).filter((edge): edge is number => edge !== undefined);
  if (interrupted || margins.some(edge => Math.abs(edge - margins[0]) > width * 0.07)) {
    return bands.flatMap(band => orderBand(band, width, table, cuts.get(band)));
  }
  return orderBand(lines, width, table);
}

// Short chart labels and a narrower continuation can outvote a real
// margin. Look for overlapping stacks of Han text at both page margins
// before letting those fragments move the central gutter.
function pairedGutter(lines: Line[], width: number): number | undefined {
  const left: Line[] = [], right: Line[] = [];
  for (const line of lines) {
    if (!/\p{Script=Han}/u.test(line.text)) continue;
    if (line.x < width * 0.18 && line.x + line.width <= width * 0.54) left.push(line);
    if (line.x >= width * 0.49 && line.x < width * 0.56) right.push(line);
  }
  if (left.length < 3 || right.length < 3 || left.length + right.length < lines.length / 2 ||
      middle(left[0]) >= middle(right.at(-1)!) || middle(right[0]) >= middle(left.at(-1)!)) return;
  const split = dominantMargin(right, width) - width * 0.01;
  if (left.filter(l => l.x + l.width <= split).length >= 3) return split;
}

function overlappingStacks(...stacks: Line[][]) {
  if (stacks.some(stack => stack.length < 3)) return false;
  const top = Math.max(...stacks.map(stack => stack[0].y));
  const bottom = Math.min(...stacks.map(stack => stack.at(-1)!.y + stack.at(-1)!.height));
  return stacks.every(stack => stack.filter(l => middle(l) >= top && middle(l) <= bottom).length >= 3);
}

function smallerType(side: Line[], body: Line[]) {
  const typical = (lines: Line[]) => lines.map(l => l.height).sort((a, b) => a - b)[Math.floor(lines.length / 2)];
  return typical(side) < typical(body) * 0.9;
}

// A narrow left sidebar can share a page with one or two text columns.
// Their title and byline often begin at the same margin as the abstract.
function leftSidebar(lines: Line[], width: number, split?: number) {
  const paired = split && split >= width * 0.53 && split <= width * 0.68;
  const body = lines.filter(l => l.x >= width * 0.2 && l.x < width * 0.3 &&
    (paired ? l.width >= width * 0.2 && l.x + l.width <= split : l.width >= width * 0.5));
  if (body.length < 3) return;
  const edge = dominantMargin(body, width) - width * 0.01;
  const side = lines.filter(l => l.width >= width * 0.05 && l.x + l.width <= edge &&
    /[a-z]{2}/i.test(l.text));
  if (side.length < 4) return;
  let cuts: number[] | undefined;
  if (paired) {
    // An inset can also indent the top of the right column.
    const right = lines.filter(l => l.x >= split - width * 0.03 && l.width >= width * 0.2);
    if (!overlappingStacks(side, body, right)) return;
    const outer = right.reduce((x, l) => Math.min(x, l.x), width);
    const boundary = outer < split && right.filter(l => l.x <= outer + width * 0.01).length >= 3
      ? outer - width * 0.01 : split;
    cuts = [edge, boundary];
  } else if (!overlappingStacks(side, body) || !smallerType(side, body) ||
      lines.filter(l => l.x >= width * 0.45 && l.width > width * 0.23).length >= 3) return;
  const first = side.find((l, i) => (paired || middle(l) >= body[0].y) &&
    side[i + 1] && middle(side[i + 1]) - middle(l) < l.height * 2.5);
  if (!first) return;
  // A sidebar may begin alongside a paragraph already in progress.
  // Keep that paragraph together, stopping at the gap after the byline.
  let start = middle(first) - first.height;
  for (let i = lines.indexOf(first) - 1; i >= 0; i--) {
    const line = lines[i];
    const next = lines[i + 1];
    if (middle(next) - middle(line) > Math.min(1.1 * (next.height + line.height), next.height * 2.5)) break;
    start = Math.min(start, middle(line));
  }
  return { edge, cuts, start };
}

// An outside strip can also run to the right of both prose columns.
function rightSidebar(lines: Line[], width: number, split: number) {
  if (split < width * 0.38 || split > width * 0.5) return;
  const side = lines.filter(l => l.x >= width * 0.78 && l.width >= width * 0.05 && /[a-z]{2}/i.test(l.text));
  if (side.length < 4) return;
  const edge = dominantMargin(side, width) - width * 0.01;
  const first = lines.filter(l => l.width >= width * 0.25 && l.x + l.width <= split);
  const next = lines.filter(l => l.x >= split && l.width >= width * 0.25 && l.x + l.width <= edge);
  if (!overlappingStacks(first, next, side) || !smallerType(side, next)) return;
  return { edge, start: middle(next[0]) - next[0].height };
}

// An abstract can extend across the later gutter. The sidebar ends
// just as regular columns start, without a page-wide vertical gap.
function abstractSidebar(lines: Line[], width: number, split: number) {
  if (lines[0]?.page !== 0 || split < width * 0.4 || split > width * 0.56) return;
  const wide = lines.filter(l => l.x < width * 0.2 && l.width > width * 0.44 &&
    l.x + l.width > split + width * 0.05 && l.x + l.width < width * 0.7);
  if (wide.length < 3) return;
  const end = wide.at(-1)!;
  const side = lines.filter(l => l.x > width * 0.58 && l.width > width * 0.15 &&
    middle(l) >= wide[0].y - l.height && middle(l) <= middle(end) + l.height);
  if (!overlappingStacks(wide, side)) return;
  const edge = dominantMargin(side, width) - width * 0.01;
  if (wide.some(l => l.x + l.width >= edge)) return;
  const below = lines.filter(l => l.y > end.y && Math.abs(l.x - split) < width * 0.04 && l.width > width * 0.25);
  if (below.length < 3 || below[0].y - end.y > end.height * 8) return;
  let last = middle(end);
  for (const line of lines) {
    if (line.x >= edge && middle(line) < middle(below[0])) last = Math.max(last, middle(line));
  }
  const at = lines.find(l => middle(l) > last) ?? below[0];
  return { edge, at };
}

function orderBand(lines: Line[], width: number, table?: Set<Line>, bandCuts?: number[]): Line[] {
  const prose = table?.size ? lines.filter(line => !table.has(line)) : lines;
  const cuts = bandCuts ?? threeColumns(prose, width);
  const paired = cuts ? undefined : pairedGutter(prose, width);
  const split = cuts?.[0] ?? paired ?? gutter(prose, width);
  const sidebar = !cuts && !paired && leftSidebar(prose, width, split);
  if (sidebar) {
    const start = lines.findIndex(l => middle(l) >= sidebar.start);
    return [...lines.slice(0, start), ...orderStacks(lines.slice(start), width, sidebar.edge, table, sidebar.cuts)];
  }
  if (split === undefined) return lines;
  const abstract = !cuts && !paired && abstractSidebar(prose, width, split);
  if (abstract) {
    const at = lines.indexOf(abstract.at);
    return [...orderStacks(lines.slice(0, at), width, abstract.edge, table),
      ...orderStacks(lines.slice(at), width, split, table)];
  }
  const outside = !cuts && !paired && rightSidebar(prose, width, split);
  if (outside) {
    const start = lines.findIndex(l => middle(l) >= outside.start);
    return [...orderStacks(lines.slice(0, start), width, outside.edge, table),
      ...orderStacks(lines.slice(start), width, split, table, [split, outside.edge])];
  }
  return orderStacks(lines, width, split, table, cuts, !!paired);
}

function orderStacks(lines: Line[], width: number, split: number, table?: Set<Line>, cuts?: number[], paired = false) {
  const result: Line[] = [];
  const centre: Line[] = [];
  const right: Line[] = [];
  function flush() {
    for (const pending of centre) result.push(pending);
    centre.length = 0;
    for (const pending of right) result.push(pending);
    right.length = 0;
  }
  for (const line of lines) {
    const previous = result.at(-1);
    // A spanning line can have a separate trailing fragment on its baseline.
    if (table?.has(line)) {
      flush();
      result.push(line);
    } else if (line.x >= split && previous?.column === 'full' &&
        Math.abs(middle(line) - middle(previous)) < line.height * 0.4) {
      result.push(line);
    } else if (cuts && line.x >= split && line.x < cuts[1]) {
      // A caption spanning only columns two and three cannot interrupt
      // the first. Finish any preceding pair beside it in reading order.
      if (line.x + line.width > cuts[1]) {
        for (const pending of right) centre.push(pending);
        right.length = 0;
      }
      line.column = 'middle';
      centre.push(line);
    } else if (line.column === 'right' || line.x >= (cuts?.[1] ?? split) ||
        (!cuts && line.x >= split - width * (paired ? 0.08 : 0.05) && line.x + line.width > split + width * 0.08)) {
      line.column = 'right';
      right.push(line);
    } else if (line.x + line.width <= split) {
      line.column = 'left';
      result.push(line);
    } else if (cuts && line.x + line.width <= cuts[1]) {
      // A note spanning only the first two columns leaves the third
      // stack intact, just as a span on the right leaves the first.
      for (const pending of centre) result.push(pending);
      centre.length = 0;
      result.push(line);
    } else {
      flush();
      result.push(line);
    }
  }
  flush();
  return result;
}
