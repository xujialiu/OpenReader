import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { generateKindleEpub } from '../../../src/core/document/kindle-publication';
import { documentIdOf, sourceDocumentId } from '../../../src/core/document/identity';
import { readDocumentNavigation } from '../../../src/core/document/navigation';
import { bytesAsArchive } from '../../../src/core/document/zip';
import { indexReadingText } from '../../../src/renderer/reading-progress';
import { plainMobi } from './kindle-fixture';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL('../../fixtures/kindle/' + name, import.meta.url)));

it.each(['harbour.mobi', 'harbour.azw3', 'harbour-hybrid.mobi'])('preserves navigation, picture, chapter order and cross-chapter footnote in %s', async name => {
  const source = fixture(name);
  const id = await sourceDocumentId(source, 'mobi');
  expect(await sourceDocumentId(source, 'azw')).toBe(id);
  const bytes = await generateKindleEpub(source, 'Renamed', id);
  const archive = bytesAsArchive(bytes);
  expect(documentIdOf(archive)).not.toBe(id);
  const nav = readDocumentNavigation(archive);
  expect(nav.chapters.map(ch => [ch.title, ch.section])).toEqual([['Chapter One', 0], ['Chapter Two', 1]]);
  const files = unzipSync(bytes);
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml');
  const firstPath = nav.sections[0]!.path;
  const first = parse(firstPath), second = parse(nav.sections[1]!.path);
  for (const [i, doc] of [first, second].entries()) expect(doc.getElementById(nav.chapters[i].fragment)?.textContent).toContain(nav.chapters[i].title);
  expect(first.documentElement!.textContent).toContain('海港的灯亮了。');
  const image = first.getElementsByTagName('img')[0].getAttribute('src')!;
  expect(files['EPUB/' + image].byteLength).toBeGreaterThan(20);
  const footnote = Array.from(first.getElementsByTagName('a')).find(el => el.textContent === 'Footnote one')!;
  const [target, anchor] = footnote.getAttribute('href')!.split('#');
  expect('EPUB/' + target).toBe(nav.sections[1]!.path);
  expect(second.getElementById(anchor)?.textContent).toContain('Footnote one explains the bell.');
  expect(await generateKindleEpub(source, 'Other file name', id)).toEqual(bytes);
});

it.each([
  ['   ', 'File &amp; name'],
  [' \0\0 ', 'File &amp; name'],
  [' 海港\0\0', '海港'],
  ['A &amp; B &#x2014; <Notes> & C', 'A & B — <Notes> & C'],
  ['A &amp;amp; B', 'A &amp; B'],
])('uses a readable Kindle title for the package, section and fallback Contents from %j (#830)', async (title, expected) => {
  const bytes = await generateKindleEpub(plainMobi('<p>Text.</p>', title), 'File &amp; name', 'id');
  const files = unzipSync(bytes);
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files['EPUB/' + path]), 'application/xml');
  expect(parse('package.opf').getElementsByTagName('dc:title')[0].textContent).toBe(expected);
  expect(parse('part-1.xhtml').getElementsByTagName('title')[0].textContent).toBe(expected);
  expect(readDocumentNavigation(bytesAsArchive(bytes)).chapters[0].title).toBe(expected);
});

