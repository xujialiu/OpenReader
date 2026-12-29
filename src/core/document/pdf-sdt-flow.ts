import { adjacent, mappedText, validRect, type PdfStructuredText, type SdtNode } from './pdf-sdt-geometry';
import { diagramParagraphs, NUMBERED_FIGURE } from './pdf-sdt-diagrams';

export function plain(node: SdtNode): string {
  return node.text ?? (node.content ?? []).map(plain).join(node.content?.some(child => child.type) ? ' ' : '');
}

export function resolve(doc: PdfStructuredText, ref?: number[]) {
  let children: SdtNode[] | undefined = doc.content, node: SdtNode | undefined;
  for (const index of ref ?? []) {
    if (!Number.isInteger(index)) return;
    node = children?.[index];
    children = node?.content;
  }
  return node;
}

const BIBLIOGRAPHY = /^(?:\d+(?:\.\d+)*\.?\s*)?(?:references|bibliography|literature cited|works cited|参考文献|參考文獻)\s*[:：]?$/iu;
const TABLE_LABEL = /^(?:table(?:\b|(?=\d))|表\s*[\d一二三四五六七八九十])/iu;
const FIGURE_LABEL = /^(?:fig(?:ure)?\.?(?:\b|(?=\d))|图|圖)/iu;

const NUMERIC_CELLS = /(?:^|\s)(?:[<>±−-]?\d+(?:[.,]\d+)?%?|NA)(?:\s+(?:[<>±−-]?\d+(?:[.,]\d+)?%?|NA)){2,}(?:\s|$)/iu;
const TABLE_NOTE = /^(?:abbreviations?|notes?|sources?)[:.,]/iu;

function tableMaterial(node: SdtNode, previous: SdtNode) {
  const text = plain(node).trim(), earlier = plain(previous).trim();
  // Several numeric cells, an identified note, or a continuation of an
  // unfinished table note. Independent auxiliary prose can share an edge.
  const note = TABLE_NOTE.test(text) || /^[a-z*†‡]\s+\p{Lu}/u.test(text);
  const continuesNote = TABLE_NOTE.test(earlier) || (previous.type === 'paragraph' && !NUMERIC_CELLS.test(earlier));
  return NUMERIC_CELLS.test(text) || note ||
    (continuesNote && !/[.!?。]$/u.test(earlier) && /\p{L}/u.test(earlier));
}

// Some vector charts have no SDT image. Their internal panel captions sit
// inside one large auxiliary paragraph between the figure title and legend.
function isPanelChart(nodes: SdtNode[], rects: number[][][], i: number) {
  const node = nodes[i];
  if (node.type !== 'paragraph' || node.flowClass !== 'auxiliary' || node.nextPart || node.previousPart ||
      rects[i].length !== 1 || nodes[i + 1]?.type !== 'caption' || nodes[i + 1].flowClass !== 'auxiliary') return false;
  const [box] = rects[i];
  function bordersChart(j: number, above: boolean) {
    if (rects[j].length !== 1) return false;
    const [r] = rects[j];
    const overlap = Math.min(box[3], r[3]) - Math.max(box[1], r[1]);
    const gap = above ? r[2] - box[4] : box[2] - r[4];
    return r[0] === box[0] && overlap >= 0.6 * Math.min(r[3] - r[1], box[3] - box[1]) &&
      gap >= 0 && gap <= 3 * (r[4] - r[2]);
  }
  const legend = plain(nodes[i + 1]).trim();
  if (!bordersChart(i + 1, false) || FIGURE_LABEL.test(legend) || TABLE_LABEL.test(legend)) return false;
  let title = i - 1;
  while (nodes[title]?.type === 'caption' && nodes[title].flowClass === 'auxiliary' &&
    rects[title].length === 1 && rects[title].every(r => r[0] === box[0] &&
      box[1] <= r[1] && box[2] <= r[2] && r[3] <= box[3] && r[4] <= box[4])) title--;
  if (title === i - 1 || nodes[title]?.type !== 'caption' ||
      !FIGURE_LABEL.test(plain(nodes[title]).trim()) || !bordersChart(title, true)) return false;

  // Multiple panels share the same axis. Independent auxiliary prose near
  // a figure stays eligible even if it contains individual measurements.
  const tokens = plain(node).trim().replace(/\s+/gu, ' ');
  const scales = tokens.match(/(?:^| )[−-]?\d+(?:\.\d+)?(?: [−-]?\d+(?:\.\d+)?){2,}(?= |$)/gu) ?? [];
  return new Set(scales.map(scale => scale.trim())).size < scales.length;
}

