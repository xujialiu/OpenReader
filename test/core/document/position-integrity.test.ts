import { describe, expect, it } from 'vitest';
import { createLocator, readingPlaceAt, resolveReadingPosition, type Place } from '../../../src/core/document';
import { createTextAnchor, matchAnchor } from '../../../src/core/document/anchor';
import { segmentDocument } from '../../../src/app/segment';
import { canonicalCfi, resolveResume } from '../../../src/renderer/cursor';
import type { ReportedBlock } from '../../../src/renderer/messages';

const locator = createLocator('epub', 'epubcfi(/6/2!/4/2)');
const at = (text: string, n: number): Place => ({ text, locator: createLocator('epub', `epubcfi(/6/2!/4/${2 * n})`) });

it('resumes the later sentence with both composed and decomposed accents (#389)', () => {
  const text = 'One. Café déjà. Two. Cafe\u0301 déjà.';
  const block: ReportedBlock = { id: '0.0', text, role: 'paragraph', section: 's.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2!/4/2)' };
  const utterances = segmentDocument([block], 'en');
  expect(utterances).toHaveLength(4);
  const span = utterances[3].spans[0];
  const saved = readingPlaceAt(locator, text, span.start, span.end);
  expect(resolveResume(saved, utterances, [block], { spine: 1, reported: new Set([0]) }))
    .toMatchObject({ outcome: 'resumed', utterance: 3, agreement: 'exact' });
});

describe('a heading is not a substring of a longer word or number (#282)', () => {
  it.each([
    ['Chapter 1', 'Chapter 1.2'], ['Chapter 1.', 'Chapter 1.2'], ['7', '7,000'], ['7', '9.7'],
    ['Chapter 1', 'Chapter 1．2'], ['７', '７，０００'], ['7', '9﹒7'], ['7', '7﹐000'],
    ['٧', '٩٫٧'], ['٧', '٧٬٠٠٠'], ['It', 'It＇s'],
    ['enter', 're\u00adenter'], ['In', 'In\u00adside'], ['In', 'In\u2060side'],
    ['It', 'It’s'], ['We', "We'll"], ['s', "It's"],
  ])('does not verify %s at punctuation inside %s', (heading, other) => {
    const stored = readingPlaceAt(locator, heading, 0, heading.length);
    const blocks = [other, heading].map((text, i): ReportedBlock => ({
      id: '0.' + i, text, cfi: `epubcfi(/6/2!/4/${2 + 2 * i})`, role: 'heading', section: 's.xhtml', sectionIndex: 0,
    }));
    expect(resolveResume(stored, segmentDocument(blocks, 'en'), blocks, { spine: 1, reported: new Set([0]) }))
      .toMatchObject({ outcome: 'resumed', utterance: 1, agreement: 'exact', moved: 'text-disagreed' });
    const wrong = at(other, 1);
    const right = at(heading, 2);
    expect(resolveReadingPosition(stored, { at: () => [], places: () => [wrong, right] }))
      .toMatchObject({ outcome: 'recovered', place: right });
    expect(resolveReadingPosition(stored, { at: () => [], places: () => [wrong] })).toMatchObject({ outcome: 'unresolved' });
  });

  it('allows sentence punctuation, a closing quote and an attested decimal edge', () => {
    expect(matchAnchor(createTextAnchor('7', 0, 1), '7. Next')).toMatchObject({ start: 0, agreement: 'exact' });
    expect(matchAnchor(createTextAnchor('It', 0, 2), '‘It’')).toMatchObject({ start: 1, agreement: 'exact' });
    expect(matchAnchor(createTextAnchor('7', 0, 1), '7． Next')).toMatchObject({ start: 0, agreement: 'exact' });
    expect(matchAnchor(createTextAnchor('9．7', 2, 3), '9．7')).toMatchObject({ start: 2, agreement: 'exact' });
    expect(matchAnchor(createTextAnchor('re\u00adenter', 3, 8), 're\u00adenter')).toMatchObject({ start: 3, agreement: 'exact' });
    expect(matchAnchor(createTextAnchor('9.7', 2, 3), '9.7')).toMatchObject({ start: 2, agreement: 'exact' });
  });

  it.each([
    ['7', '1907'], ['Chapter 1', 'Chapter 10'], ['第1章', '第10章'],
    ['第一章', '第一章节'], ['猫', '猫咪'], ['é', 'café'], ['𠀀', '𠀀𠀁'],
  ])('finds %s, never %s, through either locator or fallback', (heading, longer) => {
    const stored = readingPlaceAt(locator, heading, 0, heading.length);
    const wrong = at(longer, 1);
    const right = at(heading, 2);
    for (const candidates of [[], [wrong]]) {
      expect(resolveReadingPosition(stored, { at: () => candidates, places: () => [wrong, right] })).toMatchObject({ outcome: 'recovered', locator: right.locator, start: 0 });
      expect(resolveReadingPosition(stored, { at: () => candidates, places: () => [wrong] })).toMatchObject({ outcome: 'unresolved' });
    }
  });

  it('does not let token/approximate matching rescue a rejected substring', () => {
    const heading = 'Volume One Chapter 1';
    const anchor = createTextAnchor(heading, 0, heading.length);
    expect(matchAnchor(anchor, 'Volume One Chapter 10')).toBeNull();
    expect(matchAnchor(anchor, 'Volume  One Chapter 10')).toBeNull();
    const text = 'Volume One Chapter 10. Volume  One Chapter 1';
    expect(matchAnchor(anchor, text)).toMatchObject({ start: text.indexOf('Volume  One'), agreement: 'aligned' });
  });

  it('keeps source offsets through NFC/NFD, whitespace and punctuation controls', () => {
    const anchor = createTextAnchor('Café', 0, 4);
    expect(matchAnchor(anchor, ' Cafe\u0301 ')).toMatchObject({ start: 1, end: 6, agreement: 'exact' });
    expect(matchAnchor(anchor, 'Cafe\u0301ine')).toBeNull();
    expect(matchAnchor(createTextAnchor('Chapter 1.', 0, 10), 'Chapter 1.')).toMatchObject({ start: 0, end: 10 });
    expect(matchAnchor(createTextAnchor('Chapter 1', 0, 9), ' Chapter  1 ')).toMatchObject({ agreement: 'aligned' });
  });

  it('allows adjacent CJK text when the stored context attests that boundary', () => {
    const text = '春夏秋冬';
    expect(matchAnchor(createTextAnchor(text, 1, 3), text)).toMatchObject({ start: 1, end: 3 });
    expect(matchAnchor(createTextAnchor('夏秋', 0, 2), text)).toBeNull();
  });
});