it('keeps Kindle chapter XML readable across control characters without moving file positions (#821)', async () => {
  const before = '<html><head><style>p {\f color: red; }</style></head><body>' +
    '<p title="a\vb">海\t&amp; 📘\nA\fB\0C&#1;D&#xFFFF;E</p><a filepos="0000000000">N</a>';
  const source = plainMobi(before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<p>Note.</p><p>After.</p></body></html>');
  const original = source.slice();
  const files = unzipSync(await generateKindleEpub(source, 'Notes', 'id'));
  const section = strFromU8(files['EPUB/part-1.xhtml']);
  expect(section).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|&#xfff[ef];/i);
  const doc = new DOMParser().parseFromString(section, 'application/xml');
  const first = doc.getElementsByTagName('p')[0];
  expect(first.textContent).toBe('海\t& 📘\nA\nB\ufffdC\ufffdD\ufffdE');
  expect(first.getAttribute('title')).toBe('a\ufffdb');
  const id = doc.getElementsByTagName('a')[0].getAttribute('href')!.split('#')[1];
  expect(doc.getElementById(id)?.textContent).toBe('Note.');
  expect(source).toEqual(original);
});

it('counts each paired MOBI line break once without moving later footnote targets (#502)', async () => {
  const before = '<html><body><p>甲<br></br>B<br class="verse"></br>C<br>D<br/>E<br><br>F<br></br><br></br>G</p>' +
    '<p><a filepos="0000000000">Note</a></p>';
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<p>Note body.</p><p>After.</p></body></html>';
  const files = unzipSync(await generateKindleEpub(plainMobi(html), 'Verse', 'id'));
  const section = strFromU8(files['EPUB/part-1.xhtml']);
  const dom = new DOMParser().parseFromString(section, 'application/xml');
  const verse = dom.getElementsByTagName('p')[0];
  expect(Array.from(verse.childNodes, node => node.nodeName === 'br' ? '\n' : node.textContent).join(''))
    .toBe('甲\nB\nC\nD\nE\n\nF\n\nG');
  expect(verse.getElementsByTagName('br')[1].getAttribute('class')).toBe('verse');
  const anchor = dom.getElementsByTagName('a')[0].getAttribute('href')!.split('#')[1];
  expect(dom.getElementById(anchor)?.textContent).toBe('Note body.');
});

it.each([
  '<!-- <mbp:pagebreak/> <p>Editorial note.</p> -->',
  '<span title="<pagebreak/>"></span>',
  '<script>const example = "<mbp:pagebreak/>";</script>',
])('splits only at a real MOBI page separator after %s (#804)', async hidden => {
  const before = '<html><body><p>海</p>' + hidden + '<a filepos="0000000000">N</a><mbp:pagebreak title="a > b"/>';
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<p>Note.</p></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
  const nav = readDocumentNavigation(bytesAsArchive(bytes));
  expect(nav.chapters.map(c => c.section)).toEqual([0, 1]);
  const files = unzipSync(bytes);
  const [first, second] = nav.sections.map(section => new DOMParser()
    .parseFromString(strFromU8(files[section!.path]), 'application/xml').getElementsByTagName('body')[0]);
  expect(first.textContent).toBe('海N');
  expect(second.textContent).toBe('Note.');
  const [part, id] = first.getElementsByTagName('a')[0].getAttribute('href')!.split('#');
  expect(part).toBe('part-2.xhtml');
  expect(second.ownerDocument!.getElementById(id)?.textContent).toBe('Note.');
});

it.each(['<mbp:pagebreak/>', '<mbp:pagebreak></mbp:pagebreak>', '<pagebreak/>'])(
  'resolves links and Contents at %s to the following MOBI section (#507)', async marker => {
    const before = '<html><head><guide><reference type="toc" filepos="0000000000"/></guide></head><body><p>海📚</p>';
    const link = '<p><a filepos="0000000000">Note</a></p>';
    for (const offset of [0, marker.length]) {
      const position = Buffer.byteLength(before + link) + offset;
      const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
        link.replace('0000000000', String(position).padStart(10, '0')) + marker + '<p>Note body.</p></body></html>';
      const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
      const files = unzipSync(bytes);
      const { chapters } = readDocumentNavigation(bytesAsArchive(bytes));
      expect(chapters).toMatchObject([{ title: 'Note', section: 1 }]);
      const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml');
      const href = parse('EPUB/part-1.xhtml').getElementsByTagName('a')[0].getAttribute('href');
      expect(href).toBe('part-2.xhtml#' + chapters[0].fragment);
      expect(parse('EPUB/part-2.xhtml').getElementById(chapters[0].fragment)?.textContent).toBe('Note body.');
    }
  });

it('keeps image labels and line breaks in MOBI guide titles and their original targets (#809)', async () => {
  const head = '<html><head><guide><reference type="toc" filepos="0000000000"/></guide></head><body>';
  const links = '<a filepos="1111111111"><img alt="One &amp; only"/></a>' +
    '<a filepos="2222222222">Chap<b>ter<br/>Two</b> <img alt="2"/></a>' +
    '<a filepos="2222222222"><img alt="" title="Decoration"/></a>';
  const first = '<mbp:pagebreak/><p>First</p>', second = '<mbp:pagebreak/><p>Second</p>';
  const at = (prefix: string) => String(Buffer.byteLength(prefix)).padStart(10, '0');
  const html = head.replace('0000000000', at(head)) +
    links.replace('1111111111', at(head + links)).replace('2222222222', at(head + links + first)) +
    first + second + '</body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
  const { chapters, sections } = readDocumentNavigation(bytesAsArchive(bytes));
  expect(chapters.map(c => [c.title, c.section])).toEqual([['One & only', 1], ['Chapter Two 2', 2]]);
  const files = unzipSync(bytes);
  expect(chapters.map(c => new DOMParser().parseFromString(strFromU8(files[sections[c.section!]!.path]), 'application/xml')
    .getElementById(c.fragment)?.textContent)).toEqual(['First', 'Second']);
});

it('keeps image alternatives and line breaks in a fallback Kindle heading (#809)', async () => {
  const source = plainMobi('<h1>Chapter <img alt="1"/><br/>North</h1><p>Text.</p>');
  const bytes = await generateKindleEpub(source, 'Notes', 'id');
  expect(readDocumentNavigation(bytesAsArchive(bytes)).chapters[0].title).toBe('Chapter 1 North');
});

it.each(['<a filepos="2222222222"', 'Chapter One'])(
  'excludes earlier note links when the MOBI guide points at %s in Contents (#512)', async start => {
    const html = '<html><head><guide><reference type="toc" filepos="0000000000"/></guide></head><body>' +
      '<p>海港的灯亮了。📚 <a filepos="1111111111">Note</a></p><p>Note body.</p>' +
      '<p><a filepos="2222222222">Chapter One</a></p><p><a filepos="3333333333">Chapter Two</a></p>' +
      '<mbp:pagebreak/><h1>One</h1><mbp:pagebreak/><h1>Two</h1></body></html>';
    const at = (target: string) => String(Buffer.byteLength(html.slice(0, html.indexOf(target)))).padStart(10, '0');
    const source = plainMobi(html.replace('0000000000', at(start)).replace('1111111111', at('<p>Note body.'))
      .replace('2222222222', at('<h1>One')).replace('3333333333', at('<h1>Two')));
    const bytes = await generateKindleEpub(source, 'Guide', 'id');
    expect(readDocumentNavigation(bytesAsArchive(bytes)).chapters.map(c => [c.title, c.section]))
      .toEqual([['Chapter One', 1], ['Chapter Two', 2]]);
    const doc = new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['EPUB/part-1.xhtml']), 'application/xml');
    const note = doc.getElementsByTagName('a')[0].getAttribute('href')!.split('#')[1];
    expect(doc.getElementById(note)?.textContent).toBe('Note body.');
  });

