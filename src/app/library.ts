/**
 * The **Library** on disk: one JSON file, and the Documents it names.
 *
 * ADR 0019 puts the whole of it in the app's own documents directory, written
 * after every change and read once at launch. `core/document/library.ts` owns
 * the *format* — the version rule, the defensive parse, the canonical bytes —
 * and this file owns the only two things that format cannot: where the file is,
 * and where a Document's own bytes are.
 *
 * ## Where a Document's bytes are, and why it is not in the file
 *
 * ADR 0019 said an entry would store "a security-scoped bookmark and re-resolve
 * it on use". It does not, and the reason is measured rather than preferred:
 * **Expo SDK 57 has no API that makes one.** `expo-file-system` starts and stops
 * access on a URL it was already handed (`ios/FileSystemPath.swift:139`) and
 * never calls `URL.bookmarkData`; the string `bookmarkData` appears in no
 * installed `expo-*` or `@expo/*` package. Expo's own type for the directory
 * picker states the consequence in as many words: "On iOS, the selected
 * directory grants temporary read and write access for the current app session
 * only. After the app restarts, you must prompt the user again to regain
 * access." A bookmark is therefore a native module that does not exist yet.
 *
 * There is a second fact that makes the bookmark the wrong shape here even once
 * that module exists. `File.pickFileAsync` **never shows the picked file's own
 * URL to JavaScript at all**: the picker is built `asCopy: true`
 * (`expo-file-system/ios/FilePickingUtils.swift:79`), so what arrives is already
 * a copy in the app's temporary directory. Nothing this app can reach has the
 * original's location to bookmark.
 *
 * So the Document's bytes are kept, and **the Document Id is the file name**.
 * That is not a substitute for the bookmark, it is better than one in the one
 * way that matters to ADR 0003: a bookmark is meaningless on any other device,
 * and the Library file is the candidate for what is synced to the owner's own
 * WebDAV folder. A file named by its own content hash needs no field in the
 * Library file, no sibling file and no device to interpret it — so this build
 * adds **no field** to the version-1 format, which is what `core/document`'s
 * README says growth must look like.
 *
 * A Document whose file has gone is surfaced on the entry rather than deleted
 * (`missing` below), per the design file: a file that is temporarily unreachable
 * is not the same as one the owner threw away.
 *
 * ## Library files
 *
 * - `library.json` — the Library, exactly as `serializeLibrary` writes it. This
 *   is the file ADR 0003 may one day sync, and it holds nothing device-local.
 * - `pdf-incoming.json` — the latest page quotations still awaiting
 *   verification against a PDF on this device (ADR 0107).
 * - `library/<document-id>.<format>` — a Document's original and, for
 *   converted formats, an EPUB with the same Document Id.
 * - `this-device` — the **Device Name** (CONTEXT.md), `iPhone-3f9a2c1b`, for the
 *   **Stamp**. It is in its own file for the same reason the bookmark is not in
 *   the Library file: it means nothing anywhere else. It must survive a relaunch
 *   or the Stamp says nothing, which is why it is written down rather than
 *   generated per session.
 * - `library-id-rule` — which **Document Id rule** the names in `library/` were
 *   computed by (ADR 0004). Also device-local: it describes the files on this
 *   disk. A new file rather than a field, which is ADR 0003's rule for growth and
 *   is here the only shape available — an id from the old rule is
 *   indistinguishable from one from this rule, so nothing *inside* the Library
 *   could ever say which named an entry.
 */

import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { APP_NAME } from '../build/app-name';
import { offlineNative } from '../../modules/open-reader-offline';

import {
  DOCUMENT_ID_RULE,
  serializeLibrary,
  parseLibrary,
  type DocumentId,
  type DocumentFormat,
  type LibraryEntry,
  type LibraryProblem,
} from '../core/document';

