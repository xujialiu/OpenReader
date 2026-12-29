import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { DocumentId } from '../core/document';
import { readDocumentCover } from '../core/document/cover';
import { documentFile } from './library';

const directory = () => new Directory(Paths.cache, 'document-covers');
const extensions = ['jpg', 'png', 'webp', 'gif'];
// An explicit undefined bypasses disk thumbnails until the replacement
// archive supplies its own Cover or a verified absence (null).
const remembered = new Map<DocumentId, string | null | undefined>();

// A misplaced EPUB can have cached a different picture or a verified
// absence under the correct Library key. Retire both after repair (#1029).
export function forgetEpubCover(id: DocumentId) {
  remembered.set(id, undefined);
  // File.exists can be false while deletion still works (#1113).
  for (const extension of extensions) {
    try { new File(directory(), `${id}.${extension}`).delete(); }
    catch { /* Absent or inaccessible. Keep retiring the other formats. */ }
  }
}

export function lookupEpubCover(id: DocumentId): string | null {
  const previous = remembered.get(id);
  if (previous && new File(previous).exists) return previous;
  if (previous === null) return null;
  const dir = directory();
  dir.create({ intermediates: true, idempotent: true });
  if (!remembered.has(id)) for (const extension of extensions) {
    const file = new File(dir, `${id}.${extension}`);
    if (file.exists) { remembered.set(id, file.uri); return file.uri; }
  }
  const file = documentFile(id, 'epub');
  if (!file.exists) return null; // A later import can restore the file.
  const handle = file.open(FileMode.ReadOnly);
  try {
    const cover = readDocumentCover({ size: file.size, read: (offset, length) => {
      handle.offset = offset;
      return handle.readBytesSync(length);
    } });
    if (!cover) { remembered.set(id, null); return null; }
    const target = new File(dir, `${id}.${cover.extension}`);
    target.writeSync(cover.bytes);
    remembered.set(id, target.uri);
    return target.uri;
  } finally { handle.close(); }
}
