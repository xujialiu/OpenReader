import { strToU8 } from 'fflate';
import { DomUtils, parseDocument } from 'htmlparser2';
import type { KindleContents } from 'foliate-js/mobi.js';
import { fragmentOf } from './contents';
import { trimArchiveHref } from './cover';
import { openKindle, kindleSections, omitKindleElement, skipKindleText, type Destination } from './kindle-sections';
import { KindleResources } from './kindle-resources';
import { writeReadingCopy } from './reading-copy';
import { xml, xmlCharacters } from './text-spine';

type Element = ReturnType<typeof DomUtils.findAll>[number];
interface Contents { title: string; href: string; children?: Contents[] }
const part = (index: number) => `part-${index + 1}.xhtml`;
const byName = (el: Element, name: string) => el.name.toLowerCase() === name;

function sectionDom(raw: string, decode: (s: string) => string, prefixBytes = 0) {
  const html = decode(raw);
  const doc = parseDocument(html, { withStartIndices: true, withEndIndices: true, recognizeSelfClosing: true });
  const all = DomUtils.findAll(() => true, doc.children);
  // Clean text after decoding references and before XML serialization. Keep
  // source indices intact for filepos, including past form feeds (#821).
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|&#/.test(html)) {
    const clean = (value: string) => xmlCharacters(value.replace(/\f/g, '\n'));
    for (const parent of [doc, ...all]) {
      for (const child of parent.children) if ('data' in child) child.data = clean(child.data);
      if ('attribs' in parent) {
        for (const key of Object.keys(parent.attribs)) parent.attribs[key] = clean(parent.attribs[key]);
      }
    }
  }
  // Calibre writes <br></br> in MOBI. HTML parsing makes the closing tag a second
  // break. Remove only that node, leaving the source indices for filepos intact.
  for (const el of all) {
    if (el.name !== 'br' || !html.startsWith('</', el.startIndex!)) continue;
    const prev = el.prev;
    if (prev && 'name' in prev && prev.name === 'br' && !html.startsWith('</', prev.startIndex!) &&
      html[prev.endIndex! - 1] !== '/') DomUtils.removeElement(el);
  }
  const body = all.find(el => byName(el, 'body'));
  const head = all.find(el => byName(el, 'head'));
  // MOBI6 splits at pagebreaks, so only the first section may have a body tag.
  const nodes = body?.children ?? doc.children;
  const elements = DomUtils.findAll(() => true, nodes);
  const prefix = prefixBytes ? decode(raw.slice(0, prefixBytes)).length : 0;
  return { raw, nodes, elements, head, body, prefix, guide: all.find(el => el.name === 'reference' && el.attribs.type === 'toc') };
}

// MOBI6 is one HTML stream. Once split, a fragment can name a different file.
// Resolve only authored targets, before filepos adds any generated ids (#812).
function resolveMobiFragments(pages: ReturnType<typeof sectionDom>[]) {
  const anchors = new Map<string, { section: number; id: string; character: number } | null>();
  const links: { section: number; el: Element }[] = [];
  for (const [section, page] of pages.entries()) {
    for (const el of page.elements) {
      const name = el.name === 'a' && el.attribs.name;
      if (name) el.attribs.id ||= name;
      const id = el.attribs.id;
      // Continued wrappers keep their CSS selectors but declare the anchor only once.
      if (id && el.startIndex! >= page.prefix) {
        const target = { section, id, character: el.startIndex! };
        anchors.set(id, anchors.has(id) ? null : target);
        if (name && name !== id) anchors.set(name, anchors.has(name) ? null : target);
      }
      if (el.name === 'a' && sourceLink(el).startsWith('#')) links.push({ section, el });
    }
  }
  const destinations = new Map<Element, string>();
  for (const { section, el } of links) {
    const fragment = fragmentOf(sourceLink(el));
    const target = anchors.get(fragment);
    if (!target) continue;
    // Contents lives in a separate file even for links local to the guide.
    const href = part(target.section) + '#' + encodeURIComponent(target.id);
    destinations.set(el, href);
    if (section !== target.section || fragment !== target.id) el.attribs.href = href;
  }
  const guide = pages[0].guide;
  const start = guide && sourceLink(guide).startsWith('#') ? anchors.get(fragmentOf(sourceLink(guide))) : undefined;
  return { destinations, start };
}

