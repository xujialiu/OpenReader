import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../src/core/document/annotated-epub';
import { readDocumentNavigation } from '../../src/core/document/navigation';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';
import { readZipDirectory } from '../../src/core/document/zip';

const xhtml = 'http://www.w3.org/1999/xhtml';
const chapter = '<html xmlns="' + xhtml + '"><head><title>Test</title></head><body>' +
  '<p>hope then hope <a href="#next"><b>again</b></a></p><p id="openreader-note-2"> now</p><h2 id="next">Next chapter</h2></body></html>';
const nav = '<html xmlns="' + xhtml + '" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
  '<li><a href="c.xhtml">First</a></li><li><a href="c.xhtml#next">Second</a></li></ol></nav></body></html>';
function book(version: string, source = chapter) {
  return zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfile full-path="OPS/content.opf"/></container>'),
    'OPS/content.opf': strToU8('<package version="' + version + '"><manifest><item id="c" href="c.xhtml"/>' +
      '<item id="nav" href="toc.xhtml" properties="nav"/></manifest><spine><itemref idref="c"/></spine></package>'),
    'OPS/c.xhtml': strToU8(source), 'OPS/toc.xhtml': strToU8(nav), 'OPS/img.png': new Uint8Array([0, 23, 255]),
  });
}
const mark: SavedHighlight = { id: 1, section: 0, block: 0, endBlock: 0, offset: 0, text: 'hope', colour: 'yellow',
  chapter: 'First', chapterKey: 'chapter-0', cfi: 'epubcfi(/6/2[c]!/4/2,/1:0,/1:4)', note: null, noteCreatedAt: null };
const writing = 'Compare <other> & "hope"\nSecond line';
const noted: SavedHighlight = { ...mark, id: 2, offset: 10, text: 'hope again', colour: 'blue',
  cfi: 'epubcfi(/6/2[c]!/4/2,/1:10,/2/2/1:5)', note: writing };
const archive = (bytes: Uint8Array) => ({ size: bytes.length, read: (offset: number, length: number) => bytes.subarray(offset, offset + length) });

async function sharedChapter(body: string, selection: Partial<SavedHighlight>, version = '3.0') {
  const source = chapter.replace(/<body>.*<\/body>/, '<body>' + body + '</body>');
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive(book(version, source)), [{ ...mark, ...selection }], chunk => chunks.push(chunk));
  const xml = strFromU8(unzipSync(Buffer.concat(chunks))['OPS/c.xhtml']);
  return new DOMParser().parseFromString(xml, 'application/xhtml+xml');
}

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

it.each([
  ['3.0', '<ol><li>hope</li>\n<li id="next">Next</li></ol>', '/4/2/2', 'li'],
  ['2.0', '<ul><li>hope</li><li id="next">Next</li></ul>', '/4/2/2', 'li'],
  ['3.0', '<table><tbody><tr><td>hope</td><td id="next">Next</td></tr></tbody></table>', '/4/2/2/2/2', 'td'],
  ['2.0', '<table><tr><td>hope</td><td id="next">Next</td></tr></table>', '/4/2/2/2/2', 'td'],
  ['3.0', '<table><tbody><tr><td>hope</td></tr>\n<tr id="next"><td>Next</td></tr></tbody></table>', '/4/2/2/2/2', 'tr'],
])('keeps a Note before the next chapter in EPUB %s with %s (#496)', async (version, body, path, child) => {
  const doc = await sharedChapter(body, { note: writing, cfi: 'epubcfi(/6/2[c]!' + path + ',/1:0,/1:4)' }, version);
  const next = doc.getElementById('next')!;
  const siblings = Array.from(next.parentNode!.childNodes).filter(node => node.nodeType === 1);
  expect(siblings.map(node => node.nodeName)).toEqual([child, child]);
  const first = doc.getElementsByTagName(child === 'tr' ? 'td' : child)[0];
  expect(first.getElementsByTagName('span')[0].textContent).toBe('hope');
  const ref = doc.getElementById('openreader-ref-1')!;
  const note = doc.getElementById(ref.getAttribute('href')!.slice(1))!;
  expect(note.parentNode).toBe(first);
  expect(note.getElementsByTagName('p')[0].textContent).toBe(writing);
  expect(note.getElementsByTagName('a')[0].getAttribute('href')).toBe('#openreader-ref-1');
  expect(next.textContent).toBe('Next');
});

