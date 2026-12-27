import { mappedText, type SdtNode, type TextPiece } from './pdf-sdt-geometry';

export const NUMBERED_FIGURE = /^(?:fig(?:ure)?\.?|图|圖)\s*\d/iu;

// A bold figure label, its space and its number can be separate SDT leaves.
function inlineText(node: SdtNode) {
  return node.content?.map(c => c.text).join('') ?? '';
}

// A horizontal SDT run may span several labels. Accept only short words
// separated at every boundary by a measured gap of at least three line heights.
function labelRowWidth({ text, widths }: TextPiece, width: number, height: number) {
  if (!widths) return;
  const words = text.trim().split(/\s+/u);
  if (words.length < 3) return;
  let at = 0, ink = 0, total = 0;
  for (const word of words) {
    if (!/^[\p{L}\p{N}]{1,15}$/u.test(word)) return;
    for (let i = 0; i < word.length; i++) {
      const advance = widths[at++];
      if (advance === undefined) return;
      const [gap, size] = Array.isArray(advance) ? advance : [0, advance];
      if (size <= 0 || (i === 0 && at > 1 && gap < 3 * height)) return;
      total += gap + size;
      ink += size;
    }
  }
  if (at === widths.length && Math.abs(total - width) <= 1) return ink;
}

// A paragraph box over an illustration can be made up of widely separated
// text runs. Count their actual footprints, never the enclosing block itself.
function labelField(node: SdtNode, box: number[], report = false) {
  const [page, left, bottom, right, top] = box;
  const width = right - left, height = top - bottom;
  const columns = new Set<number>(), rows = new Set<number>();
  let opening: number[] | undefined, fieldTop = -Infinity, tallest = 0;
  let spacedArea = 0, spacedRows = 0;
  let area = 0, labels = 0, short = 0, values = 0, percentages = 0;
  for (const child of node.content ?? []) {
    if (child.text === undefined) return;
    if (!child.text.trim()) continue;
    for (const piece of mappedText(child, [], node.flowClass === 'auxiliary')) {
      const text = piece.text.trim();
      if (!text || piece.rects.length !== 1 || piece.rects[0][0] !== page ||
          text.length > 60 || (text.match(/\p{L}{4,}/gu)?.length ?? 0) > 6 ||
          /(?:\p{L}{5,}|[\p{Script=Han}])\s*[.!?。！？]$/u.test(text) ||
          (!report && /^[^.!?]*\p{L}{2,}\s+\p{L}+[.!?]$/u.test(text))) return;
      const [, x, y, x2, y2] = piece.rects[0];
      if (x < left - 1 || x2 > right + 1 || y < bottom - 1 || y2 > top + 1) return;
      if (!labels && /\p{L}/u.test(text)) opening = piece.rects[0];
      else {
        fieldTop = Math.max(fieldTop, y2);
        tallest = Math.max(tallest, y2 - y);
      }
      area += (x2 - x) * (y2 - y);
      const ink = labelRowWidth(piece, x2 - x, y2 - y);
      if (ink !== undefined) {
        spacedArea += ink * (y2 - y);
        spacedRows++;
      }
      columns.add(Math.floor(6 * ((x + x2) / 2 - left) / width));
      rows.add(Math.floor(6 * ((y + y2) / 2 - bottom) / height));
      labels++;
      if (text.length < 16) short++;
      if (/\d/u.test(text)) values++;
      percentages += text.match(/\d+%/gu)?.length ?? 0;
    }
  }
  const coverage = area / (width * height);
  if (rows.size < 3) return;
  // SDT can put a detached heading in the same paragraph as the labels.
  // Silencing the entire paragraph would discard that heading too.
  if (opening) {
    const h = opening[4] - opening[2];
    if (h >= 1.5 * tallest && opening[2] - fieldTop > 3 * h) return;
  }
  if (spacedRows === labels && spacedArea < width * height * 0.23) return { labels, values };
  if (short * 2 < labels) return;
  const plot = values >= 6 && values * 2 >= labels && rows.size >= 4;
  if (coverage >= (plot ? 0.35 : 0.23)) return;
  if ((labels >= 5 && columns.size >= 3) || (percentages >= 3 && columns.size >= 2)) {
    return { labels, values };
  }
}

const overlap = (a: number[], b: number[]) =>
  (Math.min(a[3], b[3]) - Math.max(a[1], b[1])) / Math.min(a[3] - a[1], b[3] - b[1]);

// SDT can nest captions and short labels inside the bounding box of a
// diagram, yet list each as a separate sibling in the logical sequence.
export function diagramParagraphs(nodes: SdtNode[], rects: number[][][], caption: number) {
  const result: SdtNode[] = [];
  if (rects[caption].length !== 1 || !NUMBERED_FIGURE.test(inlineText(nodes[caption]).trim())) return result;
  const title = rects[caption][0];
  const nearby = 3 * (title[4] - title[2]);
  const group: { node: SdtNode; box: number[] }[] = [];
  for (let i = caption - 1; i >= 0 && group.length < 12; i--) {
    const node = nodes[i];
    if (node.type !== 'paragraph' && node.type !== 'caption' || node.previousPart || node.nextPart ||
        node.flowClass === 'excluded' || rects[i].length !== 1) break;
    const [box] = rects[i];
    if (box[0] !== title[0] || box[2] < title[4]) break;
    if (node.type === 'caption') {
      if (NUMBERED_FIGURE.test(inlineText(node).trim())) break;
      group.push({ node, box });
      continue;
    }
    // A lower report panel may contain abbreviated measurement labels.
    // Only accept those when a second numeric field confirms the report.
    const lowerPanel = group.length === 2 && group[0].node.type === 'paragraph' &&
      group[1].node.type === 'caption' && group[1].box[2] >= box[2] && group[1].box[4] <= box[4];
    const field = labelField(node, box);
    const gap = box[2] - title[4];
    if (field && overlap(box, title) >= 0.3 &&
        (gap <= nearby || field.labels >= 18 && field.values >= 4 && gap < 2 * (box[4] - box[2])) &&
        group.every(g => g.box[2] >= box[2] - 1 && g.box[4] <= box[4] + 1 && overlap(g.box, box) >= 0.5)) {
      result.push(node, ...group.filter(g => g.node.type === 'paragraph').map(g => g.node));
      break;
    }
    const text = inlineText(node);
    if (!field && (text.length > 48 || /\p{L}{5,}[.!?。！？]/u.test(text)) &&
        !(lowerPanel && labelField(node, box, true))) break;
    group.push({ node, box });

    // A stacked report can end with just one or two labels. Require two
    // independently measured numeric plots and their intervening legends.
    if (field && field.labels >= 20 && field.values >= 10 && group.length === 5) {
      const [tail, inset, lower, key] = group;
      const second = labelField(lower.node, lower.box, true);
      if (inset.node.type === 'caption' && key.node.type === 'caption' && lower.node.type === 'paragraph' &&
          second && second.labels >= 20 && second.values >= 10 && tail.node.type === 'paragraph' &&
          tail.box[2] - title[4] <= nearby && tail.box[4] >= lower.box[2] - nearby &&
          lower.box[4] <= box[2] + 1 && box[2] - lower.box[4] <= nearby &&
          inset.box[2] >= lower.box[2] && inset.box[4] <= lower.box[4] && key.box[4] <= box[2] &&
          group.every(g => overlap(g.box, box) >= 0.5) && overlap(title, box) >= 0.5) {
        result.push(node, lower.node, tail.node);
        break;
      }
    }
  }
  return result;
}
