import { describe, expect, it } from 'vitest';
import { chapterCount, downloadedRows, listedInManage, marker, readingChapter, voiceChoices, type Marker } from '../../src/app/download-rows';
import { fragmentOf, type ContentsRow } from '../../src/core/document/contents';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
import type { Chapter, DownloadTask } from '../../src/offline/model';

const chapter = (id: string, textCount = 17, prepared = true): Chapter => ({ id, title: id, depth: 0, parent: null, texts: [], textCount, prepared });
const task = (state: DownloadTask['state'], chapters: string[], extra: Partial<DownloadTask> = {}): DownloadTask =>
  ({ id: 't', document: 'book', voice: { provider: 'fish', voice: 'A', label: 'A' }, chapters, state, error: null, failed: [], ...extra });
const saved = (count: number, complete = false) => ({ id: 'x', count, complete });

describe('what a chapter row shows in Downloads', () => {
  it('an untouched chapter is a checkbox and a complete one a check', () => {
    expect(marker(chapter('a'), undefined, undefined, false)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('a'), saved(17, true), undefined, false)).toEqual({ kind: 'check' });
  });
  it('a chapter of a running download is a ring with its saved fraction, empty while it waits its turn', () => {
    const t = task('downloading', ['a', 'b'], { writing: ['a'] });
    expect(marker(chapter('a'), saved(3), t, false)).toEqual({ kind: 'ring', fraction: 3 / 17, spinning: false, halted: false });
    expect(marker(chapter('b'), undefined, t, false)).toEqual({ kind: 'ring', fraction: 0, spinning: false, halted: false });
    expect(marker(chapter('b', 0, false), undefined, t, false)).toMatchObject({ kind: 'ring', fraction: 0, spinning: false });
  });
  it('spins only on the chapter whose text is being counted', () => {
    const t = task('preparing', ['a', 'b'], { writing: ['a'] });
    expect(marker(chapter('a', 0, false), undefined, t, false)).toMatchObject({ kind: 'ring', spinning: true });
    expect(marker(chapter('b', 0, false), undefined, t, false)).toMatchObject({ kind: 'ring', spinning: false });
  });
  it('spins on the chapter being counted while the arc of the one before it still fills (#311)', () => {
    const t = task('downloading', ['a', 'b', 'c'], { writing: ['a', 'b'] });
    expect(marker(chapter('a'), saved(15), t, false)).toEqual({ kind: 'ring', fraction: 15 / 17, spinning: false, halted: false });
    expect(marker(chapter('b', 0, false), undefined, t, false)).toMatchObject({ kind: 'ring', spinning: true });
    // Prepared ahead and not begun: an empty ring, still.
    expect(marker(chapter('c', 0, false), undefined, t, false)).toMatchObject({ kind: 'ring', fraction: 0, spinning: false });
    // A restored download still naming them spins nothing.
    expect(marker(chapter('b', 0, false), undefined, task('queued', ['a', 'b'], { writing: ['a', 'b'] }), false)).toMatchObject({ spinning: false });
  });
  it('holds the triangle while the download waits for the owner and the square while it goes on by itself', () => {
    for (const state of ['paused', 'blocked', 'interrupted'] as const)
      expect(marker(chapter('a'), saved(3), task(state, ['a']), false)).toMatchObject({ kind: 'ring', halted: true });
    for (const state of ['queued', 'preparing', 'downloading', 'waiting'] as const)
      expect(marker(chapter('a'), saved(3), task(state, ['a']), false)).toMatchObject({ kind: 'ring', halted: false });
  });
  it('holds the triangle on a chapter the owner paused while the rest of the download goes on (#56)', () => {
    const t = task('downloading', ['a', 'b'], { writing: ['b'], paused: ['a'] });
    expect(marker(chapter('a'), saved(3), t, false)).toEqual({ kind: 'ring', fraction: 3 / 17, spinning: false, halted: true });
    expect(marker(chapter('b'), saved(5), t, false)).toMatchObject({ kind: 'ring', halted: false });
  });
  it('a failed chapter and a finished download go back to the checkbox', () => {
    expect(marker(chapter('a'), saved(3), task('downloading', ['a', 'b'], { failed: ['a'], writing: ['b'] }), false)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('a'), saved(3), task('done', ['a']), false)).toEqual({ kind: 'checkbox' });
  });
  it('a complete chapter is a check even inside a running download', () => {
    expect(marker(chapter('a'), saved(17, true), task('downloading', ['a', 'b'], { writing: ['b'] }), false)).toEqual({ kind: 'check' });
  });
});

