/** Rebuildable device-local thumbnails; the shared Library format stays unchanged. */
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import type { LibraryEntry } from '../core/document';
import { readDocumentCover } from '../core/document/cover';
import { documentFile } from './library';
import { usePublicationRevision } from './document-progress';
import { lookupPdfCover, pdfCoverRevision } from './pdf-cover';
import { nativePdf } from './pdf-native';

const directory = () => new Directory(Paths.cache, 'document-covers');
const remembered = new Map<string, string | null>();

async function coverOf(entry: Pick<LibraryEntry, 'id' | 'format'>): Promise<string | null> {
  if (entry.format === 'pdf') {
    return lookupPdfCover(entry.id, documentFile(entry.id, 'pdf'), uri => nativePdf().cover(uri));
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
  const publication = usePublicationRevision(id);
  const revision = format === 'pdf' ? pdfCoverRevision(id) : publication;
  // Missing EPUBs can still have a cached Cover. Retry an uncached lookup when reimport restores the file.
  const request = useMemo(() => ({ id, format, available, present, revision }), [id, format, available, present, revision]);
  const [found, setFound] = useState<{ request: typeof request; cover: string | null } | null>(null);
  useEffect(() => {
    if (!request.available) return;
    // Only mounted list rows are read, after the list has had a chance to paint.
    let active = true;
    const current = () => active && (request.format !== 'pdf' || request.revision === pdfCoverRevision(request.id));
    const timer = setTimeout(async () => {
      if (!current()) return;
      const cover = await coverOf(request).catch(() => null);
      if (current()) setFound({ request, cover });
    }, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [request]); // Position writes do not re-read the archive.
  // Another Document's answer is not this one's.
  if (!available) return null;
  return found?.request === request ? found.cover : undefined;
}
