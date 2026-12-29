import { describe, expect, it } from 'vitest';
import { bytesAsArchive } from '../../src/core/document/zip';
import { createLocator, readingPlaceAt } from '../../src/core/document/position';
import { indexReadingText, readingPercentage } from '../../src/renderer/reading-progress';
import { utf8, zip } from '../core/document/zip-fixture';

const archive = bytesAsArchive(zip([
  { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="OPS/book.opf"/></container>') },
  { name: 'OPS/book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>') },
  { name: 'OPS/a.xhtml', data: utf8('<html><head><title>Not正文</title></head><body><p>12345678</p></body></html>') },
  { name: 'OPS/b.xhtml', data: utf8('<html><head/><body><p hidden>hidden</p><p>Read. <b>Next.</b></p><style>p { color: red }</style><p>' + 'a'.repeat(83) + '</p></body></html>') },
], { level: 6 }));
const yieldNow = async () => {};
const saved = (step: string, text: string, start = 0) =>
  readingPlaceAt(createLocator('epub', `epubcfi(/6/4[b]!/4/${step})`), text, start, text.length);

describe('Reading Progress', () => {
  it.each([
    ['Other<hr/>More', 'More', 13, 69],
    ['Other<div>different</div>More', 'More', 22, 82],
    ['Other<div>More</div>More', 'More', 17, 76],
    ['Other<div>More</div>End', 'More', 16, null],
    ['Other. <div>More</div> End', 'More', 17, null],
    ['More<hr/>More', 'More', 12, null],
    ['Other<span class="new">different</span>More', 'More', 22, 82],
    ['Other<img style="display:block" alt="illustration"/>More', 'More', 13, 69],
    ['Other<hr hidden=""/>More', 'OtherMore', 13, 31],
    ['Other<div style="display:inline">M</div>ore', 'OtherMore', 13, 31],
    ['Other<div style="display:inline">M</div>ore', 'More', 13, null],
    ['Other<hr/>Let <img aria-label=" " alt="x sub i"/> be given.', 'Let x sub i be given.', 20, 45],
    ['Let <img aria-label=" " alt="x sub i"/> be given.', 'Let x sub i be given.', 15, 27],
    ['Let <img alt="x sub i"/><img alt="dir/a/b/c/d/e/f/g.png"/> be given.', 'Let x sub i be given.', 15, 27],
  ] as const)('matches only the saved element’s own runs in %s for %s (#1099)', async (body, quote, length, percent) => {
    const book = bytesAsArchive(zip([
      { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
      { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
      { name: 'a.xhtml', data: utf8('<html><head><style>.new{display:block}</style></head><body><p>One.</p><div>' + body + '</div></body></html>') },
    ]));
    const lengths = await indexReadingText(book, yieldNow);
    expect(lengths[0].length).toBe(length);
    const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), quote, 0, quote.length);
    expect(await readingPercentage(book, lengths, place, yieldNow)).toBe(percent);
  });

  it.each([false, true])('preserves U+FEFF in a saved section path, prefixed member first: %s (#987)', async first => {
    const chapters = [
      { name: 'a.xhtml', data: utf8('<html><head/><body><p>First</p></body></html>') },
      { name: '\uFEFFa.xhtml', data: utf8('<html><head/><body><p>Other</p></body></html>') },
    ];
    const book = bytesAsArchive(zip([
      { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
      { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="%EF%BB%BFa.xhtml"/>' +
        '</manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>') },
      ...(first ? chapters.reverse() : chapters),
    ]));
    const lengths = JSON.parse(JSON.stringify(await indexReadingText(book, yieldNow)));
    expect(lengths).toEqual([{ path: 'a.xhtml', length: 5 }, { path: '\uFEFFa.xhtml', length: 5 }]);
    const plain = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2[a]!/4/2)'), 'First', 2, 5);
    expect(await readingPercentage(book, lengths, plain, yieldNow)).toBe(20);
    expect(await readingPercentage(book, lengths, saved('2', 'Other', 2), yieldNow)).toBe(70);
  });

  it('matches the spoken text of a Markdown paragraph after a silent table (#902)', async () => {
    const book = bytesAsArchive(zip([
      { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
      { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
      { name: 'a.xhtml', data: utf8('<html data-or-markdown="2"><head/><body><p>1234</p>' +
        '<table data-or-silent="true"><tr><td>Skip this.</td></tr></table>' +
        '<p>A<sup data-or-silent="true">1</sup> <span data-or-speech="3 ± 2"><math>formula</math></span>. B</p></body></html>') },
    ]));
    const lengths = await indexReadingText(book, yieldNow);
    expect(lengths[0].length).toBe(10);
    const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2!/4/6)'), 'A 3 ± 2. B', 0, 8);
    expect(await readingPercentage(book, lengths, place, yieldNow)).toBe(40);
  });
  it('weights sections by body text and locates the saved sentence inside its element', async () => {
    const lengths = await indexReadingText(archive, yieldNow);
    expect(lengths).toEqual([{ path: 'OPS/a.xhtml', length: 8 }, { path: 'OPS/b.xhtml', length: 93 }]);
    expect(await readingPercentage(archive, lengths, saved('4', 'Read. Next.', 6), yieldNow)).toBe(13);
    expect(await readingPercentage(archive, lengths, saved('4', 'Read.', 0), yieldNow)).toBe(8);
  });
  it('declines a stale locator, changed index or mismatched quotation', async () => {
    const lengths = await indexReadingText(archive, yieldNow);
    expect(await readingPercentage(archive, lengths, saved('2', 'hidden'), yieldNow)).toBeNull();
    expect(await readingPercentage(archive, lengths, saved('4', 'Elsewhere!'), yieldNow)).toBeNull();
    lengths[1].length++;
    expect(await readingPercentage(archive, lengths, saved('4', 'Read.'), yieldNow)).toBeNull();
  });
});

