import type { File } from 'expo-file-system';
import { Alert } from 'react-native';
import type { DocumentId, LibraryEntry } from '../core/document';
import { folderPath, type FolderId } from '../core/folders';
import { debugLog, shortId } from '../debug/debug-log';
import { openDocument } from './document';
import { isInboxFile } from './opened-document';
import type { EncodingChoice } from './text-import';
import { isMarkdownArchive } from './source-format';
import type { AddOptions, Library } from './use-library';

function chooseEncoding(choices: EncodingChoice[]): Promise<string | null> {
  const previews = choices.map(({ encoding, preview }) => `${encoding.toUpperCase()}\n${preview}`);
  return new Promise(resolve => Alert.alert('Choose text encoding', previews.join('\n\n'), [
    ...choices.map(({ encoding }) => ({ text: encoding.toUpperCase(), onPress: () => resolve(encoding) })),
    { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
  ], { cancelable: true, onDismiss: () => resolve(null) }));
}

/**
 * Both arrival paths ask the same two questions. A file already in the Library
 * asks whether to open it, and Cancel never opens or relocates the existing
 * entry. A file whose name a Document in its Folder already has asks whether to
 * keep both, and Cancel keeps nothing (#227).
 */
export async function importDocument(library: Library, source: File,
  options: { move: boolean; folder?: FolderId | null; onSuccess?: () => void },
  openExisting: (id: DocumentId) => void): Promise<void> {
  // A provider can withdraw access before the queued import starts (#733).
  // Wait for dismissal before presenting the next file's prompt.
  if (!source.exists) {
    return new Promise<void>(resolve => Alert.alert('File unavailable',
      'OpenReader can’t access this file. In Library, choose Import file and select it again.',
      [{ text: 'OK', onPress: () => resolve() }], { cancelable: true, onDismiss: resolve }));
  }
  const clearPriorFailure = library.beginOperation('import');
  const { onSuccess, ...placement } = options;
  const complete = () => {
    clearPriorFailure();
    onSuccess?.();
  };
  const discardInboxCopy = () => {
    if (options.move && source.exists && isInboxFile(source)) source.delete();
  };
  const prepare = (entry: LibraryEntry) => {
    // A tap or a Download can join the same EPUB preparation.
    debugLog('document', `preparing imported ${shortId(entry.id)}`);
    void openDocument(entry, entry.title).catch((error: unknown) => {
      debugLog('document', `preparation failed for ${shortId(entry.id)}: ${String(error)}`);
      const current = library.current(entry.id);
      if (current) library.report(`“${current.title}” was saved. Open it to retry preparation.`, 'import');
    });
  };
  const addOptions: AddOptions = { ...placement, chooseEncoding,
    async onMarkdownDuplicate(entry, makeCopy) {
      const { offerMarkdownUpgrade } = await import('./markdown-upgrade');
      if (await offerMarkdownUpgrade(library, entry, makeCopy)) {
        const { refreshReadingProgress } = await import('./document-progress');
        refreshReadingProgress(entry.id);
        prepare(entry);
      }
    },
    nameTaken: ({ name, free, folder }) => new Promise<boolean>((resolve) => {
      Alert.alert('Name already exists', `“${name}”\nLocation: ${folderPath(library.folders.getSnapshot().tree, folder)}\nKeep Both adds this one as “${free}”.`, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Keep Both', onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) });
    }),
  };
  const add = async () => {
    if (!isMarkdownArchive(source.name)) return library.add(source, addOptions);
    try {
      const { importMarkdownArchive } = await import('./markdown-import');
      return await importMarkdownArchive(library, source, addOptions, prepare, complete);
    } finally {
      // Both the picker and Inbox supply private copies. In-place external files stay intact.
      if (options.move && source.exists) source.delete();
    }
  };
  const added = await add().catch((problem: unknown) => {
    try {
      discardInboxCopy();
    } catch (cleanup) {
      throw new Error(`${problem instanceof Error ? problem.message : String(problem)} The Inbox copy could not be removed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`);
    }
    throw problem;
  });
  if (!added) {
    discardInboxCopy();
    return;
  }
  const { entry, duplicate } = added;
  if (!duplicate) {
    complete();
    if (entry.format === 'pdf') {
      const { prepareImportedPdf } = await import('./pdf');
      if (library.current(entry.id)) void prepareImportedPdf(entry.id).catch((error: unknown) => {
        debugLog('document', `PDF preparation ended for ${shortId(entry.id)}: ${String(error)}`);
      });
      return;
    }
    prepare(entry);
    return;
  }
  const tree = library.folders.getSnapshot().tree;
  await new Promise<void>((resolve) => {
    Alert.alert('Document already exists', `“${entry.title}”\nLocation: ${folderPath(tree, tree.documents[entry.id] ?? null)}`, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve() },
      { text: 'Open existing document', onPress: () => {
        if (library.current(entry.id)) { complete(); openExisting(entry.id); }
        else library.report('That document is no longer in the Library. Import it again.', 'import');
        resolve();
      } },
    ], { cancelable: true, onDismiss: resolve });
  });
}