it.each([
  ['<p><b>1.</b> ', 'Note body.</p>', '1. Note body.'],
  ['<p><span><sup>一</sup></span>', 'Note body.</p>', '一Note body.'],
  ['<p>Earlier.</p>', '\n  <p>Note body.</p>', 'Note body.'],
  ['<p>Earlier.</p>', '<p>Note body.</p>', 'Note body.'],
])('opens a MOBI note at the text following %s (#518)', async (lead, note, expected) => {
  const before = '<html><body><p>海 <a filepos="0000000000">Read note</a></p><div>' + lead;
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    note + '<p>Next paragraph.</p></div></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
  const doc = new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['EPUB/part-1.xhtml']), 'application/xml');
  const anchor = doc.getElementsByTagName('a')[0].getAttribute('href')!.split('#')[1];
  expect(doc.getElementById(anchor)?.textContent).toBe(expected);
});

it('keeps MOBI fragment and filepos links on a named note and its return link (#812)', async () => {
  const before = '<p id="call"><a href="#caf%C3%A9">N</a> <a filepos="0000000000">Also N</a></p><mbp:pagebreak/>';
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<a name="café">Note</a><p><a href="#call">Back</a></p>';
  const files = unzipSync(await generateKindleEpub(plainMobi(html), 'Notes', 'id'));
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files['EPUB/' + path]), 'application/xml');
  const links = Array.from(parse('part-1.xhtml').getElementsByTagName('a'));
  expect(links).toHaveLength(2);
  for (const link of links) {
    const [part, id] = link.getAttribute('href')!.split('#');
    expect(part).toBe('part-2.xhtml');
    expect(parse(part).getElementById(decodeURIComponent(id))?.textContent).toBe('Note');
  }
  const back = parse('part-2.xhtml').getElementsByTagName('a')[1].getAttribute('href');
  expect(back).toBe('part-1.xhtml#call');
  expect(parse('part-1.xhtml').getElementById('call')?.textContent).toBe('N Also N');
});

