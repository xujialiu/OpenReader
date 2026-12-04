import { describe, expect, it } from 'vitest';

import { chapterEnd, countdown, sleepChoices, sleepLabel, type ChapterWalk } from '../../src/app/sleep-timer';
import { blockInSection } from '../../src/app/segment';
import { contentsOf } from '../../src/core/document/contents';

/**
 * Where the Sleep Timer's current chapter ends (#326): the last sentence before
 * the Reading would go on into another Contents row by itself, by the rule the
 * Contents marks its row with.
 */

const SPINE = ['cover.xhtml', 'one.xhtml', 'two.xhtml', 'copyright.xhtml', 'three.xhtml'];

/** Utterances by `[section, block]`, one per Block unless a Block is listed twice. */
function walk(
  places: readonly [number, number][],
  from: number,
  options: { ended?: boolean; anchors?: [number, Record<string, number>][]; navigation?: { href: string; label: string }[] } = {},
): ChapterWalk {
  const navigation = (options.navigation ?? [
    { href: 'one.xhtml', label: 'One' },
    { href: 'two.xhtml', label: 'Two' },
    { href: 'three.xhtml', label: 'Three' },
  ]).map((entry, i) => ({ id: `n${i}`, ...entry }));
  return {
    from,
    through: places.length,
    ended: options.ended ?? false,
    placeOf: (at) => (places[at] ? { section: places[at][0], block: places[at][1] } : { section: null, block: null }),
    anchors: new Map((options.anchors ?? []).map(([section, starts]) => [section, new Map(Object.entries(starts))])),
    rows: contentsOf(navigation, SPINE).rows,
  };
}

describe('the end of the current chapter', () => {
  it('is the last sentence of a chapter that is its own file', () => {
    const places: [number, number][] = [[1, 0], [1, 1], [1, 2], [2, 0], [2, 1]];
    expect(chapterEnd(walk(places, 0))).toBe(2);
    expect(chapterEnd(walk(places, 2))).toBe(2);
  });

  it('is where the next chapter starts inside a file that holds several', () => {
    const places: [number, number][] = [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [2, 0]];
    const w = walk(places, 1, {
      navigation: [{ href: 'one.xhtml#a', label: 'One' }, { href: 'one.xhtml#b', label: 'One, part two' }, { href: 'two.xhtml', label: 'Two' }],
      anchors: [[1, { a: 0, b: 3 }]],
    });
    expect(chapterEnd(w)).toBe(2);
    expect(chapterEnd({ ...w, from: 3 })).toBe(4);
  });

  it('reads the unlisted continuation of the last chapter in a shared file (#456)', () => {
    const places: [number, number][] = [[1, 0], [1, 1], [2, 0], [4, 0]];
    const w = walk(places, 0, {
      navigation: [{ href: 'one.xhtml#a', label: 'One' }, { href: 'one.xhtml#b', label: 'Two' }, { href: 'three.xhtml', label: 'Three' }],
      anchors: [[1, { a: 0, b: 1 }]],
    });
    expect(chapterEnd(w)).toBe(0);
    expect(chapterEnd({ ...w, from: 1 })).toBe(2);
    expect(chapterEnd({ ...w, from: 2 })).toBe(2);
  });

  it('takes in a page the Contents does not list, as part of the row before it', () => {
    const places: [number, number][] = [[2, 0], [2, 1], [3, 0], [3, 1], [4, 0]];
    expect(chapterEnd(walk(places, 0))).toBe(3);
  });

  it.each([500, 1000, 2000])('uses linear section-index reads for %i one-sentence paragraphs (#457)', (count) => {
    let reads = 0;
    const blocks = Array.from({ length: count }, () => ({
      get sectionIndex() { reads++; return 1; },
    }));
    const w = walk([], 0, { ended: true });
    expect(chapterEnd({
      ...w, through: count,
      placeOf(at) {
        const block = blockInSection(blocks, at)!;
        return { section: block.sectionIndex, block: block.ordinal };
      },
    })).toBe(count - 1);
    expect(reads).toBeLessThanOrEqual(2 * count);
  });

  it('walks through repeated fragment IDs whose Contents entries point to other files', () => {
    const count = 100;
    const ids = Array.from({ length: count }, (_, i) => [`id${i}`, i] as const);
    const w = walk(ids.map(([, block]) => [1, block]), 0, {
      ended: true,
      navigation: [
        { href: 'one.xhtml', label: 'One' },
        ...ids.map(([id]) => ({ href: `three.xhtml#${id}`, label: id })),
      ],
      anchors: [[1, Object.fromEntries(ids)]],
    });
    let reads = 0;
    const rows = w.rows.map((row) => ({ ...row, get target() { reads++; return row.target; } }));
    expect(chapterEnd({ ...w, rows })).toBe(count - 1);
    expect(reads).toBeLessThanOrEqual(2 * rows.length);
  });

  it('ends the text before the first row where that row starts', () => {
    const places: [number, number][] = [[0, 0], [0, 1], [1, 0]];
    expect(chapterEnd(walk(places, 0))).toBe(1);
  });

  it('is not known while the text laid out so far is all in the row', () => {
    const places: [number, number][] = [[1, 0], [1, 1], [1, 2]];
    expect(chapterEnd(walk(places, 0))).toBeNull();
  });

  it('is the last sentence of the Document when the row runs to its end', () => {
    const places: [number, number][] = [[4, 0], [4, 1], [4, 2]];
    expect(chapterEnd(walk(places, 1, { ended: true }))).toBe(2);
  });
});

describe('the menu and the button', () => {
  it('offers the chapter first, and only with a Contents to end a row of', () => {
    expect(sleepChoices(true).map(sleepLabel)).toEqual([
      'When Current Chapter Ends', '5 Minutes', '10 Minutes', '15 Minutes', '30 Minutes', '45 Minutes', '1 Hour',
    ]);
    expect(sleepChoices(false)).not.toContain('chapter');
  });

  it('counts down in minutes and seconds, rounded up', () => {
    expect(countdown(60 * 60_000)).toBe('60:00');
    expect(countdown(29 * 60_000 + 40_200)).toBe('29:41');
    expect(countdown(400)).toBe('0:01');
    expect(countdown(0)).toBe('0:00');
    expect(countdown(-5)).toBe('0:00');
  });
});
