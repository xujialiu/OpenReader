import { describe, expect, it } from 'vitest';
import { pdfNavigation } from '../../src/app/pdf-navigation';
import { contentsOf } from '../../src/core/document/contents';

describe('PDF Contents with omitted outline levels', () => {
  it.each([
    { depths: [1, 2, 2, 1, 2, 1], visible: [0, 1, 1, 0, 1, 0] },
    { depths: [0, 2, 3, 2, 1, 0], visible: [0, 1, 2, 1, 1, 0] },
    { depths: [0, 1, 2, 2, 1, 0], visible: [0, 1, 2, 2, 1, 0] },
  ])('preserves siblings and targets at source depths $depths', ({ depths, visible }) => {
    const outline = depths.map(depth => ({ depth, title: 'Overview', page: 0 }));
    const { rows } = contentsOf(pdfNavigation({ outline, pages: [] }), ['document.pdf']);
    expect(rows.map(row => row.depth)).toEqual(visible);
    expect(rows.map(row => row.fragment)).toEqual(depths.map((_, i) => 'h' + i));
    expect(rows.map(row => row.heading)).toEqual(visible.map((d, i) => !d && visible[i + 1] === 1));
  });
});
