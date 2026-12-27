import { expect, it, vi } from 'vitest';
import { highlightPaintMark } from '../../src/core/document/saved-highlight';
import { openDatabaseSync } from '../sqlite-sync';
import * as highlightStore from '../../src/app/saved-highlight-store';
import { clearDocumentHighlights, colourHighlight, highlightDeletionNotice, moveHighlight, readHighlights, removeHighlights, restoreHighlight, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';

it('preserves exact excerpts, reading order and overlap identity across undo, removal and reimport', () => {
  const cloud = { section: 1, cfi: 'range-b', text: 'cloud soil', block: 3, offset: 6, endBlock: 3 };
  const later = saveHighlight('book', cloud, 'Clouds', 'chapter-1');
  expect(readHighlights('book')[0].colour).toBe('yellow');
  colourHighlight('book', later, 'green');
  const earlier = saveHighlight('book', { ...cloud, cfi: 'range-a', text: 'white cloud', offset: 0 }, 'Clouds', 'chapter-1');
  saveHighlightNote('book', earlier, 'Look up this image.', 100);
  expect(saveHighlight('book', cloud, 'Clouds', 'chapter-1')).toBe(later);
  const both = readHighlights('book');
  expect(both.map((one) => [one.id, one.colour])).toEqual([[earlier, 'green'], [later, 'green']]);
  saveHighlight('another', cloud, 'Clouds', 'chapter-1');
  expect(highlightDeletionNotice(['book', 'another'])).toContain('3 saved highlights');
  removeHighlights('book', [both[0]]);
  restoreHighlight('book', both[0]);
  expect(readHighlights('book')).toEqual(both);
  removeHighlights('book', both);
  expect(readHighlights('book')).toEqual([]);
  clearDocumentHighlights('another');
  expect(readHighlights('another')).toEqual([]);
});

it('moves the edited mark, merging an exact collision with its own colour and identity', () => {
  const a = { section: 0, cfi: 'a', text: 'white cloud', block: 0, offset: 0, endBlock: 0 };
  const b = { ...a, cfi: 'b', text: 'cloud\nsoil', rangeText: 'cloudsoil', offset: 6 };
  const id = saveHighlight('move', a, 'One', 'one', 'pink');
  const other = saveHighlight('move', b, 'One', 'one', 'blue');
  saveHighlightNote('move', id, 'First line.', 100);
  saveHighlightNote('move', other, 'Second line.', 200);
  const elsewhere = saveHighlight('other', b, 'One', 'one', 'green');
  moveHighlight('move', id, b, 'One', 'one');
  expect(readHighlights('move')).toEqual([{ ...b, id, document: 'move', chapter: 'One', chapterKey: 'one', colour: 'pink',
    note: 'First line.\n\nSecond line.', noteCreatedAt: 100 }]);
  const [moved] = readHighlights('move');
  removeHighlights('move', [moved]);
  restoreHighlight('move', moved);
  expect(readHighlights('move')).toEqual([moved]);
  expect(highlightPaintMark(moved)).toMatchObject({ id, text: 'cloudsoil', hasNote: true });
  expect(readHighlights('other')[0]).toMatchObject({ id: elsewhere, colour: 'green' });
  removeHighlights('move', [moved]);
  saveHighlight('move', b, 'One', 'one', 'purple');
  expect(readHighlights('move')[0].colour).toBe('purple');
});

it('saves and clears only the Note on its original mark and never recreates a deleted mark', () => {
  const passage = { section: 0, cfi: 'range', text: 'a line', block: 0, endBlock: 0, offset: 0 };
  const id = saveHighlight('notes', passage, 'One', '1', 'pink');
  expect(readHighlights('notes')[0]).toMatchObject({ note: null, noteCreatedAt: null });
  saveHighlightNote('notes', id, 'first', 100);
  saveHighlightNote('notes', id, '第二行\nAnother thought', 200);
  expect(readHighlights('notes')[0]).toMatchObject({ id, note: '第二行\nAnother thought', noteCreatedAt: 100 });
  saveHighlightNote('notes', id, '  \n', 300);
  expect(readHighlights('notes')[0]).toMatchObject({ id, colour: 'pink', note: null, noteCreatedAt: null });
  saveHighlightNote('notes', id, 'again', 400);
  removeHighlights('notes', readHighlights('notes'));
  expect(() => saveHighlightNote('notes', id, 'stale edit', 500)).toThrow();
  expect(readHighlights('notes')).toEqual([]);
});

it.each([false, true])('retains a legacy excerpt and its range check on upgrade (had Note columns: %s)', async (hadNotes) => {
  const old = openDatabaseSync();
  old.execSync(`CREATE TABLE highlight (id INTEGER PRIMARY KEY AUTOINCREMENT, document TEXT NOT NULL,
    section INTEGER NOT NULL, cfi TEXT NOT NULL, text TEXT NOT NULL, block INTEGER NOT NULL, offset INTEGER NOT NULL,
    endBlock INTEGER NOT NULL, chapter TEXT NOT NULL, chapterKey TEXT NOT NULL, colour TEXT NOT NULL, UNIQUE(document, cfi));
    INSERT INTO highlight VALUES (42, 'old', 0, 'range', 'Redfox', 1, 2, 1, 'One', '1', 'blue');`);
  if (hadNotes) old.execSync(`ALTER TABLE highlight ADD COLUMN note TEXT; ALTER TABLE highlight ADD COLUMN noteCreatedAt INTEGER;
    UPDATE highlight SET note = 'Earlier note', noteCreatedAt = 10;`);
  vi.resetModules();
  vi.doMock('expo-sqlite', () => ({ openDatabaseSync: () => old }));
  try {
    const store = await import('../../src/app/saved-highlight-store');
    const [legacy] = store.readHighlights('old');
    expect(legacy).toMatchObject({ id: 42, text: 'Redfox', colour: 'blue', note: hadNotes ? 'Earlier note' : null });
    expect(highlightPaintMark(legacy)).toMatchObject({ cfi: 'range', text: 'Redfox' });
    store.saveHighlightNote('old', 42, 'Still here', 100);
    expect(store.readHighlights('old')[0]).toMatchObject({ id: 42, cfi: 'range', text: 'Redfox', note: 'Still here', noteCreatedAt: hadNotes ? 10 : 100 });
    store.moveHighlight('old', legacy.id, { ...legacy, cfi: 'shorter', text: 'Red\nfo', rangeText: 'Redfo' }, 'One', '1');
    expect(store.readHighlights('old')[0]).toMatchObject({ id: 42, cfi: 'shorter', text: 'Red\nfo', rangeText: 'Redfo', colour: 'blue', note: 'Still here' });
  } finally {
    vi.doUnmock('expo-sqlite');
    vi.resetModules();
  }
});

it('joins a legacy group atomically in its newest colour and preserves writing in excerpt order', () => {
  const store = highlightStore;
  const at = (cfi: string, text: string, offset: number) => ({ section: 0, cfi, text, block: 0, offset, endBlock: 0 });
  const right = at('right', 'cloud soil', 6), left = at('left', 'white cloud', 0);
  const green = store.saveHighlight('legacy overlap', right, 'One', 'one', 'green');
  const pink = store.saveHighlight('legacy overlap', left, 'One', 'one', 'pink');
  store.saveHighlightNote('legacy overlap', green, 'soil note', 100);
  store.saveHighlightNote('legacy overlap', pink, 'cloud note', 200);
  const members = [{ id: green, cfi: right.cfi }, { id: pink, cfi: left.cfi }];
  const group = { passage: at('union', 'white cloud soil', 0), members };
  expect(store.joinHighlights('legacy overlap', group, { kind: 'upgrade' })?.id).toBe(pink);
  expect(store.readHighlights('legacy overlap')).toMatchObject([
    { id: pink, colour: 'pink', text: 'white cloud soil', note: 'cloud note\n\nsoil note' },
  ]);
  expect(store.joinHighlights('legacy overlap', group, { kind: 'upgrade' })).toBeNull();
});

it('keeps writing after an embedded NUL through a new read and Undo (#808)', () => {
  const document = 'note-control';
  const mark = { cfi: 'p', section: 0, block: 0, endBlock: 0, text: 'Excerpt', offset: 0 };
  const id = saveHighlight(document, mark, 'One', 'one');
  saveHighlightNote(document, id, 'First\0Second\fThird\n✍🏽', 100);
  const [row] = readHighlights(document);
  expect(row.note).toBe('First\ufffdSecond\fThird\n✍🏽');
  removeHighlights(document, [row]);
  restoreHighlight(document, row);
  expect(readHighlights(document)).toEqual([row]);
});
