import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../src/core/document/annotated-epub';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';
import { readZipDirectory } from '../../src/core/document/zip';

const xhtml = 'http://www.w3.org/1999/xhtml';
const chapter = '<html xmlns="' + xhtml + '"><head><title>Test</title></head><body>' +
  '<p>hope then hope <a href="#next"><b>again</b></a></p><p id="openreader-note-2"> now</p><h2 id="next">Next chapter</h2></body></html>';
const nav = '<html xmlns="' + xhtml + '" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
  '<li><a href="c.xhtml">First</a></li><li><a href="c.xhtml#next">Second</a></li></ol></nav></body></html>';
function book(version: string) {
  return zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfile full-path="OPS/content.opf"/></container>'),
    'OPS/content.opf': strToU8('<package version="' + version + '"><manifest><item id="c" href="c.xhtml"/>' +
      '<item id="nav" href="toc.xhtml" properties="nav"/></manifest><spine><itemref idref="c"/></spine></package>'),
    'OPS/c.xhtml': strToU8(chapter), 'OPS/toc.xhtml': strToU8(nav), 'OPS/img.png': new Uint8Array([0, 23, 255]),
  });
}
const mark: SavedHighlight = { id: 1, section: 0, block: 0, endBlock: 0, offset: 0, text: 'hope', colour: 'yellow',
  chapter: 'First', chapterKey: 'chapter-0', cfi: 'epubcfi(/6/2[c]!/4/2,/1:0,/1:4)', note: null, noteCreatedAt: null };
const writing = 'Compare <other> & "hope"\nSecond line';
const noted: SavedHighlight = { ...mark, id: 2, offset: 10, text: 'hope again', colour: 'blue',
  cfi: 'epubcfi(/6/2[c]!/4/2,/1:10,/2/2/1:5)', note: writing };
const archive = (bytes: Uint8Array) => ({ size: bytes.length, read: (offset: number, length: number) => bytes.subarray(offset, offset + length) });

it.each(['3.0', '2.0'])('writes portable %s marks and reciprocal Note links at the right chapter boundary', async version => {
  const input = book(version);
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive(input), [mark, noted], b => chunks.push(b));
  const bytes = Buffer.concat(chunks);
  const files = unzipSync(bytes);
  const original = unzipSync(input);
  const entries = readZipDirectory(archive(bytes));
  expect(entries[0]).toMatchObject({ offset: 0, method: 0 });
  expect(strFromU8(entries[0].name)).toBe('mimetype');
  for (const name of Object.keys(original)) if (name !== 'OPS/c.xhtml') expect(files[name]).toEqual(original[name]);
  const doc = new DOMParser().parseFromString(strFromU8(files['OPS/c.xhtml']), 'application/xhtml+xml');
  const paints = Array.from(doc.getElementsByTagName('span'));
  expect(paints.map(el => el.textContent)).toEqual(['hope', 'hope ', 'again']);
  expect(paints.map(el => el.getAttribute('style'))).toEqual([expect.stringContaining('#ffc64c'), expect.stringContaining('#67bff4'), expect.stringContaining('#67bff4')]);
  const ref = doc.getElementById('openreader-ref-2')!;
  expect(ref.parentNode?.localName).toBe('p');
  const endnote = doc.getElementById(ref.getAttribute('href')!.slice(1))!;
  expect(endnote.getAttribute('id')).not.toBe('openreader-note-2');
  expect(endnote.getElementsByTagName('p')[0].textContent).toBe(writing);
  expect(endnote.getElementsByTagName('a')[0].getAttribute('href')).toBe('#openreader-ref-2');
  expect(endnote.nextSibling).toBe(doc.getElementById('next'));
  expect(endnote.localName).toBe(version === '3.0' ? 'aside' : 'div');
});

it('rejects a mismatched excerpt instead of painting a different occurrence or sharing an incomplete book', async () => {
  await expect(writeAnnotatedEpub(archive(book('3.0')), [mark, { ...noted, rangeText: 'another passage' }], () => {})).rejects.toThrow(/located/);
});
