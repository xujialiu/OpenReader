import { expect, it } from 'vitest';
import { downloadedRows } from '../../../src/app/download-rows';
import { contentsOf } from '../../../src/core/document/contents';
import { readDocumentNavigation } from '../../../src/core/document/navigation';
import { navigationPlan, withPreparedSection, fullyPrepared, descendants } from '../../../src/offline/model';
import { bytesAsArchive, readZipDirectory } from '../../../src/core/document/zip';
import { zip, utf8 } from './zip-fixture';

const container = '<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>';
function fixture(nav: string, ncx = false) {
  return zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest>
      <item id="nav" href="nav/${ncx ? 'toc.ncx' : 'nav.xhtml'}" ${ncx ? 'media-type="application/x-dtbncx+xml"' : 'properties="nav"'}/>
      <item id="one" href="text/one.xhtml"/><item id="two" href="text/two.xhtml"/>
      </manifest><spine toc="nav"><itemref idref="one"/><itemref idref="two"/></spine></package>`) },
    { name: `OPS/nav/${ncx ? 'toc.ncx' : 'nav.xhtml'}`, data: utf8(nav) },
    { name: 'OPS/text/one.xhtml', data: utf8('<html><body>BODY MUST NOT BE READ</body></html>') },
    { name: 'OPS/text/two.xhtml', data: utf8('<html><body>Unlisted body</body></html>') },
  ], { level: 6 });
}
it('reads nested EPUB3 names and fragments without inflating or reading chapter bodies', () => {
  const bytes = fixture('<html xmlns:e="http://www.idpf.org/2007/ops"><body><nav e:type="toc"><ol><li><span>Volume</span><ol><li><a href="../text/one.xhtml#first">First</a></li><li><a href="../text/one.xhtml#second">Second</a></li></ol></li></ol></nav></body></html>');
  const base = bytesAsArchive(bytes);
  const bodies = readZipDirectory(base).filter((m) => new TextDecoder().decode(m.name).includes('/text/'));
  const navigation = readDocumentNavigation({ size: base.size, read: (offset, length) => {
    // ZIP-directory tail reads may span the file but member reads must never
    // target either content member's local header or compressed payload.
    for (const member of bodies) expect(offset === member.offset).toBe(false);
    return base.read(offset, length);
  } });
  expect(navigation.chapters.map((c) => [c.id, c.title, c.section, c.fragment, c.parent])).toEqual([
    ['nav.0', 'Volume', null, '', null], ['nav.0.0', 'First', 0, 'first', 'nav.0'], ['nav.0.1', 'Second', 0, 'second', 'nav.0'],
  ]);
  const plan = navigationPlan(navigation);
  expect(plan.chapters.filter((c) => c.prepared === false).map((c) => c.id)).toEqual(['section-0', 'nav.0.0', 'nav.0.1', 'section-1']);
  expect(descendants(plan.chapters, 'nav.0').map((c) => c.id)).toEqual(['nav.0.0', 'nav.0.1']);
  expect(fullyPrepared(plan)).toBe(false);
  const prepared = withPreparedSection(plan, 0, [{ id: 'nav.0.0', title: 'First', depth: 1, parent: 'nav.0', texts: ['Hello.'] }]);
  expect(prepared.chapters.find((c) => c.id === 'section-1')?.prepared).toBe(false);
  expect(fullyPrepared(prepared)).toBe(false);
  expect(fullyPrepared(withPreparedSection(prepared, 1, []))).toBe(true);
});
it.each([
  ['../text/', 'one.xhtml#first'],
  ['../text/.', 'one.xhtml#first'],
  ['../text/parts/..', 'one.xhtml#first'],
  ['../text/index.xhtml', 'one.xhtml#first'],
  ['../text/one.xhtml', '#first'],
])('resolves a Download chapter against the EPUB 3 base %s and link %s (#613)', (base, href) => {
  const nav = `<html xmlns:epub="http://www.idpf.org/2007/ops"><head><base target="_self"/><base href="${base}"/><base href="ignored/"/></head>
    <body><nav epub:type="toc"><ol><li><a href="${href}">One</a></li></ol></nav></body></html>`;
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(fixture(nav))));
  expect(plan.chapters.find(c => c.id === 'nav.0')).toMatchObject({ title: 'One', section: 0, fragment: 'first' });
});

it.each([['../text/', 1], ['https://example.org/', null], ['../../../', null], ['bad%/', null]])(
  'does not substitute a namesake next to the navigation document for base %s (#613)', (base, section) => {
    const bytes = zip([
      { name: 'META-INF/container.xml', data: utf8(container) },
      { name: 'OPS/package.opf', data: utf8(`<package><manifest><item id="nav" href="nav/n.xhtml" properties="nav"/>
        <item id="one" href="nav/a.xhtml"/><item id="two" href="text/a.xhtml"/>
        </manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>`) },
      { name: 'OPS/nav/n.xhtml', data: utf8(`<html xmlns:epub="http://www.idpf.org/2007/ops"><head><base href="${base}"/></head>
        <body><nav epub:type="toc"><ol><li><a href="a.xhtml">Two</a></li></ol></nav></body></html>`) },
    ]);
    const result = readDocumentNavigation(bytesAsArchive(bytes));
    expect(result.chapters[0]).toMatchObject({ title: 'Two', section });
    expect(result.sections).toHaveLength(2);
  });

it('resolves padded manifest, navigation and base hrefs without changing ZIP names (#621)', () => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest>
      <item id="nav" href=" nav.xhtml " properties="nav"/>
      <item id="one" href=" text/a%20b.xhtml "/>
      </manifest><spine><itemref idref="one"/></spine></package>`) },
    { name: 'OPS/nav.xhtml', data: utf8(`<html xmlns:epub="http://www.idpf.org/2007/ops">
      <head><base href=" text/ "/></head><body><nav epub:type="toc"><ol>
      <li><a href=" a%20b.xhtml ">One</a></li>
      <li><a href=" https://example.org/a.xhtml ">Remote</a></li></ol></nav></body></html>`) },
  ]);
  const { chapters, sections } = readDocumentNavigation(bytesAsArchive(bytes));
  expect(sections[0]?.path).toBe('OPS/text/a b.xhtml');
  expect(chapters.map(c => c.section)).toEqual([0, null]);
});

