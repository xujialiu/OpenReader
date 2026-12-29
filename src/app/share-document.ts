/**
 * **Share** (CONTEXT.md): hand a copy of one Document's file to another app or
 * person through the phone's own share sheet (#95, ADR 0059).
 *
 * EPUB and PDF copies can include Saved Highlights and Notes. Sharing any
 * other format hands over the original bytes. A Markdown ZIP contains only
 * the selected manuscript and its pictures (ADR 0106).
 *
 * ## Why a copy
 *
 * iOS names a shared file after the last part of its path, and the kept file's
 * name is its Document Id (`library.ts`). The shared copy takes the Library
 * name (`share-name.ts`). It is kept in the cache, in a folder of
 * its own that is emptied before the next share rather than after this one:
 * the share sheet closes before AirDrop or Mail has necessarily finished reading
 * what it was given, and the phone may empty the cache itself whenever it needs
 * the room.
 */
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import type { DocumentId, LibraryEntry } from '../core/document';
import { writeAnnotatedEpub } from '../core/document/annotated-epub';
import { needsReadingCopy } from '../core/document/identity';
import type { SavedHighlight } from '../core/document/saved-highlight';
import { debugLog, describeProblem, shortId } from '../debug/debug-log';
import { documentFile } from './library';
import { markdownZipFile } from './markdown-files';
import { readHighlights } from './saved-highlight-store';
import { sharedFileName, type ShareFormat } from './share-name';
import { MEDIA_TYPE } from './source-format';

/** The cache folder the named copy is made in. */
const SHARE_DIRECTORY = 'share';
let sharing = false;

export function hasMarkdownZip(id: DocumentId): boolean {
  return markdownZipFile(id).exists;
}

/**
 * Open the share sheet for this Document, and settle when the sheet has gone.
 *
 * It rejects with a sentence for the owner: the drawer shows the message as it
 * is (Q6 on #95), so it names what went wrong in their words.
 */
export async function shareDocument(entry: Pick<LibraryEntry, 'id' | 'format' | 'title'>, includeHighlights: boolean,
  format: ShareFormat = entry.format, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  if (format !== entry.format && !(format === 'epub' && needsReadingCopy(entry.format)) &&
      !(format === 'zip' && entry.format === 'md')) {
    throw new Error('This document cannot be shared in that format.');
  }
  const kept = format === 'zip' ? markdownZipFile(entry.id) : documentFile(entry.id, format);
  if (!kept.exists) {
    debugLog('document', `share ${shortId(entry.id)}: no file`);
    throw new Error('The requested file for this book is no longer on this device. Add the book again to share it.');
  }
  if (sharing) throw new Error('Another book is being shared.');
  sharing = true;
  const started = Date.now();
  try {
    const outbox = new Directory(Paths.cache, SHARE_DIRECTORY);
    if (outbox.exists) outbox.delete();
    outbox.create({ intermediates: true, idempotent: true });
    const copy = new File(outbox, sharedFileName(entry.title, format));
    const marks = includeHighlights && (format === 'epub' || format === 'pdf') ? readHighlights(entry.id) : [];
    try {
      if (!marks.length) {
        kept.copySync(copy);
      } else if (format === 'pdf') {
        const { exportPdf } = await import('./pdf');
        if (signal?.aborted) return;
        await exportPdf(kept.uri, copy.uri, marks);
      } else {
        await annotateEpub(kept, copy, marks);
      }
    } catch (error) {
      if (copy.exists) copy.delete();
      throw error;
    }
    // Wait for the writer to close before removing a withdrawn copy. Once
    // submitted, the receiving app can still need this file after dismissal.
    if (signal?.aborted) {
      if (copy.exists) copy.delete();
      return;
    }
    debugLog('document', `share ${shortId(entry.id)} as `, { documentText: copy.name }, `: copied in ${Date.now() - started} ms`);
    const mimeType = format === 'zip' ? 'application/zip' : MEDIA_TYPE[format];
    await Sharing.shareAsync(copy.uri, { mimeType, dialogTitle: entry.title });
    debugLog('document', `share ${shortId(entry.id)}: sheet closed after ${Date.now() - started} ms`);
  } catch (problem) {
    debugLog('document', `share ${shortId(entry.id)} failed: ${describeProblem(problem)}`);
    throw new Error(`This book could not be shared: ${problem instanceof Error ? problem.message : String(problem)}`);
  } finally { sharing = false; }
}

async function annotateEpub(kept: File, copy: File, marks: SavedHighlight[]): Promise<void> {
  copy.create();
  const input = kept.open(FileMode.ReadOnly);
  try {
    const output = copy.open(FileMode.WriteOnly);
    try {
      await writeAnnotatedEpub({ size: kept.size, read(offset, length) {
        input.offset = offset;
        return input.readBytesSync(length);
      } }, marks, bytes => output.writeBytesSync(bytes));
    } finally { output.close(); }
  } finally { input.close(); }
}
