import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { Inflate } from 'fflate';

import { decodeEpubText } from '../core/document/epub-text';
import { asDocumentId, type DocumentId } from '../core/document/identity';
import { containerPackagePath } from '../core/document/navigation';
import { memberDataOffset, iterateZipDirectory, type ArchiveBytes, type LocatedZipMember } from '../core/document/zip';

const IO_CHUNK = 64 * 1024;
// One DEFLATE input byte can expand to over 1,000 bytes. Bound each push separately from disk I/O.
const DEFLATE_CHUNK = 2048;
const CONTAINER = 'META-INF/container.xml';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

export function publicationCacheRoot(id: DocumentId): string {
  if (!asDocumentId(id)) throw new Error('Invalid Document Id for an EPUB publication.');
  return new Directory(Paths.cache, 'openreader-publications', id.slice(7)).uri.replace(/\/$/, '');
}

// Preserve the archive spelling and encode reserved characters even on platforms whose file
// URI leaves characters such as apostrophes literal. Reader pages embed this URI in JavaScript.
function packageUri(root: string, path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
    .replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return `${root}/publication/${encoded}`;
}

function memberName(member: LocatedZipMember) {
  const name = decoder.decode(member.name);
  const path = name.endsWith('/') ? name.slice(0, -1) : name;
  if (path.includes('\\') || /^[a-z]:\//i.test(path) || path.split('/').some(part => !part || part === '.' || part === '..'))
    throw new Error('An EPUB member does not have a relative publication path.');
  return name;
}

function uiSlice() {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < 8) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    since = Date.now();
  };
}

function* memberChunks(archive: ArchiveBytes, member: LocatedZipMember): Generator<Uint8Array> {
  if (member.flags & 1 || (member.method !== 0 && member.method !== 8))
    throw new Error('An EPUB member uses encryption or an unsupported compression method.');
  if (member.method === 8 && !member.compressedSize) throw new Error('An EPUB member is missing its DEFLATE stream.');
  const start = memberDataOffset(archive, member);
  let inflated: Uint8Array = new Uint8Array(0);
  let inputWithoutOutput = 0;
  const inflater = member.method === 8 ? new Inflate(bytes => { inflated = bytes; }) : null;
  for (let offset = 0; offset < member.compressedSize; offset += IO_CHUNK) {
    const length = Math.min(IO_CHUNK, member.compressedSize - offset);
    const input = archive.read(start + offset, length);
    if (input.length !== length) throw new Error('An EPUB member is truncated.');
    if (!inflater) {
      yield input;
      continue;
    }
    for (let at = 0; at < length; at += DEFLATE_CHUNK) {
      const end = Math.min(at + DEFLATE_CHUNK, length);
      inflater.push(input.subarray(at, end), offset + end === member.compressedSize);
      // Inflate retains input it cannot consume. Allow a whole stored DEFLATE block (65,535
      // bytes) plus framing, but bound retained input for a stalled or prematurely ended stream.
      inputWithoutOutput = inflated.length ? 0 : inputWithoutOutput + end - at;
      if (inputWithoutOutput > 2 * IO_CHUNK) throw new Error('An EPUB member has a stalled DEFLATE stream.');
      yield inflated;
    }
  }
}

async function extract(archive: ArchiveBytes, member: LocatedZipMember, handle: FileHandle | null,
  buffer: Uint8Array, yieldIfBusy: () => Promise<void>) {
  let total = 0;
  let used = 0;
  let crc = -1;
  function flush() {
    if (!used || !handle) return;
    for (let i = 0; i < used; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buffer[i]) & 255];
    handle.writeBytesSync(buffer.subarray(0, used));
    used = 0;
  }
  // Coalesce small inflater callbacks into one native write. The buffer is reused across entries.
  for (const bytes of memberChunks(archive, member)) {
    total += bytes.length;
    if (total > member.uncompressedSize || (total && !handle)) throw new Error('An EPUB member has an invalid size.');
    for (let at = 0; at < bytes.length;) {
      const take = Math.min(bytes.length - at, buffer.length - used);
      buffer.set(bytes.subarray(at, at + take), used);
      used += take;
      at += take;
      if (used === buffer.length) {
        flush();
        await yieldIfBusy();
      }
    }
    await yieldIfBusy();
  }
  flush();
  if (total !== member.uncompressedSize || ((~crc) >>> 0) !== member.crc32)
    throw new Error('An EPUB member failed its size or CRC-32 check.');
}

