import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../../src/core/document/annotated-epub';
import { readDocumentCover } from '../../../src/core/document/cover';
import { readDocumentNavigation } from '../../../src/core/document/navigation';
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