// Rows can be a single widely spaced text object. A second row of keys
// can itself be classified as a caption before the actual caption.
function panelKeys(nodes: SdtNode[], rects: number[][][], i: number) {
  const node = nodes[i];
  const [page, left, bottom, right, top] = rects[i][0];
  const lower = nodes[i + 1], box = rects[i + 1][0];
  const split = /^[A-Z\s]+$/u.test(plain(lower)) && box[0] === page && bottom > box[4] &&
    Math.abs(left - box[1]) < box[4] - box[2] && Math.abs(right - box[3]) < box[4] - box[2];
  const end = split ? i + 2 : i + 1;
  const caption = nodes[end];
  if (caption?.type !== 'caption' || rects[end].length !== 1 || !NUMBERED_FIGURE.test(plain(caption).trim())) return false;
  const [other, x, y, x2, y2] = rects[end][0];
  const gap = (split ? box[2] : bottom) - y2;
  if (other !== page || gap < 0 || gap > 3 * (y2 - y) ||
      Math.min(right, x2) - Math.max(left, x) < 0.5 * Math.min(right - left, x2 - x)) return false;

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const keys = (plain(node) + (split ? ' ' + plain(lower) : ''))
    .replace(/(?:\s+\d+(?:\.\d+)?[μµmc\ue000-\uf8ff]?m)+$/u, '').replace(/\s/gu, '');
  if (keys.length < 2 || keys.length > alphabet.length || [...keys].sort().join('') !== alphabet.slice(0, keys.length)) return false;
  const named = new Set<string>();
  for (const [, first, last] of plain(caption).matchAll(/\(([A-Z])(?:[–-]([A-Z]))?\)/gu)) {
    for (const c of alphabet.slice(alphabet.indexOf(first), alphabet.indexOf(last ?? first) + 1)) named.add(c);
  }
  if (![...keys].every(c => named.has(c))) return false;
  const labels = (node.content ?? []).flatMap(child => child.text ? mappedText(child, []) : [])
    .filter(piece => /^[A-Z\s]+$/u.test(piece.text) && piece.text.trim());
  return labels.length > 0 && labels.every(piece => {
    if (piece.rects.length !== 1 || piece.rects[0][0] !== page) return false;
    const [, l, b, r, t] = piece.rects[0];
    return Math.max(right - left, top - bottom) > 5 * (t - b) &&
      (piece.text.trim().length === 1 || r - l > 3 * (t - b) * piece.text.trim().length);
  });
}

// A single ordinary SDT paragraph can collect text from across an entire
// figure. The caption must belong to that column on the same printed page.
function isFigureLabelGroup(nodes: SdtNode[], rects: number[][][], i: number) {
  const node = nodes[i], caption = nodes[i + 1];
  if (node.type !== 'paragraph' || node.previousPart || node.nextPart || rects[i].length !== 1 ||
      caption?.type !== 'caption' || rects[i + 1].length !== 1) return false;
  if (panelKeys(nodes, rects, i)) return true;
  if (!NUMBERED_FIGURE.test(plain(caption).trim())) return false;
  const [page, left, bottom, right, top] = rects[i][0];
  const [other, x, y, x2, y2] = rects[i + 1][0];
  if (page !== other || bottom < y2 || bottom - y2 > 3 * (y2 - y) ||
      Math.min(right, x2) - Math.max(left, x) < 0.6 * Math.min(right - left, x2 - x)) return false;

  // A vector plot can have no image sibling. Numeric prose on a few
  // baselines or a coarse paragraph box is insufficient.
  const bands = new Set<number>();
  let area = 0, labels = 0;
  for (const child of node.content ?? []) {
    if (child.text === undefined) return false;
    if (!child.text.trim()) continue;
    for (const piece of mappedText(child, [])) {
      if (piece.rects.length !== 1 || piece.rects[0][0] !== page) return false;
      const [, x, y, x2, y2] = piece.rects[0];
      if (x < left - 1 || y < bottom - 1 || x2 > right + 1 || y2 > top + 1 ||
          /\p{L}{2,}\s+\p{L}.*[.!?。！？]$/u.test(piece.text.trim())) return false;
      area += (x2 - x) * (y2 - y);
      if (/^[+−-]?\d+(?:\.\d+)?°?$/u.test(piece.text.trim())) {
        labels++;
        bands.add(Math.floor(8 * ((y + y2) / 2 - bottom) / (top - bottom)));
      }
    }
  }
  return labels >= 6 && bands.size >= 4 && area < (right - left) * (top - bottom) * 0.15;
}

