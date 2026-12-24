import { adjacent, validRect, type PdfStructuredText, type SdtNode } from './pdf-sdt-geometry';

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

const BIBLIOGRAPHY = /^(?:\d+\.?\s*)?(?:references|bibliography|literature cited|works cited|参考文献|參考文獻)\s*[:：]?$/iu;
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

function auxiliaryPolicy(nodes: SdtNode[]) {
  const silent = new Set<SdtNode>(), titles = new Set<SdtNode>(), associated = new Set<SdtNode>();
  const rects = nodes.map(n => n.anchor?.pageRects?.filter(validRect) ?? []);
  const touches = (i: number, j: number) => rects[i].some(a => rects[j].some(b => adjacent(a, b)));
  const objects = nodes.flatMap((node, i) => ['table', 'image'].includes(node.type!) ? [i] : []);
  for (const [i, node] of nodes.entries()) {
    if (node.type !== 'caption') continue;
    const title = plain(node).trim();
    const nearby = objects.filter(j => touches(i, j));
    // An unnumbered caption directly before or after the grid also
    // qualifies when it is outside the cells and has no competing figure.
    const border = nearby.some(j => Math.abs(i - j) === 1 && nodes[j].type === 'table' &&
      rects[i].every(a => rects[j].every(b => a[0] !== b[0] || a[2] >= b[4] - 1 || b[2] >= a[4] - 1 ||
        a[1] >= b[3] - 1 || b[1] >= a[3] - 1)));
    const note = TABLE_NOTE.test(title);
    if (!FIGURE_LABEL.test(title) && nearby.some(j => nodes[j].type === 'table') &&
        (TABLE_LABEL.test(title) || (border && !note && nearby.every(j => nodes[j].type === 'table')))) titles.add(node);
    else {
      silent.add(node);
      if (nearby.length || FIGURE_LABEL.test(title) || TABLE_LABEL.test(title)) associated.add(node);
    }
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
  return { silent, associated };
}

export interface PhysicalPart {
  node: SdtNode;
  ref: number[];
  rects: number[][];
  silent: boolean;
  // True only for figure/table material that can retire an old speech position.
  object: boolean;
}

export function physicalParts(doc: PdfStructuredText) {
  const parts: PhysicalPart[] = [];
  const seen = new Set<SdtNode>(), byNode = new Map<SdtNode, PhysicalPart>();
  let bibliography = false;

  function collect(nodes: SdtNode[], path: number[], parentRects: number[][], excluded: boolean, object: boolean) {
    const auxiliary = auxiliaryPolicy(nodes);
    for (const [i, node] of nodes.entries()) {
      const ref = [...path, i], rects = node.anchor?.pageRects?.filter(validRect) ?? parentRects;
      if (node.type === 'heading' && node.flowClass !== 'excluded' && !excluded) bibliography = BIBLIOGRAPHY.test(plain(node).trim());
      const float = object || ['image', 'table'].includes(node.type!) || auxiliary.associated.has(node);
      const silent = excluded || bibliography || auxiliary.silent.has(node) || node.flowClass === 'excluded' ||
        node.reference === true || ['image', 'table', 'note', 'math'].includes(node.type!);
      if (node.content?.some(n => n.type)) {
        collect(node.content, ref, rects, silent, float);
      } else {
        const part = { node, ref, rects, silent, object: float && silent };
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
        if (!part) n.content?.forEach(visit);
      }
      const next: SdtNode | undefined = resolve(doc, n.nextPart);
      n = next && resolve(doc, next.previousPart) === n ? next : undefined;
    }
  }
  doc.content.forEach(visit);
  return { parts, chains };
}

export function isCitation(doc: PdfStructuredText, node: SdtNode) {
  return !!node.refs?.length && node.refs.every(ref => {
    const target = resolve(doc, ref);
    return target?.reference || target?.type === 'note';
  }) && (node.style?.sup || /^\s*\[/.test(node.text!)) &&
    /^\s*\[?\s*\d+(?:\s*[,–—-]\s*\d+)*\s*\]?\s*$/u.test(node.text!);
}
