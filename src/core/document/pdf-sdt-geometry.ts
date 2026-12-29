import type { PdfPage } from './pdf';

export interface SdtAnchor {
  pageRects?: number[][];
  textMap?: string;
}

export interface SdtNode {
  type?: string;
  text?: string;
  anchor?: SdtAnchor;
  content?: SdtNode[];
  previousPart?: number[];
  nextPart?: number[];
  flowClass?: string;
  reference?: boolean;
  refs?: number[][];
  style?: { sup?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

interface SdtOutline {
  title: string;
  ref?: number[];
  children?: SdtOutline[];
  [key: string]: unknown;
}

export interface PdfStructuredText {
  schemaVersion: string;
  metadata: { [key: string]: unknown };
  catalog: {
    pages: SdtPage[];
    outline?: SdtOutline[];
    [key: string]: unknown;
  };
  content: SdtNode[];
}

export interface SdtPage {
  viewRect?: number[];
  rotation?: number;
  userUnit?: number;
  contentRange?: number[][];
  [key: string]: unknown;
}

export interface Box { left: number; top: number; right: number; bottom: number }

export function validRect(r: number[]): boolean {
  return Array.isArray(r) && r.length === 5 && r.every(Number.isFinite) &&
    Number.isInteger(r[0]) && r[0] >= 0 && r[3] > r[1] && r[4] > r[2];
}

// Older native caches have only the displayed dimensions. Use the SDT view
// box in that case only when its declared rotation and scale reproduce them.
export function pageTransform(page: PdfPage, info: SdtPage): number[] | undefined {
  if (page.pdfTransform) {
    const m = page.pdfTransform;
    if (m.length === 6 && m.every(Number.isFinite) && m[0] * m[3] !== m[1] * m[2]) return m;
    return;
  }
  const view = info.viewRect;
  if (!view || !validRect([0, ...view])) return;
  const [x, y, right, top] = view;
  const u = info.userUnit ?? 1, rotation = info.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const w = (right - x) * u, h = (top - y) * u;
  if (Math.abs(page.width - (swapped ? h : w)) > 0.5 || Math.abs(page.height - (swapped ? w : h)) > 0.5) return;
  switch (rotation) {
    case 0: return [u, 0, 0, -u, -x * u, top * u];
    case 90: return [0, u, u, 0, -y * u, -x * u];
    case 180: return [-u, 0, 0, u, right * u, -y * u];
    case 270: return [0, -u, -u, 0, top * u, right * u];
  }
}

export function displayRect(r: number[], transform: number[]): Box {
  const [a, b, c, d, tx, ty] = transform;
  const x1 = a * r[1], x2 = a * r[3], y1 = c * r[2], y2 = c * r[4];
  const x3 = b * r[1], x4 = b * r[3], y3 = d * r[2], y4 = d * r[4];
  return {
    left: tx + Math.min(x1, x2) + Math.min(y1, y2), right: tx + Math.max(x1, x2) + Math.max(y1, y2),
    top: ty + Math.min(x3, x4) + Math.min(y3, y4), bottom: ty + Math.max(x3, x4) + Math.max(y3, y4),
  };
}

function overlap(a: number, b: number, c: number, d: number) {
  return Math.min(b, d) - Math.max(a, c);
}

// At least half the narrower extent in each dimension. A broad paragraph
// box must not make the line in the other column a candidate.
export function coincides(a: Box, b: Box) {
  return overlap(a.left, a.right, b.left, b.right) >= 0.5 * Math.min(a.right - a.left, b.right - b.left) &&
    overlap(a.top, a.bottom, b.top, b.bottom) >= 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top);
}

export function adjacent(a: number[], b: number[]) {
  if (a[0] !== b[0]) return false;
  const dx = overlap(a[1], a[3], b[1], b[3]), dy = overlap(a[2], a[4], b[2], b[4]);
  return (dx >= 0.6 * Math.min(a[3] - a[1], b[3] - b[1]) && dy >= -12) ||
    (dy >= 0.6 * Math.min(a[4] - a[2], b[4] - b[2]) && dx >= -12);
}

export interface TextPiece {
  omit?: 'citation' | 'previously silent';
  /** Horizontal glyph advances, optionally preceded by a positioning delta. */
  widths?: (number | [number, number])[];
  text: string;
  rects: number[][];
}

// SDT textMap counts printed glyphs (whitespace between them is implicit).
// A final discretionary hyphen consumes a width but no character in text.
// Accept the run-to-text correspondence only if it accounts for the leaf.
export function mappedText(node: SdtNode, fallback: number[][], measureWidths = false): TextPiece[] {
  const text = node.text!;
  const coarse = [{ text, rects: node.anchor?.pageRects?.filter(validRect) ?? fallback }];
  if (!node.anchor?.textMap) return coarse;
  let runs: unknown;
  try { runs = JSON.parse(node.anchor.textMap); } catch { return coarse; }
  if (!Array.isArray(runs) || !runs.length) return coarse;
  const pieces: TextPiece[] = [];
  let at = 0;
  for (const run of runs) {
    if (!Array.isArray(run) || !Number.isInteger(run[0]) || run[0] < 0 || run[0] > 15) return coarse;
    for (let i = 6; i < run.length; i++) {
      const w = run[i];
      if (Array.isArray(w) ? (w.length !== 2 || !Number.isFinite(w[0]) || !Number.isFinite(w[1]) || w[1] < 0) :
        (!Number.isFinite(w) || w < 0)) return coarse;
    }
    const rect: number[] = run.slice(1, 6);
    if (!validRect(rect)) return coarse;
    let count = Math.max(1, run.length - 6) - (run[0] & 1);
    const start = at;
    while (at < text.length && count > 0) {
      const char = String.fromCodePoint(text.codePointAt(at)!);
      at += char.length;
      if (/\S/u.test(char)) count--;
    }
    if (count) return coarse;
    if (at > start) {
      const piece: TextPiece = { text: text.slice(start, at), rects: [rect] };
      if (measureWidths && run[0] === 0) piece.widths = run.slice(6);
      pieces.push(piece);
    }
  }
  if (!pieces.length || text.slice(at).trim()) return coarse;
  pieces[pieces.length - 1].text += text.slice(at);
  return pieces;
}