describe('the outer context cut can split a token (#775)', () => {
  it.each([
    ['1 is the number you were given? Yes. 11 is the number you were given? Yes.', 3, null],
    ['Yes. You should type in the number 11. Yes. You should type in the number 1.', 0, null],
    ['11 is the number you were given? Yes. 12 is the number you were given? Yes.', 3, 3],
    ['Yes. You should type in the number 11. Yes. You should type in the number 21.', 0, 0],
    ['Yes. You should type in the number e\u0301. Yes. You should type in the number e.', 0, null],
    ['Yes. You should type in the number e\u0301. Yes. You should type in the number i.', 0, 0],
    ['Yes. You should type in the number e. Yes. You should type in the number é.', 0, 0],
    ['Cafe is the number you were given? Yes. Cafe\u0301 is the number you were given? Yes.', 3, 3],
    ['1 is the number you had given? Yes. 𝟙1 is the number you had given? Yes.', 3, null],
    ['1 is the number you had given? Yes. 11 is the number you had given? Yes.', 1, 1],
    ['Yes. You should type in my number 1𝟙. Yes. You should type in my number 1.', 0, null],
    ['11 is the cafe\u0301 number you used? Yes. 12 is the cafe\u0301 number you used? Yes.', 3, 3],
  ] as const)('uses only the retained context in %s', (text, saved, expected) => {
    const block: ReportedBlock = { id: '0.0', text, role: 'paragraph', section: 's.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2!/4/2)' };
    const utterances = segmentDocument([block], 'en');
    const span = utterances[saved].spans[0];
    const position = readingPlaceAt(locator, text, span.start, span.end);
    expect(position.anchor.exact).toBe('Yes.');
    const result = resolveResume(position, utterances, [block], { spine: 1, reported: new Set([0]) });
    expect(result).toMatchObject(expected === null ? { outcome: 'lost', why: 'ambiguous' } : { outcome: 'resumed', utterance: expected });
  });

  it('keeps a short uncut context distinct from part of a longer number', () => {
    expect(matchAnchor(createTextAnchor('1? Yes.', 3, 7), '1? Yes. 11? Yes.')).toMatchObject({ start: 3, ambiguous: false });
  });
});

