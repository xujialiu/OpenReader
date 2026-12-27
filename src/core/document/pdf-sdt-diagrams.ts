import { mappedText, type SdtNode } from './pdf-sdt-geometry';

export const NUMBERED_FIGURE = /^(?:fig(?:ure)?\.?|图|圖)\s*\d/iu;

// A paragraph box over an illustration can be made up of widely separated
// text runs. Count their actual footprints, never the enclosing block itself.
function labelField(node: SdtNode, box: number[], report = false) {
  const [page, left, bottom, right, top] = box;
  const width = right - left, height = top - bottom;
  const columns = new Set<number>(), rows = new Set<number>();
  let area = 0, labels = 0, short = 0, values = 0, percentages = 0;
  for (const child of node.content ?? []) {
    if (child.text === undefined) return;
    if (!child.text.trim()) continue;
    for (const piece of mappedText(child, [])) {
      const text = piece.text.trim();
      if (!text || piece.rects.length !== 1 || piece.rects[0][0] !== page ||
          text.length > 60 || (text.match(/\p{L}{4,}/gu)?.length ?? 0) > 6 ||
          /(?:\p{L}{5,}|[\p{Script=Han}])\s*[.!?。！？]$/u.test(text) ||
          (!report && /^[^.!?]*\p{L}{2,}\s+\p{L}+[.!?]$/u.test(text))) return;
      const [, x, y, x2, y2] = piece.rects[0];
      if (x < left - 1 || x2 > right + 1 || y < bottom - 1 || y2 > top + 1) return;
      area += (x2 - x) * (y2 - y);
      columns.add(Math.floor(6 * ((x + x2) / 2 - left) / width));
      rows.add(Math.floor(6 * ((y + y2) / 2 - bottom) / height));
      labels++;
      if (text.length < 16) short++;
      if (/\d/u.test(text)) values++;
      percentages += text.match(/\d+%/gu)?.length ?? 0;
    }
  }
  const coverage = area / (width * height);
  if (short * 2 < labels || rows.size < 3) return;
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
  if (rects[caption].length !== 1 || !NUMBERED_FIGURE.test(nodes[caption].content?.[0]?.text?.trim() ?? '')) return result;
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
      if (NUMBERED_FIGURE.test(node.content?.[0]?.text?.trim() ?? '')) break;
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
    const text = node.content?.map(c => c.text).join('') ?? '';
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
