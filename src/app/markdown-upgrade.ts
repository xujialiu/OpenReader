import { FileMode, type File } from 'expo-file-system';
import { Alert } from 'react-native';
import { asDocumentId, documentIdOf } from '../core/document/identity';
import type { LibraryEntry } from '../core/document/library';
import { bytesAsArchive, type ArchiveBytes } from '../core/document/zip';
import { replaceEpubPublication } from './epub-publication';
import { documentFile } from './library';
import { markdownCopy, verifyMarkdownUpdate } from './markdown-copy';
import { readHighlights } from './saved-highlight-store';
import type { Library } from './use-library';

function confirmUpdate(title: string): Promise<boolean> {
  return new Promise(resolve => Alert.alert('Update reading copy?',
    '“' + title + '” was imported with an earlier version of Markdown support. Saved audio will be kept and checked again.', [
      { text: 'Keep existing', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Update', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }));
}

function openArchive(file: File) {
  const handle = file.open(FileMode.ReadOnly);
  return {
    get size() { return file.size; },
    read(offset: number, length: number) {
      handle.offset = offset;
      return handle.readBytesSync(length);
    },
    close() { handle.close(); },
  } satisfies ArchiveBytes & { close(): void };
}

function version(file: File, id: string) {
  const archive = openArchive(file);
  try { return markdownCopy(archive, id).current ? null : documentIdOf(archive); }
  finally { archive.close(); }
}

/** Only a committed archive rename can expose the new marker at this path.
 * Resolve a pending Recheck before any Download is restored on cold launch. */
export function currentMarkdownNavigation(document: string) {
  const id = asDocumentId(document);
  if (!id) throw new Error('The Markdown Document Id is invalid.');
  const file = documentFile(id, 'epub');
  if (!file.exists) return null;
  const archive = openArchive(file);
  try {
    const copy = markdownCopy(archive, id);
    return copy.current ? copy.navigation() : null;
  } finally { archive.close(); }
}

/** Called only for an explicit reimport of the same Markdown Document Id.
 * False leaves normal duplicate handling (including ZIP link binding) to the
 * importer. Refusals throw so the importer can report them with batch failures. */
export async function offerMarkdownUpgrade(
  library: Library, entry: LibraryEntry, makeCopy: () => Promise<Uint8Array | null>,
): Promise<boolean> {
  if (entry.format !== 'md') return false;
  const { id } = entry;
  const file = documentFile(id, 'epub');
  if (!file.exists) return false; // The ordinary import path repairs a missing copy.
  let original;
  try { original = version(file, id); }
  catch { throw new Error('The existing Markdown reading copy could not be checked. It was left in place.'); }
  if (!original || !await confirmUpdate(entry.title)) return false;

  const changed = 'The Document changed during the update. Import it again to retry.';
  const { assertMarkdownIdle, recheckMarkdownCopy } = await import('../offline/runtime');
  function checkEntry() {
    library.assertWritable();
    if (library.current(id) !== entry) throw new Error(changed);
    assertMarkdownIdle(id);
  }
  try {
    checkEntry();
    const candidate = await makeCopy();
    if (!candidate) return false;
    checkEntry();
    const marks = readHighlights(id);
    const snapshot = JSON.stringify(marks);
    const kept = openArchive(file);
    let navigation;
    try {
      if (documentIdOf(kept) !== original) throw new Error(changed);
      navigation = await verifyMarkdownUpdate(entry, marks, kept, bytesAsArchive(candidate));
    } finally { kept.close(); }

    await replaceEpubPublication(id, file, candidate, publish => recheckMarkdownCopy(id, navigation, () => {
      // Reading, sync, deletion and another import can all run while a prompt
      // or extraction yields. No await between the final checks and the swap.
      checkEntry();
      if (version(file, id) !== original || JSON.stringify(readHighlights(id)) !== snapshot) throw new Error(changed);
      publish();
    }));
    return true;
  } catch (problem) {
    const reason = problem instanceof Error ? problem.message : 'The new Markdown reading copy could not be saved.';
    throw new Error('Could not update the reading copy. ' + reason);
  }
}