// SDT sometimes gives only the right column of a figure legend its caption
// type. Match the bounded left column without extending the ordinary float scan.
function leftLegendParagraphs(nodes: SdtNode[], rects: number[][][], image: number): SdtNode[] {
  const graphic = rects[image][0];
  if (rects[image].length !== 1 || nodes[image].type !== 'image') return [];

  const left = image + 1;
  let right = left;
  while (right <= left + 1 && nodes[right]?.type === 'paragraph' && nodes[right].flowClass === 'auxiliary' &&
      !nodes[right].previousPart && !nodes[right].nextPart && rects[right].length === 1) right++;
  if (right === left || nodes[right]?.type !== 'caption' || nodes[right].flowClass !== 'auxiliary' ||
      rects[right].length !== 1 || !/^[A-Z]{2,8},\s+\p{L}/u.test(plain(nodes[right]).trim())) return [];

  const opening = rects[left][0], caption = rects[right][0], gap = graphic[2] - opening[4];
  if (gap <= 12 || gap > 15 || caption[0] !== graphic[0] || Math.abs(caption[4] - opening[4]) > 2 ||
      caption[1] >= graphic[3]) return [];
  for (let i = left; i < right; i++) {
    const line = rects[i][0];
    if (line[0] !== graphic[0] || line[3] <= graphic[1] || line[3] >= caption[1] || line[2] < caption[2] - 2) return [];
    if (i !== left && (line[4] > opening[2] + 1 || !adjacent(opening, line))) return [];
  }

  // A panel label may intervene between the figure title and the image.
  for (let i = image - 1; nodes[i]?.type === 'caption' && rects[i].length === 1; i--) {
    const box = rects[i][0];
    if (box[0] !== graphic[0] || box[3] <= graphic[1] || box[1] >= graphic[3]) break;
    if (box[2] >= graphic[4] && FIGURE_LABEL.test(plain(nodes[i]).trim())) return nodes.slice(left, right);
    if (box[1] < graphic[1] || box[3] > graphic[3] || box[2] < graphic[2] || box[4] > graphic[4]) break;
  }
  return [];
}

// SDT can classify a whole sentence like “Table 7 lists the sites.” as a
// standalone caption. Require the same margin and type as both body lines.
function detachedTableReference(nodes: SdtNode[], rects: number[][][], i: number, text: string) {
  if (rects[i].length !== 1 || (nodes[i - 1]?.flowClass && nodes[i + 1]?.flowClass) ||
      !/^[Tt]able\s+\d+(?:[.-]\d+)*\s+(?:lists|shows|summarizes|presents|compares|reports)\s+.+[.!?]$/u.test(text)) return false;
  const [page, x, bottom, , top] = rects[i][0];
  return [i - 1, i + 1].every(j => {
    const body = nodes[j];
    if (body?.type !== 'paragraph' || body.flowClass === 'excluded' || body.reference || rects[j].length !== 1 ||
        (body.flowClass === 'auxiliary' && adjacent(rects[i][0], rects[j][0])) ||
        !/[.!?]$/u.test(plain(body).trim())) return false;
    const [other, left, y, , y2] = rects[j][0];
    return other === page && Math.abs(left - x) <= 1 && Math.abs((y2 - y) - (top - bottom)) <= 1 &&
      (j < i ? y >= top : y2 <= bottom);
  });
}