it('ignores surrounding URL whitespace without trimming escaped fragment spaces (#621)', () => {
  const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>' +
    '<li><a href=" \n ../text/one.xhtml#start ">First</a></li>' +
    '<li><a href="../text/two.xhtml#end%20 ">Second</a></li></ol></nav></html>';
  const { chapters } = readDocumentNavigation(bytesAsArchive(fixture(nav)));
  expect(chapters.map(c => [c.section, c.fragment])).toEqual([[0, 'start'], [1, 'end ']]);
});

it('reads EPUB2 NCX navigation in its own directory, including a standard external DOCTYPE without fetching it', () => {
  const bytes = fixture('<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx><navMap><navPoint><navLabel><text>Chapter One</text></navLabel><content src="../text/one.xhtml"/></navPoint></navMap></ncx>', true);
  const result = readDocumentNavigation(bytesAsArchive(bytes));
  expect(result.chapters[0]).toMatchObject({ id: 'nav.0', title: 'Chapter One', section: 0, fragment: '' });
  expect(navigationPlan(result).chapters.map((c) => c.id)).toEqual(['nav.0', 'section-1']);
});
it.each(['one', 'alias'])('matches the first occurrence when the spine repeats %s (#823)', repeat => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest>
      <item id="nav" href="nav.xhtml" properties="nav"/><item id="one" href="a.xhtml"/>
      <item id="two" href="b.xhtml"/><item id="alias" href="%61.xhtml"/></manifest>
      <spine><itemref idref="one"/><itemref idref="two"/><itemref idref="${repeat}"/></spine></package>`) },
    { name: 'OPS/nav.xhtml', data: utf8('<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li></ol></nav></html>') },
  ]);
  const navigation = readDocumentNavigation(bytesAsArchive(bytes));
  const { chapters } = navigationPlan(navigation);
  const { rows } = contentsOf([{ id: 'a', href: '/a.xhtml', label: 'A' }], navigation.sections.map(s => s!.href));
  const checked = (id: string) => downloadedRows(rows, chapters, new Map([[id, { id, count: 1, complete: true }]]));
  expect(checked('nav.0')).toEqual(new Set([0]));
  expect(checked('section-2')).toEqual(new Set());
  expect(chapters.map(c => [c.id, c.section])).toEqual([['nav.0', 0], ['section-1', 1], ['section-2', 2]]);
});

it('offers a thousands-of-chapters catalogue without inspecting its body files', () => {
  const count = 2200;
  const items = Array.from({ length: count }, (_, i) => `<item id="c${i}" href="c${i}.xhtml"/>`).join('');
  const refs = Array.from({ length: count }, (_, i) => `<itemref idref="c${i}"/>`).join('');
  const links = Array.from({ length: count }, (_, i) => `<li><a href="c${i}.xhtml">Chapter ${i + 1}</a></li>`).join('');
  // Body members are deliberately absent: metadata discovery must not ask for them.
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest><item id="nav" href="nav.xhtml" properties="nav"/>${items}</manifest><spine>${refs}</spine></package>`) },
    { name: 'OPS/nav.xhtml', data: utf8(`<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>${links}</ol></nav></html>`) },
  ], { level: 6 });
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(bytes)));
  expect(plan.chapters).toHaveLength(count);
  expect(plan.chapters[2099]).toMatchObject({ title: 'Chapter 2100', section: 2099, prepared: false, texts: [] });
});