describe('what Manage downloads lists', () => {
  it('lists saved audio, complete or partial, as a checkbox and nothing else', () => {
    expect(marker(chapter('a'), saved(17, true), undefined, true)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('a'), saved(3), undefined, true)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('a'), saved(0), undefined, true)).toBeNull();
    expect(marker(chapter('a'), undefined, undefined, true)).toBeNull();
  });
  it('shows the ring only on the chapter being written; the rest of the download is a checkbox with audio and absent without', () => {
    const t = task('downloading', ['a', 'b', 'c'], { writing: ['a'] });
    expect(marker(chapter('a'), saved(3), t, true)).toMatchObject({ kind: 'ring', fraction: 3 / 17, halted: false });
    expect(marker(chapter('b'), saved(5), t, true)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('c'), undefined, t, true)).toBeNull();
  });
  it('shows a ring on every chapter being written, which cannot be chosen, as at a chapter\'s end (#311)', () => {
    const t = task('downloading', ['a', 'b', 'c'], { writing: ['a', 'b'] });
    expect(marker(chapter('a'), saved(15), t, true)).toMatchObject({ kind: 'ring', fraction: 15 / 17, halted: false });
    expect(marker(chapter('b'), saved(2), t, true)).toMatchObject({ kind: 'ring', fraction: 2 / 17, halted: false });
    expect(marker(chapter('c'), undefined, t, true)).toBeNull();
  });
  it('shows no ring while nothing is being written, even on the chapter a restored download still names', () => {
    for (const state of ['queued', 'waiting'] as const)
      expect(marker(chapter('a'), saved(3), task(state, ['a', 'b'], { writing: ['a'] }), true)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('b'), undefined, task('queued', ['a', 'b'], { writing: ['b'] }), true)).toBeNull();
  });
  it('a paused download leaves its partial chapters deletable and its untouched ones unlisted', () => {
    const t = task('paused', ['a', 'b'], { writing: [] });
    expect(marker(chapter('a'), saved(3), t, true)).toEqual({ kind: 'checkbox' });
    expect(marker(chapter('b'), undefined, t, true)).toBeNull();
  });
  it('the chapter being counted is listed by its spinning ring although nothing is saved yet', () => {
    expect(marker(chapter('a', 0, false), undefined, task('preparing', ['a'], { writing: ['a'] }), true)).toMatchObject({ kind: 'ring', spinning: true });
  });
});

describe('which rows Manage downloads lists', () => {
  const heading = (id: string, parent: string | null = null): Chapter => ({ id, title: id, depth: parent ? 1 : 0, parent, texts: [], textCount: 0 });
  const under = (id: string, parent: string): Chapter => ({ ...chapter(id), depth: 1, parent });
  const plan = [heading('Volume 1'), under('c1', 'Volume 1'), under('c2', 'Volume 1'), heading('Volume 2'), under('c3', 'Volume 2')];
  const markers = (of: Record<string, Marker | null>) => new Map(plan.map((c) => [c.id, of[c.id] ?? null]));
  it('lists a heading only above a listed chapter, and never an untouched sibling', () => {
    expect([...listedInManage(plan, markers({ c1: { kind: 'checkbox' } }))]).toEqual(['c1', 'Volume 1']);
  });
  it('lists nothing when nothing has a marker', () => {
    expect(listedInManage(plan, markers({})).size).toBe(0);
  });
  it('lists a nested heading chain once, up to the top', () => {
    const deep = [...plan, heading('Part A', 'Volume 2'), under('c4', 'Part A')];
    const seen = listedInManage(deep, new Map(deep.map((c) => [c.id, c.id === 'c4' ? { kind: 'ring', fraction: 0.5, spinning: false, halted: false } as Marker : null])));
    expect([...seen].sort()).toEqual(['Part A', 'Volume 2', 'c4']);
  });
});

