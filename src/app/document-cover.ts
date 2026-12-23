/** Rebuildable device-local thumbnails; the shared Library format stays unchanged. */
import { requireNativeModule } from 'expo';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import type { DocumentId, LibraryEntry } from '../core/document';
import { readDocumentCover } from '../core/document/cover';
import { documentFile } from './library';

const directory = () => new Directory(Paths.cache, 'document-covers');
const remembered = new Map<string, string | null>();
const pending = new Map<DocumentId, Promise<string | null>>();

async function pdfCover(id: DocumentId): Promise<string | null> {
  const original = documentFile(id, 'pdf');
  if (!original.exists) return null;
  const dir = new Directory(directory(), `pdf-${id.slice(7)}`);
  if (dir.exists) {
    // A valid name records the exact JPEG we finished writing. A torn write
    // or a damaged picture must not permanently hide the first page.
    const [cached] = dir.list();
    if (cached instanceof File && cached.name === `${await cached.digest('SHA-256')}.jpg`) return cached.uri;
    dir.delete();
  }
  const pdf = requireNativeModule<{ cover(uri: string): Promise<Uint8Array> }>('OpenReaderPdf');
  const bytes = await pdf.cover(original.uri);
  dir.create({ intermediates: true });
  const file = new File(dir, 'page');
  file.create();
  const handle = file.open(FileMode.WriteOnly);
  try { await handle.writeBytes(bytes); }
  finally { handle.close(); }
  file.rename(`${await file.digest('SHA-256')}.jpg`);
  return file.uri;
}

async function coverOf(entry: Pick<LibraryEntry, 'id' | 'format'>): Promise<string | null> {
  if (entry.format === 'pdf') {
    const previous = pending.get(entry.id);
    if (previous) return previous;
    const work = pdfCover(entry.id).finally(() => pending.delete(entry.id));
    pending.set(entry.id, work);
    return work;
  }
  if (entry.format === 'txt' || entry.format === 'md') return null;
  const previous = remembered.get(entry.id);
  if (previous && new File(previous).exists) return previous;
  if (previous === null) return null;
  const dir = directory();
  dir.create({ intermediates: true, idempotent: true });
  for (const extension of ['jpg', 'png', 'webp', 'gif']) {
    const file = new File(dir, `${entry.id}.${extension}`);
    if (file.exists) { remembered.set(entry.id, file.uri); return file.uri; }
  }
  const file = documentFile(entry.id, 'epub');
  if (!file.exists) return null; // A later import can restore the file.
  const handle = file.open(FileMode.ReadOnly);
  try {
    const cover = readDocumentCover({ size: file.size, read: (offset, length) => {
      handle.offset = offset;
      return handle.readBytesSync(length);
    } });
    if (!cover) { remembered.set(entry.id, null); return null; }
    const target = new File(dir, `${entry.id}.${cover.extension}`);
    target.writeSync(cover.bytes);
    remembered.set(entry.id, target.uri);
    return target.uri;
  } finally { handle.close(); }
}

/**
 * The Document's Cover as a file URI, `null` when it has none, and `undefined`
 * until that is known. The Library draws its placeholder for both of the last two;
 * Now Playing waits through `undefined`, so a Document with a Cover never shows
 * the app's icon first (#119). A Cover that cannot be read is no Cover.
 */
export function useDocumentCover({ id, format }: Pick<LibraryEntry, 'id' | 'format'>, present = true): string | null | undefined {
  const available = format !== 'pdf' || present;
  const request = useMemo(() => ({ id, format, available }), [id, format, available]);
  const [found, setFound] = useState<{ request: typeof request; cover: string | null } | null>(null);
  useEffect(() => {
    if (!request.available) return;
    // Only mounted list rows are read, after the list has had a chance to paint.
    let current = true;
    const timer = setTimeout(async () => {
      const cover = await coverOf(request).catch(() => null);
      if (current) setFound({ request, cover });
    }, 0);
    return () => { current = false; clearTimeout(timer); };
  }, [request]); // Position writes do not re-read the archive.
  // Another Document's answer is not this one's.
  if (!available) return null;
  return found?.request === request ? found.cover : undefined;
}