function sourceLink(el: Element): string {
  return el.attribs.filepos !== undefined ? 'filepos:' + Number(el.attribs.filepos) : trimArchiveHref(el.attribs.href ?? '');
}

// A trailing MOBI separator can leave only whitespace and empty anchors (#524).
// Keep the page in the spine, but do not invent a chapter for it.
function hasFallbackContent(page: ReturnType<typeof sectionDom>) {
  function visible(node: Element['children'][number]): boolean {
    if (node.type === 'text') return !!node.data.trim();
    if (node.type !== 'tag' || skipKindleText(node.name, node.attribs)) return false;
    // A named anchor can still be a destination without being a chapter.
    // Preserve styled containers and visual elements such as images and rules.
    if (node.attribs.class || node.attribs.style || !/^(a|p|div|span|br|em|strong|b|i|pre|h[1-6])$/.test(node.name)) return true;
    return node.children.some(visible);
  }
  return page.body?.attribs.hidden === undefined && page.nodes.some(visible);
}

function contentsLabel(el: Element) {
  for (let parent = el.parent; parent && 'name' in parent; parent = parent.parent) {
    if (skipKindleText(parent.name, parent.attribs)) return '';
  }
  function text(node: Element['children'][number]): string {
    if (node.type === 'text') return node.data;
    if (node.type !== 'tag' || skipKindleText(node.name, node.attribs)) return '';
    if (node.name === 'br') return ' ';
    if (node.name === 'img') return node.attribs.alt ?? node.attribs.title ?? '';
    return node.children.map(text).join('');
  }
  return text(el).replace(/\s+/g, ' ').trim();
}

function navigation(items: Contents[], resolve: (key: string) => string | undefined): string {
  return '<ol>' + items.map(item => {
    const href = resolve(item.href);
    const label = href ? `<a href="${xml(href)}">${xml(item.title)}</a>` : `<span>${xml(item.title)}</span>`;
    return '<li>' + label + (item.children?.length ? navigation(item.children, resolve) : '') + '</li>';
  }).join('') + '</ol>';
}

function kindleTitle(value = '') {
  // Decode references once, leaving literal angle brackets and filenames alone.
  const text = value.replace(/&(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);/gi,
    entity => DomUtils.textContent(parseDocument(entity)));
  return text.replace(/^[\s\0]+|[\s\0]+$/g, '');
}

function ncxItem(item: KindleContents): Contents {
  const href = item.pos ? `kindle:pos:fid:${item.pos[0].toString(32)}:off:${item.pos[1].toString(32)}` : `filepos:${item.offset}`;
  return { title: item.label, href, children: item.children?.map(ncxItem) };
}

interface Target extends Destination { href: string }
function attachTargets(page: ReturnType<typeof sectionDom>, targets: Target[], decode: (s: string) => string, resolved: Map<string, string>) {
  // Both filepos and KF8 fragment offsets count original bytes. Convert monotonically
  // so accents and CJK earlier in a section cannot move a link to the next paragraph.
  let byte = 0, character = 0, next = 0;
  const elements = page.elements.filter(el => !['html', 'head', 'body', 'guide', 'reference'].includes(el.name));
  const ids = new Set(elements.map(el => el.attribs.id).filter(Boolean));
  const textIds = new Map<typeof page.nodes[number], string>();
  let nodeIndex = 0;
  function newId() {
    let id = 'openreader-k-' + byte;
    while (ids.has(id)) id += '-';
    ids.add(id);
    return id;
  }
  const open: Element[] = [];
  for (const target of targets.sort((a, b) => a.offset - b.offset)) {
    character += decode(page.raw.slice(byte, target.offset)).length;
    byte = target.offset;
    while (open.length && open[open.length - 1].endIndex! < character) open.pop();
    while (next < elements.length && elements[next].startIndex! < character) {
      const element = elements[next++];
      if (element.endIndex! >= character) open.push(element);
    }
    const enclosing = open.at(-1);
    const previous = elements[next - 1];
    let el = elements[next] ?? previous;
    if (enclosing && elements[next]?.startIndex !== character) {
      // After a closed inline child, note text still belongs to its parent (#518).
      // Whitespace between two paragraphs should keep pointing at the next one.
      let at = byte;
      while (at < page.raw.length && /[ \t\r\n]/.test(page.raw[at])) at++;
      if (enclosing === previous || page.raw[at] !== '<') el = enclosing;
    }
    let href = part(target.section);
    // Direct body text has no element to carry an id. Anchor that text only
    // when addressed, without moving the surrounding elements on other pages.
    while (nodeIndex < page.nodes.length && page.nodes[nodeIndex].endIndex! < character) nodeIndex++;
    const node = page.nodes[nodeIndex];
    if (node?.type === 'text' && node.startIndex! <= character && node.data.trim()) {
      const id = textIds.get(node) ?? newId();
      textIds.set(node, id);
      href += '#' + id;
    } else if (el) {
      el.attribs.id ||= newId();
      href += '#' + encodeURIComponent(el.attribs.id);
    }
    resolved.set(target.href, href);
  }
  return textIds;
}

