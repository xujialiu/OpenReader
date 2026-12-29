import { DOMParser, XMLSerializer, type Element, type Node, type Text } from '@xmldom/xmldom';
import { resolveArchivePath, trimArchiveHref } from './cover';
import { HIGHLIGHT_CFI_ASSERTION, HIGHLIGHT_PALETTE, type SavedHighlight } from './saved-highlight';

const XHTML = 'http://www.w3.org/1999/xhtml';
const EPUB = 'http://www.idpf.org/2007/ops';

function unresolved(): never { throw new Error('A saved highlight could not be located in its chapter.'); }

type TableGroup = { nodeType: 1; nodeName: 'tbody' | 'colgroup'; childNodes: Node[] };
type PathNode = Node | TableGroup;

// HTML srcdoc drops one line break immediately after <pre>. Keep it in the source
// but omit it from both the displayed offsets and the verified excerpt (#516).
function displayedStart(node: Text): number {
  if (node.previousSibling || node.parentNode?.localName !== 'pre') return 0;
  return /^(?:\r\n?|\n)/.exec(node.data)?.[0].length ?? 0;
}

// A numeric CR reference survives XML parsing. HTML reads each CRLF pair
// as one LF, so every pair before a displayed offset adds one source unit (#538).
function sourceOffset(node: Text, displayed: number): number {
  const start = displayedStart(node);
  let offset = start + displayed;
  for (let at = node.data.indexOf('\r\n', start); at >= 0 && at < offset; at = node.data.indexOf('\r\n', at + 2)) {
    offset++;
  }
  return offset;
}

/** Show CFI traversal the groups created by the HTML reader, keeping every XML node in place. */
function displayedChildren(node: PathNode): PathNode[] {
  const children = Array.from(node.childNodes);
  // A newline on its own leaves no text step before the first inline element.
  if (node.nodeName === 'pre' && children[0]?.nodeType === 3) {
    const first = children[0] as Text;
    if (displayedStart(first) === first.length) return children.slice(1);
  }
  if (node.nodeName !== 'table') return children;
  const displayed: PathNode[] = [];
  let group: TableGroup | undefined;
  for (const child of children) {
    if (child.nodeType === 1) {
      const name = child.nodeName;
      const implied = name === 'tr' ? 'tbody' : name === 'col' ? 'colgroup' : undefined;
      if (implied && group?.nodeName !== implied) {
        group = { nodeType: 1, nodeName: implied, childNodes: [] };
        displayed.push(group);
      } else if (!implied && name !== 'template' && !(group?.nodeName === 'tbody' && (name === 'script' || name === 'style'))) {
        group = undefined;
      }
    }
    (group?.childNodes ?? displayed).push(child);
  }
  return displayed;
}

/** epub.js numbers element and text siblings independently, starting at 2 and 1. */
function endpoint(root: Element, path: string) {
  const terminal = /:(\d+)$/.exec(path);
  if (!terminal) return unresolved();
  let node: PathNode = root;
  // The bundled epub.js ends an ID assertion at the last ] within its step (#517).
  const steps = path.slice(0, terminal.index).matchAll(/\/(\d+)(?:\[([^/]*)\])?(?=\/|$)/g);
  let consumed = 0;
  for (const step of steps) {
    if (consumed !== step.index) return unresolved();
    consumed += step[0].length;
    const n = Number(step[1]);
    const children: PathNode[] = displayedChildren(node).filter(child => child.nodeType === (n % 2 ? 3 : 1));
    const next = children[Math.floor((n - 1) / 2)];
    if (!next || (step[2] && (next as Element).getAttribute?.('id') !== decodeURIComponent(step[2]))) return unresolved();
    node = next;
  }
  if (consumed !== terminal.index || node.nodeType !== 3) return unresolved();
  const text = node as Text;
  const offset = sourceOffset(text, Number(terminal[1]));
  if (offset > text.length) return unresolved();
  return { node: text, offset };
}

type Slice = { start: number; end: number; mark: SavedHighlight };
type Note = { id: string; reference: string; number: number; parent: Element; before: Node | null };

const noteContainers = new Set(['body', 'section', 'article', 'main', 'aside', 'blockquote', 'div', 'li', 'dd', 'td', 'th']);

// Indentation between items, rows and cells participates in a DOM Range.
// Wrapping it would add an illegal element alongside the structural children.
const structuralContainers = new Set([
  'ol', 'ul', 'dl', 'menu', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'select', 'optgroup',
]);
const textOnly = new Set(['script', 'style', 'textarea', 'option']);

/** A typed EPUB navigation list permits only one link per entry (#525). */
function navigationList(node: Node): Element | undefined {
  let inList = false;
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (element.localName === 'ol') inList = true;
    if (inList && element.localName === 'nav' && element.hasAttributeNS(EPUB, 'type')) return element;
  }
}