it.each(['', '<item id="gap"/>'])('keeps Reading Progress aligned across missing spine slots %j (#828)', async gap => {
  const book = bytesAsArchive(zip([
    { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
    { name: 'book.opf', data: utf8(`<package><manifest>${gap}<item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest>
      <spine><itemref idref="gap"/><itemref idref="a"/><itemref idref="gap"/><itemref idref="b"/></spine></package>`) },
    { name: 'a.xhtml', data: utf8('<html><head/><body><p>1234</p></body></html>') },
    { name: 'b.xhtml', data: utf8('<html><head/><body><p>Read</p></body></html>') },
  ]));
  const lengths = await indexReadingText(book, yieldNow);
  const progress = (step: number, text: string) => readingPercentage(book, lengths,
    readingPlaceAt(createLocator('epub', `epubcfi(/6/${step}!/4/2)`), text, 0, text.length), yieldNow);
  expect(await progress(2, '1234')).toBeNull();
  expect(await progress(4, '1234')).toBe(0);
  expect(await progress(6, 'Read')).toBeNull();
  expect(await progress(8, 'Read')).toBe(50);
});

it('declines to cache an incomplete scan when a named chapter is unreadable (#828)', async () => {
  const book = bytesAsArchive(zip([
    { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
    { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
  ]));
  await expect(indexReadingText(book, yieldNow)).rejects.toThrow('Missing spine section');
});

it.each([
  ['in a class', '<style>.extra { display: none }</style>', '', 0],
  ['in an imported sheet', '<style>@import url("../css/book.css") screen;</style>', '', 0],
  ['on a parent from a linked sheet', '<link rel="stylesheet" href="../css/book.css"/>', '', 0],
  ['overridden by a more specific rule', '<style>#first { display: block } .extra { display: none }</style>', '', 90],
  ['overridden by inline display', '<style>.extra { display: none }</style>', 'style="display:block"', 90],
  ['important in the sheet', '<style>.extra { display: none !important }</style>', 'style="display:block"', 0],
  ['hidden by a CSS escape', '<style>.extra { display: n\\6f ne }</style>', '', 0],
  ['hidden by an escaped inline property', '', 'style="d\\69splay:none"', 0],
  ['not overridden by an invalid value', '<style>.extra { display:none }</style>', 'style="display:bogus"', 0],
  ['not overridden by an invalid important rule', '<style>.extra { display:none; display:bogus!important }</style>', '', 0],
  ['unaffected by an inert rule', '<style>.extra{display:none}</style><template><style>.extra{display:block}</style></template>', '', 0],
  ['unaffected by a nested template', '<template><template></template><link rel="stylesheet" href="../css/book.css"/></template>', '', 90],
  ['hidden after the template', '<template><style>.extra{display:block}</style></template><style>.extra{display:none}</style>', '', 0],
  ['unaffected by a disabled stylesheet', '<link rel="stylesheet" disabled="" href="../css/book.css"/>', '', 90],
  ['hidden by default', '', 'hidden=""', 0],
  ['restored by a stylesheet over hidden', '<style>.extra{display:block}</style>', 'hidden=""', 90],
  ['restored inline over hidden', '', 'hidden="" style="display:block"', 90],
  ['still hidden after an invalid override', '', 'hidden="" style="display:bogus"', 0],
  ['hidden after reverting to the default', '<style>.extra{display:block}</style>', 'hidden="" style="display:revert"', 0],
  ['still hidden with an important rule', '<style>.extra{display:none!important}</style>', 'hidden="" style="display:block"', 0],
  ['only hidden for print', '<style>@media print { .extra { display: none } }</style>', '', 90],
  ['hidden outside print', '<style>@media not print { .extra { display: none } }</style>', '', 0],
  ['hidden for only all', '<style media="only all">.extra { display: none }</style>', '', 0],
  ['hidden by a non-print link', '<link rel="stylesheet" href="../css/book.css" media="NOT print"/>', '', 0],
  ['hidden by a non-speech import', '<style>@import url("../css/book.css") not speech;</style>', '', 0],
  ['not hidden on screen', '<style>@media not screen { .extra { display: none } }</style>', '', 90],
  ['not hidden anywhere', '<style media="not all">.extra { display: none }</style>', '', 90],
  ['dependent on viewport width', '<style media="not screen and (width: 400px)">.extra { display: none }</style>', '', 90],
  ['in the second media query', '<style media="print, not print">.extra { display: none }</style>', '', 0],
] as const)('counts visible text consistently when display is %s (#390)', async (_, head, inline, expected) => {
  const book = bytesAsArchive(zip([
    { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
    { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="text/a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
    { name: 'text/a.xhtml', data: utf8('<html><head>' + head + '</head><body><div class="extra" id="first" ' + inline + '><p>123456789</p></div><p>A</p></body></html>') },
    { name: 'css/book.css', data: utf8('@media screen { body > .extra { display: none } }') },
  ]));
  const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/2!/4/4)'), 'A', 0, 1);
  const lengths = await indexReadingText(book, yieldNow);
  expect(lengths[0].length).toBe(expected === 0 ? 1 : 10);
  expect(await readingPercentage(book, lengths, place, yieldNow)).toBe(expected);
});