it('keeps the Note after its passage when the next anchor shares the paragraph (#496)', async () => {
  const doc = await sharedChapter('<p>hope <span id="next">Next</span></p>', { note: writing });
  expect(doc.getElementsByTagName('p')[0].nextSibling?.localName).toBe('aside');
});

// The installed epub.js codec counts text steps and UTF-16 offsets after the
// HTML parser omits a newline immediately following the opening pre tag.
it.each([
  ['\nChapter', '1:0', '1:7', '\nChapter'],
  ['\n   Chapter', '1:3', '1:10', '\n   Chapter'],
  ['\n\nChapter', '1:1', '1:8', '\n\nChapter'],
  ['\n<b>One</b>Chapter', '1:0', '1:7', '\nOneChapter'],
  ['<!--intro-->\nChapter', '1:1', '1:8', '\nChapter'],
  [' \nChapter', '1:2', '1:9', ' \nChapter'],
])('paints the displayed word in preformatted text %j and preserves its whitespace (#516)', async (source, start, end, text) => {
  const doc = await sharedChapter('<pre>' + source + '</pre>', {
    cfi: 'epubcfi(/6/2[c]!/4/2,/' + start + ',/' + end + ')', text: 'Chapter',
  });
  const pre = doc.getElementsByTagName('pre')[0];
  expect(pre.textContent).toBe(text);
  expect(pre.getElementsByTagName('span')[0].textContent).toBe('Chapter');
});

it('keeps the omitted newline out of a mark spanning a preformatted passage (#516)', async () => {
  const doc = await sharedChapter('<p>one</p><pre>\ntwo</pre><p>three</p>', {
    cfi: 'epubcfi(/6/2[c]!/4,/2/1:0,/6/1:5)', text: 'one two three', rangeText: 'onetwothree',
  });
  expect(Array.from(doc.getElementsByTagName('span'), span => span.textContent)).toEqual(['one', 'two', 'three']);
  expect(doc.getElementsByTagName('pre')[0].textContent).toBe('\ntwo');
});

it.each([
  ['p', '&#13;\n', 1, '\r\n'],
  ['p', 'title&#13;&#10;A&#13;&#10;', 8, 'title\r\nA\r\n'],
  ['p', 'title&#13;', 6, 'title\r'],
  ['pre', '&#13;&#10;', 0, '\r\n'],
])('maps a displayed selection after %s line breaks %j back to the original XML (#538)', async (tag, prefix, start, original) => {
  const doc = await sharedChapter('<' + tag + '>' + prefix + 'Chapter</' + tag + '>', {
    cfi: 'epubcfi(/6/2[c]!/4/2,/1:' + start + ',/1:' + (start + 7) + ')', text: 'Chapter',
  });
  expect(doc.getElementsByTagName('span')[0].textContent).toBe('Chapter');
  expect(doc.getElementsByTagName(tag)[0].textContent).toBe(original + 'Chapter');
});

it('verifies a mark containing a displayed line break and retains both XML characters (#538)', async () => {
  const doc = await sharedChapter('<p>one&#13;&#10;two three</p>', {
    cfi: 'epubcfi(/6/2[c]!/4/2,/1:0,/1:7)', text: 'one two', rangeText: 'one\ntwo',
  });
  expect(doc.getElementsByTagName('span')[0].textContent).toBe('one\r\ntwo');
  expect(doc.getElementsByTagName('p')[0].textContent).toBe('one\r\ntwo three');
});

it.each([
  ['<p id="x]">hope</p>', '4[x]]', 'x]'],
  ['<p id="x[1]">hope</p>', '4[x[1]]', 'x[1]'],
  ['<p id="x]y"><em id="item[1]">hope</em></p>', '4[x]y]/2[item[1]]', 'item[1]'],
])('keeps the complete ID in the displayed CFI for %s (#517)', async (body, path, id) => {
  const doc = await sharedChapter('<p>hope</p>' + body, { cfi: 'epubcfi(/6/2[c]!/4/' + path + ',/1:0,/1:4)' });
  const spans = doc.getElementsByTagName('span');
  expect(spans.length).toBe(1);
  expect(spans[0].parentNode).toBe(doc.getElementById(id));
  expect(spans[0].textContent).toBe('hope');
});

