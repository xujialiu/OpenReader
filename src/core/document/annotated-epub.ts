import { Zip, ZipDeflate, ZipPassThrough, strToU8, type ZipInputFile } from 'fflate';
import { annotateChapter } from './annotated-chapter';
import { readArchiveMember } from './cover';
import { readDocumentNavigation, readDocumentPackage } from './navigation';
import type { SavedHighlight } from './saved-highlight';
import { memberDataOffset, type ArchiveBytes } from './zip';

/** Copy unchanged compressed resources in bounded reads, including large image and audio members. */
export async function writeAnnotatedEpub(archive: ArchiveBytes, marks: SavedHighlight[], write: (bytes: Uint8Array) => void) {
  const publication = readDocumentPackage(archive);
  const { sections, members, pack } = publication;
  const { chapters } = readDocumentNavigation(archive, publication);
  const epub3 = pack.documentElement?.getAttribute('version')?.startsWith('3') ?? false;
  const byPath = new Map<string, SavedHighlight[]>();
  for (const mark of marks) {
    const path = sections[mark.section]?.path;
    if (!path || !members.has(path)) throw new Error('The chapter for a saved highlight is missing.');
    const list = byPath.get(path) ?? [];
    list.push(mark);
    byPath.set(path, list);
  }
  const zip = new Zip((error, data) => { if (error) throw error; write(data); });
  const mime = new ZipPassThrough('mimetype');
  zip.add(mime);
  mime.push(strToU8('application/epub+zip'), true);
  let since = Date.now();
  const breathe = async () => {
    if (Date.now() - since < 12) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    since = Date.now();
  };
  for (const [name, member] of members) {
    if (name === 'mimetype') continue;
    const selected = byPath.get(name);
    if (selected) {
      const bytes = readArchiveMember(archive, member, 32 * 1024 * 1024);
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
      const source = new TextDecoder(encoding, { fatal: true }).decode(bytes)
        .replace(/^(<\?xml\s+[^?]*?encoding\s*=\s*["'])[^"']+/i, '$1UTF-8');
      const fragments = chapters.filter(c => c.section === selected[0].section && c.fragment).map(c => c.fragment);
      const changed = annotateChapter(source, selected, fragments, epub3);
      const entry = new ZipDeflate(name);
      zip.add(entry);
      entry.push(strToU8(changed), true);
    } else {
      if ((member.flags & 1) || ![0, 8].includes(member.method)) throw new Error('A file in this EPUB uses unsupported compression or encryption.');
      const entry: ZipInputFile = { filename: name, compression: member.method, crc: member.crc32, size: member.uncompressedSize };
      zip.add(entry);
      const start = memberDataOffset(archive, member);
      for (let offset = 0; offset < member.compressedSize;) {
        const length = Math.min(256 * 1024, member.compressedSize - offset);
        const chunk = archive.read(start + offset, length);
        if (chunk.length !== length) throw new Error('A file in this EPUB is incomplete.');
        offset += length;
        entry.ondata!(null, new Uint8Array(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength), false);
        await breathe();
      }
      entry.ondata!(null, new Uint8Array(0), true);
    }
    await breathe();
  }
  zip.end();
}
