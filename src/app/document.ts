/**
 * Opening a **Document**: where one comes from, what it is called, and how it
 * is recognised again.
 *
 * Here, and not below. ADR 0004 settles it for the whole project — naming a
 * Document needs its bytes and `src/core/` may not import a file system, so the
 * identity function is handed a way to read ranges and the caller owns the file.
 * This is the caller. `src/core/` never learns that a file system exists, and
 * everything below this line receives content rather than a path.
 *
 * A Document arrives one of two ways, and what differs is only whether the file
 * it arrives as is **ours to take** or the owner's to leave alone.
 *
 * - **The owner picks it** (`pickDocument`). iOS has already copied the file
 *   into the app's temporary directory before JavaScript sees it — the picker
 *   is built `asCopy: true` in `expo-file-system/ios/FilePickingUtils.swift:79`
 *   — so that copy is **moved** into the Library rather than copied again.
 * - **Another app sends it** (`src/app/opened-document.ts`). Either iOS has put
 *   a copy in this app's own `Documents/Inbox/`, which is ours and is **moved**
 *   out (Apple requires an app to empty its Inbox), or it has handed over the
 *   owner's own file in place, which is **copied**. Moving someone's book out of
 *   their Files folder because they tapped it is not an app's decision to make.
 *
 * Either way the bytes end up in the Library's own directory under the Document
 * Id (`library.ts`), and the owner's file is untouched — philosophy rule 8, which
 * this file used to satisfy by keeping nothing at all. That changed when the
 * Library arrived (ADR 0019) and the reason it is still satisfied is narrower:
 * the copy is the app's, removing the app removes it, and the owner's file stays
 * exactly where it was.
 */

import { File, FileMode } from 'expo-file-system';

import type { DocumentId, DocumentIdentity } from '../core/document';

import { importIdsOf, needsReadingCopy, sourceDocumentId } from '../core/document/identity';
import { prepareEpubPublication, retireChangedPublication } from './epub-publication';
import { listedInParent } from './local-record';
import { documentFile, keepDocument, recordedRepack, rememberRepack, removeImportCopy, type KeepOptions } from './library';

import { DOCUMENT_MEDIA_TYPES, sourceFormat } from './source-format';
export { EPUB_MEDIA_TYPE } from './source-format';

/** A Library entry and the URI of its local EPUB package or original PDF. */
export interface OpenDocument {
  identity: DocumentIdentity;
  title: string;
  packageUri: string;
}

/**
 * Ask the owner for a supported Document. `null` means the picker closed without one.
 *
 * It also means the pick failed, which is not a distinction this API can make:
 * `File.pickFileAsync` catches everything its native module throws and reports
 * it as `canceled` (expo-file-system's own `File.ts`). Worth knowing rather than
 * worth working around — the owner is looking at the picker either way.
 */
export async function pickDocument(): Promise<File | null> {
  const picked = await File.pickFileAsync({ mimeTypes: DOCUMENT_MEDIA_TYPES });
  return picked.canceled ? null : picked.result;
}

/** A Document just added: who it is and what to call it. */
export interface AddedDocument {
  filesId: DocumentId;
  sourceBytes?: Uint8Array;
  readingCopy?: Uint8Array;
  identity: DocumentIdentity;
  title: string;
  manuscript?: MarkdownManuscript;
}

/** A selected ZIP member has already been decoded to locate its referenced images. */
export interface MarkdownManuscript {
  path: string;
  bytes: Uint8Array;
  encoding: string;
  id: DocumentId;
  images: ReadonlyMap<string, { bytes: Uint8Array; type: string }>;
  shareZip?: Uint8Array;
}

export function identifyManuscript(manuscript: MarkdownManuscript): AddedDocument {
  const { id, bytes, path } = manuscript;
  const title = titleFromFileName(path.slice(path.lastIndexOf('/') + 1));
  return { filesId: id, title, manuscript, sourceBytes: bytes,
    identity: { id, format: 'md', publicationId: null, publicationIdSource: 'none' } };
}