/** Keep block Notes out of phrasing content, list children and table structure (#496). */
function notePosition(body: Element, boundary: Element | undefined, last: number, order: Map<Node, number>) {
  let before = boundary && (navigationList(boundary) ?? boundary);
  while (before?.parentElement && before !== body) {
    const parent = before.parentElement;
    // A target at the start of the next item belongs with it, even if
    // indentation or comments precede the heading in the source (#1050).
    let previous: Node | null = before.previousSibling;
    while (previous && (previous.nodeType === 8 ||
        (previous.nodeType === 3 && !/[^ \t\r\n]/.test(previous.nodeValue ?? '')))) previous = previous.previousSibling;
    if (parent !== body && (!previous || order.get(parent) === order.get(before))) {
      before = parent;
      continue;
    }
    const termGroup = parent.localName === 'div' && parent.parentElement?.localName === 'dl';
    if (noteContainers.has(parent.localName ?? '') && !termGroup) {
      // Two passages can share a paragraph. Never put the Note ahead of its reference.
      return { parent, before: order.get(before)! > last ? before : before.nextSibling };
    }
    // A boundary between items, cells or rows ends the preceding item's content.
    while (previous) {
      if (previous.nodeType !== 1) previous = previous.previousSibling;
      else if (['tr', 'thead', 'tbody', 'tfoot'].includes(previous.localName ?? '')) previous = previous.lastChild;
      else break;
    }
    if (previous && ['li', 'dd', 'td', 'th'].includes(previous.localName ?? '')) {
      return { parent: previous as Element, before: null };
    }
    before = parent;
  }
  return { parent: body, before: null };
}