it('leaves local, ambiguous, unknown and external MOBI links alone (#812)', async () => {
  const html = '<p id="here"><a href="#here">Local</a><a href="#twice">Ambiguous</a>' +
    '<a href="#unknown">Unknown</a><a href="https://example.org/#here">External</a></p>' +
    '<mbp:pagebreak/><p id="twice">One</p><mbp:pagebreak/><p id="twice">Two</p>';
  const files = unzipSync(await generateKindleEpub(plainMobi(html), 'Notes', 'id'));
  const first = new DOMParser().parseFromString(strFromU8(files['EPUB/part-1.xhtml']), 'application/xml');
  expect(Array.from(first.getElementsByTagName('a'), a => a.getAttribute('href')))
    .toEqual(['#here', '#twice', '#unknown', 'https://example.org/#here']);
});

it.each(['mbp:pagebreak', 'pagebreak'])('keeps a link on a paired %s with the direct text after it (#600)', async tag => {
  const before = '<p>海 <a filepos="0000000000">N</a></p>';
  const marker = `<${tag}></${tag}>`;
  for (const offset of [0, marker.indexOf('</'), marker.length]) {
    const position = Buffer.byteLength(before) + offset;
    const source = before.replace('0000000000', String(position).padStart(10, '0')) + marker + 'A<p>B</p>';
    const files = unzipSync(await generateKindleEpub(plainMobi(source), 'Notes', 'id'));
    const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files['EPUB/' + path]), 'application/xml');
    const [part, id] = parse('part-1.xhtml').getElementsByTagName('a')[0].getAttribute('href')!.split('#');
    expect(part).toBe('part-2.xhtml');
    expect(parse(part).getElementById(id)?.textContent).toBe('A');
  }
});

it.each(['', '<mbp:pagebreak/>'])('keeps a MOBI link to direct body text after %s on the note (#600)', async marker => {
  const before = '<html><body><p>海 <a filepos="0000000000">Read note</a></p>' + marker;
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    'Note &amp; more.<p>After.</p></body></html>';
  const files = unzipSync(await generateKindleEpub(plainMobi(html), 'Notes', 'id'));
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files['EPUB/' + path]), 'application/xml');
  const [part, id] = parse('part-1.xhtml').getElementsByTagName('a')[0].getAttribute('href')!.split('#');
  expect(part).toBe(marker ? 'part-2.xhtml' : 'part-1.xhtml');
  expect(parse(part).getElementById(id)?.textContent).toBe('Note & more.');
});

it.each([
  '', '<a ></a> <a ></a> <a ></a>', '<a name="end"></a>', '<a id="at-end"> </a>', '<p>&nbsp;</p>',
  '<div><p><br/><span><a name="tail"></a></span></p></div>', '<div hidden>Hidden</div>',
])(
  'keeps a MOBI separator and its empty tail %s out of synthesized Contents (#524)', async tail => {
    const html = '<html><body><p>Start</p><mbp:pagebreak/><svg width="12" height="12"><circle cx="6" cy="6" r="5"/></svg>' +
      '<mbp:pagebreak/>' + tail + '</body></html>';
    const bytes = await generateKindleEpub(plainMobi(html), 'Short', 'id');
    const nav = readDocumentNavigation(bytesAsArchive(bytes));
    expect(nav.sections).toHaveLength(3);
    expect(nav.chapters.map(ch => ch.section)).toEqual([0, 1]);
  });

it('retains an authored MOBI Contents target on an otherwise empty page (#524)', async () => {
  const head = '<html><head><guide><reference type="toc" filepos="0000000000"/></guide></head><body>';
  const link = '<a filepos="1111111111">End</a><mbp:pagebreak/>';
  const html = head.replace('0000000000', String(head.length).padStart(10, '0')) +
    link.replace('1111111111', String(head.length + link.length).padStart(10, '0')) + '<a></a></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Short', 'id');
  const nav = readDocumentNavigation(bytesAsArchive(bytes));
  expect(nav.chapters).toMatchObject([{ title: 'End', section: 1 }]);
});

it.each([
  '<html><body><script>let n=1;</script></body></html>',
  '<style>p { color: red; }</style>',
  '<html><head><title>Title</title></head></html>',
  '<form><p>Submit</p></form>',
  '<div hidden><p>Hidden</p></div>',
])('rejects a Kindle Document whose only text is in %s (#817)', async html => {
  await expect(generateKindleEpub(plainMobi(html), 'Empty', 'id')).rejects.toThrow('no readable text');
});

