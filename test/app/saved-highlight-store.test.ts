import { expect, it, vi } from 'vitest';
import { openDatabaseSync } from '../sqlite-sync';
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
  removeHighlights('book', [earlier]);
  restoreHighlight('book', both[0]);
  expect(readHighlights('book')).toEqual(both);
  removeHighlights('book', [earlier, later]);
  expect(readHighlights('book')).toEqual([]);
  clearDocumentHighlights('another');
  expect(readHighlights('another')).toEqual([]);
});

it('moves the edited mark, merging an exact collision with its own colour and identity', () => {
  const a = { section: 0, cfi: 'a', text: 'white cloud', block: 0, offset: 0, endBlock: 0 };
  const b = { ...a, cfi: 'b', text: 'cloud soil', offset: 6 };
  const id = saveHighlight('move', a, 'One', 'one', 'pink');
  const other = saveHighlight('move', b, 'One', 'one', 'blue');
  saveHighlightNote('move', id, 'First line.', 100);
  saveHighlightNote('move', other, 'Second line.', 200);
  const elsewhere = saveHighlight('other', b, 'One', 'one', 'green');
  moveHighlight('move', id, b, 'One', 'one');
  expect(readHighlights('move')).toEqual([{ ...b, id, document: 'move', chapter: 'One', chapterKey: 'one', colour: 'pink',
    note: 'First line.\n\nSecond line.', noteCreatedAt: 100 }]);
  expect(readHighlights('other')[0]).toMatchObject({ id: elsewhere, colour: 'green' });
  removeHighlights('move', [id]);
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
  removeHighlights('notes', [id]);
  expect(() => saveHighlightNote('notes', id, 'stale edit', 500)).toThrow();
  expect(readHighlights('notes')).toEqual([]);
});

it('opens a pre-Note database and attaches writing to the existing highlight', async () => {
  const old = openDatabaseSync();
  old.execSync(`CREATE TABLE highlight (id INTEGER PRIMARY KEY AUTOINCREMENT, document TEXT NOT NULL,
    section INTEGER NOT NULL, cfi TEXT NOT NULL, text TEXT NOT NULL, block INTEGER NOT NULL, offset INTEGER NOT NULL,
    endBlock INTEGER NOT NULL, chapter TEXT NOT NULL, chapterKey TEXT NOT NULL, colour TEXT NOT NULL, UNIQUE(document, cfi));
    INSERT INTO highlight VALUES (42, 'old', 0, 'range', 'saved words', 1, 2, 1, 'One', '1', 'blue');`);
  vi.resetModules();
  vi.doMock('expo-sqlite', () => ({ openDatabaseSync: () => old }));
  try {
    const store = await import('../../src/app/saved-highlight-store');
    expect(store.readHighlights('old')[0]).toMatchObject({ id: 42, text: 'saved words', colour: 'blue', note: null });
    store.saveHighlightNote('old', 42, 'Still here', 100);
    expect(store.readHighlights('old')[0]).toMatchObject({ id: 42, cfi: 'range', note: 'Still here', noteCreatedAt: 100 });
  } finally {
    vi.doUnmock('expo-sqlite');
    vi.resetModules();
  }
});
