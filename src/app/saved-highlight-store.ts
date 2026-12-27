import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import type { PdfSource } from '../core/document/pdf';
import { intersects, selectionOffset, selectionRanges } from '../core/document/pdf-passage';
import type { HighlightColour, HighlightGroup, Passage, SavedHighlight } from '../core/document/saved-highlight';

let database: SQLiteDatabase | undefined;
function db(): SQLiteDatabase {
  if (database) return database;
  const connection = openDatabaseSync('saved-highlights.db');
  connection.withTransactionSync(() => {
    connection.execSync(`
    CREATE TABLE IF NOT EXISTS highlight (
      id INTEGER PRIMARY KEY AUTOINCREMENT, document TEXT NOT NULL, section INTEGER NOT NULL,
      cfi TEXT NOT NULL, text TEXT NOT NULL, rangeText TEXT, block INTEGER NOT NULL, offset INTEGER NOT NULL,
      endBlock INTEGER NOT NULL, chapter TEXT NOT NULL, chapterKey TEXT NOT NULL, colour TEXT NOT NULL,
      note TEXT, noteCreatedAt INTEGER, UNIQUE(document, cfi)
    );
    CREATE TABLE IF NOT EXISTS pen (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), colour TEXT NOT NULL);
    `);
    if (!connection.getFirstSync("SELECT name FROM pragma_table_info('highlight') WHERE name = 'note'")) {
      connection.execSync('ALTER TABLE highlight ADD COLUMN note TEXT; ALTER TABLE highlight ADD COLUMN noteCreatedAt INTEGER;');
    }
    if (!connection.getFirstSync("SELECT name FROM pragma_table_info('highlight') WHERE name = 'rangeText'")) {
      connection.execSync('ALTER TABLE highlight ADD COLUMN rangeText TEXT');
    }
  });
  database = connection;
  return connection;
}

export function readHighlights(document: string, pdf?: PdfSource): SavedHighlight[] {
  return orderHighlights(db().getAllSync<SavedHighlight>('SELECT * FROM highlight WHERE document = ?', document), pdf);
}

export function orderHighlights(rows: SavedHighlight[], pdf?: PdfSource): SavedHighlight[] {
  rows.sort((a, b) => a.section - b.section || a.block - b.block || a.offset - b.offset || a.id - b.id);
  if (rows.length < 2 || !rows[0].cfi.startsWith('pdf-selection:')) return rows;
  // Older PDF marks used speech Block numbers. All versions have a
  // physical page, even while waiting for the current column order (#705).
  const positions = rows.map(row => {
    const first = selectionRanges(row.cfi)[0];
    return { row, page: first?.page ?? row.block, offset: pdf && first ? selectionOffset(pdf, first) : 0 };
  });
  positions.sort((a, b) => a.page - b.page || a.offset - b.offset);
  return positions.map(p => p.row);
}

export function saveHighlight(document: string, passage: Passage, chapter: string, chapterKey: string, colour?: HighlightColour): number {
  const exact = db().getFirstSync<SavedHighlight>('SELECT * FROM highlight WHERE document = ? AND cfi = ?', document, passage.cfi);
  if (exact && !colour) return exact.id;
  return joinHighlights(document, { passage, members: exact ? [exact] : [] }, { kind: 'save', chapter, chapterKey, colour })!.id;
}

export function colourHighlight(document: string, id: number, colour: HighlightColour): SavedHighlight {
  const connection = db();
  let result: SavedHighlight | null = null;
  connection.withTransactionSync(() => {
    result = connection.getFirstSync<SavedHighlight>(
      'UPDATE highlight SET colour = ? WHERE document = ? AND id = ? RETURNING *', colour, document, id);
    if (result) connection.runSync('INSERT OR REPLACE INTO pen VALUES (1, ?)', colour);
  });
  if (!result) throw new Error('The highlight is no longer available.');
  return result;
}

export function saveHighlightNote(document: string, id: number, text: string, createdAt: number): SavedHighlight {
  // expo-sqlite binds TEXT as a C string. A pasted NUL would truncate the Note.
  const note = text.trim() ? text.replaceAll('\0', '\ufffd') : null;
  const result = db().getFirstSync<SavedHighlight>(`UPDATE highlight SET note = ?,
    noteCreatedAt = CASE WHEN ? IS NULL THEN NULL ELSE COALESCE(noteCreatedAt, ?) END
    WHERE document = ? AND id = ? RETURNING *`, note, note, createdAt, document, id);
  if (!result) throw new Error('The highlight is no longer available.');
  return result;
}

type JoinAction =
  | { kind: 'upgrade' }
  | { kind: 'save'; chapter: string; chapterKey: string; colour?: HighlightColour }
  | { kind: 'move'; mark: Pick<SavedHighlight, 'id' | 'cfi'>; chapter: string; chapterKey: string };

