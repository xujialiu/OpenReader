import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { createFolderStore, parseFolders } from '../core/folders';
import { readLocalRecord } from './local-record';

/** Separate from the Library/Positions File: folder organization belongs to this device, not to Zotero sync. */
export function openFolderStore() {
  const file = new File(Paths.document, 'library-folders.json');
  return createFolderStore({
    read: () => {
      const committed = readLocalRecord(file);
      if (committed !== null) return committed;
      // Older builds removed the committed file before moving the staged tree.
      const pending = new File(Paths.document, 'library-folders.pending.json');
      const text = readLocalRecord(pending);
      if (text === null) return null;
      parseFolders(text);
      if (!offlineNative) throw new Error('Atomic folder storage is unavailable.');
      offlineNative.replaceFile(pending.uri, file.uri);
      return text;
    },
    write: (text) => {
      if (!offlineNative) throw new Error('Atomic folder storage is unavailable.');
      offlineNative.writeJson(file.uri, text);
    },
    id: () => `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
  });
}