/**
 * #201: one link in the Contents that cannot be read lost the whole plan, so the
 * Download drawer listed no chapter and printed a raw URIError, or "Cover path
 * leaves the archive.", with a Try again that failed the same way.
 */
const OPF = '<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="one" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="text/two.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="one"/><itemref idref="two"/></spine></package>';
const chapterNcx = '<ncx><navMap><navPoint><navLabel><text>Second</text></navLabel><content src="text/two.xhtml#start"/></navPoint></navMap></ncx>';
it.each([
  ['one', 'Opening'],
  ['one', 'Q&A'],
  ['empty', 'Opening'],
])('uses the declared NCX when spine toc points at %j with chapter text %j (#1005)', (toc, text) => {
  const pack = OPF.replace('toc="ncx"', `toc="${toc}"`).replace('</manifest>', '<item id="empty"/></manifest>');
  const archive = bytesAsArchive(zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(pack) },
    { name: 'OPS/toc.ncx', data: utf8(chapterNcx) },
    { name: 'OPS/text/one.xhtml', data: utf8(`<html><body>${text}</body></html>`) },
  ]));
  const body = readZipDirectory(archive).find(m => new TextDecoder().decode(m.name) === 'OPS/text/one.xhtml')!;
  const reads: number[] = [];
  const plan = navigationPlan(readDocumentNavigation({ size: archive.size, read(offset, length) {
    reads.push(offset);
    return archive.read(offset, length);
  } }));
  expect(plan.chapters.find(c => c.id === 'nav.0')).toMatchObject({ title: 'Second', section: 1, fragment: 'start' });
  expect(reads).not.toContain(body.offset);
});

it('keeps the explicit NCX reference when only the spine identifies it (#1005)', () => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(OPF.replace('application/x-dtbncx+xml', 'application/xml')) },
    { name: 'OPS/toc.ncx', data: utf8(chapterNcx) },
  ]);
  expect(readDocumentNavigation(bytesAsArchive(bytes)).chapters[0]).toMatchObject({ title: 'Second', section: 1, fragment: 'start' });
});

const withSecondLink = (src: string) => bytesAsArchive(zip([
  { name: 'META-INF/container.xml', data: utf8('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>') },
  { name: 'OEBPS/content.opf', data: utf8(OPF) },
  { name: 'OEBPS/toc.ncx', data: utf8(`<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="a"><navLabel><text>One</text></navLabel><content src="text/one.xhtml"/></navPoint><navPoint id="b"><navLabel><text>Two</text></navLabel><content src="${src}"/></navPoint></navMap></ncx>`) },
]));
it('keeps a fragment with a stray % as written, and the entry with it (#201)', () => {
  const navigation = readDocumentNavigation(withSecondLink('text/two.xhtml#save-50%'));
  expect(navigation.chapters.map((c) => [c.title, c.section, c.fragment])).toEqual([['One', 0, ''], ['Two', 1, 'save-50%']]);
});
it('gives a link that climbs out of the archive no file, and loses no other entry (#201)', () => {
  const navigation = readDocumentNavigation(withSecondLink('../../two.xhtml'));
  expect(navigation.chapters.map((c) => [c.title, c.section])).toEqual([['One', 0], ['Two', null]]);
  // The plan still has every file to offer.
  expect(navigationPlan(navigation).chapters.map((c) => c.id)).toEqual(['nav.0', 'nav.1', 'section-1']);
});
it.each(['text%2ftwo.xhtml', 'text%2Ftwo.xhtml', 'text/two.xhtml/', 'text/two.xhtml/.', 'text/two.xhtml/extra/%2e.'])(
  'keeps a non-file link %s from claiming a chapter (#831)', href => {
    const plan = navigationPlan(readDocumentNavigation(withSecondLink(href)));
    expect(plan.chapters.map(c => [c.id, c.section])).toEqual([['nav.0', 0], ['nav.1', null], ['section-1', 1]]);
  });

