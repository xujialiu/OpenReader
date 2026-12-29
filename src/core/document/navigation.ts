import { DOMParser, ParseError, type Element, type Document } from '@xmldom/xmldom';
import { decodeEpubMemberName, decodeEpubText } from './epub-text';
import { fragmentOf } from './contents';
import { readArchiveMember, resolveArchivePath, resolvePackagePath, trimArchiveHref } from './cover';
import { readZipDirectory, type ArchiveBytes } from './zip';

export interface ChapterMetadata {
  id: string; title: string; parent: string | null; depth: number;
  section: number | null; fragment: string;
}
export interface DocumentNavigation {
  /** A null slot keeps later spine indices aligned with the Reader. */
  sections: ({ href: string; path: string } | null)[];
  chapters: ChapterMetadata[];
}
const children = (node: Element, tag?: string): Element[] => Array.from(node.childNodes)
  .filter((n): n is Element => n.nodeType === 1 && (!tag || (n as Element).localName === tag));
const elements = (doc: Document | Element, local: string): Element[] =>
  Array.from(doc.getElementsByTagName('*')).filter((node) => node.localName === local);
const label = (node?: Element) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** EPUB 3 Contents labels can combine text and pictures in the same word or title (#503). */
function contentsLabel(link?: Element): string {
  if (!link) return '';
  function text(element: Element): string {
    if (element.localName === 'br') return ' ';
    if (element.localName === 'img') return element.getAttribute('alt') ?? element.getAttribute('title') ?? '';
    let value = '';
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) value += text(child as Element);
      else if (child.nodeType === 3 || child.nodeType === 4) value += child.nodeValue;
    }
    return value;
  }
  return (text(link).trim() || link.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
}

function navigationBase(doc: Document, path: string): string | null {
  const head = elements(doc, 'head')[0];
  const href = head && children(head, 'base').find(el => el.hasAttribute('href'))?.getAttribute('href');
  const bare = trimArchiveHref(href ?? '').split(/[?#]/, 1)[0];
  if (!bare) return path;
  try {
    return resolveArchivePath(path, bare);
  } catch {
    // A remote or invalid base must not accidentally select a local namesake.
    return null;
  }
}

function metadataXml(text: string) {
  if (/<!ENTITY/i.test(text)) throw new Error('Document metadata contains an entity declaration.');
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } })
    .parseFromString(text, 'application/xml');
}

/** OCF full-path names a ZIP member. Some producers write a URI-escaped path instead. */
export function containerPackagePath(text: string, hasMember: (path: string) => boolean): string {
  const root = elements(metadataXml(text), 'rootfile')[0]?.getAttribute('full-path');
  if (!root) throw new Error('The EPUB does not name its package.');
  return resolvePackagePath(root, hasMember);
}

/** Read the spine independently of the optional table of contents. */
export function readDocumentPackage(archive: ArchiveBytes) {
  const members = new Map(readZipDirectory(archive).map((entry) => [decodeEpubMemberName(entry.name), entry]));
  const readText = (path: string) => {
    const member = members.get(path);
    if (!member) throw new Error(`Document metadata is missing: ${path}`);
    return decodeEpubText(readArchiveMember(archive, member, 8 * 1024 * 1024));
  };
  const read = (path: string) => metadataXml(readText(path));
  const packPath = containerPackagePath(readText('META-INF/container.xml'), path => members.has(path));
  const pack = read(packPath);
  const manifest = new Map(elements(pack, 'item').map((item) => [item.getAttribute('id'), item]));
  const sections = elements(pack, 'itemref').map((ref) => {
    const href = trimArchiveHref(manifest.get(ref.getAttribute('idref'))?.getAttribute('href') ?? '');
    if (!href) return null;
    try {
      const path = resolveArchivePath(packPath, href);
      return path && !path.endsWith('/') ? { href, path } : null;
    } catch {
      // An unusable local reference is a gap, just like an absent href (#234).
      return null;
    }
  });
  return { pack, packPath, manifest, sections, read, members };
}

