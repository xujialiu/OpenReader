import type { File } from 'expo-file-system';

/**
 * Expo reports exists=false for both missing and inaccessible files. Only a
 * successful listing can authorize initializing a new record. Let a refused
 * listing or read reach the store's existing write protection.
 */
export function listedInParent(file: File): boolean {
  const name = file.name;
  return file.parentDirectory.list().some(entry => entry.name === name);
}

export function readLocalRecord(file: File): string | null {
  if (!file.exists && !listedInParent(file)) return null;
  return file.textSync();
}
