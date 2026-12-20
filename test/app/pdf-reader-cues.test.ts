import { expect, it } from 'vitest';
import { skippedPages } from '../../src/renderer/pdf-reader';

it('counts physical pages and adds distinct PDF labels without duplicating numbers', () => {
  const pages = ['1', 'ii', 'iii', '4', '5', '6', ' 7 ', '1'].map(label =>
    ({ label, text: '', width: 500, height: 600, lines: [] }));
  expect(skippedPages([1], pages)).toBe('Skipped page 2 (ii)');
  expect(skippedPages([0], pages)).toBe('Skipped page 1');
  expect(skippedPages([1, 2, 7], pages)).toBe('Skipped pages 2 (ii)–3 (iii), 8 (1)');
  expect(skippedPages([3, 4, 5, 6], pages)).toBe('Skipped pages 4–7');
});
