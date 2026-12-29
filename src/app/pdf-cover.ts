import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { DocumentId } from '../core/document';

type Render = (uri: string) => Promise<Uint8Array>;
const directory = (id: DocumentId) => new Directory(Paths.cache, 'document-covers', `pdf-${id.slice(7)}`);
const pending = new Map<DocumentId, Promise<string | null>>();

// An immediate reimport can reuse a mounted row before React has rendered
// the removal. Its old result must no longer match, even if it was complete.
const revisions = new Map<DocumentId, symbol>();
export function pdfCoverRevision(id: DocumentId) {
  return revisions.get(id);
}

/** Repair can race the first-page request for the damaged original (#1071).
 * A completed thumbnail for this PDF remains reusable. */
export function retirePdfCoverRequest(id: DocumentId) {
  revisions.set(id, Symbol());
  pending.delete(id);
}

export function removePdfCover(id: DocumentId) {
  retirePdfCoverRequest(id);
  const dir = directory(id);
  if (dir.exists) dir.delete();
}

export function lookupPdfCover(id: DocumentId, original: File, render: Render) {
  const previous = pending.get(id);
  if (previous) return previous;
  // The same Document Id may already belong to a new import when an
  // asynchronous read, render or write finishes.
  const revision = pdfCoverRevision(id);
  const current = () => pdfCoverRevision(id) === revision;
  const work = pdfCover(id, original, render, current).finally(() => {
    if (current()) pending.delete(id);
  });
  pending.set(id, work);
  return work;
}

async function pdfCover(id: DocumentId, original: File, render: Render, current: () => boolean): Promise<string | null> {
  if (!original.exists) return null;
  const dir = directory(id);
  if (dir.exists) {
    // A valid name records the exact JPEG we finished writing. A torn write
    // or a damaged picture must not permanently hide the first page.
    const [cached] = dir.list();
    if (cached instanceof File) {
      const digest = await cached.digest('SHA-256').catch(() => null);
      if (!current() || !original.exists) return null;
      if (digest && cached.name === `${digest}.jpg` && cached.exists) return cached.uri;
    }
    if (dir.exists) dir.delete();
  }
  const bytes = await render(original.uri);
  if (!current() || !original.exists) return null;
  // Never give an empty or truncated native result a permanent cache name.
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  dir.create({ intermediates: true });
  const file = new File(dir, 'page');
  file.create();
  // Write through an open handle. Unlinking it during deletion cannot
  // redirect a delayed write into a new import's file at the same path.
  const handle = file.open(FileMode.WriteOnly);
  try { await handle.writeBytes(bytes); }
  finally { handle.close(); }
  if (!current()) return null;
  const digest = await file.digest('SHA-256');
  if (!current()) return null;
  file.rename(`${digest}.jpg`);
  return file.uri;
}