/** A delayed measurement may refer to a mark already moved or removed. */
export function joinHighlights(document: string, group: HighlightGroup, action: JoinAction,
  snapshot?: readonly Pick<SavedHighlight, 'id' | 'cfi'>[]): SavedHighlight | null {
  const connection = db();
  const { section, cfi, text, rangeText, block, offset, endBlock } = group.passage;
  let result: SavedHighlight | null = null;
  connection.withTransactionSync(() => {
    const rows = connection.getAllSync<SavedHighlight>(
      'SELECT * FROM highlight WHERE document = ? AND section = ? ORDER BY block, offset, id', document, section);
    const current = new Map(rows.map(row => [row.id, row]));
    const matches = (member: { id: number; cfi: string }) => current.get(member.id)?.cfi === member.cfi;
    if ((snapshot && (snapshot.length !== rows.length || !snapshot.every(matches))) ||
      !group.members.every(matches) || (action.kind === 'move' && !matches(action.mark))) return;
    const ids = new Set(group.members.map(member => member.id));
    if (action.kind === 'upgrade' && ids.size < 2) return;
    if (action.kind === 'move') ids.add(action.mark.id);
    const affected = rows.filter(row => ids.has(row.id));
    if (action.kind === 'upgrade') {
      // Undo may have restored a passage after the chapter measured this
      // group. Never fold two Notes around a missing contribution or take
      // another row's range. A fresh report can include the restored row.
      const first = rows.indexOf(affected[0]);
      const last = rows.indexOf(affected[affected.length - 1]);
      if (last - first + 1 !== affected.length || rows.some(row => row.cfi === cfi && !ids.has(row.id))) return;
    }
    const newest = affected.reduce<SavedHighlight | undefined>((last, row) => !last || row.id > last.id ? row : last, undefined);
    const target = action.kind === 'move' ? current.get(action.mark.id) : newest;
    const chapter = action.kind === 'upgrade' ? target!.chapter : action.chapter;
    const chapterKey = action.kind === 'upgrade' ? target!.chapterKey : action.chapterKey;
    const colour = action.kind === 'save'
      ? action.colour ?? connection.getFirstSync<{ colour: HighlightColour }>('SELECT colour FROM pen')?.colour ?? 'yellow'
      : target!.colour;
    let writing = affected.filter(row => row.note !== null);
    // The source offsets of an older PDF Note still locate its words,
    // even when a silent line was filed under an earlier speech Block.
    if (writing.length > 1 && cfi.startsWith('pdf-selection:')) {
      const union = selectionRanges(cfi);
      const positions = writing.map(row => {
        const first = selectionRanges(row.cfi)[0];
        return { row, index: first ? union.findIndex(r => intersects(first, r)) : -1, offset: first?.start ?? 0 };
      });
      if (positions.every(p => p.index >= 0)) {
        positions.sort((a, b) => a.index - b.index || a.offset - b.offset);
        writing = positions.map(p => p.row);
      }
    }
    const note = writing.length ? writing.map(row => row.note).join('\n\n') : null;
    const created = writing[0]?.noteCreatedAt ?? null;
    for (const row of affected) {
      if (row.id !== target?.id) connection.runSync('DELETE FROM highlight WHERE document = ? AND id = ?', document, row.id);
    }
    if (target) {
      result = connection.getFirstSync<SavedHighlight>(`UPDATE highlight SET section = ?, cfi = ?, text = ?, rangeText = ?, block = ?, offset = ?,
        endBlock = ?, chapter = ?, chapterKey = ?, colour = ?, note = ?, noteCreatedAt = ? WHERE document = ? AND id = ? RETURNING *`,
      section, cfi, text, rangeText ?? null, block, offset, endBlock, chapter, chapterKey, colour, note, created, document, target.id);
    } else {
      result = connection.getFirstSync<SavedHighlight>(`INSERT INTO highlight
        (document, section, cfi, text, rangeText, block, offset, endBlock, chapter, chapterKey, colour)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      document, section, cfi, text, rangeText ?? null, block, offset, endBlock, chapter, chapterKey, colour);
    }
    if (action.kind === 'save' && action.colour) connection.runSync('INSERT OR REPLACE INTO pen VALUES (1, ?)', colour);
  });
  return result;
}

export function moveHighlight(document: string, id: number, passage: Passage, chapter: string, chapterKey: string): void {
  const marks = readHighlights(document);
  const mark = marks.find(row => row.id === id);
  if (mark) joinHighlights(document, { passage, members: marks.filter(row => row.cfi === passage.cfi) },
    { kind: 'move', mark, chapter, chapterKey });
}

/** A chapter can join old passages while a removal alert is open. Even the
 * same ID and range may now hold another passage's writing. */
export function removeHighlights(document: string, marks: readonly SavedHighlight[]): void {
  const connection = db();
  connection.withTransactionSync(() => {
    for (const mark of marks) {
      const result = connection.runSync('DELETE FROM highlight WHERE document = ? AND id = ? AND cfi = ? AND note IS ?',
        document, mark.id, mark.cfi, mark.note);
      if (!result.changes) throw new Error('The highlights changed. Select the passage again.');
    }
  });
}

export function restoreHighlight(document: string, mark: SavedHighlight): void {
  const result = db().runSync(`INSERT INTO highlight (id, document, section, cfi, text, rangeText, block, offset, endBlock, chapter, chapterKey, colour, note, noteCreatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(document, cfi) DO NOTHING`,
  mark.id, document, mark.section, mark.cfi, mark.text, mark.rangeText ?? null, mark.block, mark.offset, mark.endBlock, mark.chapter, mark.chapterKey, mark.colour,
  mark.note, mark.noteCreatedAt);
  if (!result.changes) throw new Error('The highlights changed. Could not restore this passage.');
}

export function clearDocumentHighlights(document: string): void {
  db().runSync('DELETE FROM highlight WHERE document = ?', document);
}
export function highlightDeletionNotice(documents: Iterable<string>): string {
  let count = 0;
  for (const document of documents) count += db().getFirstSync<{ n: number }>('SELECT count(*) AS n FROM highlight WHERE document = ?', document)!.n;
  return count ? ` ${count} saved highlight${count === 1 ? '' : 's'} will also be deleted.` : '';
}