describe('which row the download drawer marks and opens at (#88)', () => {
  const at = (id: string, section: number | null, fragment = ''): Chapter => ({ ...chapter(id), section, fragment });
  // A cover the drawer hides (no text), a volume heading on its own title page,
  // two chapters sharing one file, and a copyright page the drawer hides too.
  const shown = [at('Volume 1', 2), at('c1', 3), at('c2a', 4, 'one'), at('c2b', 4, 'two'), at('c3', 6), at('unlisted', null)];
  it('marks the chapter whose file the reading is in', () => {
    expect(readingChapter(shown, { sectionIndex: 3 })).toBe('c1');
    expect(readingChapter(shown, { sectionIndex: 6 })).toBe('c3');
  });
  it('marks the volume heading when the reading is on its own page', () => {
    expect(readingChapter(shown, { sectionIndex: 2 })).toBe('Volume 1');
  });
  it('marks the first of the chapters sharing a file while only the file is known, as Contents does', () => {
    expect(readingChapter(shown, { sectionIndex: 4 })).toBe('c2a');
  });
  it('marks the nearest shown row before a file with no row of its own', () => {
    expect(readingChapter(shown, { sectionIndex: 5 })).toBe('c2a');
    expect(readingChapter(shown, { sectionIndex: 40 })).toBe('c3');
  });
  it('marks nothing before the first shown row, or with no reading at all', () => {
    expect(readingChapter(shown, { sectionIndex: 0 })).toBeNull();
    expect(readingChapter(shown, null)).toBeNull();
    expect(readingChapter([], { sectionIndex: 3 })).toBeNull();
  });
  it('marks the heading of a folded volume, whose chapters are not shown', () => {
    expect(readingChapter([at('Volume 1', 2), at('Volume 2', 7)], { sectionIndex: 4 })).toBe('Volume 1');
  });
  it('marks the chapter the reading is in, in a shared file, once the page has said where each starts (#212)', () => {
    const anchors = new Map([['one', 0], ['two', 4]]);
    expect(readingChapter(shown, { sectionIndex: 4, block: 2, anchors })).toBe('c2a');
    expect(readingChapter(shown, { sectionIndex: 4, block: 4, anchors })).toBe('c2b');
    const continuation = { sectionIndex: 5, block: 0, anchorsBySection: new Map([[4, anchors]]) };
    expect(readingChapter(shown, continuation)).toBe('c2b');
    // A folded volume still answers for its chapters.
    expect(readingChapter([at('Volume 1', 2), at('Volume 2', 7)], { sectionIndex: 4, block: 4, anchors })).toBe('Volume 1');
  });
});

describe('which Contents rows carry the Downloaded check (#134)', () => {
  /** A Contents row as the renderer's navigation gives it: the href as written, and the spine item it resolved to. */
  const row = (href: string, target: number | null, depth = 0, heading = false): ContentsRow =>
    ({ id: href, label: href, depth, heading, section: 0, target, fragment: fragmentOf(href), href });
  /** The download plan's chapter for one navigation entry, as the app's own reading of the navigation makes it. */
  const entry = (id: string, section: number | null, fragment = '', extra: Partial<Chapter> = {}): Chapter =>
    ({ id, title: id, depth: 0, parent: null, texts: [], textCount: 17, prepared: true, section, fragment, ...extra });
  /** Saved sentences per chapter in the Player's Voice; 17 of 17 is Downloaded. */
  const savedIn = (counts: Record<string, number>) =>
    new Map(Object.entries(counts).map(([id, count]) => [id, { id, count, complete: count === 17 }]));

  it('checks a Downloaded chapter, and not one with only some sentences saved', () => {
    const rows = [row('a.xhtml', 0), row('b.xhtml', 1), row('c.xhtml', 2)];
    const chapters = [entry('nav.0', 0), entry('nav.1', 1), entry('nav.2', 2)];
    expect(downloadedRows(rows, chapters, savedIn({ 'nav.0': 17, 'nav.1': 3, 'nav.2': 0 }))).toEqual(new Set([0]));
  });
  it('checks a volume heading when every chapter under it with something to speak is Downloaded, and not when one is missing', () => {
    // Volume 1's title page has nothing to speak; Volume 2's has a line of its own.
    const rows = [row('v1.xhtml', 1, 0, true), row('c1.xhtml', 2, 1), row('c2.xhtml', 3, 1), row('v2.xhtml', 4, 0, true), row('c3.xhtml', 5, 1)];
    const chapters = [
      entry('nav.0', 1, '', { textCount: 0 }), entry('nav.0.0', 2, '', { parent: 'nav.0', depth: 1 }), entry('nav.0.1', 3, '', { parent: 'nav.0', depth: 1 }),
      entry('nav.1', 4), entry('nav.1.0', 5, '', { parent: 'nav.1', depth: 1 }),
    ];
    expect(downloadedRows(rows, chapters, savedIn({ 'nav.0': 0, 'nav.0.0': 17, 'nav.0.1': 17, 'nav.1': 17, 'nav.1.0': 9 }))).toEqual(new Set([0, 1, 2]));
  });
  it('never checks a row with nothing to speak, or a row that cannot be opened', () => {
    // A cover, a row whose href the renderer could not resolve although the
    // app's own reading of the navigation did, and an ordinary chapter.
    const rows = [row('cover.xhtml', 0), row('../elsewhere/c1.xhtml', null), row('c2.xhtml', 2)];
    const chapters = [entry('nav.0', 0, '', { textCount: 0 }), entry('nav.1', 1), entry('nav.2', 2)];
    expect(downloadedRows(rows, chapters, savedIn({ 'nav.0': 0, 'nav.1': 17, 'nav.2': 17 }))).toEqual(new Set([2]));
  });
  it('matches each row to its own chapter by the part and fragment it points to, not by position', () => {
    // The renderer and the app read the navigation separately: here the app
    // kept an entry with no link the renderer dropped, and added a part the
    // contents do not list. A volume heading and its first chapter point at the
    // same file, and a chapter's fragment arrives percent-encoded in the href.
    const rows = [
      row('v1.xhtml', 1, 0, true), row('v1.xhtml', 1, 1), row('v1-2.xhtml#%E7%AB%A0', 2, 1),
      row('c3.xhtml', 4),
    ];
    const chapters = [
      entry('nav.0', 1, '', { textCount: 0 }), entry('nav.0.0', 1, '', { parent: 'nav.0', depth: 1 }),
      entry('nav.0.1', 2, '章', { parent: 'nav.0', depth: 1 }),
      entry('nav.1', null, '', { title: 'Untitled chapter', textCount: 0 }),
      entry('section-3', 3, ''), entry('nav.2', 4),
    ];
    // The volume's second chapter is partly saved: the heading is not checked,
    // although the first chapter, which shares its file, is.
    expect(downloadedRows(rows, chapters, savedIn({ 'nav.0.0': 17, 'nav.0.1': 5, 'section-3': 17, 'nav.2': 17 }))).toEqual(new Set([1, 3]));
    // Once the second chapter is saved too, the whole volume is.
    expect(downloadedRows(rows, chapters, savedIn({ 'nav.0.0': 17, 'nav.0.1': 17, 'nav.2': 17 }))).toEqual(new Set([0, 1, 2, 3]));
  });
  it('checks nothing when nothing is saved in the Voice, as for a Voice that was never downloaded', () => {
    const rows = [row('a.xhtml', 0), row('b.xhtml', 1)];
    expect(downloadedRows(rows, [entry('nav.0', 0), entry('nav.1', 1)], new Map())).toEqual(new Set());
    expect(downloadedRows(rows, [], new Map())).toEqual(new Set());
  });
});

