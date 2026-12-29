import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { Inflate } from 'fflate';

import { offlineNative } from '../../modules/open-reader-offline';
import { debugLog, shortId } from '../debug/debug-log';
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

function publicationDirectory() {
  return new Directory(Paths.document.parentDirectory, 'Library', 'Application Support', 'openreader-publications');
}

export function publicationRoot(id: DocumentId): string {
  if (!asDocumentId(id)) throw new Error('Invalid Document Id for an EPUB publication.');
  return new Directory(publicationDirectory(), id.slice(7)).uri.replace(/\/$/, '');
}

function legacyDirectory(id: DocumentId) {
  return new Directory(Paths.cache, 'openreader-publications', id.slice(7));
}

function prepareRoot(id: DocumentId) {
  const root = publicationRoot(id);
  const parent = publicationDirectory();
  parent.create({ intermediates: true, idempotent: true });
  offlineNative?.excludeFromBackup(parent.uri);
  const legacy = legacyDirectory(id);
  const target = new Directory(root);
  if (legacy.exists && !target.exists) {
    // The old cache can disappear between the existence check and the move.
    try { legacy.moveSync(target); }
    catch (error) { if (legacy.exists) throw error; }
  }
  return root;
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

// Keep ZIP directory validation in one place. Bound both the number of entries
// and their names per bridge call, even for very long archive paths.
async function nativeMembers(source: string, directory: Directory, archive: ArchiveBytes,
  extract: boolean, yieldIfBusy: () => Promise<void>) {
  const names = new Set<string>();
  let batch: (Omit<LocatedZipMember, 'name'> & { name: string })[] = [];
  let bytes = 0;
  async function flush() {
    const complete = await offlineNative!.processEpubMembers(source, directory.uri, JSON.stringify(batch), extract);
    batch = [];
    bytes = 0;
    return complete;
  }
  for (const member of iterateZipDirectory(archive)) {
    const name = memberName(member);
    if (!name.endsWith('/')) names.add(name);
    batch.push({ ...member, name });
    bytes += member.name.length;
    if ((batch.length >= 256 || bytes >= IO_CHUNK) && !await flush()) return null;
    await yieldIfBusy();
  }
  if (batch.length && !await flush()) return null;
  return names;
}

async function filesOnDisk(source: string, directory: Directory, archive: ArchiveBytes, yieldIfBusy: () => Promise<void>) {
  if (offlineNative?.processEpubMembers) return nativeMembers(source, directory, archive, false, yieldIfBusy);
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

async function unpack(id: DocumentId, file: File, root = prepareRoot(id)): Promise<string> {
  const started = Date.now();
  const mode = offlineNative?.processEpubMembers ? 'native' : 'JS';
  function ready(path: string, action: 'reused' | 'extracted') {
    debugLog('document', `package ${shortId(id)} ${action} (${mode}) in ${Date.now() - started} ms`);
    return packageUri(root, path);
  }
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
      const names = await filesOnDisk(file.uri, publication, archive, yieldIfBusy);
      if (names) {
        try { return ready(packagePath(publication, names), 'reused'); }
        catch { /* Rebuild unreadable cached metadata from the kept archive. */ }
      }
      publication.delete();
    }
    try {
      staging.create({ intermediates: true });
      if (offlineNative?.processEpubMembers) {
        if (!await nativeMembers(file.uri, staging, archive, true, yieldIfBusy))
          throw new Error('The extracted EPUB publication is incomplete.');
      } else {
        await extractPackage(staging, archive, yieldIfBusy);
      }
      const names = await filesOnDisk(file.uri, staging, archive, yieldIfBusy);
      if (!names) throw new Error('The extracted EPUB publication is incomplete.');
      const path = packagePath(staging, names);
      staging.rename('publication');
      return ready(path, 'extracted');
    } catch (error) {
      if (staging.exists) staging.delete();
      throw error;
    }
  } finally { source.close(); }
}

type Operation = { kind: 'prepare'; done: Promise<string> } | { kind: 'discard' | 'replace'; done: Promise<void> };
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
  if (last?.kind === 'prepare') {
    debugLog('document', `joining preparation of ${shortId(id)}`);
    return last.done;
  }
  const done = enqueue(id, () => unpack(id, archive));
  pending.set(id, { kind: 'prepare', done });
  return done;
}

