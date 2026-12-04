import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../src/core/document/annotated-epub';
import { createLocator, readingPlaceAt } from '../../src/core/document/position';
import { HIGHLIGHT_PALETTE, type SavedHighlight } from '../../src/core/document/saved-highlight';
import { bytesAsArchive } from '../../src/core/document/zip';
import { indexReadingText, readingPercentage } from '../../src/renderer/reading-progress';

const cases = ['explicit groups', 'direct rows', 'direct columns and rows'] as const;

function tableBook(form: typeof cases[number], betweenRows = '\n') {
  const row = (...cells: string[]) => '<tr>' + cells.map(cell => '<td data-cell="' + cell + '">echo</td>').join('') + '</tr>';
  const body = (rows: string) => '<tbody>' + rows + '</tbody>';
  const group = form === 'explicit groups' ? body : (rows: string) => rows;
  const cols = '<col/><col/>';
  const chapter = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body><table>' +
    '<caption>Grid</caption>' + (form === 'direct columns and rows' ? cols : '<colgroup>' + cols + '</colgroup>') +
    '<thead><tr><th>echo</th></tr></thead>' + group(row('a1', 'a2') + betweenRows + '<!-- next row -->' + row('b1', 'b2')) +
    body(row('c1')) + '<tfoot>' + row('e1') + '</tfoot>' + group(row('d1')) + '</table><p>echo</p></body></html>';
  return bytesAsArchive(zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfile full-path="book.opf"/></container>'),
    'book.opf': strToU8('<package version="3.0"><manifest><item id="c" href="c.xhtml"/></manifest><spine><itemref idref="c"/></spine></package>'),
    'c.xhtml': strToU8(chapter),
  }));
}

// Steps in the displayed table. Caption, column group and header precede the first body.
const cells = [
  { path: '/4/2/8/4/4', cell: 'b2', colour: 'yellow' },
  { path: '/4/2/10/2/2', cell: 'c1', colour: 'green' },
  { path: '/4/2/14/2/2', cell: 'd1', colour: 'blue' },
] as const;

it.each(cases)('exports highlights in the selected cells with %s (#468)', async form => {
  const marks: SavedHighlight[] = cells.map(({ path, colour }, i) => ({
    id: i + 1, section: 0, block: i, endBlock: i, offset: 0, text: 'echo', colour,
    chapter: 'Grid', chapterKey: 'chapter-0', cfi: 'epubcfi(/6/2[c]!' + path + ',/1:0,/1:4)', note: null, noteCreatedAt: null,
  }));
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(tableBook(form), marks, chunk => chunks.push(chunk));
  const source = strFromU8(unzipSync(Buffer.concat(chunks))['c.xhtml']);
  const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  const spans = Array.from(doc.getElementsByTagName('span'));
  expect(spans.map(span => [span.parentElement?.getAttribute('data-cell'), span.textContent, span.getAttribute('style')]))
    .toEqual(cells.map(({ cell, colour }) => [cell, 'echo', expect.stringContaining(HIGHLIGHT_PALETTE[colour])]));
  expect(doc.getElementsByTagName('tbody').length).toBe(form === 'explicit groups' ? 3 : 1);
  expect(doc.getElementsByTagName('colgroup').length).toBe(form === 'direct columns and rows' ? 0 : 1);
});

it.each(cases)('reports the percentage at each repeated cell with %s (#468)', async form => {
  // The two rows arrive in separate 32 KiB parser chunks.
  const archive = tableBook(form, ' '.repeat(32768));
  const yieldNow = async () => {};
  const lengths = await indexReadingText(archive, yieldNow);
  expect(lengths).toEqual([{ path: 'c.xhtml', length: 40 }]);
  const percentageAt = (path: string) => {
    const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2[c]!' + path + ')'), 'echo', 0, 4);
    return readingPercentage(archive, lengths, place, yieldNow);
  };
  const paths = [...cells.map(cell => cell.path), '/4/2/12/2/2', '/4/4'];
  const percentages = await Promise.all(paths.map(percentageAt));
  // Ten four-letter words. The footer precedes the final row group in source order.
  expect(percentages).toEqual([50, 60, 80, 70, 90]);
});