describe('every occurrence can be the stored one (#283)', () => {
  it.each([64, 65, 100])('finds the last Yes. among %i copies through the real splitter and cursor', (copies) => {
    const text = Array.from({ length: copies }, (_, i) => `Is this number ${i}? Yes.`).join(' ');
    const block: ReportedBlock = { id: '0.0', text, role: 'paragraph', section: 's.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2!/4/2)' };
    const utterances = segmentDocument([block], 'en');
    const index = utterances.length - 1;
    expect(utterances[index].text).toBe('Yes.');
    const span = utterances[index].spans[0];
    const stored = readingPlaceAt(locator, text, span.start, span.end);
    expect(resolveResume(stored, utterances, [block], { spine: 1, reported: new Set([0]) })).toMatchObject({ outcome: 'resumed', utterance: index });
  });

  it('finds a late occurrence in a large Block without rescoring the whole Block per hit', () => {
    const text = Array.from({ length: 10_000 }, (_, i) => `Question ${i}? Yes.`).join(' ');
    const start = text.lastIndexOf('Yes.');
    expect(matchAnchor(createTextAnchor(text, start, start + 4), text)).toMatchObject({ start, ambiguous: false });
  });

  it.each([0, 63, 64, 80, 99])('uses context for occurrence %i, by exact characters and by tokens', (copy) => {
    const original = Array.from({ length: 100 }, (_, i) => `Is this number ${i}? Yes indeed.`).join(' ');
    const start = original.indexOf('Yes indeed.', original.indexOf(`number ${copy}?`));
    const stored = readingPlaceAt(locator, original, start, start + 'Yes indeed.'.length);
    for (const text of [original, original.replaceAll('Yes indeed.', 'Yes  indeed.')]) {
      const expected = text.indexOf('Yes', text.indexOf(`number ${copy}?`));
      for (const candidates of [[{ locator, text }], []]) {
        expect(resolveReadingPosition(stored, { at: () => candidates, places: () => [{ locator, text }] })).toMatchObject({ start: expected, ambiguous: false });
      }
    }
  });

  it.each([true, false])('refuses indistinguishable copies even when the locator resolves: %s', (resolves) => {
    const text = Array(100).fill('Yes.').join(' ');
    const stored = readingPlaceAt(locator, text, 200, 204);
    expect(resolveReadingPosition(stored, { at: () => resolves ? [{ locator, text }] : [], places: () => [{ locator, text }] })).toMatchObject({ outcome: 'unresolved', search: 'ambiguous' });
    const block: ReportedBlock = { id: '0.0', text, role: 'paragraph', section: 's.xhtml', sectionIndex: 0, cfi: resolves ? 'epubcfi(/6/2!/4/2)' : 'epubcfi(/6/2!/4/4)' };
    expect(resolveResume(stored, segmentDocument([block], 'en'), [block], { spine: 1, reported: new Set([0]) })).toMatchObject({ outcome: 'lost', why: 'ambiguous' });
  });
});

it.each(['x]', 'x[1]', 'x]a', 'x^]a', 'x[1]:title', 'x[1]!a', 'x[1],b', 'x[1]/ref', 'x[1]/2'])('resolves a peer locator at a repeated paragraph with element ID %s (#531)', id => {
  const blocks = ['epubcfi(/6/2[c0]!/4/2)', `epubcfi(/6/2[c0]!/4/4[${id}])`].map((cfi, index): ReportedBlock =>
    ({ cfi, text: 'A repeated word.', id: '0.' + index, role: 'paragraph', section: 's.xhtml', sectionIndex: 0 }));
  const saved = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), blocks[1].text, 0, blocks[1].text.length);
  expect.soft(canonicalCfi(blocks[1].cfi)).toBe('epubcfi(/6/2!/4/4)');
  expect(resolveResume(saved, segmentDocument(blocks, 'en'), blocks, { spine: 1, reported: new Set([0]) }))
    .toMatchObject({ outcome: 'resumed', utterance: 1, agreement: 'exact' });
});
