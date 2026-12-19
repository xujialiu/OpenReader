import type { PdfLine, PdfPage } from './pdf';

export interface Line extends PdfLine {
  page: number;
  text: string;
  column: 'left' | 'right' | 'full';
}

function physicalLines(page: PdfPage): PdfLine[] {
  if (page.lines.length) return page.lines;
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

export function pageLines(page: PdfPage, index: number): Line[] {
  const lines: Line[] = [];
  for (const line of physicalLines(page)) {
    const raw = page.text.slice(line.start, line.end);
    const text = raw.trim();
    if (!text) continue;
    const start = line.start + raw.length - raw.trimStart().length;
    lines.push({ ...line, page: index, start, end: start + text.length, text, column: 'full' });
  }
  return lines.sort((a, b) => middle(a) - middle(b) || a.x - b.x || a.start - b.start);
}

export function middle(line: PdfLine): number {
  return line.y + line.height / 2;
}

// A short line at the left margin tells us little about the gutter. Look for
// repeated right-column starts next to text on the left, allowing staggered
// baselines. A full-width title above the columns contributes no evidence.
function gutter(lines: Line[], width: number): number | undefined {
  const starts: number[] = [];
  let first = 0;
  for (const [i, right] of lines.entries()) {
    if (right.x < width * 0.38 || right.x > width * 0.68) continue;
    const y = middle(right);
    const tolerance = right.height * 1.3;
    while (first < i && middle(lines[first]) < y - tolerance) first++;
    for (let j = first; j < lines.length && middle(lines[j]) <= y + tolerance; j++) {
      const left = lines[j];
      if (left.x < width * 0.35 && left.x + left.width <= right.x - width * 0.01) {
        starts.push(right.x);
        break;
      }
    }
  }
  if (!starts.length) return;
  starts.sort((a, b) => a - b);
  // Allow a hanging indent to the left of the usual right column margin.
  return starts[Math.floor(starts.length / 4)] - width * 0.01;
}

/** Lines that span the gutter divide the page into independent pairs of columns. */
export function readingOrder(lines: Line[], width: number): Line[] {
  const split = gutter(lines, width);
  if (split === undefined) return lines;
  const result: Line[] = [];
  const right: Line[] = [];
  for (const line of lines) {
    if (line.x >= split) {
      line.column = 'right';
      right.push(line);
    } else if (line.x + line.width <= split) {
      line.column = 'left';
      result.push(line);
    } else {
      for (const pending of right) result.push(pending);
      right.length = 0;
      result.push(line);
    }
  }
  return result.concat(right);
}
