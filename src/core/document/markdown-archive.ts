import { strFromU8, strToU8, zipSync, type Zippable } from 'fflate';
import { resolveArchivePath, trimArchiveHref } from './cover';
import { sourceDocumentId, type DocumentId } from './identity';
import { readMarkdownMember } from './markdown-members';
import { sha256Hex } from './sha256';
import { bytesAsArchive, iterateZipDirectory, type LocatedZipMember } from './zip';

const MiB = 1024 * 1024;
export const MARKDOWN_ARCHIVE_LIMIT = 128 * MiB;
const manuscriptExtension = /\.(?:md|markdown)$/i;
const imageExtension = /\.(?:jpe?g|jfif|png|gif|webp)$/i;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

interface Picture { bytes: Uint8Array; type: string }
interface PreparedManuscript {
  id: DocumentId;
  images: Map<string, Picture>;
  shareZip?: Uint8Array;
}

// Member names are literal, including any percent signs, '?' and '#'. Never
// put an absolute path or a parent traversal in the ZIP sent to a recipient.
function memberPath(name: string): string | null {
  if (!name || name.startsWith('/') || name.endsWith('/') || /[:\\\x00-\x1f\x7f]/.test(name)) return null;
  const parts = name.normalize('NFC').split('/').filter(part => part && part !== '.');
  if (parts.some(part => part === '..' || part.startsWith('._') || /^(?:__MACOSX|\.DS_Store)$/i.test(part))) return null;
  return parts.join('/') || null;
}

function relativePath(path: string, href: string): string | null {
  if (!href || /^[/?#]/.test(href) || href.length > 16384) return null;
  try {
    return memberPath(resolveArchivePath(path, href));
  } catch {
    // External destinations, malformed escapes and paths outside the archive.
    return null;
  }
}

/** Only the importer knows which of these targets succeeded in this selection. */
export function markdownTarget(path: string, href: string): { path: string; fragment: string } | null {
  const link = trimArchiveHref(href);
  const target = relativePath(path, link);
  if (!target || !manuscriptExtension.test(target)) return null;
  const hash = link.indexOf('#');
  try {
    return { path: target, fragment: hash < 0 ? '' : decodeURIComponent(link.slice(hash + 1)) };
  } catch {
    return null;
  }
}

// Do not feed a scriptable format or an arbitrary renamed member to the EPUB.
function pictureType(bytes: Uint8Array) {
  const header = strFromU8(bytes.subarray(0, 12), true);
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

/** ADR 0106. Hash the parser's destinations, never the ZIP's enclosing
 * directories. Use the same yielding 64 KiB leaf digest for each input. */
async function illustratedId(source: DocumentId, images: Map<string, Picture>): Promise<DocumentId> {
  const hashes = new Map<Picture, string>();
  const references: [string, string][] = [];
  for (const href of [...images.keys()].sort()) {
    const image = images.get(href)!;
    let hash = hashes.get(image);
    if (!hash) {
      hash = await sourceDocumentId(image.bytes, 'md');
      hashes.set(image, hash);
    }
    references.push([href, hash]);
  }
  const manifest = JSON.stringify(['openreader-illustrated-markdown-v1', source, references]);
  return ('sha256:' + sha256Hex(strToU8(manifest))) as DocumentId;
}

/** Index names only. Unselected manuscripts and unrelated files are never
 * inflated. Each prepared Document owns its own copy of any shared pictures. */
export function openMarkdownArchive(bytes: Uint8Array) {
  if (bytes.length > MARKDOWN_ARCHIVE_LIMIT) throw new Error('This ZIP is too large to import.');
  const archive = bytesAsArchive(bytes);
  const members = new Map<string, LocatedZipMember | null>();
  let count = 0, names = 0;
  for (const member of iterateZipDirectory(archive)) {
    names += member.name.length;
    if (++count > 10000 || names > 4 * MiB) throw new Error('This ZIP has too many or too long file names.');
    if (member.name.length > 4096) continue;
    let name: string;
    try { name = utf8.decode(member.name); }
    catch { continue; }
    const path = memberPath(name);
    if (!path || !(manuscriptExtension.test(path) || imageExtension.test(path))) continue;
    // A duplicate path cannot be resolved by picking the first or last entry.
    members.set(path, members.has(path) ? null : member);
  }
  const paths = [...members.keys()].filter(path => manuscriptExtension.test(path) && members.get(path)).sort();

  function manuscript(path: string): Uint8Array {
    const member = members.get(path);
    if (!member || !manuscriptExtension.test(path)) throw new Error('This Markdown file is missing or ambiguous.');
    return readMarkdownMember(archive, member, 8 * MiB);
  }

  async function prepare(path: string, imageReferences: readonly string[]): Promise<PreparedManuscript> {
    const original = manuscript(path);
    const source = await sourceDocumentId(original, 'md');
    const images = new Map<string, Picture>();
    const pictures = new Map<string, Picture | null>();
    const files: Zippable = { [path]: original };
    const seen = new Set<string>();
    let size = 0;
    for (const href of imageReferences) {
      if (seen.has(href)) continue;
      seen.add(href);
      if (seen.size > 10000) throw new Error('This Markdown file has too many picture references.');
      const target = relativePath(path, trimArchiveHref(href));
      if (!target || !imageExtension.test(target)) continue;
      const member = members.get(target);
      if (!member) continue;
      // The converter can embed a resource for each different destination
      // even when several of them name the same ZIP member.
      size += Math.max(member.compressedSize, member.uncompressedSize);
      if (size > 32 * MiB) throw new Error('The pictures in this Markdown file are too large to import.');
      if (!pictures.has(target)) {
        const bytes = readMarkdownMember(archive, member, 16 * MiB);
        const type = pictureType(bytes);
        pictures.set(target, type ? { bytes, type } : null);
        if (type) files[target] = bytes;
      }
      const picture = pictures.get(target);
      if (picture) images.set(href, picture);
    }
    if (!images.size) return { id: source, images };
    const id = await illustratedId(source, images);
    const shareZip = zipSync(files, { level: 0, mtime: new Date(2026, 11, 6) });
    return { id, images, shareZip };
  }

  return { paths, manuscript, prepare };
}
