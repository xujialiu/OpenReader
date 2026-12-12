import type { File } from 'expo-file-system';

/**
 * Expo reports exists=false for both missing and inaccessible files. Only a
 * successful listing can authorize initializing a new record. Let a refused
 * listing or read reach the store's existing write protection.
 */
export function readLocalRecord(file: File): string | null {
  if (!file.exists) {
    const name = file.name;
    if (!file.parentDirectory.list().some(entry => entry.name === name)) return null;
  }
  return file.textSync();
}