import { asDocumentId, importIdsOf } from '../core/document/identity';
import { migrationSentence, planIdMigration, type IdRename } from './document-ids';
import { assertLibraryWritable } from './library-protection';
import { listedInParent, readLocalRecord } from './local-record';
import { restorePdfPercentages } from './pdf-progress-cache';
import { parsePositionsFile, serializePositionsFile, usableItems } from '../core/sync/positions-file';
import { PDF_POSITION_FORMAT, pdfLocator } from '../core/document/pdf-position';
import { itemsOf, planAdoption } from './sync-items';

/** The Library itself. One file, rewritten whole (ADR 0019). */
const LIBRARY_FILE = 'library.json';
const PDF_INCOMING_FILE = 'pdf-incoming.json';

/** Where the Documents' bytes go. A subdirectory, so the Library file is not sitting among books. */
const BOOKS_DIRECTORY = 'library';

/** The device half of a Stamp. */
const DEVICE_FILE = 'this-device';

/**
 * Which **Document Id rule** the files in `library/` are named under
 * (`DOCUMENT_ID_RULE`, ADR 0004).
 *
 * A file of its own rather than a field, which is ADR 0003's rule for how this
 * format grows — and here it is also the only shape that works. An id computed
 * by the rule ADR 0004 replaced "has exactly the shape of one from this rule and
 * cannot be told apart from it", so nothing in the Library file could ever say
 * which rule named an entry. Something outside it has to.
 *
 * It is device-local, like `this-device` and for the same reason: it describes
 * the files on **this** disk, and syncing it would be syncing a fact that is
 * false everywhere else.
 *
 * Absent means "unknown", which is what a Library written before this file
 * existed looks like, so the migration runs. Present and equal to the current
 * rule means every file is already named by it and nothing is read at all — which
 * is what stops a 34 MB book being opened and digested at every launch for ever.
 */
const ID_RULE_FILE = 'library-id-rule';

/**
 * A Document Id as a file name: `sha256:abc…` → `sha256-abc….epub`.
 *
 * The colon is replaced rather than dropped, so the name is still legibly the
 * Document Id when the owner is looking at the directory — which is the same
 * reason ADR 0019 gives for the Library being JSON. A colon is legal on APFS and
 * is displayed as a slash by Finder and by the Files app, which is a confusion
 * with nothing to gain.
 */
type StoredFormat = DocumentFormat | 'zip' | 'md-links.json' | 'epub-files-id.json';

function fileNameOf(id: DocumentId, format: StoredFormat): string {
  return `${id.replace(':', '-')}.${format}`;
}