function hasReadingText(node: Element['children'][number]): boolean {
  if (node.type === 'text') return /\S/.test(node.data);
  if (node.type !== 'tag' || skipKindleText(node.name, node.attribs)) return false;
  return node.children.some(hasReadingText);
}

const legacyTags: Record<string, string> = { font: 'span', center: 'div', big: 'span', small: 'small', strike: 's', tt: 'code' };
async function prepareElement(el: Element, resources: KindleResources, resolve: (key: string) => string | undefined, inSvg: boolean) {
  if (omitKindleElement(el.name)) { DomUtils.removeElement(el); return; }
  if (el.name === 'a') {
    const href = sourceLink(el);
    const resolved = resolve(href);
    if (resolved) el.attribs.href = resolved;
    else if (/^(?:kindle:pos|filepos:|javascript:)/i.test(href)) delete el.attribs.href;
    if (el.attribs.name && !el.attribs.id) el.attribs.id = el.attribs.name;
    delete el.attribs.name;
  }
  if (el.name === 'img') {
    if (el.attribs.recindex) el.attribs.src = (await resources.save('embed', Number(el.attribs.recindex))).href;
    el.attribs.alt ??= '';
  }
  if (el.name === 'svg') {
    el.attribs.xmlns = 'http://www.w3.org/2000/svg';
    // The original html root may have supplied this binding (#825).
    el.attribs['xmlns:xlink'] = 'http://www.w3.org/1999/xlink';
  }
  if (el.name === 'math') el.attribs.xmlns = 'http://www.w3.org/1998/Math/MathML';
  const style = el.attribs.style ? [el.attribs.style] : [];
  if (el.name === 'center') style.push('text-align:center');
  if (el.attribs.align && /^(left|right|center|justify)$/i.test(el.attribs.align)) style.push('text-align:' + el.attribs.align);
  if (style.length) el.attribs.style = style.join(';');
  if (!inSvg) el.name = legacyTags[el.name] ?? el.name;
  for (const [key, value] of Object.entries(el.attribs)) {
    const legacy = !inSvg && (['align', 'bgcolor', 'face', 'size', 'color', 'border', 'cellpadding', 'cellspacing'].includes(key) ||
      (['height', 'width'].includes(key) && !['img', 'image', 'rect', 'table', 'td', 'th', 'video'].includes(el.name)));
    if (/^on/i.test(key) || ['filepos', 'recindex', 'aid'].includes(key) || legacy) {
      delete el.attribs[key];
    } else if (value.includes('kindle:')) el.attribs[key] = await resources.replace(value);
  }
}