function auxiliaryPolicy(nodes: SdtNode[]) {
  const silent = new Set<SdtNode>(), titles = new Set<SdtNode>(), associated = new Set<SdtNode>();
  const rects = nodes.map(n => n.anchor?.pageRects?.filter(validRect) ?? []);
  const touches = (i: number, j: number) => rects[i].some(a => rects[j].some(b => adjacent(a, b)));
  const formerFigureParagraphs = new Set(nodes.filter((_, i) => isPanelChart(nodes, rects, i) || isFigureLabelGroup(nodes, rects, i)));
  const objects = nodes.flatMap((node, i) => ['table', 'image'].includes(node.type!) ? [i] : []);
  for (const [i, node] of nodes.entries()) {
    if (node.type !== 'caption') continue;
    for (const part of diagramParagraphs(nodes, rects, i)) formerFigureParagraphs.add(part);
    const title = plain(node).trim();
    const nearby = objects.filter(j => touches(i, j));
    if (!nearby.length && detachedTableReference(nodes, rects, i, title)) continue;
    // A title stays silent but bounds the scan for attached rows and notes.
    // An unnumbered caption can establish the same boundary beside its grid.
    const border = nearby.some(j => Math.abs(i - j) === 1 && nodes[j].type === 'table' &&
      rects[i].every(a => rects[j].every(b => a[0] !== b[0] || a[2] >= b[4] - 1 || b[2] >= a[4] - 1 ||
        a[1] >= b[3] - 1 || b[1] >= a[3] - 1)));
    const note = TABLE_NOTE.test(title);
    if (!FIGURE_LABEL.test(title) && nearby.some(j => nodes[j].type === 'table') &&
        (TABLE_LABEL.test(title) || (border && !note && nearby.every(j => nodes[j].type === 'table')))) titles.add(node);
    silent.add(node);
    if (nearby.length || FIGURE_LABEL.test(title) || TABLE_LABEL.test(title)) associated.add(node);
  }

  // The worker sometimes emits cells and attached notes as successive
  // auxiliary paragraphs. Each step needs its own geometric connection.
  for (const origin of [...objects, ...nodes.flatMap((n, i) =>
    n.type === 'caption' && FIGURE_LABEL.test(plain(n).trim()) ? [i] : [])]) {
    for (const step of [-1, 1]) {
      let from = origin;
      for (let i = from + step; nodes[i]; i += step) {
        const n = nodes[i];
        if (n.flowClass !== 'auxiliary' || titles.has(n) || !touches(from, i) ||
            !['paragraph', 'caption', 'note', 'preformatted'].includes(n.type!)) break;
        if (nodes[origin].type === 'table' && n.type === 'paragraph' &&
            !tableMaterial(n, nodes[from])) break;
        silent.add(n);
        associated.add(n);
        from = i;
      }
    }
  }
  for (const image of objects) {
    for (const paragraph of leftLegendParagraphs(nodes, rects, image)) {
      if (!silent.has(paragraph)) formerFigureParagraphs.add(paragraph);
    }
  }
  return { silent, associated, formerFigureParagraphs };
}

export interface PhysicalPart {
  node: SdtNode;
  ref: number[];
  rects: number[][];
  silent: boolean;
  // True only for figure/table material that can retire an old speech position.
  object: boolean;
  formerFigureParagraph: boolean;
}

// A running title may be classified as a heading on just one page. Require
// excluded copies on both sides and a separate page number in the same band.
function runningHeadings(doc: PdfStructuredText) {
  const excluded = new Map<string, number[]>(), numbers = new Map<number, number[][]>();
  const candidates = new Map<SdtNode, string>();
  for (const node of doc.content) {
    if (node.anchor?.pageRects?.length !== 1 || node.previousPart || node.nextPart ||
        (node.type !== 'heading' && node.flowClass !== 'excluded')) continue;
    const [rect] = node.anchor.pageRects;
    if (!validRect(rect)) continue;
    const [page, , y] = rect, view = doc.catalog.pages[page]?.viewRect;
    if (!view || y < view[3] - (view[3] - view[1]) * 0.08) continue;
    const text = plain(node).trim();
    const key = JSON.stringify([text, ...rect.slice(1)]);
    if (node.flowClass !== 'excluded') candidates.set(node, key);
    else if (/^\d+$/u.test(text)) {
      const list = numbers.get(page) ?? [];
      list.push(rect);
      numbers.set(page, list);
    } else {
      const list = excluded.get(key) ?? [];
      list.push(page);
      excluded.set(key, list);
    }
  }
  const running = new Set<SdtNode>();
  for (const [node, key] of candidates) {
    const [page, x, y, right, top] = node.anchor!.pageRects![0];
    const copies = excluded.get(key);
    if (copies?.some(p => p < page) && copies.some(p => p > page) &&
        numbers.get(page)?.some(([, l, b, r, t]) => (r <= x || l >= right) && b < top && y < t)) running.add(node);
  }
  return running;
}

