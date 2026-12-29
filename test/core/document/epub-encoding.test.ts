import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../../src/core/document/annotated-epub';
import { readDocumentCover } from '../../../src/core/document/cover';
import { readDocumentNavigation, readDocumentPackage } from '../../../src/core/document/navigation';
import { createLocator, readingPlaceAt } from '../../../src/core/document/position';
import { bytesAsArchive } from '../../../src/core/document/zip';
import { indexReadingText, readingPercentage } from '../../../src/renderer/reading-progress';

it.each(['utf-8', 'utf-16le', 'utf-16be'])('reads the same EPUB in %s (#469)', async encoding => {
  function encode(xml: string) {
    const text = '<?xml version="1.0" encoding="' + encoding + '"?>' + xml;
    if (encoding === 'utf-8') return strToU8(text);
    const bytes = Buffer.from('\uFEFF' + text, 'utf16le');
    return encoding === 'utf-16be' ? bytes.swap16() : bytes;
  }
  const picture = Uint8Array.of(137, 80, 78, 71);
  const chapter = '<html xmlns="http://www.w3.org/1999/xhtml"><head/><body><p>café続く</p></body></html>';
  const files = {
    'META-INF/container.xml': encode('<container><rootfile full-path="package.opf"/></container>'),
    'package.opf': encode('<package version="3.0"><manifest><item id="s" href="s.xhtml"/><item id="n" href="nav.xhtml" properties="nav"/>' +
      '<item id="p" href="pic.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="s"/></spine></package>'),
    'nav.xhtml': encode('<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="s.xhtml">序章</a></li></ol></nav></body></html>'),
    's.xhtml': encode(chapter),
    'pic.png': picture,
  };
  const archive = bytesAsArchive(zipSync(files));
  expect(readDocumentNavigation(archive).chapters[0]).toMatchObject({ section: 0, title: '序章' });
  expect(readDocumentCover(archive)).toEqual({ extension: 'png', bytes: picture });
  const lengths = await indexReadingText(archive, async () => {});
  expect(lengths).toEqual([{ path: 's.xhtml', length: 6 }]);
  const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2[s]!/4/2)'), 'café続く', 3, 6);
  expect(await readingPercentage(archive, lengths, place, async () => {})).toBe(50);

  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive, [{ id: 1, section: 0, block: 0, endBlock: 0, offset: 3, text: 'é',
    cfi: 'epubcfi(/6/2[s]!/4/2,/1:3,/1:4)', colour: 'yellow', chapter: '序章', chapterKey: 's', note: null, noteCreatedAt: null }],
    bytes => chunks.push(bytes));
  const output = unzipSync(Buffer.concat(chunks));
  expect(new TextDecoder('utf-8', { fatal: true }).decode(output['s.xhtml'])).toMatch(/encoding="UTF-8".*<span[^>]*>é<\/span>/s);
  expect(output['nav.xhtml']).toEqual(new Uint8Array(files['nav.xhtml']));
});

it('keeps U+FEFF at the start of a package directory in the ZIP name (#987)', () => {
  const archive = bytesAsArchive(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="\uFEFFOPS/package.opf"/></container>'),
    '\uFEFFOPS/package.opf': strToU8('<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>'),
    '\uFEFFOPS/a.xhtml': strToU8('<html><body>One</body></html>'),
  }));
  expect(readDocumentNavigation(archive).sections).toEqual([{ href: 'a.xhtml', path: '\uFEFFOPS/a.xhtml' }]);
});

it('indexes two distinct spine members even when their names differ only by a leading U+FEFF (#987)', async () => {
  const archive = bytesAsArchive(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="package.opf"/></container>'),
    'package.opf': strToU8('<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="%EF%BB%BFa.xhtml"/>' +
      '</manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>'),
    'a.xhtml': strToU8('<html><body>One</body></html>'),
    '\uFEFFa.xhtml': strToU8('<html><body>Second</body></html>'),
  }));
  expect(readDocumentPackage(archive).members.size).toBe(4);
  expect(await indexReadingText(archive, async () => {})).toEqual([
    { path: 'a.xhtml', length: 3 }, { path: '\uFEFFa.xhtml', length: 6 },
  ]);
});

it.each([['pic.png', 1], ['%EF%BB%BFpic.png', 2]] as const)('reads the exact Cover member %s (#987)', (href, pixel) => {
  const archive = bytesAsArchive(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="package.opf"/></container>'),
    'package.opf': strToU8(`<package><manifest><item href="${href}" properties="cover-image" media-type="image/png"/></manifest></package>`),
    'pic.png': Uint8Array.of(1),
    '\uFEFFpic.png': Uint8Array.of(2),
  }));
  expect(readDocumentCover(archive)?.bytes).toEqual(Uint8Array.of(pixel));
});