it('still rejects a mismatched ID even when a bracket and the excerpt match (#517)', async () => {
  await expect(sharedChapter('<p id="x[2]">hope</p>', { cfi: 'epubcfi(/6/2[c]!/4/2[x[1]],/1:0,/1:4)' }))
    .rejects.toThrow(/located/);
});

it('keeps Note links out of a readable EPUB Contents list and returns to each passage (#525)', async () => {
  const files = unzipSync(book('3.0'));
  files['OPS/content.opf'] = strToU8(strFromU8(files['OPS/content.opf']).replace('</spine>', '<itemref idref="nav"/></spine>'));
  files['OPS/toc.xhtml'] = strToU8(nav.replace('<body>', '<head><title>Contents</title></head><body>'));
  const input = archive(zipSync(files));
  const marks = ['First', 'Second'].map((text, i) => ({
    ...mark, section: 1, id: i + 1, text, note: 'About ' + text,
    cfi: 'epubcfi(/6/4[nav]!/4/2/2/' + (2 + 2 * i) + '/2,/1:0,/1:' + text.length + ')',
  }));
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(input, marks, chunk => chunks.push(chunk));
  const output = Buffer.concat(chunks);
  expect(readDocumentNavigation(archive(output))).toEqual(readDocumentNavigation(input));
  const source = strFromU8(unzipSync(output)['OPS/toc.xhtml']);
  const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  const contents = doc.getElementsByTagName('nav')[0];
  const links = Array.from(contents.getElementsByTagName('a'));
  expect(links.map(link => link.getAttribute('href'))).toEqual(['c.xhtml', 'c.xhtml#next']);
  const refs = Array.from(doc.getElementsByTagName('a')).filter(a => a.getAttribute('epub:type') === 'noteref');
  expect(refs.map(a => a.textContent)).toEqual(['1', '2']);
  for (const [i, ref] of refs.entries()) {
    const note = doc.getElementById(ref.getAttribute('href')!.slice(1))!;
    expect(note.getElementsByTagName('p')[0].textContent).toBe(marks[i].note);
    const back = note.getElementsByTagName('a')[0].getAttribute('href')!;
    expect(doc.getElementById(back.slice(1))?.parentNode).toBe(links[i]);
    expect(links[i].getElementsByTagName('span')[0].textContent).toBe(marks[i].text);
  }
});