it('separates an escaped slash from a directory and a literal percent sequence in the spine (#831)', () => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest>
      <item id="nav" href="nav.xhtml" properties="nav"/>
      <item id="bad" href="sub%2Fa.xhtml"/><item id="directory" href="sub/a.xhtml/"/>
      <item id="one" href="sub/a.xhtml"/><item id="two" href="sub%252Fa.xhtml"/></manifest>
      <spine><itemref idref="bad"/><itemref idref="directory"/><itemref idref="one"/><itemref idref="two"/></spine></package>`) },
    { name: 'OPS/nav.xhtml', data: utf8(`<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>
      <li><a href="sub/a.xhtml">One</a></li><li><a href="sub%252Fa.xhtml">Two</a></li>
      </ol></nav></html>`) },
    { name: 'OPS/sub/a.xhtml', data: utf8('One') },
    { name: 'OPS/sub%2Fa.xhtml', data: utf8('Two') },
  ]);
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(bytes)));
  expect(plan.chapters.map(c => [c.title, c.section])).toEqual([['One', 2], ['Two', 3]]);
});

it('gives a path with a stray % no file either (#201)', () => {
  const navigation = readDocumentNavigation(withSecondLink('text/tw%o.xhtml'));
  expect(navigation.chapters.map((c) => [c.title, c.section])).toEqual([['One', 0], ['Two', null]]);
});

it.each([
  '', '<item id="bad"/>', '<item id="bad" href="  "/>', '<item id="bad" href="#fragment"/>',
  '<item id="bad" href="bad%.xhtml"/>', '<item id="bad" href="../../outside.xhtml"/>',
  '<item id="bad" href="https://example.org/bad.xhtml"/>',
])('keeps spine indices across an itemref with no file (#234): %j', (badItem) => {
  const pack = OPF.replace('</manifest>', badItem + '</manifest>')
    .replace('<itemref idref="two"/>', '<itemref idref="bad"/><itemref idref="two"/>');
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(pack) },
    { name: 'OPS/toc.ncx', data: utf8('<ncx><navMap><navPoint><navLabel><text>Two</text></navLabel><content src="text/two.xhtml"/></navPoint></navMap></ncx>') },
  ]);
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(bytes)));
  expect(plan.chapters.map(c => [c.id, c.section])).toEqual([['section-0', 0], ['nav.0', 2]]);
  expect(plan.sections?.[1]).toBeNull();
  expect(plan.sections?.[2]?.href).toBe('text/two.xhtml');
  const first = withPreparedSection(plan, 0, []);
  expect(fullyPrepared(first)).toBe(false);
  expect(fullyPrepared(withPreparedSection(first, 2, []))).toBe(true);
});

it('still refuses a spine with no usable local references (#234)', () => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8('<package><manifest><item id="a" href="bad%.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
  ]);
  expect(() => readDocumentNavigation(bytesAsArchive(bytes))).toThrow('no content file');
});

it.each(['Q&A', 'One&nbsp;Two'])('offers the readable spine when EPUB 3 Contents has an invalid XML title %j (#284)', (title) => {
  const nav = '<html xmlns:e="http://www.idpf.org/2007/ops"><nav e:type="toc"><ol><li><a href="../text/one.xhtml">' + title + '</a></li></ol></nav></html>';
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(fixture(nav))));
  expect(plan.chapters.map(c => [c.id, c.section, c.prepared])).toEqual([['section-0', 0, false], ['section-1', 1, false]]);
  expect(plan.sections?.map(section => section?.href)).toEqual(['text/one.xhtml', 'text/two.xhtml']);
});

it('keeps an escaped ampersand in the published chapter title', () => {
  const nav = '<html xmlns:e="http://www.idpf.org/2007/ops"><nav e:type="toc"><ol><li><a href="../text/one.xhtml">Q&amp;A</a></li></ol></nav></html>';
  expect(readDocumentNavigation(bytesAsArchive(fixture(nav))).chapters[0]).toMatchObject({ title: 'Q&A', section: 0 });
});

it('includes image alternatives in Download chapter names without reading the images (#503)', () => {
  const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
    '<li><span><img src="art.png" alt="Volume One"/></span><ol>' +
    '<li><a href="../text/one.xhtml"><img src="one.png" alt="Chapter 1"/></a></li>' +
    '<li><a href="../text/two.xhtml">Chapter <em><img src="two.png" alt="2"/></em>' +
    '<img src="rule.png" alt="" title="Rule"/>   &amp; more</a></li></ol></li>' +
    '</ol></nav></body></html>';
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(fixture(nav))));
  expect(plan.chapters.map(c => [c.title, c.section, c.parent])).toEqual([
    ['Volume One', null, null], ['Chapter 1', 0, 'nav.0'], ['Chapter 2 & more', 1, 'nav.0'],
  ]);
});

it('separates words across line breaks in Download chapter titles (#616)', () => {
  const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
    '<li><a href="../text/one.xhtml">The <span>red</span><br/>and blue</a></li>' +
    '<li><a href="../text/two.xhtml">Chap<em>ter<br/><img alt="2" src="two.png"/></em> <br/> End</a></li>' +
    '</ol></nav></body></html>';
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(fixture(nav))));
  expect(plan.chapters.map(c => [c.title, c.section])).toEqual([['The red and blue', 0], ['Chapter 2 End', 1]]);
});

it('only uses a Contents link title when there is no label text (#503)', () => {
  const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
    '<li><a href="../text/one.xhtml" title="  First   part "><img src="one.png" alt=""/></a></li>' +
    '<li><a href="../text/two.xhtml" title="Tooltip">Second part</a></li></ol></nav></body></html>';
  const { chapters } = readDocumentNavigation(bytesAsArchive(fixture(nav)));
  expect(chapters.map(c => c.title)).toEqual(['First part', 'Second part']);
});

it('continues to refuse entity declarations in navigation metadata', () => {
  const nav = '<!DOCTYPE html [<!ENTITY title "test">]><html/>';
  expect(() => readDocumentNavigation(bytesAsArchive(fixture(nav)))).toThrow('entity declaration');
});

it.each([
  ['', 'sub//../a.xhtml', 1],
  ['', 'sub//%2E./a.xhtml', 1],
  ['', 'sub///../../a.xhtml', 1],
  ['sub//', '../a.xhtml', 1],
  ['', 'sub//a.xhtml', null],
  ['', 'sub/../a.xhtml', 0],
])('matches Contents for empty URL segments in base %j and link %j (#990)', (base, href, section) => {
  const files = ['a.xhtml', 'sub/a.xhtml'];
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest><item id="nav" href="nav.xhtml" properties="nav"/>
      <item id="one" href="a.xhtml"/><item id="two" href="sub/a.xhtml"/>
      </manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>`) },
    { name: 'OPS/nav.xhtml', data: utf8(`<html xmlns:epub="http://www.idpf.org/2007/ops"><head><base href="${base}"/></head>
      <body><nav epub:type="toc"><ol><li><a href="${href}#start">Chapter</a></li></ol></nav></body></html>`) },
  ]);
  const { rows } = contentsOf([{ id: 'c', label: 'Chapter', href: `/${base}${href}#start` }], files);
  expect(rows[0].target).toBe(section);
  const plan = navigationPlan(readDocumentNavigation(bytesAsArchive(bytes)));
  expect(plan.chapters.find(c => c.id === 'nav.0')).toMatchObject({ section, fragment: 'start' });
  expect(plan.chapters.filter(c => c.id.startsWith('section-')).map(c => c.section)).toEqual([0, 1]);
});

