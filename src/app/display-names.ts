import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { readLocalRecord } from './local-record';

/** ADR 0003: new information goes in a sibling file, not the shared catalogue. */
const file = () => new File(Paths.document, 'display-names.json');
function storedNames(): Record<string, unknown> {
  const text = readLocalRecord(file());
  if (text === null) return {};
  const parsed = JSON.parse(text);
  if (parsed?.version !== 1 || !parsed.names || typeof parsed.names !== 'object' || Array.isArray(parsed.names)) {
    throw new Error('Display names could not be read. The file has been kept.');
  }
  return parsed.names;
}

/** Fall back to the catalogue title for a damaged row. Other edits preserve that row. */
export function displayNames(): Record<string, string> {
  const names = Object.entries(storedNames()).filter((row): row is [string, string] =>
    typeof row[1] === 'string' && row[1].trim().length > 0);
  return Object.fromEntries(names);
}

export function saveDisplayName(id: string, name: string): void {
  write({ ...storedNames(), [id]: name });
}
/**
 * Drop the name kept for a Document Id, when the same EPUB is added again as a
 * new entry (#180): the name went with the entry the owner deleted, and left
 * here it would come back over the file's name at the next launch.
 */
export function forgetDisplayName(id: string): void {
  const { [id]: _forgotten, ...names } = storedNames();
  write(names);
}
function write(names: Record<string, unknown>): void {
  const value = JSON.stringify({ version: 1, names });
  if (offlineNative) offlineNative.writeJson(file().uri, value);
  else file().writeSync(value);
}
