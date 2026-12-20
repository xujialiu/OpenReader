import { describe, expect, it } from 'vitest';
import type { PdfLayout, PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfPlan } from '../../../src/offline/pdf-plan';
import { PdfReader } from '../../../src/renderer/pdf-reader';

function pageOf(lines: string[]): PdfPage {
  const page: PdfPage = { lines: [], text: '', label: '', width: 600, height: 800 };
  for (const [index, text] of lines.entries()) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x: 40, y: 90 + index * 30, width: 460, height: 12 });
  }
  return page;
}

function targets(page: PdfPage, titles: string[], ys: number[] = []) {
  const outline = titles.map((title, index) => ({ page: 0, depth: 0, title, y: ys[index] }));
  return buildPdfLayout({ pages: [page], outline });
}

function destinations(layout: PdfLayout) {
  const reader = new PdfReader();
  const starts: number[] = [];
  reader.attach({ command: async json => {
    const command = JSON.parse(json);
    if (command.kind === 'go') starts.push(command.ranges[0].start);
  } }, layout, 0, () => {}, () => {}, () => {}, () => {});
  layout.source.outline.forEach((_, i) => reader.goToLocation('document.pdf#h' + i));
  reader.detach();
  return starts;
}

describe('PDF outline destinations', () => {
  const names = ['Overview', 'First survey', 'Overview', 'Second survey', 'Overview'];
  const page = pageOf(names.flatMap((name, i) => [name, 'The survey describes sample ' + i + '.']));

  it.each([[], [0, 0, 0, 0, 0]].map(ys => ({ ys })))('respects the intervening headings with coordinates $ys', ({ ys }) => {
    const layout = targets(page, names, ys);
    const starts = names.map((_, i) => page.lines[2 * i].start);
    expect(destinations(layout)).toEqual(starts);
    const plan = pdfPlan(layout, pdfRanges);
    for (const [i, start] of starts.entries()) {
      expect(layout.anchors.get('h' + i)).toBe(pdfHit(layout, 0, start)?.block);
      expect(plan.chapters[i].texts).toEqual([names[i], 'The survey describes sample ' + i + '.']);
    }
  });

  it('allows multiple entries for one heading and honours explicit reverse destinations', () => {
    const [first, , middle, , next, , , , last] = page.lines;
    expect(destinations(targets(page, ['First survey', 'First survey']))).toEqual([middle.start, middle.start]);
    expect(destinations(targets(page, names, [last.y, middle.y, next.y, 270, first.y])))
      .toEqual([last.start, middle.start, next.start, page.lines[6].start, first.start]);
    expect(destinations(targets(page, ['Overview', 'Overview', 'Overview']))).toEqual(Array(3).fill(first.start));
  });
});
