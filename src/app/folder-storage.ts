import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { createFolderStore, parseFolders } from '../core/folders';

/** Separate from the Library/Positions File: folder organization belongs to this device, not to Zotero sync. */
export function openFolderStore() {
  const file = new File(Paths.document, 'library-folders.json');
  return createFolderStore({
    read: () => {
      if (file.exists) return file.textSync();
      // Older builds removed the committed file before moving the staged tree.
      const pending = new File(Paths.document, 'library-folders.pending.json');
      if (!pending.exists) return null;
      const text = pending.textSync();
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