function booksDirectory(): Directory {
  const directory = new Directory(Paths.document, BOOKS_DIRECTORY);
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

/** Where this Document's bytes are kept. A pure function of its identity, which is what keeps the Library file free of paths. */
export function documentFile(id: DocumentId, format: StoredFormat): File {
  return new File(booksDirectory(), fileNameOf(id, format));
}

// A verified repair may remove ZIP directories that contributed to the
// original Id (#1033). Save its files-only Id before replacing the archive.
// This fact about the original survives a refused placement, but cannot
// vouch for an unrelated publication later found at the same path (#917).
export function rememberRepack(id: DocumentId, filesId: DocumentId): void {
  if (!offlineNative) throw new Error('Atomic document storage is unavailable. The document was not added.');
  offlineNative.writeJson(documentFile(id, 'epub-files-id.json').uri, JSON.stringify(filesId));
}

export function recordedRepack(id: DocumentId): DocumentId | null {
  const proof = readLocalRecord(documentFile(id, 'epub-files-id.json'));
  if (proof === null) return null;
  const filesId = asDocumentId(JSON.parse(proof));
  if (!filesId) throw new Error('Invalid saved EPUB files Id.');
  return filesId;
}

function storedEpubId(recorded: DocumentId, id: DocumentId, filesId: DocumentId): DocumentId | null {
  if (recorded === id || recorded === filesId) return recorded;
  const proof = recordedRepack(recorded);
  if (proof === null) return id; // A legacy archive can still need migration.
  return proof === filesId ? recorded : null;
}

export { removePdfCover } from './pdf-cover';

export function removeDocumentFile(id: DocumentId, format: StoredFormat): void {
  const file = documentFile(id, format);
  if (file.exists || listedInParent(file)) file.delete();
}

export interface KeepOptions {
  move: boolean;
  /** A private copy that can be installed directly by atomic rename. */
  staged?: File;
  onCleanupError?(error: unknown): void;
}

/** Cleanup happens after both the kept file and its Library entry have committed. */
export function removeImportCopy(copy: File | Directory, options: KeepOptions): void {
  try { copy.delete(); }
  catch (error) {
    if (!options.onCleanupError) throw error;
    options.onCleanupError(error);
  }
}

function stagingDirectory(parent: Directory): Directory {
  const staging = new Directory(parent, `.import-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  staging.create();
  return staging;
}

/** Even an Inbox path can change during inspection or a name prompt (#678, #769).
 * Inspect the exact bytes we will rename into the Library. */
export async function withImportSnapshot<T extends { entry: LibraryEntry }>(
  source: File, options: KeepOptions, add: (file: File, options: KeepOptions) => Promise<T | null>,
): Promise<T | null> {
  const staging = stagingDirectory(Paths.cache);
  let result: T | null;
  try {
    const copy = new File(staging, source.name);
    await source.copy(copy);
    // A repack can match an existing EPUB without installing the copy. Keep
    // ownership of the incoming path here for both exits.
    result = await add(copy, { ...options, move: false, staged: copy });
  } catch (problem) {
    discardFailedImport(staging, problem);
  }
  if (result === null) staging.delete();
  else {
    removeImportCopy(staging, options);
    if (options.move) {
      // Comparing paths after commit must not require a new directory write.
      const kept = new File(new Directory(Paths.document, BOOKS_DIRECTORY), fileNameOf(result.entry.id, result.entry.format));
      if (source.uri !== kept.uri) removeImportCopy(source, options);
    }
  }
  return result;
}

function discardFailedImport(staging: Directory, problem: unknown): never {
  try { staging.delete(); }
  catch (cleanup) {
    throw new Error(`${describe(problem)} The temporary copy could not be removed: ${describe(cleanup)}`);
  }
  throw problem;
}

/**
 * Keep these bytes as the Document's own file, and say where they went.
 *
 * Re-adding can repair a kept file, so an existing destination is replaced, not
 * skipped. The Document Id is a ZIP-manifest digest, not a file-integrity check.
 * Expo's overwrite copy/move deletes the destination before copying (#261):
 * stage a complete copy on this filesystem, then commit it with native rename.
 */
export function keepDocument(id: DocumentId, format: StoredFormat, source: File | Uint8Array, options: KeepOptions, register?: () => void): File {
  const destination = documentFile(id, format);
  if (!(source instanceof Uint8Array) && source.uri === destination.uri) {
    register?.();
    return destination;
  }
  if (!offlineNative?.replaceFile) throw new Error('Atomic document storage is unavailable. The document was not added.');

  // A private directory reserves the name without ever overwriting another import.
  const staging = stagingDirectory(booksDirectory());
  const pending = source === options.staged ? source : new File(staging, destination.name);
  // A new entry can reattach previously unlisted bytes. Keep those bytes until
  // the Folder and Library both accept the entry (#309). A duplicate already
  // has an entry and takes the usual atomic replacement path.
  let previous: File | null = null;
  try {
    // A negative existence check can still hide a file (#1042). Refuse
    // before replacing it if listing or backing it up fails.
    if (register && (destination.exists || listedInParent(destination))) {
      previous = new File(staging, `previous.${format}`);
      destination.copySync(previous);
    }
    // Even a move keeps its source until the new file has been committed.
    if (source instanceof Uint8Array) pending.writeSync(source);
    else if (source !== pending) source.copySync(pending);
    offlineNative.replaceFile(pending.uri, destination.uri);
  } catch (problem) {
    discardFailedImport(staging, problem);
  }
  try {
    register?.();
  } catch (problem) {
    try {
      if (previous) offlineNative.replaceFile(previous.uri, destination.uri);
      else destination.delete();
      staging.delete();
    } catch (cleanup) {
      throw new Error(`${describe(problem)} The document file could not be rolled back: ${describe(cleanup)}`);
    }
    throw problem;
  }
  removeImportCopy(staging, options);
  if (options.move && !(source instanceof Uint8Array) && source.uri !== destination.uri) removeImportCopy(source, options);
  return destination;
}

/**
 * What reading the Library file produced, in the terms the screen needs.
 *
 * `frozen` protects a file this build could not read, including a **newer**
 * version (ADR 0003, #233): not merged, rewritten or deleted. The Library is
 * shown empty and says why. The flag outlives a dismissed note, so no later
 * operation can turn a failed load into permission to replace the original.
 */
export interface LoadedLibrary {
  /** Last saved pending quotations. Null means the read failed, undefined means absent. */
  incomingPdf?: string | null;
  entries: LibraryEntry[];
  /** Entries or fields that could not be read, reported rather than dropped in silence (ADR 0003). */
  problems: LibraryProblem[];
  /** Keys in the file this build does not know. Non-empty means another writer knows more about it than this one. */
  ignored: string[];
  /** The file or a Document format could not be read. Nothing may write over it during this session. */
  frozen: boolean;
  /** What went wrong reading it at all, in the words whatever refused used. Never swallowed (philosophy rule 1). */
  note: string | null;
}

const EMPTY: LoadedLibrary = { entries: [], problems: [], ignored: [], frozen: false, note: null };

/** Set up the disposable progress index even on a new, empty Library. */
function withPdfProgress(loaded: LoadedLibrary): LoadedLibrary {
  const cache = () => new File(Paths.cache, 'pdf-reading-progress.json');
  restorePdfPercentages(loaded.entries, {
    read() {
      const file = cache();
      return file.exists ? file.textSync() : null;
    },
    write(value) {
      offlineNative?.writeJson(cache().uri, value);
    },
    source(id) {
      const file = new File(Paths.document, BOOKS_DIRECTORY, fileNameOf(id, 'pdf'));
      const modified = file.modificationTime;
      const size = file.size;
      if (!modified || !size) return null;
      return [Platform.OS, Platform.Version, size, modified].join('/');
    },
  });
  return loaded;
}

// A newer local save or an earlier completed verification can outlive
// removal of the pending copy. Compare against the current Library on retry.
export function readIncomingPdf(entries: readonly LibraryEntry[]) {
  const text = readLocalRecord(new File(Paths.document, PDF_INCOMING_FILE));
  if (text === null) return { text: undefined, entries, adopted: [] };
  const file = parsePositionsFile(text);
  if (!file.ok) throw new Error('Invalid pending PDF positions.');
  const items = usableItems(file.items).filter(item => {
    const at = item.format === PDF_POSITION_FORMAT && pdfLocator(item.locator);
    return at && 'quotation' in at;
  });
  return { text, ...planAdoption(entries, items) };
}

/**
 * Read the Library. Once, at launch (ADR 0019).
 *
 * No file is not a problem — it is the first launch — and is told apart from a
 * file that would not parse, which is.
 */
export function readLibrary(): LoadedLibrary {
  const file = new File(Paths.document, LIBRARY_FILE);
  let text: string | null;
  try {
    text = readLocalRecord(file);
    if (text === null) return withPdfProgress({ ...EMPTY });
  } catch (problem) {
    return { ...EMPTY, frozen: true, note: `The Library file could not be read: ${describe(problem)} Nothing was written.` };
  }

  const parsed = parseLibrary(text);
  if (!parsed.ok) {
    if (parsed.reason === 'newer') {
      return {
        ...EMPTY,
        frozen: true,
        note:
          `The Library file was written by a newer version of ${APP_NAME} (version ${parsed.version}), so this one is ` +
          'leaving it alone rather than rewriting it and destroying what it knows. Update the app to read it.',
      };
    }
    return {
      ...EMPTY,
      frozen: true,
      note:
        parsed.reason === 'not-json'
          ? 'The Library file is not JSON. Nothing has been changed; it is still there to look at.'
          : 'The Library file is JSON but is not a Library. Nothing has been changed; it is still there to look at.',
    };
  }

  // A newer format can share our catalogue version. Its row and Reading
  // Position are absent from parsed.entries, so no write can preserve them.
  const unsupported = parsed.problems.some(problem => problem.why === 'format');
  const loaded: LoadedLibrary = {
    entries: parsed.entries, problems: parsed.problems, ignored: parsed.ignored, frozen: unsupported,
    note: unsupported ? 'Some documents have an unrecognized format and are hidden. The Library is read-only to keep their saved places.' : null,
  };
  if (parsed.entries.some(entry => entry.format === 'pdf')) {
    try {
      const pending = readIncomingPdf(parsed.entries);
      loaded.entries = [...pending.entries];
      loaded.incomingPdf = pending.text;
    } catch (problem) {
      // Keep local reading available. Sync must recover these quotations
      // before it can project the Library or replace the pending file.
      loaded.incomingPdf = null;
      loaded.note ??= describe(problem);
    }
  }
  return withPdfProgress(loaded);
}

/**
 * Write the Library. After every change (ADR 0019).
 *
 * **Throws** when loading the file failed or it knows more than this build does.
 * `ignored` non-empty means another writer put keys in it that this parser did
 * not recognise, and rewriting strips exactly those keys, for every device, with
 * nothing reported — the defect ADR 0003 found in the desktop plugin's positions
 * file. The owner prefers a failure to a warning, and this is the one place the
 * failure can still be prevented.
 */
export function writeLibrary(entries: readonly LibraryEntry[], loaded: LoadedLibrary): void {
  assertLibraryWritable(loaded);
  // Expo writes in place; a refused write can truncate the last saved Library (#260).
  // Its overwrite-move also removes the destination first, so it is no fallback.
  if (!offlineNative) throw new Error('Atomic Library storage is unavailable. Nothing was written.');
  const text = serializeLibrary(entries);
  const file = new File(Paths.document, LIBRARY_FILE);
  const waiting = entries.filter(entry => entry.pdfCandidate);
  if (!waiting.length && !loaded.incomingPdf) {
    offlineNative.writeJson(file.uri, text);
    return;
  }
  let previous = loaded.incomingPdf;
  if (previous === null) {
    const recovered = readIncomingPdf(entries);
    if (recovered.adopted.length) throw new Error('Pending PDF positions must be recovered before saving.');
    previous = recovered.text;
  }
  const pending = serializePositionsFile(itemsOf(waiting, ''));
  // library.json is the commit point for durable operations such as
  // removal. Never report a rejected operation after replacing it.
  const incoming = new File(Paths.document, PDF_INCOMING_FILE);
  if (pending !== previous) offlineNative.writeJson(incoming.uri, pending);
  try {
    offlineNative.writeJson(file.uri, text);
  } catch (error) {
    if (pending !== previous) offlineNative.writeJson(incoming.uri, previous ?? serializePositionsFile([]));
    throw error;
  }
  loaded.incomingPdf = pending;
}

/**
 * The Document Id of the bytes stored under this entry's **current** id, or null
 * where they cannot be read.
 *
 * The same two ranges and the same digest as adding a book (`document.ts`), and
 * for the same reason it is not a whole-file read: ADR 0004's amendment makes an
 * id 220,092 bytes of the owner's 34 MB novel rather than all of it.
 *
 * Null covers both a file that is not there and one `importIdsOf` **refuses** —
 * a file that is not a ZIP, a ZIP64 archive, a short read. ADR 0004 refuses
 * rather than falling back, so a refusal is an answer: this entry is left exactly
 * as it is, and the plan says how many were.
 */
function identifyStored(entry: LibraryEntry): DocumentId | null {
  if (entry.format !== 'epub') return entry.id; // Only EPUB ever used the former identity rule.
  const file = documentFile(entry.id, entry.format);
  if (!file.exists) return null;
  const handle = file.open(FileMode.ReadOnly);
  try {
    const { id, filesId } = importIdsOf({
      size: file.size,
      read: (offset, length) => {
        handle.offset = offset;
        return handle.readBytesSync(length);
      },
    });
    // A repair can add or remove ZIP directories. Keep the verified
    // original key for Notes and Sync (#1025, #1033).
    return storedEpubId(entry.id, id, filesId);
  } catch {
    return null;
  } finally {
    handle.close();
  }
}

/** What the migration did, for the caller that holds the entries. */
export interface IdMigration {
  entries: readonly LibraryEntry[];
  /** What the owner is told, or null where there was nothing to tell them. */
  note: string | null;
}

/**
 * Bring a Library written under an older **Document Id rule** up to this one
 * (ADR 0004).
 *
 * Runs at launch, before anything reads an entry, and does nothing at all on
 * every launch after the first: the rule file records which rule the files are
 * named under, and a match means not one byte is read.
 *
 * `planIdMigration` decides and this performs, in the order that file says:
 * identify the winners, place their bytes, commit the Library, then remove obsolete copies.
 *
 * It refuses to run at all on a Library this build may not write — ADR 0003's
 * frozen file, or one carrying keys this parser does not know. Renaming the files
 * of a Library that cannot be rewritten would point every migrated entry at
 * nothing, which is the worst outcome available here; and the rule file is left
 * unwritten, so an updated build finds the work still to do.
 */
export function migrateDocumentIds(
  loaded: LoadedLibrary,
  hasHighlights: (id: DocumentId) => boolean,
  commit: (renames: readonly IdRename[], save: () => void) => void,
): IdMigration {
  const unchanged: IdMigration = { entries: loaded.entries, note: null };
  const rule = new File(Paths.document, ID_RULE_FILE);
  let recorded: string | null = null;
  try {
    if (rule.exists) recorded = rule.textSync().trim();
  } catch {
    // Unreadable is the same as absent: the migration is safe to run again, and
    // refusing to launch over a file whose whole job is to say "already done"
    // would be the wrong way round.
    recorded = null;
  }
  if (recorded === DOCUMENT_ID_RULE) return unchanged;
  if (loaded.frozen || loaded.ignored.length > 0) return unchanged;

  let plan: ReturnType<typeof planIdMigration>;
  let backups: Directory | undefined;
  const installed = new Map<File, File | null>();
  let protectedBooks = 0;
  try {
    plan = planIdMigration(loaded.entries, entry => {
      const id = identifyStored(entry);
      if (!id || id === entry.id) return id;
      // The bytes may be another book (#769). Detaching an annotated
      // key would let fresh registration erase its Notes (#1066).
      try {
        if (!hasHighlights(entry.id)) return id;
      } catch { /* A failed lookup cannot establish that there are no Notes. */ }
      protectedBooks++;
      return null;
    });
    for (const rename of plan.renames) {
      if (!rename.superseded) {
        const target = documentFile(rename.to, rename.format);
        // A retained file or the losing repack of a live entry can occupy
        // this path. Keep its bytes until all books and stores commit (#1112).
        let previous: File | null = null;
        if (target.exists) {
          backups ??= stagingDirectory(booksDirectory());
          previous = new File(backups, target.name);
          target.copySync(previous);
        } else if (listedInParent(target)) throw new Error('The destination book file is inaccessible.');
        let cleanupError: unknown;
        keepDocument(rename.to, rename.format, documentFile(rename.from, rename.format), {
          move: false, onCleanupError: error => { cleanupError = error; },
        });
        installed.set(target, previous);
        if (cleanupError) throw cleanupError;
      }
    }
    if (plan.entries !== loaded.entries) commit(plan.renames, () => writeLibrary(plan.entries, loaded));
  } catch (problem) {
    let note = `The book files could not be updated: ${describe(problem)}. OpenReader will try again at the next launch.`;
    let restored = true;
    for (const [file, previous] of installed) {
      try {
        if (previous) offlineNative!.replaceFile(previous.uri, file.uri);
        else if (file.exists || listedInParent(file)) file.delete();
      } catch (cleanup) {
        if (previous) {
          restored = false;
          note += ` A book could not be restored. Its backup was retained: ${describe(cleanup)}.`;
        } else note += ` A temporary copy could not be removed: ${describe(cleanup)}.`;
      }
    }
    if (restored && backups) {
      try { backups.delete(); }
      catch (cleanup) { note += ` A temporary copy could not be removed: ${describe(cleanup)}.`; }
    }
    return { entries: loaded.entries, note };
  }
  // Every original stays readable until its replacement and the new catalogue
  // are durable. A cleanup failure can only leave an extra copy on disk.
  const retained = new Set(plan.entries.map((entry) => entry.id));
  try {
    backups?.delete();
    for (const rename of plan.renames) {
      if (!retained.has(rename.from)) documentFile(rename.from, rename.format).delete();
    }
  } catch (problem) {
    return { entries: plan.entries, note: `The Library was updated. An old book file could not be removed: ${describe(problem)}` };
  }
  // A missing file or a short read can be temporary. Keep the next launch
  // eligible to finish migration even if the other entries were updated.
  if (!plan.unreadable) writeIdRule(rule);
  const summary = migrationSentence({ ...plan, unreadable: plan.unreadable - protectedBooks });
  const protection = protectedBooks ? 'Some book files could not be matched to their saved highlights. Their entries were kept.' : null;
  return { entries: plan.entries, note: [summary, protection].filter(Boolean).join(' ') || null };
}

/** Last, and only after the Library has been written: this file is what says the work does not have to be done again. */
function writeIdRule(rule: File): void {
  try {
    rule.writeSync(DOCUMENT_ID_RULE);
  } catch {
    // Not worth a sentence to the owner. The cost of failing to record it is that
    // the next launch reads the shelf's files again and finds nothing to do.
  }
}

/**
 * The shape of a Device Name this app makes: the kind of device, a dash, eight
 * random characters. `iPhone-3f9a2c1b`.
 *
 * Readable on purpose, because it ends up in the positions file on the owner's
 * own server beside the desktop's machine name, and a person looking at that
 * file should be able to tell which line came from which device. Unique on
 * purpose, because two iPhones of one owner are two devices: the random half is
 * what tells them apart, and the kind is only there for the person reading.
 */
const DEVICE_NAME = /^(iPhone|iPad|Android|device)-[a-z0-9]{8}$/;

/**
 * This device's **Device Name** (CONTEXT.md), for a Stamp.
 *
 * Made once and never chosen or changed by the owner (issue #20): the merge
 * never reads it, so a setting for it would be a setting that does nothing
 * (philosophy rule 6). Written down on first use because a name that changed
 * every launch would say nothing about where a position came from.
 *
 * The kind comes from React Native: `Platform.isPad` on iOS, `Platform.OS`
 * elsewhere. `Math.random` rather than a UUID API: `crypto.randomUUID` is not
 * among the globals measured on this Hermes (notes/NOTES_2026-09-19.md, 12:21
 * and 13:20), and not measured means not assumed.
 *
 * A name in the shape an earlier build wrote (`device-…` and sixteen
 * characters) is replaced: the app is unreleased and no other device has ever
 * read it.
 */
export function thisDevice(): string {
  const file = new File(Paths.document, DEVICE_FILE);
  const held = readLocalRecord(file)?.trim();
  if (held && DEVICE_NAME.test(held)) return held;
  const kind = Platform.OS === 'ios' ? (Platform.isPad ? 'iPad' : 'iPhone') : Platform.OS === 'android' ? 'Android' : 'device';
  const made = `${kind}-${(Math.random().toString(36).slice(2, 10) + '00000000').slice(0, 8)}`;
  file.writeSync(made);
  return made;
}

function describe(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem);
}