it.each([
  ['<svg xmlns="http://www.w3.org/2000/svg"><text>B</text></svg>', 'B'],
  ['<svg xmlns="http://www.w3.org/2000/svg"><style>.r{fill:red}</style><rect class="r" width="5" height="5"/></svg>', '.r{fill:red}'],
  ['<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>B</mi></math>', 'B'],
  ['<script xmlns="' + xhtml + '" type="application/json">{"name":"B"}</script>', '{"name":"B"}'],
  ['<style xmlns="' + xhtml + '">.a{color:red}</style>', '.a{color:red}'],
])('keeps intervening markup intact when sharing a passage across %s (#592, #999)', async (markup, content) => {
  const body = '<p>A</p>' + markup + '<p>C</p>';
  const selection = { cfi: 'epubcfi(/6/2[c]!/4,/2/1:0,/6/1:1)', text: 'A\nC', rangeText: 'A' + content + 'C', note: writing };
  const doc = await sharedChapter(body, selection);
  expect(Array.from(doc.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', 'C']);
  expect(doc.getElementsByTagName('p')[0].nextSibling?.toString()).toBe(markup);
  const ref = doc.getElementById('openreader-ref-1')!;
  expect(ref.previousSibling?.textContent).toBe('C');
  expect(doc.getElementById(ref.getAttribute('href')!.slice(1))!.getElementsByTagName('p')[0].textContent).toBe(writing);
  await expect(sharedChapter(body, { ...selection, rangeText: 'AC' })).rejects.toThrow(/located/);
});

it.each(['2.0', '3.0'])('keeps references for two Notes on one publisher link in reading order in EPUB %s (#593)', async version => {
  const source = chapter.replace(/<body>.*<\/body>/, '<body><p><a href="#next">A B</a></p><p id="next">Next</p></body>');
  const marks = ['A', 'B'].map((text, i) => ({
    ...mark, text, id: i + 1, offset: 2 * i, note: 'About ' + text,
    cfi: 'epubcfi(/6/2[c]!/4/2/2,/1:' + (2 * i) + ',/1:' + (2 * i + 1) + ')',
  }));
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive(book(version, source)), marks, chunk => chunks.push(chunk));
  const xml = strFromU8(unzipSync(Buffer.concat(chunks))['OPS/c.xhtml']);
  const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
  const [link, ...refs] = Array.from(doc.getElementsByTagName('p')[0].getElementsByTagName('a'));
  expect(link.getAttribute('href')).toBe('#next');
  expect(link.textContent).toBe('A B');
  expect(refs.map(ref => ref.textContent)).toEqual(['1', '2']);
  for (const [i, ref] of refs.entries()) {
    const note = doc.getElementById(ref.getAttribute('href')!.slice(1))!;
    expect(note.getElementsByTagName('p')[0].textContent).toBe(marks[i].note);
    expect(note.getElementsByTagName('a')[0].getAttribute('href')).toBe('#' + ref.getAttribute('id'));
  }
});

it.each([
  ['<ol><li>A</li>\n<li>B</li></ol>', '/4/2', 'ol', 'li', '\n'],
  ['<table><tr><td>A</td> <td>B</td></tr></table>', '/4/2/2/2', 'tr', 'td', ' '],
])('keeps structural whitespace between highlighted items in %s (#598)', async (body, path, parent, child, space) => {
  const doc = await sharedChapter(body, {
    text: 'A B', rangeText: 'A' + space + 'B', cfi: 'epubcfi(/6/2[c]!' + path + ',/2/1:0,/4/1:1)',
  });
  const container = doc.getElementsByTagName(parent)[0];
  expect(Array.from(container.childNodes, node => node.nodeName)).toEqual([child, '#text', child]);
  expect(container.textContent).toBe('A' + space + 'B');
  expect(Array.from(container.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', 'B']);
});

it('paints the space between two inline elements in a shared highlight (#598)', async () => {
  const doc = await sharedChapter('<p><b>A</b> <em>B</em></p>', {
    text: 'A B', cfi: 'epubcfi(/6/2[c]!/4/2,/2/1:0,/4/1:1)',
  });
  expect(Array.from(doc.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', ' ', 'B']);
});

it.each(['p,1', 'part/1', 'part/1,2%'])('verifies the full ID %s before sharing the selected occurrence (#607)', async id => {
  const cfi = 'epubcfi(/6/2[c]!/4/2[' + id + '],/1:10,/1:14)';
  const body = '<p id="' + id + '">hope then hope</p>';
  const doc = await sharedChapter(body, { cfi });
  const span = doc.getElementsByTagName('span')[0];
  expect(span.parentNode).toBe(doc.getElementById(id));
  expect(span.previousSibling?.textContent).toBe('hope then ');
  expect(span.textContent).toBe('hope');
  await expect(sharedChapter(body, { cfi: cfi.replace(id, 'wrong/1') })).rejects.toThrow(/located/);
});

it.each(['2.0', '3.0'])('shares a Note with page breaks as valid EPUB %s chapter XML (#808)', async version => {
  const note = 'One\fTwo\u000bThree\u001fFour\ufffeFive\uffff\t\r\n✍🏽 <&>';
  const saved = { ...mark, note };
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive(book(version)), [saved], chunk => chunks.push(chunk));
  const xml = strFromU8(unzipSync(Buffer.concat(chunks))['OPS/c.xhtml']);
  expect(xml).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u);
  const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
  const writing = doc.getElementById('openreader-note-1')!.getElementsByTagName('p')[0];
  expect(writing.textContent).toBe('One\ufffdTwo\ufffdThree\ufffdFour\ufffdFive\ufffd\t\r\n✍🏽 <&>');
  expect(saved.note).toBe(note);
});

it('keeps indentation outside the marked labels in a typed Contents list (#598, #525)', async () => {
  const contents = nav.replace('<body>', '<head><title>Contents</title></head><body>')
    .replaceAll('<li>', '<li>\n  ').replaceAll('</li>', '\n</li>');
  const files = unzipSync(book('3.0'));
  files['OPS/content.opf'] = strToU8(strFromU8(files['OPS/content.opf']).replace('</spine>', '<itemref idref="nav"/></spine>'));
  files['OPS/toc.xhtml'] = strToU8(contents);
  const input = archive(zipSync(files));
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(input, [{ ...mark, section: 1, text: 'First\nSecond', rangeText: 'First\n\n  Second',
    cfi: 'epubcfi(/6/4[nav]!/4/2/2,/2/2/1:0,/4/2/1:6)', note: writing }], chunk => chunks.push(chunk));
  const output = Buffer.concat(chunks);
  expect(readDocumentNavigation(archive(output))).toEqual(readDocumentNavigation(input));
  const doc = new DOMParser().parseFromString(strFromU8(unzipSync(output)['OPS/toc.xhtml']), 'application/xhtml+xml');
  for (const [i, item] of Array.from(doc.getElementsByTagName('li')).entries()) {
    expect(Array.from(item.childNodes, node => node.nodeName)).toEqual(['#text', 'a', '#text']);
    expect(item.getElementsByTagName('span')[0].textContent).toBe(i ? 'Second' : 'First');
    expect(item.firstChild?.textContent).toBe('\n  ');
  }
  expect(doc.getElementById('openreader-ref-1')?.textContent).toBe('Second');
  expect(doc.getElementById('openreader-note-1')?.getElementsByTagName('p')[0].textContent).toBe(writing);
});

it('keeps a marked space between inline words in an ordinary list item (#598)', async () => {
  const doc = await sharedChapter('<ol><li><b>A</b> <em>B</em></li></ol>', {
    text: 'A B', cfi: 'epubcfi(/6/2[c]!/4/2/2,/2/1:0,/4/1:1)',
  });
  expect(Array.from(doc.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', ' ', 'B']);
});

it.each(['images/', '../notes.xhtml', 'parts/..', '../', 'other.xhtml', '#here'])(
  'keeps a shared Note and its return link in the marked chapter under local base %s (#983)', async base => {
    const files = unzipSync(book('3.0', chapter.replace('</head>', '<base target="_self"/><base href="' + base + '"/></head>')));
    const member = 'OPS/本 #1.xhtml';
    files[member] = files['OPS/c.xhtml'];
    delete files['OPS/c.xhtml'];
    files['OPS/content.opf'] = strToU8(strFromU8(files['OPS/content.opf']).replace('c.xhtml', '本%20%231.xhtml'));
    const chunks: Uint8Array[] = [];
    await writeAnnotatedEpub(archive(zipSync(files)), [{ ...mark, note: writing }], chunk => chunks.push(chunk));
    const xml = strFromU8(unzipSync(Buffer.concat(chunks))[member]);
    const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
    expect(doc.getElementsByTagName('base')[1].getAttribute('href')).toBe(base);
    expect(doc.getElementsByTagName('b')[0].parentElement!.getAttribute('href')).toBe('#next');
    const chapterURL = new URL('OPS/本%20%231.xhtml', 'https://reader.test/book/');
    const effective = new URL(base, chapterURL);
    const ref = doc.getElementById('openreader-ref-1')!;
    const note = doc.getElementById('openreader-note-1')!;
    const back = note.getElementsByTagName('a')[0];
    expect(new URL(ref.getAttribute('href')!, effective).href).toBe(chapterURL.href + '#openreader-note-1');
    expect(new URL(back.getAttribute('href')!, effective).href).toBe(chapterURL.href + '#openreader-ref-1');
  });

it.each([
  ['<textarea>Answer</textarea>', 'textarea'],
  ['<select>\n<option>Answer</option>\n</select>', 'option'],
])('keeps a crossing mark out of %s in the shared EPUB (#1048)', async (control, tag) => {
  const body = '<p>A</p>' + control + '<p>B</p>';
  const rangeText = 'A' + control.replace(/<[^>]+>/g, '') + 'B';
  const selection = { text: 'A B', rangeText, cfi: 'epubcfi(/6/2[c]!/4,/2/1:0,/6/1:1)', note: writing };
  const doc = await sharedChapter(body, selection);
  expect(Array.from(doc.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', 'B']);
  expect(doc.getElementsByTagName(tag)[0].firstChild?.nodeValue).toBe('Answer');
  expect(doc.getElementById('openreader-ref-1')?.previousSibling?.textContent).toBe('B');
  await expect(sharedChapter(body, { ...selection, rangeText: 'AB' })).rejects.toThrow(/located/);
});

it('leaves whitespace between a typed Contents heading and its list in place (#1048)', async () => {
  const body = '<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><h1>A</h1>\n' +
    '<ol><li><a href="c.xhtml">B</a></li></ol></nav>';
  const doc = await sharedChapter(body, {
    cfi: 'epubcfi(/6/2[c]!/4/2,/2/1:0,/4/2/2/1:1)', text: 'A\nB', note: writing,
  });
  const contents = doc.getElementsByTagName('nav')[0];
  expect(Array.from(contents.childNodes, node => node.nodeName)).toEqual(['h1', '#text', 'ol']);
  expect(contents.textContent).toBe('A\nB');
  expect(Array.from(contents.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', 'B']);
  expect(contents.nextSibling?.textContent).toBe('1');
  expect(doc.getElementById('openreader-ref-1')?.textContent).toBe('B');
});

it('leaves whitespace between EPUB 2 body paragraphs outside the mark (#1048)', async () => {
  const doc = await sharedChapter('<p>A</p>\n<p>B</p>', {
    text: 'A\nB', cfi: 'epubcfi(/6/2[c]!/4,/2/1:0,/4/1:1)',
  }, '2.0');
  const body = doc.getElementsByTagName('body')[0];
  expect(Array.from(body.childNodes, node => node.nodeName)).toEqual(['p', '#text', 'p']);
  expect(Array.from(body.getElementsByTagName('span'), span => span.textContent)).toEqual(['A', 'B']);
});

it.each([
  ['<ol><li>hope</li><li>\n <p id="next">Two</p></li></ol>', '/4/2/2', 'li'],
  ['<table><tr><td>hope</td><td>\n <div>\t<p id="next">Two</p></div></td></tr></table>', '/4/2/2/2/2', 'td'],
  ['<p>hope</p><section>\n <h2 id="next">Two</h2></section>', '/4/2', 'body'],
])('keeps the Note with the passage when the next Contents target is indented in %s (#1050)', async (body, path, tag) => {
  for (const source of [body, body.replace(/>\s+</g, '><')]) {
    const doc = await sharedChapter(source, { note: writing, cfi: 'epubcfi(/6/2[c]!' + path + ',/1:0,/1:4)' });
    const ref = doc.getElementById('openreader-ref-1')!;
    const note = doc.getElementById(ref.getAttribute('href')!.slice(1))!;
    expect(note.parentElement === doc.getElementsByTagName(tag)[0]).toBe(true);
    expect(note.getElementsByTagName('a')[0].getAttribute('href')).toBe('#openreader-ref-1');
    expect(doc.getElementById('next')?.textContent).toBe('Two');
  }
});

it('keeps the Note after real prose preceding an indented Contents target (#1050)', async () => {
  const body = '<ol><li>hope</li><li>Earlier.\n <p id="next">Two</p></li></ol>';
  const doc = await sharedChapter(body, { note: writing, cfi: 'epubcfi(/6/2[c]!/4/2/2,/1:0,/1:4)' });
  const note = doc.getElementById('openreader-note-1')!;
  expect(note.previousSibling?.textContent).toBe('Earlier.\n ');
  expect(note.nextSibling?.textContent).toBe('Two');
});

it('shares a marked passage when the optional navigation URL contains only spaces (#1063)', async () => {
  const files = unzipSync(book('3.0'));
  files['OPS/content.opf'] = strToU8(strFromU8(files['OPS/content.opf']).replace('toc.xhtml', '   '));
  delete files['OPS/toc.xhtml'];
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive(zipSync(files)), [mark], chunk => chunks.push(chunk));
  expect(strFromU8(unzipSync(Buffer.concat(chunks))['OPS/c.xhtml'])).toMatch(/<span[^>]*>hope<\/span>/);
});
