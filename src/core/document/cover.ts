/** Read only the container, package and cover members; never inflate a whole EPUB. */
import { DOMParser, type Document as XmlDocument, type Element as XmlElement } from '@xmldom/xmldom';
import { inflateSync } from 'fflate';
import { decodeEpubMemberName, decodeEpubText } from './epub-text';
import { memberDataOffset, readZipDirectory, type ArchiveBytes, type LocatedZipMember } from './zip';

export interface DocumentCover { bytes: Uint8Array; extension: 'jpg' | 'png' | 'webp' | 'gif'; }
const XML_LIMIT = 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const elements = (doc: XmlDocument, local: string): XmlElement[] =>
  Array.from(doc.getElementsByTagName('*')).filter((node) => node.localName === local);

function xml(bytes: Uint8Array): XmlDocument {
  const text = decodeEpubText(bytes);
  // A bare root name is valid EPUB XML. Keep external identifiers and internal subsets out (#510).
  if (/<!DOCTYPE(?!\s+[\w.:-]+\s*>)|<!ENTITY/i.test(text)) throw new Error('Cover metadata contains a document type.');
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } })
    .parseFromString(text, 'application/xml');
}

/** Trim URL padding before decoding. Escaped spaces and non-ASCII characters belong to the member name. */
export function trimArchiveHref(href: string): string {
  let start = 0, end = href.length;
  while (start < end && href.charCodeAt(start) <= 0x20) start++;
  while (end > start && href.charCodeAt(end - 1) <= 0x20) end--;
  return href.slice(start, end);
}

/**
 * EPUB paths are URI references relative to the package, not filesystem paths.
 *
 * Shared with `navigation.ts`, which reads the package, the `nav` document and
 * the NCX through it, so its messages name no Cover (#201).
 */
export function resolveArchivePath(base: string, reference: string): string {
  const href = trimArchiveHref(reference);
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) throw new Error('A path must point inside its document.');
  const encoded = href.split(/[?#]/, 1)[0];
  // An escaped slash belongs to one URL component. No ZIP filename can contain it (#831).
  if (/%2f/i.test(encoded)) throw new Error('A document path contains an escaped separator.');
  const path = decodeURIComponent(encoded);
  const rooted = path.startsWith('/');
  const parts: string[] = rooted ? [] : base.split('/').slice(0, -1);
  // The parent step in sub//../a consumes the empty segment, leaving sub/a (#990).
  for (const part of (rooted ? path.slice(1) : path).split('/')) {
    if (part === '.') continue;
    if (part === '..') { if (!parts.length) throw new Error('A path in the document leaves its archive.'); parts.pop(); }
    else parts.push(part);
  }
  // Keep a directory base usable and distinct from a file of the same name.
  if (parts.length && /(?:^|\/)\.{1,2}$/.test(path)) parts.push('');
  return parts.join('/');
}

/** OCF full-path is a member name. Accept URI escapes only when the literal member is absent. */
export function resolvePackagePath(root: string, hasMember: (path: string) => boolean): string {
  if (hasMember(root)) return root;
  // In full-path, '#' and '?' belong to the filename even in an otherwise escaped path.
  // Producers may escape the entire OCF member name, including directory separators.
  const decoded = resolveArchivePath('', root.replace(/%2f/gi, '/').replace(/[?#]/g, character => encodeURIComponent(character)));
  if (!hasMember(decoded)) throw new Error(`Document metadata is missing: ${root}`);
  return decoded;
}

export function readArchiveMember(archive: ArchiveBytes, member: LocatedZipMember, limit: number): Uint8Array {
  const { compressedSize, uncompressedSize, method, flags } = member;
  if (flags & 1 || ![0, 8].includes(method) || compressedSize > limit || uncompressedSize > limit)
    throw new Error('A document member is encrypted, unsupported or too large.');
  const data = archive.read(memberDataOffset(archive, member), compressedSize);
  if (data.length !== compressedSize) throw new Error('A document member is truncated.');
  const result = method === 0 ? data : inflateSync(data, { out: new Uint8Array(uncompressedSize) });
  if (result.length !== uncompressedSize) throw new Error('A document member has an invalid size.');
  return result;
}

export function readDocumentCover(archive: ArchiveBytes): DocumentCover | null {
  const members = new Map(readZipDirectory(archive).map((entry) => [decodeEpubMemberName(entry.name), entry]));
  const read = (name: string, limit: number) => {
    const member = members.get(name);
    if (!member) throw new Error('Cover member is missing.');
    return readArchiveMember(archive, member, limit);
  };
  const container = xml(read('META-INF/container.xml', XML_LIMIT));
  const roots = elements(container, 'rootfile');
  const root = roots.find((item) => item.getAttribute('media-type') === 'application/oebps-package+xml') ?? roots[0];
  if (!root) return null;
  const packagePath = resolvePackagePath(root.getAttribute('full-path') ?? '', path => members.has(path));
  const pack = xml(read(packagePath, XML_LIMIT));
  const items = elements(pack, 'item');
  const coverId = elements(pack, 'meta').find((meta) => meta.getAttribute('name') === 'cover')?.getAttribute('content');
  const item = items.find((entry) => entry.getAttribute('properties')?.split(/\s+/).includes('cover-image')) ??
    items.find((entry) => coverId && entry.getAttribute('id') === coverId);
  if (!item) return null;
  const extensions: Record<string, DocumentCover['extension']> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  };
  const mediaType = item.getAttribute('media-type')?.split(';', 1)[0].trim().toLowerCase();
  const extension = mediaType && extensions[mediaType];
  const href = item.getAttribute('href');
  if (!extension || !href) return null;
  return { bytes: read(resolveArchivePath(packagePath, href), IMAGE_LIMIT), extension };
}