export function physicalParts(doc: PdfStructuredText) {
  const parts: PhysicalPart[] = [];
  const running = runningHeadings(doc);
  const seen = new Set<SdtNode>(), byNode = new Map<SdtNode, PhysicalPart>();
  let bibliography = false;

  function collect(nodes: SdtNode[], path: number[], parentRects: number[][], excluded: boolean, object: boolean) {
    const auxiliary = auxiliaryPolicy(nodes);
    for (const [i, node] of nodes.entries()) {
      const ref = [...path, i], rects = node.anchor?.pageRects?.filter(validRect) ?? parentRects;
      if (node.type === 'heading' && node.flowClass !== 'excluded' && !excluded && !running.has(node)) {
        bibliography = BIBLIOGRAPHY.test(plain(node).trim());
      }
      const formerFigureParagraph = !excluded && !bibliography && !node.reference && auxiliary.formerFigureParagraphs.has(node);
      const float = object || formerFigureParagraph || ['image', 'table'].includes(node.type!) || auxiliary.associated.has(node);
      const silent = formerFigureParagraph || excluded || bibliography || running.has(node) || auxiliary.silent.has(node) || node.flowClass === 'excluded' ||
        node.reference === true || ['image', 'table', 'note', 'math'].includes(node.type!);
      if (node.content?.some(n => n.type)) {
        collect(node.content, ref, rects, silent, float);
      } else {
        const part = { node, ref, rects, silent, object: float && silent, formerFigureParagraph };
        parts.push(part);
        byNode.set(node, part);
      }
    }
  }
  collect(doc.content, [], [], false, false);

  // Traverse the physical tree once. An explicit continuation may jump
  // over an intervening float or another branch of a list. Both endpoints
  // must identify each other, including the child indices.
  const chains: PhysicalPart[][] = [];
  function visit(start: SdtNode) {
    let n: SdtNode | undefined = start;
    let chain: PhysicalPart[] | undefined;
    while (n && !seen.has(n)) {
      seen.add(n);
      const part = byNode.get(n);
      if (part && !part.silent) {
        if (!chain) chains.push(chain = []);
        chain.push(part);
      } else {
        chain = undefined;
        // Keep a marker in logical order for positions saved before this figure text was excluded.
        if (part?.formerFigureParagraph) chains.push([part]);
        if (!part) n.content?.forEach(visit);
      }
      const next: SdtNode | undefined = resolve(doc, n.nextPart);
      n = next && resolve(doc, next.previousPart) === n ? next : undefined;
    }
  }
  doc.content.forEach(visit);
  return { parts, chains };
}

function linkedMarker(doc: PdfStructuredText, node: SdtNode) {
  return !!node.refs?.length && node.refs.every(ref => {
    const target = resolve(doc, ref);
    return target?.reference || target?.type === 'note';
  }) && /^[\s\d()[\],–—-]+$/u.test(node.text ?? '');
}

function numericCitation(nodes: SdtNode[]) {
  const text = nodes.map(n => n.text).join('').trim();
  if (text.startsWith('(') && /\d{4}/u.test(text)) return false;
  if (/^\[\s*\d+\s*\]\s*[–—-]\s*\[\s*\d+\s*\]$/u.test(text) ||
      /^\(\s*\d+\s*\)\s*[–—-]\s*\(\s*\d+\s*\)$/u.test(text)) return true;
  const square = text.startsWith('[') && text.endsWith(']');
  const round = text.startsWith('(') && text.endsWith(')');
  if (!square && !round && !nodes.every(n => n.style?.sup)) return false;
  const numbers = square || round ? text.slice(1, -1).trim() : text;
  return /^\d+(?:\s*[,–—-]\s*\d+)*$/u.test(numbers);
}

// A style change can split the brackets, digits and dash among linked
// leaves. Require a verified destination on each leaf, including the ends.
export function citationNodes(doc: PdfStructuredText, nodes: SdtNode[]) {
  if (!nodes.some(n => n.refs?.length)) return;
  const omit = new Set<SdtNode>();
  for (let i = 0; i < nodes.length; i++) {
    if (!linkedMarker(doc, nodes[i])) continue;
    const start = i;
    while (i + 1 < nodes.length && linkedMarker(doc, nodes[i + 1])) i++;
    const group = nodes.slice(start, i + 1);
    if (numericCitation(group)) group.forEach(n => omit.add(n));
    else if (group.length > 1) for (const n of group) if (numericCitation([n])) omit.add(n);
  }
  return omit;
}