/** Inflate only container, package and navigation. Chapter body bytes are never read. */
export function readDocumentNavigation(archive: ArchiveBytes, publication = readDocumentPackage(archive)): DocumentNavigation {
  const { pack, packPath, manifest, sections, read } = publication;
  const byPath = new Map<string, number>();
  // Contents uses the first occurrence. Later repeats remain separate spine sections (#823).
  sections.forEach((section, index) => {
    if (section && !byPath.has(section.path)) byPath.set(section.path, index);
  });
  if (sections.length && !byPath.size) throw new Error('A document spine entry has no content file.');
  const chapters: ChapterMetadata[] = [];
  /**
   * Each entry on its own (#201): a link that cannot be read names no file
   * rather than losing every other entry with it. A `%` that is not an escape
   * leaves the fragment as written, as Contents and the drawers spell it
   * (`fragmentOf`); a path that leaves the archive or does not decode names no
   * spine item, as Contents' own lookup gives that row no target.
   */
  function target(base: string | null, reference: string) {
    const href = trimArchiveHref(reference);
    if (base === null || !href || /^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return { section: null, fragment: '' };
    const bare = href.split('#')[0];
    const fragment = fragmentOf(href);
    let path: string;
    try {
      path = bare ? resolveArchivePath(base, bare) : base;
    } catch {
      return { section: null, fragment };
    }
    return { section: byPath.get(path) ?? null, fragment };
  }
  const nav = [...manifest.values()].find((item) => item.getAttribute('properties')?.split(/\s+/).includes('nav'));
  const navHref = trimArchiveHref(nav?.getAttribute('href') ?? '');
  if (navHref) {
    const path = resolveArchivePath(packPath, navHref);
    let doc: Document;
    try {
      doc = read(path);
    } catch (error) {
      // An unreadable EPUB 3 table of contents still has a usable spine.
      if (error instanceof ParseError && byPath.size) return { sections, chapters };
      throw error;
    }
    const base = navigationBase(doc, path);
    const toc = elements(doc, 'nav').find((item) => (item.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? item.getAttribute('epub:type') ?? '').split(/\s+/).includes('toc'));
    const walk = (list: Element | undefined, parent: string | null, depth: number, prefix: string) => {
      if (!list) return;
      children(list, 'li').forEach((li, index) => {
        const id = `${prefix}.${index}`;
        const link = children(li).find((child) => ['a', 'span'].includes(child.localName ?? ''));
        chapters.push({ id, parent, depth, title: contentsLabel(link) || 'Untitled chapter', ...target(base, link?.getAttribute('href') ?? '') });
        walk(children(li, 'ol')[0], id, depth + 1, id);
      });
    };
    walk(toc ? children(toc, 'ol')[0] : undefined, null, 0, 'nav');
  } else {
    const tocId = elements(pack, 'spine')[0]?.getAttribute('toc');
    // Match the Reader's NCX discovery order. A stale toc ID can name a chapter body (#1005).
    const ncx = [...manifest.values()].find(item => item.getAttribute('media-type') === 'application/x-dtbncx+xml'
      && trimArchiveHref(item.getAttribute('href') ?? '')) ?? manifest.get(tocId ?? '');
    const ncxHref = trimArchiveHref(ncx?.getAttribute('href') ?? '');
    if (ncxHref) {
      const path = resolveArchivePath(packPath, ncxHref);
      const doc = read(path);
      const walk = (nodes: Element[], parent: string | null, depth: number, prefix: string) => nodes.forEach((point, index) => {
        const id = `${prefix}.${index}`;
        chapters.push({ id, parent, depth, title: label(children(point, 'navLabel')[0]) || 'Untitled chapter',
          ...target(path, children(point, 'content')[0]?.getAttribute('src') ?? '') });
        walk(children(point, 'navPoint'), id, depth + 1, id);
      });
      const map = elements(doc, 'navMap')[0];
      if (map) walk(children(map, 'navPoint'), null, 0, 'nav');
    }
  }
  return { sections, chapters };
}