/** Extract privately, then switch both readers and the archive together. A
 * same-size XHTML change would otherwise pass the ordinary package reuse test.
 * The caller checks the saved records and commits Recheck around publish(). */
export function replaceEpubPublication(id: DocumentId, archive: File, bytes: Uint8Array,
  commit: (publish: () => void) => Promise<void>): Promise<void> {
  const done = enqueue(id, async () => {
    const native = offlineNative;
    if (!native?.replaceFile) throw new Error('Atomic document storage is unavailable.');
    const root = publicationRoot(id);
    const parent = publicationDirectory();
    parent.create({ intermediates: true, idempotent: true });
    offlineNative?.excludeFromBackup(parent.uri);
    const staging = new Directory(parent, '.upgrade-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    const candidate = new File(staging, 'next.epub');
    const previous = new File(staging, 'previous.epub');
    const extracted = new Directory(staging, 'next');
    const restore: (() => void)[] = [];
    let cleanup = true;
    function park(directory: Directory, name: string) {
      if (!directory.exists) return;
      // Expo moves the handle as well as the directory. Save the old URI first.
      const uri = directory.uri;
      const backup = new Directory(staging, name);
      directory.moveSync(backup);
      restore.push(() => {
        const target = new Directory(uri);
        if (target.exists) throw new Error('The earlier package location is in use.');
        backup.moveSync(target);
      });
    }
    function rollback() {
      while (restore.length) {
        try { restore.pop()!(); } catch { cleanup = false; }
      }
      if (!cleanup) throw new Error('The earlier reading copy could not be fully restored. Its backup was retained.');
    }
    staging.create();
    try {
      candidate.writeSync(bytes);
      await unpack(id, candidate, extracted.uri.replace(/\/$/, ''));
      archive.copySync(previous);
      await commit(() => {
        if (pending.get(id)?.done !== done) throw new Error('The Document is in use. Try the update again.');
        try {
          park(new Directory(root), 'previous');
          park(legacyDirectory(id), 'legacy');
          native.replaceFile(candidate.uri, archive.uri);
          restore.push(() => native.replaceFile(previous.uri, archive.uri));
          extracted.moveSync(new Directory(root));
          restore.push(() => new Directory(root).moveSync(new Directory(staging, 'next')));
        } catch (error) {
          // Restore synchronously before SQLite releases its recovery record.
          rollback();
          throw error;
        }
      });
    } catch (error) {
      // A late SQLite COMMIT failure must also put the old files back.
      rollback();
      throw error;
    } finally {
      if (cleanup) {
        try { staging.delete(); }
        catch { debugLog('document', 'Could not remove temporary EPUB update files for ' + shortId(id)); }
      }
    }
  });
  pending.set(id, { kind: 'replace', done });
  return done;
}

// Like File.exists, Directory.exists can be false for a listed but inaccessible
// package. Its removal must succeed before a same-size replacement can reuse it.
function listed(directory: Directory): boolean {
  const name = directory.name;
  return directory.parentDirectory.list().some(entry => entry.name === name);
}

function hasDocumentDirectory(root: Directory): boolean {
  return root.exists || (root.parentDirectory.exists && listed(root));
}

/** Repair can change text without changing chapter sizes (#933). Retire only
 * extracted files, keeping both readers' own pages. Run synchronously with
 * archive placement so another open cannot join an obsolete preparation. */
export function retireChangedPublication(id: DocumentId, unchanged?: () => boolean): void {
  const packages = [new Directory(publicationRoot(id), 'publication'), new Directory(legacyDirectory(id), 'publication')]
    .filter(directory => directory.exists || (hasDocumentDirectory(directory.parentDirectory) && listed(directory)));
  if (!packages.length && !pending.has(id)) return;
  if (unchanged?.()) return;
  if (pending.has(id)) throw new Error('The Document is in use. Try the repair again.');
  for (const directory of packages) directory.delete();
}

/** Reclaim the publication and both readers' page assets after deleting the Library document. */
export function discardEpubPublication(id: DocumentId): Promise<void> {
  const last = pending.get(id);
  if (last?.kind === 'discard') return last.done;
  const done = enqueue(id, () => {
    const root = new Directory(publicationRoot(id));
    if (hasDocumentDirectory(root)) root.delete();
    const legacy = legacyDirectory(id);
    if (hasDocumentDirectory(legacy)) legacy.delete();
  });
  pending.set(id, { kind: 'discard', done });
  return done;
}