function packagePath(directory: Directory, names: Set<string>) {
  const container = new File(directory, CONTAINER);
  if (!names.has(CONTAINER) || container.size > 8 * 1024 * 1024) throw new Error('Missing or oversized EPUB container metadata.');
  return containerPackagePath(decodeEpubText(container.bytesSync()), name => names.has(name));
}

async function filesOnDisk(directory: Directory, archive: ArchiveBytes, yieldIfBusy: () => Promise<void>) {
  // A completed rename is the commit point. The OS can subsequently evict individual files.
  const names = new Set<string>();
  for (const member of iterateZipDirectory(archive)) {
    const name = memberName(member);
    if (name.endsWith('/')) {
      if (!new Directory(directory, name).exists) return null;
    } else {
      const file = new File(directory, name);
      if (!file.exists || file.size !== member.uncompressedSize) return null;
      names.add(name);
    }
    await yieldIfBusy();
  }
  return names;
}

async function extractPackage(directory: Directory, archive: ArchiveBytes, yieldIfBusy: () => Promise<void>) {
  const buffer = new Uint8Array(IO_CHUNK);
  for (const member of iterateZipDirectory(archive)) {
    const name = memberName(member);
    if (name.endsWith('/')) {
      new Directory(directory, name).create({ intermediates: true, idempotent: true });
      await extract(archive, member, null, buffer, yieldIfBusy);
    } else {
      const target = new File(directory, name);
      // On iOS File.create can replace a directory at the same path, even with overwrite disabled.
      if (Paths.info(target.uri).exists) throw new Error(`EPUB members share a filesystem path: ${name}`);
      target.create({ intermediates: true });
      const handle = target.open(FileMode.WriteOnly);
      try { await extract(archive, member, handle, buffer, yieldIfBusy); }
      finally { handle.close(); }
    }
    await yieldIfBusy();
  }
}

async function unpack(id: DocumentId, file: File): Promise<string> {
  const root = publicationCacheRoot(id);
  const staging = new Directory(root, 'publication.partial');
  const publication = new Directory(root, 'publication');
  if (staging.exists) staging.delete();
  const source = file.open(FileMode.ReadOnly);
  try {
    const archive: ArchiveBytes = { size: file.size, read(offset, length) {
      source.offset = offset;
      return source.readBytesSync(length);
    } };
    const yieldIfBusy = uiSlice();
    if (publication.exists) {
      const names = await filesOnDisk(publication, archive, yieldIfBusy);
      if (names) {
        try { return packageUri(root, packagePath(publication, names)); }
        catch { /* Rebuild unreadable cached metadata from the kept archive. */ }
      }
      publication.delete();
    }
    try {
      staging.create({ intermediates: true });
      await extractPackage(staging, archive, yieldIfBusy);
      const names = await filesOnDisk(staging, archive, yieldIfBusy);
      if (!names) throw new Error('The extracted EPUB publication is incomplete.');
      const uri = packageUri(root, packagePath(staging, names));
      staging.rename('publication');
      return uri;
    } catch (error) {
      if (staging.exists) staging.delete();
      throw error;
    }
  } finally { source.close(); }
}

type Operation = { kind: 'prepare'; done: Promise<string> } | { kind: 'discard'; done: Promise<void> };
const pending = new Map<DocumentId, Operation>();

// A later open may follow a deletion queued behind an earlier open. Only the last operation
// can clear its slot, including when one of those operations fails.
function enqueue<T>(id: DocumentId, run: () => T | Promise<T>): Promise<T> {
  const previous = pending.get(id)?.done ?? Promise.resolve();
  const done = previous.then(run, run).finally(() => {
    if (pending.get(id)?.done === done) pending.delete(id);
  });
  return done;
}

export function prepareEpubPublication(id: DocumentId, archive: File): Promise<string> {
  const last = pending.get(id);
  if (last?.kind === 'prepare') return last.done;
  const done = enqueue(id, () => unpack(id, archive));
  pending.set(id, { kind: 'prepare', done });
  return done;
}

/** Reclaim the publication and both readers' page assets after deleting the Library document. */
export function discardEpubPublication(id: DocumentId): Promise<void> {
  const last = pending.get(id);
  if (last?.kind === 'discard') return last.done;
  const done = enqueue(id, () => {
    const root = new Directory(publicationCacheRoot(id));
    if (root.exists) root.delete();
  });
  pending.set(id, { kind: 'discard', done });
  return done;
}
