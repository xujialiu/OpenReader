import { expect, it } from 'vitest';
import { alignedTokenSpans } from '../../../src/core/align';
import { createLocator, matchAnchor, readingPlaceAt } from '../../../src/core/document';
import { boundedTokenSpans, occurrences } from '../../../src/core/document/anchor-search';
import { resolveResume } from '../../../src/renderer/cursor';
import { segmentDocument } from '../../../src/app/segment';
import type { ReportedBlock } from '../../../src/renderer/messages';

const words = Array<string>(2000).fill('a');
words[1000] = 'z';
const quote = words.join(' ') + '.';
const edited = quote.replace(' z ', ' x ');
const locator = createLocator('epub', 'epubcfi(/6/2!/4/2)');

function block(text: string, i = 0): ReportedBlock {
  return { id: '0.' + i, text, cfi: 'epubcfi(/6/2!/4/' + (2 + 2 * i) + ')', role: 'paragraph', section: 's.xhtml', sectionIndex: 0 };
}

function stored(prefix: string, suffix: string) {
  return readingPlaceAt(locator, prefix + quote + suffix, prefix.length, prefix.length + quote.length);
}

it('bounds token reads for a long common prefix and an edited word in 8 repeated copies (#467)', () => {
  const source = Array.from({ length: 8 }, (_, i) => [String(i), ...edited.slice(0, -1).split(' ')]).flat();
  const limit = 16 * (words.length + source.length);
  let reads = 0;
  function counted(values: string[]) {
    return new Proxy(values, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key) && ++reads > limit) {
          throw new Error('token reads exceeded the linear budget of ' + limit);
        }
        return Reflect.get(target, key, receiver);
      },
    });
  }
  const q = counted(words);
  const b = counted(source);
  expect([...occurrences(b, q)]).toEqual([]);
  const exhaustive = alignedTokenSpans(q, source.map((key, i) => ({ key, start: i, end: i + 1 })), 1400);
  // Consume a mistakenly admitted exhaustive search so the counter bounds the test itself.
  expect(exhaustive?.next()).toBeUndefined();
  const found = boundedTokenSpans(q, b, ['7'], [], 1400, 0.5);
  expect([...found!]).toEqual([{ start: source.length - words.length, end: source.length - 1, paired: 1999 }]);
  const dense = boundedTokenSpans(q, b, ['a'], ['a'], 1400, 0.5);
  expect([...dense!]).toEqual([]);
  expect(reads).toBeLessThan(limit);
});

it.each(['prefix', 'suffix'] as const)('resumes the late edited copy identified by its %s above the LCS budget', side => {
  const copies = Array.from({ length: 8 }, (_, i) => side === 'prefix' ? `Marker ${i}. ${edited}` : `${edited} Marker ${i}.`);
  const page = block(copies.join(' '));
  const utterances = segmentDocument([page], 'en');
  const start = page.text.lastIndexOf(edited);
  const utterance = utterances.findIndex(u => u.spans.some(span => span.start <= start && start < span.end));
  expect(utterance).toBeGreaterThan(0);
  const position = side === 'prefix' ? stored('Marker 7. ', '') : stored('', ' Marker 7.');
  expect(resolveResume(position, utterances, [page], { spine: 1, reported: new Set([0]) })).toEqual({
    outcome: 'resumed', utterance, agreement: 'aligned', moved: null,
  });
});

it('leaves indistinguishable long edited copies unresolved', () => {
  const page = block(Array<string>(8).fill('Before. ' + edited + ' After.').join(' '));
  const result = resolveResume(stored('Before. ', ' After.'), segmentDocument([page], 'en'), [page], { spine: 1, reported: new Set([0]) });
  expect(result).toEqual({ outcome: 'lost', because: 'text-disagreed', why: 'ambiguous' });
});

it('keeps an inconclusive large Block from silently losing to an aligned match elsewhere', () => {
  const position = stored('Before. ', ' After.');
  const unresolved = block('a '.repeat(16_000) + 'z.', 1);
  const elsewhere = block(quote.toUpperCase(), 2);
  const pages = [unresolved, elsewhere];
  const result = resolveResume(position, segmentDocument(pages, 'en'), pages, { spine: 1, reported: new Set([0]) });
  expect(result).toEqual({ outcome: 'lost', because: 'locator-did-not-resolve', why: 'uncertain' });
  const exact = [unresolved, block(quote, 2)];
  expect(resolveResume(position, segmentDocument(exact, 'en'), exact, { spine: 1, reported: new Set([0]) })).toMatchObject({
    outcome: 'resumed', agreement: 'exact', moved: 'locator-did-not-resolve',
  });
});

it('finds the last of 10,000 edited copies on the bounded path', () => {
  const sentence = 'The ' + 'quick '.repeat(20) + 'fox returns.';
  const text = Array.from({ length: 10_000 }, (_, i) => `Marker ${i}. ${sentence}`).join(' ').replaceAll('fox', 'old fox');
  const anchor = { exact: sentence, prefix: 'Marker 9999. ', suffix: '' };
  expect(matchAnchor(anchor, text)).toMatchObject({
    start: text.lastIndexOf('The '), end: text.length - 1, matched: 1, context: 2, ambiguous: false,
  });
});

it('rules out an unrelated large Block with too few copies of a common word', () => {
  const other = 'a ' + 'other '.repeat(5000);
  const q = stored('Before. ', ' After.');
  const pages = [block(other, 1), block(quote.toUpperCase(), 2)];
  expect(resolveResume(q, segmentDocument(pages, 'en'), pages, { spine: 1, reported: new Set([0]) })).toMatchObject({
    outcome: 'resumed', agreement: 'aligned', moved: 'locator-did-not-resolve',
  });
});