/**
 * Read a file and name it. Nothing is kept: `keepFile` keeps it, once the
 * Library has decided to (#227). An import the owner cancels because its name
 * is taken in the Folder leaves no file behind, and the file the owner chose is
 * not moved until then.
 *
 * Each format defines its identity from the file's contents. Native PDF
 * inspection validates access and streams the original bytes (ADR 0103).
 *
 * The title is the file's own name with its extension taken off, and it is
 * the Document's name from then on, until the owner renames it (#226). The
 * EPUB's `dc:title` is not used: the owner knows a book by the file they chose,
 * and a metadata title is whatever the EPUB's producer wrote.
 *
 * ## The publication's own `dc:identifier` is not filled in
 *
 * Recorded here rather than left to be discovered. ADR 0004 wants it beside the
 * hash and `readPackageIdentifiers` exists to produce it, from the package
 * document inside the zip. This side of the bridge can read that member now
 * (`core/document/cover.ts` does, for the Cover), but nothing here reads it for
 * the identifier yet. The obvious substitute does not work: epub.js reports
 * `metadata.identifier = this.getElementText(t, "identifier")`, the **first**
 * `dc:identifier` in document order, with no reference to the package's
 * `unique-identifier` attribute. So epub.js cannot tell `'unique-identifier'`
 * from `'first-of-several'` — and those are exactly the two `identifyDocument`
 * treats differently, because the second must never be matched on. Leaving it
 * `'none'` is the honest answer until the package is read here for it; a guessed
 * source would make `matchIdentities` confident about the one case ADR 0004 says
 * it must not be.
 */
export async function identifyFile(source: File): Promise<AddedDocument> {
  /**
   * The name is read **before** the file is kept, and that is a bug that was
   * found on the device rather than a precaution.
   *
   * `expo-file-system`'s move rewrites the handle it was called on —
   * `url = destinationUrl` in `ios/FileSystemPath.swift:91`, which its own type
   * describes as "Updates the `uri` property that now points to the new
   * location" — while its copy does not. So reading `source.name` afterwards
   * gives the file's *new* name on the move path and its real one on the copy
   * path, and the Library ends up calling a book
   * `sha256-e933d9c41d9db4d9…`. It did, for the 34 MB novel.
   */
  const named = titleFromFileName(source.name);
  const format = sourceFormat(source.name, source.type);
  if (!format) throw new Error('Choose an EPUB, PDF, TXT, Markdown, Markdown ZIP, MOBI, AZW or AZW3 file.');
  if (format === 'pdf') {
    const { inspectPdf } = await import('./pdf');
    const id = await inspectPdf(source.uri);
    return { identity: { id, format, publicationId: null, publicationIdSource: 'none' }, title: named, filesId: id };
  }
  if (needsReadingCopy(format)) {
    const sourceBytes = await source.bytes();
    const id = await sourceDocumentId(sourceBytes, format);
    return { identity: { id, format, publicationId: null, publicationIdSource: 'none' }, title: named, filesId: id, sourceBytes };
  }

  const ids = epubIds(source);
  return { identity: { id: ids.id, format: 'epub', publicationId: null, publicationIdSource: 'none' },
    filesId: ids.filesId, title: named };
}

function epubIds<T = never>(source: File, onInvalid?: () => T) {
  /**
   * **The file is read in ranges, and never whole.** ADR 0004's amendment: a
   * Document Id is a digest of the archive's own central directory, which for
   * the owner's 34,453,009-byte novel is 220,092 bytes. Reading the whole file
   * here would throw that away at the caller — it is the line that held the
   * JavaScript thread for 14,362 ms and froze the app while a book was added.
   *
   * Three things about the handle, each of which fails as something else:
   *
   * - `FileMode.ReadOnly` explicitly, because the default for a `file://` path
   *   is `ReadWrite`, and that demands write access to a file the owner may have
   *   opened in place — theirs, not ours (philosophy rule 8).
   * - The length comes from the `File` and not the handle: `File.size` is a
   *   `number`, while `FileHandle.size` and `.offset` are `number | null`.
   * - The handle is closed **before** `keepFile`, which moves or copies over
   *   the very file it is open on.
   */
  const handle = source.open(FileMode.ReadOnly);
  // A refused or partial read cannot establish that an archive is damaged.
  let readFailed = true;
  try {
    const size = source.size;
    readFailed = false;
    return importIdsOf({
      size,
      read(offset, length) {
        readFailed = true;
        handle.offset = offset;
        const bytes = handle.readBytesSync(length);
        readFailed = bytes.length !== length;
        return bytes;
      },
    });
  } catch (error) {
    if (readFailed || !onInvalid) throw error;
    return onInvalid();
  } finally {
    handle.close();
  }
}

/** Older shelves have no repack index. Read their ZIP directories on the first
 * import that needs them, yielding between books and caching successful reads. */