describe('the counts the Download drawer writes (#144)', () => {
  it('agree in number with the chapters they count', () => {
    expect(chapterCount(0, 'downloaded')).toBe('0 chapters downloaded');
    expect(chapterCount(1, 'downloaded')).toBe('1 chapter downloaded');
    expect(chapterCount(2, 'downloaded')).toBe('2 chapters downloaded');
    expect(chapterCount(1, 'failed')).toBe('1 chapter failed');
    expect(chapterCount(3, 'failed')).toBe('3 chapters failed');
  });
});

describe('Switch voice\'s entries (#329)', () => {
  const providers = { fish: 'Fish Audio', azure: 'Azure', openrouter: 'OpenRouter' } as Parameters<typeof voiceChoices>[1];
  it('keeps different Voice IDs with the same name on a single OpenRouter Model distinguishable (#899)', () => {
    const model = 'elevenlabs/multilingual-v2';
    const voices = ['one', 'two', 'two'].map(id => ({
      provider: 'openrouter' as const, voice: openRouterVoiceId(model, id), label: 'Sarah',
    }));
    expect(voiceChoices(voices, providers).map(v => v.label)).toEqual([
      'Sarah · one (OpenRouter · elevenlabs/multilingual-v2)',
      'Sarah · two (OpenRouter · elevenlabs/multilingual-v2)',
    ]);
  });
  it('lists a Voice once, by its id where it has no name, and names the Provider only where two names are the same', () => {
    expect(voiceChoices([
      { provider: 'fish', voice: 'b', label: 'Bea' },
      { provider: 'fish', voice: 'b', label: 'Bea' },
      { provider: 'azure', voice: 'en-US-Ava', label: '' },
      { provider: 'azure', voice: 'a', label: 'Adam' },
      { provider: 'fish', voice: 'a', label: 'Adam' },
    ], providers).map(({ value, label }) => [value, label])).toEqual([
      ['azure/a', 'Adam (Azure)'], ['fish/a', 'Adam (Fish Audio)'], ['fish/b', 'Bea'], ['azure/en-US-Ava', 'en-US-Ava'],
    ]);
  });
});