it.each([
  ['   ', 'map.ncx', 'Chapter'],
  ['', ' \n\t', 'Part 1'],
  [' \t ', '', 'Part 1'],
])('treats blank optional navigation hrefs as absent with nav %j and NCX %j (#1063)', (nav, ncx, title) => {
  const bytes = zip([
    { name: 'META-INF/container.xml', data: utf8(container) },
    { name: 'OPS/package.opf', data: utf8(`<package><manifest>
      <item id="nav" href="${nav}" properties="nav"/>
      <item id="map" href="${ncx}" media-type="application/x-dtbncx+xml"/>
      <item id="one" href="text/one.xhtml"/></manifest><spine toc="map"><itemref idref="one"/></spine></package>`) },
    { name: 'OPS/map.ncx', data: utf8('<ncx><navMap><navPoint><navLabel><text>Chapter</text></navLabel>' +
      '<content src="text/one.xhtml#start"/></navPoint></navMap></ncx>') },
    { name: 'OPS/text/one.xhtml', data: utf8('<html><body><p id="start">A</p></body></html>') },
  ]);
  const navigation = readDocumentNavigation(bytesAsArchive(bytes));
  expect(navigation.chapters.map(c => [c.title, c.section, c.fragment]))
    .toEqual(ncx.trim() ? [['Chapter', 0, 'start']] : []);
  expect(navigationPlan(navigation).chapters.some(c => c.title === title && c.section === 0)).toBe(true);
});
