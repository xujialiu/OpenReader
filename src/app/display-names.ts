import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { readLocalRecord } from './local-record';

/** ADR 0003: new information goes in a sibling file, not the shared catalogue. */
const file = () => new File(Paths.document, 'display-names.json');
interface DisplayNameFile { version: 1; names: Record<string, unknown> }

function read(): DisplayNameFile {
  const text = readLocalRecord(file());
  if (text === null) return { version: 1, names: {} };
  const parsed = JSON.parse(text);
  if (parsed?.version !== 1 || !parsed.names || typeof parsed.names !== 'object' || Array.isArray(parsed.names)) {
    throw new Error('Display names could not be read. The file has been kept.');
  }
  return parsed;
}

/** Fall back to the catalogue title for a damaged row. Other edits preserve that row. */
export function displayNames(): Record<string, string> {
  const names = Object.entries(read().names).filter((row): row is [string, string] =>
    typeof row[1] === 'string' && row[1].trim().length > 0);
  return Object.fromEntries(names);
}

export function saveDisplayName(id: string, name: string): void {
  const record = read();
  record.names[id] = name;
  write(record);
}
/**
 * Drop the name kept for a Document Id, when the same EPUB is added again as a
 * new entry (#180): the name went with the entry the owner deleted, and left
 * here it would come back over the file's name at the next launch.
 */
export function forgetDisplayName(id: string): void {
  const record = read();
  delete record.names[id];
  write(record);
}
function write(record: DisplayNameFile): void {
  const value = JSON.stringify(record);
  if (offlineNative) offlineNative.writeJson(file().uri, value);
  else file().writeSync(value);
}