export async function indexImportContents(entries: readonly DocumentIdentity[], added: AddedDocument, known: Map<DocumentId, DocumentId>): Promise<void> {
  if (added.identity.format !== 'epub') return;
  if (entries.some(entry => entry.id === added.identity.id || entry.id === added.filesId || known.get(entry.id) === added.filesId)) return;
  let lastYield = Date.now();
  for (const entry of entries) {
    if (entry.format !== 'epub' || known.has(entry.id)) continue;
    const file = documentFile(entry.id, entry.format);
    // A previous repair's verified association survives a missing or
    // damaged archive (#1111). A misplaced book cannot supply it (#917).
    let stored;
    try { if (file.exists) stored = epubIds(file); }
    catch { /* The saved association may still identify an incoming repack. */ }
    try {
      const filesId = stored && (stored.id === entry.id || stored.filesId === entry.id)
        ? stored.filesId : recordedRepack(entry.id);
      if (filesId) {
        known.set(entry.id, filesId);
        if (filesId === added.filesId) return;
      }
    } catch {
      // An unreadable book can still be restored through its exact Document Id.
    }
    if (Date.now() - lastYield >= 12) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      lastYield = Date.now();
    }
  }
}

/** Prefer the existing archive so its bytes still match the id shared with
 * other devices. Repair a missing, truncated or misplaced archive (#923). */
export function keepRepackedFile(existing: DocumentIdentity, filesId: DocumentId, source: File, options: KeepOptions): void {
  const kept = documentFile(existing.id, existing.format);
  if (kept.exists || listedInParent(kept)) {
    const stored = epubIds(kept, () => null);
    if (stored?.filesId === filesId) {
      if (options.move && source.uri !== kept.uri) removeImportCopy(source, options);
      return;
    }
  }
  if (existing.id !== filesId) rememberRepack(existing.id, filesId);
  retireChangedPublication(existing.id);
  keepDocument(existing.id, existing.format, source, options);
}

/** Only a genuinely missing reading copy may be regenerated for a live
 * Document. A hidden copy still owns the decoding and saved text (#913). */
export function hasReadingCopy(id: DocumentId): boolean {
  const file = documentFile(id, 'epub');
  if (file.exists) return true;
  if (listedInParent(file)) throw new Error('The saved reading copy is inaccessible. Try again later.');
  return false;
}

/**
 * Keep the file `identifyFile` read, under its Document Id, moved or copied as
 * `options` says. Read `source.name` before this, never after (`identifyFile`).
 */
export function keepFile(added: AddedDocument, source: File, options: KeepOptions, register?: () => void): void {
  const { id, format } = added.identity;
  if (!needsReadingCopy(format)) {
    if (!register && format === 'epub') {
      retireChangedPublication(id, () => {
        const kept = documentFile(id, format);
        return kept.exists && epubIds(kept, () => null)?.filesId === added.filesId;
      });
    }
    keepDocument(id, format, source, options, register);
    return;
  }
  if (!added.sourceBytes) throw new Error('The original file is missing. Add the document again.');
  const readingCopy = added.readingCopy;
  keepDocument(id, format, added.sourceBytes, options, () => {
    const installReadingCopy = () => {
      // A concurrent import may have registered its own decoding while this
      // one was choosing an encoding. Only duplicates keep that live copy.
      if (!register && hasReadingCopy(id)) return;
      if (!readingCopy) throw new Error('The reading copy was removed during import. Add the document again.');
      if (!register) retireChangedPublication(id);
      keepDocument(id, 'epub', readingCopy, options, register);
    };
    const images = added.manuscript?.shareZip;
    if (images) keepDocument(id, 'zip', images, options, installReadingCopy);
    else installReadingCopy();
  });
  if (options.move && source.uri !== documentFile(id, format).uri) removeImportCopy(source, options);
}

/**
 * Open the publication for a Document the Library already holds.
 *
 * Throws when the file is gone, in those words. The design file says an entry
 * that no longer points at a file "says so when it is tapped rather than
 * pretending"; this is where the saying happens, and it is deliberately not a
 * silent `null` that a caller could render as an empty reader.
 */
export async function openDocument(identity: DocumentIdentity, title: string): Promise<OpenDocument> {
  const file = documentFile(identity.id, identity.format);
  if (!file.exists) {
    throw new Error(`${title} is in the Library but its file is not on this device any more. The entry is kept; add the book again to read it.`);
  }
  if (identity.format === 'pdf') return { identity, title, packageUri: file.uri };
  const archive = identity.format === 'epub' ? file : documentFile(identity.id, 'epub');
  if (!archive.exists) throw new Error('The reading copy is missing. Add the original file again to restore it.');
  return { identity, title, packageUri: await prepareEpubPublication(identity.id, archive) };
}

/** The file's name without its extension: what a Document is called until the owner renames it (#226). */
export function titleFromFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}