it('keeps the whole Kindle spine when only a later section has reading text (#817)', async () => {
  const source = plainMobi('<script>let n=1;</script><mbp:pagebreak/>Visible.');
  const bytes = await generateKindleEpub(source, 'Notes', 'id');
  expect(readDocumentNavigation(bytesAsArchive(bytes)).sections).toHaveLength(2);
  expect(strFromU8(unzipSync(bytes)['EPUB/part-2.xhtml'])).toContain('<body>Visible.</body>');
});

it('preserves a nested Kindle SVG and inherited xlink namespace in the chapter XML (#825)', async () => {
  const xlink = 'http://www.w3.org/1999/xlink';
  const html = `<html xmlns:xlink="${xlink}"><body><p width="90">Text.</p><div>` +
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><defs>' +
    '<linearGradient id="paint" gradientUnits="userSpaceOnUse"><stop offset="1" stop-color="red"/></linearGradient>' +
    '<rect id="box" width="80" height="40" fill="url(#paint)"/></defs>' +
    '<use xlink:href="#box" width="80" height="40" color="red" onclick="ignore()"/></svg></div></body></html>';
  const files = unzipSync(await generateKindleEpub(plainMobi(html), 'Drawing', 'id'));
  const doc = new DOMParser().parseFromString(strFromU8(files['EPUB/part-1.xhtml']), 'application/xml');
  const svg = doc.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'svg')[0];
  expect(svg.getAttribute('viewBox')).toBe('0 0 80 40');
  expect(svg.getElementsByTagName('linearGradient')[0].getAttribute('gradientUnits')).toBe('userSpaceOnUse');
  const use = svg.getElementsByTagName('use')[0];
  expect(use.getAttributeNS(xlink, 'href')).toBe('#box');
  expect(doc.getElementById('box')?.getAttribute('fill')).toBe('url(#paint)');
  expect(['width', 'height', 'color', 'onclick'].map(name => use.getAttribute(name))).toEqual(['80', '40', 'red', null]);
  expect(doc.getElementsByTagName('p')[0].hasAttribute('width')).toBe(false);
});

it('rejects DRM, fixed layout and unrelated content before producing a reading copy', async () => {
  const bytes = fixture('harbour.azw3');
  const view = new DataView(bytes.buffer);
  const record = view.getUint32(78);
  view.setUint16(record + 12, 1);
  await expect(generateKindleEpub(bytes, 'Protected', 'id')).rejects.toThrow(/DRM/);
  view.setUint16(record + 12, 0);
  // Replace the publisher metadata field with a same-size fixed-layout declaration.
  const exth = record + 16 + view.getUint32(record + 20);
  let pos = exth + 12;
  for (let i = 0; i < view.getUint32(exth + 8); i++) {
    const length = view.getUint32(pos + 4);
    if (length >= 12) {
      view.setUint32(pos, 122);
      bytes.fill(32, pos + 8, pos + length);
      bytes.set(new TextEncoder().encode('true'), pos + 8);
      break;
    }
    pos += length;
  }
  await expect(generateKindleEpub(bytes, 'Picture book', 'id')).rejects.toThrow(/fixed page layout/);
  await expect(generateKindleEpub(new Uint8Array(120), 'Wrong type', 'id')).rejects.toThrow(/invalid/i);
});

it('keeps illustrations, styled containers and named MOBI link targets in the spine (#524)', async () => {
  const html = ['<p><a href="#end">Start</a></p>', '<p><a><img alt="" src="cover.jpg"/></a></p>',
    '<div style="background:blue;height:1em"></div>', '<p><a name="end"></a></p>'].join('<mbp:pagebreak/>');
  const bytes = await generateKindleEpub(plainMobi(html), 'Short', 'id');
  const nav = readDocumentNavigation(bytesAsArchive(bytes));
  expect(nav.chapters.map(ch => ch.section)).toEqual([0, 1, 2]);
  const files = unzipSync(bytes);
  expect(strFromU8(files['EPUB/part-1.xhtml'])).toContain('href="part-4.xhtml#end"');
  expect(strFromU8(files['EPUB/part-4.xhtml'])).toContain('id="end"');
});