export async function generateKindleEpub(bytes: Uint8Array, fallbackTitle: string, id: string): Promise<Uint8Array> {
  const book = await openKindle(bytes);
  const source = await kindleSections(book);
  const decode = (binary: string) => book.decode(strToU8(binary, true));
  const pages = source.markup.map((raw, i) => sectionDom(raw, decode, source.prefixBytes?.[i]));
  if (!pages.some(page => page.body?.attribs.hidden === undefined && page.nodes.some(hasReadingText)))
    throw new Error('This Kindle book contains no readable text.');
  const fragments = book.headers.kf8 ? undefined : resolveMobiFragments(pages);
  const resolved = new Map<string, string>();
  const resources = new KindleResources(book, source);
  const { exth, mobi } = book.headers;
  const title = kindleTitle(exth?.title) || kindleTitle(book.decode(mobi.title)) || fallbackTitle;
  let contents = (await book.getNCX())?.map(ncxItem) ?? [];
  if (!contents.length) {
    const guide = pages[0].guide;
    const location = guide && source.destination(sourceLink(guide));
    // A guide may start inside the first link, after unrelated links on the same page (#512).
    const start = location ? {
      section: location.section, character: decode(pages[location.section].raw.slice(0, location.offset)).length,
    } : fragments?.start;
    if (start) {
      for (const el of pages[start.section].elements) {
        if (el.name !== 'a' || el.endIndex! < start.character) continue;
        const named = fragments?.destinations.get(el);
        if (!named && !el.attribs.filepos) continue;
        const label = contentsLabel(el);
        if (!label) continue;
        if (named) resolved.set(named, named);
        contents.push({ title: label, href: named ?? sourceLink(el) });
      }
    }
  }
  const targets = pages.map((): Target[] => []);
  const keys = new Set<string>();
  function collect(key: string) {
    if (keys.has(key)) return;
    keys.add(key);
    const dest = source.destination(key);
    if (dest) targets[dest.section].push({ ...dest, href: key });
  }
  function collectContents(items: Contents[]) {
    for (const item of items) { collect(item.href); if (item.children) collectContents(item.children); }
  }
  collectContents(contents);
  for (const page of pages) for (const el of page.elements) if (el.name === 'a') collect(sourceLink(el));
  const textIds = pages.map((page, i) => attachTargets(page, targets[i], decode, resolved));
  const resolve = (key: string) => resolved.get(key);
  const sections = [];
  let mobiHead = '';
  for (const [i, page] of pages.entries()) {
    // Read labels while the original ancestors still indicate hidden or removed content.
    let label = '';
    for (const el of page.elements) {
      if (/^h[1-6]$/.test(el.name)) label = contentsLabel(el);
      if (label) break;
    }
    const svg = new Set<Element>();
    for (const el of page.elements) {
      const inSvg = el.name === 'svg' || !!(el.parent && 'name' in el.parent && svg.has(el.parent));
      if (inSvg) svg.add(el);
      await prepareElement(el, resources, resolve, inSvg);
    }
    // The HTML parser lowercases SVG names. Restore viewBox, gradients and
    // other case-sensitive drawing names when writing XML.
    const serialize = (el: Parameters<typeof DomUtils.getOuterHTML>[0]) => DomUtils.getOuterHTML(el, {
      xmlMode: svg.size ? 'foreign' : true, encodeEntities: 'utf8', selfClosingTags: true, emptyAttrs: true,
    });
    const styles = page.head ? DomUtils.findAll(el => el.name === 'style' || (el.name === 'link' && el.attribs.rel === 'stylesheet'), page.head.children) : [];
    // MOBI6 splits one HTML stream. KF8 chapters have independent heads.
    const head = page.head ? await resources.replace(styles.map(serialize).join('')) : mobiHead;
    if (!book.headers.kf8 && i === 0) mobiHead = head;
    const props = ['svg', 'math'].filter(tag => page.elements.some(el => el.name === tag)).map(tag => tag === 'math' ? 'mathml' : tag);
    const body = page.nodes.filter(el => el.type !== 'directive').map(node => {
      const anchor = textIds[i].get(node);
      return anchor ? `<span id="${anchor}">${serialize(node)}</span>` : serialize(node);
    }).join('');
    const attrs = (book.headers.kf8 ? page : pages[0]).body?.attribs;
    const bodyStyle = attrs?.style && await resources.replace(attrs.style);
    sections.push({ href: part(i), title: label || title, body, head,
      bodyClass: attrs?.class, bodyStyle, hidden: attrs?.hidden !== undefined, properties: props.join(' ') });
    if (i % 16 === 15) await new Promise(resolve => setTimeout(resolve, 0));
  }
  if (exth?.coverOffset !== undefined && exth.coverOffset < 0xffffffff)
    (await resources.save('embed', exth.coverOffset + 1)).properties = 'cover-image';
  const toc = contents.length ? navigation(contents, resolve)
    : navigation(sections.filter((_, i) => hasFallbackContent(pages[i])), href => href);
  return writeReadingCopy({ id, title, language: exth?.language?.[0] || mobi.language || 'und',
    authors: exth?.creator, contents: toc, sections, resources: resources.all });
}