// A bare fragment resolves against the publisher's base, which may name
// a different member or directory. Both Note links belong in this chapter.
function noteLinkPrefix(root: Element, member: string): string {
  const head = root.getElementsByTagNameNS('*', 'head')[0];
  if (!head || !member) return '#';
  const base = Array.from(head.getElementsByTagNameNS('*', 'base')).find(el => el.hasAttribute('href'));
  const href = trimArchiveHref(base?.getAttribute('href') ?? '').split(/[?#]/, 1)[0];
  if (!href) return '#';
  let path: string;
  try { path = resolveArchivePath(member, href); }
  catch { return '#'; } // No archive-relative route from an external or invalid base.
  if (path === member) return '#';
  const from = path.split('/').slice(0, -1);
  const to = member.split('/');
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  return '../'.repeat(from.length - same) + to.slice(same).map(encodeURIComponent).join('/') + '#';
}

/** Resolve every CFI on the unmodified DOM before adding any inline elements. */
export function annotateChapter(source: string, marks: SavedHighlight[], fragments: string[], epub3: boolean, member = ''): string {
  const doc = new DOMParser({ onError(level, message) { if (level !== 'warning') throw new Error(message); } })
    .parseFromString(source, 'application/xhtml+xml');
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!body || !doc.documentElement) return unresolved();
  const link = noteLinkPrefix(doc.documentElement, member);
  const texts: Text[] = [];
  const order = new Map<Node, number>();
  function index(node: Node) {
    order.set(node, texts.length);
    if (node.nodeType === 3) texts.push(node as Text);
    else for (let child = node.firstChild; child; child = child.nextSibling) index(child);
  }
  index(body);
  const slices = new Map<Text, Slice[]>();
  const boundaries = fragments.map(id => doc.getElementById(id)).filter((el): el is Element => !!el && order.has(el))
    .sort((a, b) => order.get(a)! - order.get(b)!);
  const notes = new Map<number, Note>();
  const reserved = new Set(Array.from(doc.getElementsByTagName('*')).map(el => el.getAttribute('id')));
  const allocate = (base: string) => {
    let id = base;
    while (reserved.has(id)) id += '-';
    reserved.add(id);
    return id;
  };
  const endings = new Map<Text, Map<number, Note[]>>();
  for (const mark of marks) {
    // Protect the raw ID from the range and step separators. Decode once
    // when comparing the assertion with the original XML attribute (#607).
    const cfi = mark.cfi.replace(HIGHLIGHT_CFI_ASSERTION, (_, id: string) => '[' + encodeURIComponent(id) + ']');
    const range = /^epubcfi\(\/\d+\/(\d+)(?:\[[^\]]*\])?!([^,]*),([^,]+),([^,]+)\)$/.exec(cfi);
    if (!range || Number(range[1]) !== 2 * (mark.section + 1)) return unresolved();
    const base = range[2] === '/' ? '' : range[2];
    const from = endpoint(doc.documentElement, base + range[3]);
    const to = endpoint(doc.documentElement, base + range[4]);
    const first = order.get(from.node), last = order.get(to.node);
    if (first === undefined || last === undefined || last < first) return unresolved();
    const parts: string[] = [];
    let lastPart: { node: Text; end: number } | undefined;
    for (let i = first; i <= last; i++) {
      const node = texts[i];
      const start = i === first ? from.offset : displayedStart(node);
      const end = i === last ? to.offset : node.length;
      if (end <= start) continue;
      parts.push(node.data.slice(start, end).replace(/\r\n?/g, '\n'));
      // SVG and MathML text belongs to the verified Range, but an XHTML
      // span inside a label, formula or stylesheet can break the graphic.
      const parent = node.parentElement;
      if (!parent || parent.namespaceURI !== body.namespaceURI) continue;
      // Preserve controls and structural separators in the verified Range (#1048).
      const name = parent.localName ?? '';
      if (textOnly.has(name) || structuralContainers.has(name) ||
          (name === 'nav' && parent.hasAttributeNS(EPUB, 'type')) ||
          (!epub3 && parent === body && !node.data.trim()) ||
          (parent.localName === 'div' && parent.parentElement?.localName === 'dl')) continue;
      // A span beside a Contents link would itself become the entry's label.
      if (parent.localName === 'li' && navigationList(node)) continue;
      const list = slices.get(node) ?? [];
      list.push({ start, end, mark });
      slices.set(node, list);
      lastPart = { node, end };
    }
    if (!lastPart || parts.join('').trim() !== (mark.rangeText ?? mark.text)) return unresolved();
    if (mark.note) {
      const boundary = boundaries.find(el => order.get(el)! > last);
      const note = { id: allocate('openreader-note-' + mark.id), reference: allocate('openreader-ref-' + mark.id),
        number: notes.size + 1, ...notePosition(body, boundary, last, order) };
      notes.set(mark.id, note);
      const positions = endings.get(lastPart.node) ?? new Map<number, Note[]>();
      positions.set(lastPart.end, [...(positions.get(lastPart.end) ?? []), note]);
      endings.set(lastPart.node, positions);
    }
  }
  function element(name: string) { return doc.createElementNS(body.namespaceURI ?? XHTML, name); }
  // A Note's insertion point can itself be a text node replaced by an inline mark.
  for (const mark of marks) {
    const note = notes.get(mark.id);
    if (!note) continue;
    const aside = element(epub3 ? 'aside' : 'div');
    aside.setAttribute('id', note.id);
    if (epub3) aside.setAttributeNS(EPUB, 'epub:type', 'footnote');
    const back = element('a');
    back.setAttribute('href', link + note.reference);
    back.textContent = note.number + ' ↩';
    aside.appendChild(back);
    const writing = element('p');
    writing.setAttribute('style', 'white-space:pre-wrap');
    // XML 1.0 forbids these characters even as numeric references. Match
    // the reading copy's replacement rule, leaving the stored Note intact.
    writing.textContent = mark.note!.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd');
    aside.appendChild(writing);
    note.parent.insertBefore(aside, note.before);
  }
  const lastReference = new Map<Element, Element>();
  function appendReferenceAfter(element: Element, ref: Element) {
    const after = lastReference.get(element) ?? element;
    after.parentNode!.insertBefore(ref, after.nextSibling);
    lastReference.set(element, ref);
  }
  for (const [node, segments] of slices) {
    const parent = node.parentNode!;
    const cuts = [...new Set([0, node.length, ...segments.flatMap(s => [s.start, s.end])])].sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const start = cuts[i - 1], end = cuts[i];
      const text = doc.createTextNode(node.data.slice(start, end));
      // Older, unreconciled overlaps show the newest colour and keep every Note.
      const active = segments.filter(s => s.start <= start && s.end >= end).sort((a, b) => b.mark.id - a.mark.id)[0];
      const span = active && element('span');
      if (span) {
        span.setAttribute('style', 'background-color:' + HIGHLIGHT_PALETTE[active.mark.colour] + ';color:#171717');
        span.appendChild(text);
        parent.insertBefore(span, node);
      } else parent.insertBefore(text, node);
      for (const note of endings.get(node)?.get(end) ?? []) {
        const ref = element('a');
        ref.setAttribute('href', link + note.id);
        if (epub3) ref.setAttributeNS(EPUB, 'epub:type', 'noteref');
        const sup = element('sup');
        sup.textContent = String(note.number);
        ref.appendChild(sup);
        const navigation = navigationList(node);
        if (navigation) {
          // Return to the marked text even when the numbered link has to
          // follow the whole list. Overlapping marks may share an endpoint.
          const target = span && !span.hasAttribute('id') ? span : element('span');
          target.setAttribute('id', note.reference);
          if (target !== span) parent.insertBefore(target, node);
          appendReferenceAfter(navigation, ref);
          continue;
        }
        // Keep the publisher's hyperlink usable and avoid nesting anchors.
        ref.setAttribute('id', note.reference);
        let anchor = node.parentElement;
        while (anchor && anchor.localName !== 'a') anchor = anchor.parentElement;
        if (anchor) appendReferenceAfter(anchor, ref);
        else parent.insertBefore(ref, node);
      }
    }
    parent.removeChild(node);
  }
  // A literal CR would normalize to LF when the shared XML is read again.
  return new XMLSerializer().serializeToString(doc).replace(/\r/g, '&#13;');
}