it.each([
  '<div hidden><div><mbp:pagebreak/>Note</div><pagebreak/>Also hidden</div>',
  '<form><label><pagebreak></pagebreak>Note</label></form>',
  '<template><mbp:pagebreak/>Note</template>',
])('keeps MOBI separators inside %s from exposing text or shifting later links (#916)', async hidden => {
  const before = '<html><body><p>海</p>' + hidden + '<a filepos="0000000000">N</a><mbp:pagebreak/>';
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<p>Visible.</p></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
  const nav = readDocumentNavigation(bytesAsArchive(bytes));
  expect(nav.chapters.map(ch => ch.section)).toEqual([0, 1]);
  const files = unzipSync(bytes);
  const [first, second] = nav.sections.map(section => new DOMParser()
    .parseFromString(strFromU8(files[section!.path]), 'application/xml'));
  const [part, id] = first.getElementsByTagName('a')[0].getAttribute('href')!.split('#');
  expect(part).toBe('part-2.xhtml');
  expect(second.getElementById(id)?.textContent).toBe('Visible.');
  expect(second.getElementsByTagName('body')[0].textContent).toBe('Visible.');
});

it('rejects an entirely hidden MOBI even when a page marker separates the paragraphs (#916)', async () => {
  const source = plainMobi('<body><div hidden><p>Test</p><mbp:pagebreak/><p>Second</p></div></body>');
  await expect(generateKindleEpub(source, 'Hidden', 'id')).rejects.toThrow('no readable text');
});

it('retains the MOBI6 stylesheet across real separators with independent chapter titles (#919)', async () => {
  const css = '<style>.extra {display:block}</style><style>.extra {display:none}</style>';
  const body = ['A', 'B', 'C'].map(title => '<h1>' + title + '</h1><p class="extra">Note</p>').join('<mbp:pagebreak/>');
  const source = plainMobi('<html><head>' + css + '</head><body>' + body + '</body></html>');
  const bytes = await generateKindleEpub(source, 'Book', 'id');
  const archive = bytesAsArchive(bytes);
  expect((await indexReadingText(archive, async () => {})).map(section => section.length)).toEqual([1, 1, 1]);
  const files = unzipSync(bytes);
  for (const [i, title] of ['A', 'B', 'C'].entries()) {
    const section = strFromU8(files['EPUB/part-' + (i + 1) + '.xhtml']);
    expect(section).toContain('<head><title>' + title + '</title>' + css + '</head>');
  }
});

it.each(['filepos', 'mixed', 'named'])('preserves named chapter links in a %s MOBI guide list (#931)', async mode => {
  const guide = mode === 'named' ? 'href="#toc"' : 'filepos="0000000000"';
  const first = mode === 'mixed' ? 'filepos="1111111111"' : 'href="#one"';
  const head = '<html><head><guide><reference type="toc" ' + guide + '/></guide></head><body>' +
    '<p id="one">海📚</p><a href="#one">Previous</a>';
  const links = '<p id="toc"><a ' + first + '>First</a> <a href="#caf%C3%A9">Second</a>' +
    '<a href="#unknown">Missing</a><a href="#ambiguous">Ambiguous</a><a href="https://example.org">External</a></p>';
  const rest = '<mbp:pagebreak/><a id="second" name="café">End.</a>' +
    '<p id="ambiguous">A</p><mbp:pagebreak/><p id="ambiguous">B</p></body></html>';
  const at = (text: string) => String(Buffer.byteLength(text)).padStart(10, '0');
  const html = head.replace('0000000000', at(head)) + links.replace('1111111111', at(head.slice(0, head.indexOf('<p')))) + rest;
  const bytes = await generateKindleEpub(plainMobi(html), 'Guide', 'id');
  const { chapters, sections } = readDocumentNavigation(bytesAsArchive(bytes));
  expect(chapters.map(ch => [ch.title, ch.section, ch.fragment])).toEqual([['First', 0, 'one'], ['Second', 1, 'second']]);
  const files = unzipSync(bytes);
  expect(chapters.map(ch => new DOMParser().parseFromString(strFromU8(files[sections[ch.section!]!.path]), 'application/xml')
    .getElementById(ch.fragment)?.textContent)).toEqual(['海📚', 'End.']);
});

it.each(['#toc', '  #toc\n'])('follows padded MOBI links from guide %j and back (#1031)', async guide => {
  const html = '<html><head><guide><reference type="toc" href="' + guide + '"/></guide></head><body>' +
    '<p id="toc"><a href=" #note ">Note</a><a href="\t#note%20 ">Other</a></p><mbp:pagebreak/>' +
    '<p id="note">First</p><a name="note ">Second</a><a href=" #toc\n">Back</a></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Notes', 'id');
  const files = unzipSync(bytes);
  const parse = (part: string) => new DOMParser().parseFromString(strFromU8(files['EPUB/' + part]), 'application/xml');
  const first = parse('part-1.xhtml'), second = parse('part-2.xhtml');
  const links = Array.from(first.getElementsByTagName('a'), a => a.getAttribute('href'));
  expect(links).toEqual(['part-2.xhtml#note', 'part-2.xhtml#note%20']);
  expect(second.getElementsByTagName('a')[1].getAttribute('href')).toBe('part-1.xhtml#toc');
  const { chapters } = readDocumentNavigation(bytesAsArchive(bytes));
  expect(chapters.map(c => [c.title, c.section, second.getElementById(c.fragment)?.textContent]))
    .toEqual([['Note', 1, 'First'], ['Other', 1, 'Second']]);
});

it('keeps non-reading links and label text out of MOBI guide Contents (#1036)', async () => {
  const html = '<html><head><guide><reference type="toc" href="#toc"/></guide></head><body>' +
    '<div id="toc"><a href="#chapter">Chap<span hidden>secret</span>ter<br/>One</a>' +
    '<div hidden><p><a href="#chapter">Hidden</a></p></div><a hidden href="#chapter">Other</a>' +
    '<form><a href="#chapter">Removed</a></form></div><mbp:pagebreak/><p id="chapter">First</p></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Guide', 'id');
  const { chapters } = readDocumentNavigation(bytesAsArchive(bytes));
  expect(chapters.map(c => [c.title, c.section, c.fragment])).toEqual([['Chapter One', 1, 'chapter']]);
});

it('names the Kindle section and synthesized Contents after its first visible heading (#1036)', async () => {
  const html = '<div><h1 hidden>Hidden</h1><form><h1>Removed</h1></form><div hidden><h1>Other</h1></div>' +
    '<h2>Visible<span hidden> words</span></h2></div>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Fallback', 'id');
  expect(readDocumentNavigation(bytesAsArchive(bytes)).chapters[0].title).toBe('Visible');
  expect(strFromU8(unzipSync(bytes)['EPUB/part-1.xhtml'])).toContain('<title>Visible</title>');
});

it.each([
  ['class="extra"', '', '.extra .del {display:none}'],
  ['style="display:none"', '', ''],
  ['', 'class="extra"', 'body.extra .del {display:none}'],
  ['', 'style="display:none"', ''],
])('retains MOBI formatting across separators with div %j and body %j (#1038)', async (div, body, css) => {
  const before = '<html><head><style>' + css + '</style></head><body ' + body + '><p>海</p>' +
    '<div id="wrap" ' + div + '><section><p class="del">Note</p><mbp:pagebreak/>' +
    '<p class="del">Note</p><mbp:pagebreak></mbp:pagebreak><p class="del">Note</p></section></div>' +
    '<a href="#wrap">B</a><a filepos="0000000000">C</a>';
  const html = before.replace('0000000000', String(Buffer.byteLength(before)).padStart(10, '0')) +
    '<p>Note body.</p><p>After.</p></body></html>';
  const bytes = await generateKindleEpub(plainMobi(html), 'Test', 'id');
  const counts = (await indexReadingText(bytesAsArchive(bytes), async () => {})).map(section => section.length);
  expect(counts).toEqual(body.startsWith('style') ? [0, 0, 0] : [1, 0, 17]);
  const files = unzipSync(bytes);
  const doc = new DOMParser().parseFromString(strFromU8(files['EPUB/part-3.xhtml']), 'application/xml');
  const links = doc.getElementsByTagName('a');
  expect(links[0].getAttribute('href')).toBe('part-1.xhtml#wrap');
  const [part, anchor] = links[1].getAttribute('href')!.split('#');
  expect(part).toBe('part-3.xhtml');
  expect(doc.getElementById(anchor)?.textContent).toBe('Note body.');
  expect(doc.getElementsByTagName('section')[0].parentNode?.nodeName).toBe('div');
});

it('refuses a MOBI with a hidden body (#1038)', async () => {
  const html = '<html><body hidden><p>A</p><mbp:pagebreak/><p>B</p></body></html>';
  await expect(generateKindleEpub(plainMobi(html), 'Test', 'id')).rejects.toThrow('no readable text');
});
