import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { writeAnnotatedEpub } from '../../../src/core/document/annotated-epub';
import { documentIdOf, readPackageIdentifiers } from '../../../src/core/document/identity';
import { readDocumentNavigation } from '../../../src/core/document/navigation';
import { createLocator, readingPlaceAt } from '../../../src/core/document/position';
import { generateTextEpub, textEncodingChoices } from '../../../src/core/document/text-publication';
import { bytesAsArchive, readZipDirectory } from '../../../src/core/document/zip';
import { descendants, navigationPlan } from '../../../src/offline/model';
import { indexReadingText, readingPercentage } from '../../../src/renderer/reading-progress';

const title = 'Draft <一> & two';
const id = 'urn:test:book-478';
function readCopy(source: string, format: 'txt' | 'md') {
  const bytes = generateTextEpub(strToU8(source), format, 'utf-8', title, id);
  const archive = bytesAsArchive(bytes);
  const nav = readDocumentNavigation(archive);
  const files = unzipSync(bytes);
  const xml = (path: string) => new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw Error(message); } })
    .parseFromString(strFromU8(files[path]), 'application/xml');
  const bodies = nav.sections.map(section => xml(section!.path).getElementsByTagName('body')[0]);
  return { bytes, archive, nav, files, xml, bodies };
}

it('writes the first stored mimetype, package identity and a deterministic reading copy', () => {
  const a = readCopy('Chapter 1\nSome text.', 'txt');
  const b = readCopy('Chapter 1\nSome text.', 'txt');
  expect(a.bytes).toEqual(b.bytes);
  expect(documentIdOf(a.archive)).toBe(documentIdOf(b.archive));
  expect(readZipDirectory(a.archive)[0]).toMatchObject({ method: 0, offset: 0, name: strToU8('mimetype') });
  expect(a.bytes.slice(28, 30)).toEqual(Uint8Array.of(0, 0)); // No local extra field.
  expect(strFromU8(a.files.mimetype)).toBe('application/epub+zip');
  const pack = a.xml('EPUB/package.opf');
  expect(pack.getElementsByTagName('dc:title')[0].textContent).toBe(title);
  expect(readPackageIdentifiers(strFromU8(a.files['EPUB/package.opf'])).unique).toBe(id);
  expect(a.xml('META-INF/container.xml').getElementsByTagName('rootfile')[0].getAttribute('full-path')).toBe('EPUB/package.opf');
});

it('keeps the preface and prose in order and limits TXT chapter detection to standalone lines', () => {
  const lines = ['Foreword.', '第一章 风起', '这一句提到了第二章。', '第七章里有风景', '第一章 讲述了这个故事。',
    'Chapter 2', 'Chapter 2 explains the air.', 'See Chapter 3.', 'Chapter IX: Wind', '<body/> & a literal.'];
  const { nav, bodies } = readCopy(lines.join('\r\n'), 'txt');
  expect(nav.chapters.map(c => [c.title, c.section, c.fragment])).toEqual([
    [title, 0, ''], ['第一章 风起', 1, ''], ['Chapter 2', 2, ''], ['Chapter IX: Wind', 3, ''],
  ]);
  expect(bodies.flatMap(body => Array.from(body.childNodes).map(n => n.textContent))).toEqual(lines);
  expect(bodies[1].getElementsByTagName('p')).toHaveLength(3);
  expect(bodies[3].getElementsByTagName('body')).toHaveLength(0);
});

it('converts the explicitly chosen Big5 source without modifying its bytes', () => {
  const bytes = Uint8Array.of(0xa4, 0xa4, 0xa4, 0xe5);
  const encoding = textEncodingChoices(bytes).find(c => c.preview === '中文')!.encoding;
  const files = unzipSync(generateTextEpub(bytes, 'txt', encoding, title, id));
  expect(strFromU8(files['EPUB/part-1.xhtml'])).toContain('<p>中文</p>');
  expect(bytes).toEqual(Uint8Array.of(0xa4, 0xa4, 0xa4, 0xe5));
});

it('lets the reader choose 山水 for an unmarked TXT that also decodes as UTF-8 (#489)', () => {
  const bytes = Uint8Array.of(...strToU8('Chapter 1\n'), 0xc9, 0xbd, 0xcb, 0xae);
  const original = bytes.slice();
  const choice = textEncodingChoices(bytes).find(c => c.preview === 'Chapter 1\n山水');
  expect(choice?.encoding).toBe('GB18030');
  const files = unzipSync(generateTextEpub(bytes, 'txt', choice!.encoding, title, id));
  expect(strFromU8(files['EPUB/part-1.xhtml'])).toContain('<p>山水</p>');
  expect(bytes).toEqual(original);
});

it('keeps CommonMark structure, readable image alternatives and usable links across spine boundaries', () => {
  const source = [
    'My *book*', '=========', '', 'Jump [forward][target], [duplicate](#later-1), [中文](#%E4%B8%AD%E6%96%87).',
    '', '## Later', '', '> 3. first', '> 4. second', '>    - nested', '', '### Later', '',
    '5 < 6 &amp; **strong**  ', 'next line with `a < b` and ![the *old* ![map](bad.png)](another.png).',
    '', '#### 中文', '', '~~~html', '<script src="inside code">', '~~~', '',
    '<https://example.org/book> and [email](mailto:author@example.org).', '',
    '[target]: #later "jump"', '',
  ].join('\n');
  const { nav, bodies } = readCopy(source, 'md');
  expect(nav.chapters.map(({ title, depth, section }) => [title, depth, section])).toEqual([
    ['My book', 0, 0], ['Later', 1, 1], ['Later', 2, 1], ['中文', 3, 1],
  ]);
  expect(nav.chapters.slice(1).map(c => c.parent)).toEqual(nav.chapters.slice(0, 3).map(c => c.id));
  const targets = Array.from(bodies[0].getElementsByTagName('a')).map(a => a.getAttribute('href')!.split('#'));
  expect(targets.map(([file, anchor]) => {
    expect(file).toBe(nav.sections[1]!.href);
    return bodies[1].ownerDocument!.getElementById(anchor)?.textContent;
  })).toEqual(['Later', 'Later', '中文']);
  expect(new Set(targets.map(([, anchor]) => anchor)).size).toBe(3);
  expect(bodies[1].getElementsByTagName('blockquote')[0].getElementsByTagName('ol')[0].getAttribute('start')).toBe('3');
  expect(bodies[1].getElementsByTagName('ul')[0].getElementsByTagName('li')[0].textContent).toBe('nested');
  expect(bodies[1].getElementsByTagName('pre')[0].textContent).toBe('<script src="inside code">\n');
  expect(bodies[1].getElementsByTagName('br')).toHaveLength(1);
  expect(bodies[1].textContent).toContain('a < b and the old map.');
  expect(bodies[1].getElementsByTagName('img')).toHaveLength(0);
  expect(Array.from(bodies[1].getElementsByTagName('a')).map(a => a.getAttribute('href'))).toEqual([
    'https://example.org/book', 'mailto:author@example.org',
  ]);
});

it('resolves canonical Markdown fragments without redirecting distinct exact links (#605)', () => {
  const source = [
    '[first](#caf%C3%A9) [second](#café-1) [third](#e\u0301) [fourth](#å) [fifth](#a\u030a) [missing](#cafe)',
    '# Cafe\u0301', '# Cafe\u0301', '### é', '### Å', '### A\u030a',
  ].join('\n');
  const { bodies, nav } = readCopy(source, 'md');
  const links = Array.from(bodies[0].getElementsByTagName('a'));
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    'part-2.xhtml#h-1', 'part-3.xhtml#h-2', 'part-3.xhtml#h-3', 'part-3.xhtml#h-4', 'part-3.xhtml#h-5', null,
  ]);
  for (const [index, link] of links.slice(0, -1).entries()) {
    const [part, anchor] = link.getAttribute('href')!.split('#');
    const section = nav.sections.findIndex(s => s?.href === part);
    expect(bodies[section].ownerDocument!.getElementById(anchor)?.textContent).toBe(nav.chapters[index + 1].title);
  }
});

it('leaves an ambiguous canonical Markdown fragment unresolved (#605)', () => {
  const { bodies } = readCopy('[go](#ǻ)\n### å\u0301\n### a\u030a\u0301', 'md');
  expect(bodies[0].getElementsByTagName('a')[0].hasAttribute('href')).toBe(false);
});

it.each(['![]()', '[![](cover.jpg)](https://example.org)', '![](https://example.org/cover.jpg)\n\n---'])(
  'keeps leading decoration %s with the first Markdown heading (#608)', decoration => {
    const { bodies, nav } = readCopy(decoration + '\n\n# Start\n\n[Next](#end)\n\n## End', 'md');
    expect(nav.chapters.map(c => [c.title, c.section])).toEqual([['Start', 0], ['End', 1]]);
    expect(bodies.map(body => body.textContent)).toEqual(['StartNext', 'End']);
    const next = Array.from(bodies[0].getElementsByTagName('a')).find(a => a.textContent === 'Next');
    expect(next?.getAttribute('href')).toBe('part-2.xhtml#h-2');
  });

it.each(['![]()', '---', '[![](cover.jpg)](https://example.org)'])(
  'keeps decoration %s at a Markdown section boundary out of Contents (#608)', decoration => {
    const prose = 'x'.repeat(48 * 1024);
    const source = '[Next](#end)' + prose + '\n\n' + decoration;
    const { nav, bodies } = readCopy(source + '\n\n# End', 'md');
    expect(nav.chapters.map(c => [c.title, c.section])).toEqual([[title, 0], ['End', 1]]);
    expect(bodies.map(b => b.textContent)).toEqual(['Next' + prose, 'End']);
    expect(bodies[0].getElementsByTagName('a')[0].getAttribute('href')).toBe('part-2.xhtml#h-1');
  });

it('keeps a trailing Markdown rule without creating a blank continuation (#608)', () => {
  const prose = 'x'.repeat(48 * 1024);
  const { nav, bodies } = readCopy(prose + '\n\n---', 'md');
  expect(nav.sections).toHaveLength(1);
  expect(nav.chapters.map(c => c.title)).toEqual([title]);
  expect(bodies[0].getElementsByTagName('hr')).toHaveLength(1);
  expect(readCopy(prose + '\n\n![Map](cover.jpg)', 'md').bodies.map(b => b.textContent)).toEqual([prose, 'Map']);
});

it('keeps an image alternative as a readable Markdown preface (#608)', () => {
  const { bodies, nav } = readCopy('![Map](cover.jpg)\n# Start', 'md');
  expect(nav.chapters.map(c => [c.title, c.section])).toEqual([[title, 0], ['Start', 1]]);
  expect(bodies[0].textContent).toBe('Map');
});

it('admits no active markup or resource references from the manuscript or its metadata', () => {
  const source = ['# &amp; &#xFFFF;', '', '<script src="https://cdn.invalid/x"></script>', '',
    '<iframe src="file:///etc/test"></iframe>', '', '![map](file:///local) ![web](https://cdn.invalid/pic)',
    '[script](javascript:alert(1)) [data](data:text/html,test) [local](../sibling.md) [missing](#no-such-heading)',
    '', 'Words <img src="file:///a" onerror="bad()"> survive.'].join('\n');
  const { files, bodies } = readCopy(source, 'md');
  expect(bodies[0].textContent).toContain('map web');
  expect(bodies[0].textContent).toContain('Words  survive.');
  expect(Array.from(bodies[0].getElementsByTagName('a')).every(a => !a.hasAttribute('href'))).toBe(true);
  for (const [name, bytes] of Object.entries(files)) {
    if (!name.endsWith('.xhtml')) continue;
    expect(strFromU8(bytes)).not.toMatch(/<(script|iframe|img)\b|cdn\.invalid|\bonerror=|file:\/\/|javascript:|data:text/);
  }
});

it('keeps a large chapter and its unheaded continuations together in the Download plan', async () => {
  const paragraph = '這是可讀的一句。 Read on. ';
  const source = 'Chapter 1\n' + (paragraph + '\n').repeat(10000) + 'Chapter 2\nThe end.';
  const { archive, nav, bodies } = readCopy(source, 'txt');
  expect(nav.sections.length).toBeGreaterThan(3);
  const plan = navigationPlan(nav);
  const [first, ...rest] = plan.chapters;
  expect(descendants(plan.chapters, first.id).map(c => c.section)).toEqual(nav.sections.slice(0, -1).map((_, i) => i));
  expect(rest.at(-1)?.title).toBe('Chapter 2');
  expect(plan.chapters).toHaveLength(nav.sections.length);
  expect(bodies.map(b => b.textContent).join('')).toBe('Chapter 1' + paragraph.repeat(10000) + 'Chapter 2The end.');
  const lengths = await indexReadingText(archive, async () => {});
  expect(lengths).toHaveLength(nav.sections.length);
  expect(lengths.every(s => s.length > 0 && s.length < 60000)).toBe(true);
});

it('preserves every scalar and ordered-list ordinal across forced breaks inside a list and fenced code', () => {
  const long = '📙漢<>&'.repeat(30000);
  const list = Array.from({ length: 4000 }, (_, i) => `${10 + i}. The value for ${10 + i}`);
  const { bodies, nav } = readCopy([...list, '', '~~~', long, '~~~'].join('\n'), 'md');
  expect(nav.sections.length).toBeGreaterThan(3);
  let ordinal = 10;
  for (const body of bodies) for (const ol of Array.from(body.getElementsByTagName('ol'))) {
    expect(Number(ol.getAttribute('start'))).toBe(ordinal);
    for (const li of Array.from(ol.getElementsByTagName('li'))) expect(li.textContent).toBe('The value for ' + ordinal++);
  }
  expect(ordinal).toBe(4010);
  expect(bodies.flatMap(b => Array.from(b.getElementsByTagName('code')).map(c => c.textContent)).join('')).toBe(long + '\n');
});

it.each(['txt', 'md'] as const)('keeps a whole grapheme on one side of a %s section break (#495)', format => {
  const budget = 48 * 1024;
  for (const [cluster, before] of [['e\u0301', 1], ['🇭🇰', 2], ['👨‍👩‍👧‍👦', 4], ['क्‍ष', 1], ['葛\u{e0100}', 1], ['。\ufe00', 1]] as const) {
    const source = '甲'.repeat(budget - before) + cluster + '乙';
    const parts = readCopy(source, format).bodies.map(body => body.textContent);
    expect(parts).toHaveLength(2);
    expect(parts.join('')).toBe(source);
    expect(parts.some(part => part?.includes(cluster)), cluster).toBe(true);
  }
});

it('keeps a marked sentence ending and advances past a grapheme longer than the section budget (#495)', () => {
  const budget = 48 * 1024;
  const sentence = '甲'.repeat(budget - 5) + '。\ufe00';
  const cluster = 'e' + '\u0301'.repeat(budget);
  const source = sentence + '乙乙乙乙' + cluster + '丙';
  const parts = readCopy(source, 'txt').bodies.map(body => body.textContent);
  expect(parts.map(part => part?.length)).toEqual([sentence.length, 4, cluster.length, 1]);
  expect(parts.join('')).toBe(source);
});

it('resolves a saved sentence through the existing progress reader after independent conversion', async () => {
  const source = '# Start\n\nOne.\n\n## End\n\nTwo.';
  const first = readCopy(source, 'md');
  const place = readingPlaceAt(createLocator('epub', 'epubcfi(/6/4[s2]!/4/4)'), 'Two.', 0, 4);
  const reopened = readCopy(source, 'md');
  expect(reopened.nav).toEqual(first.nav);
  const lengths = await indexReadingText(reopened.archive, async () => {});
  expect(lengths.map(s => s.length)).toEqual([9, 7]);
  expect(await readingPercentage(reopened.archive, lengths, place, async () => {})).toBe(75);
});

it('preserves the reading-copy navigation when sharing a saved highlight', async () => {
  const { archive, nav } = readCopy('Chapter 1\nA word here.', 'txt');
  const chunks: Uint8Array[] = [];
  await writeAnnotatedEpub(archive, [{ id: 1, section: 0, block: 1, endBlock: 1, offset: 2, text: 'word',
    cfi: 'epubcfi(/6/2[s1]!/4/4,/1:2,/1:6)', colour: 'yellow', chapter: 'Chapter 1', chapterKey: 's1',
    note: null, noteCreatedAt: null }], chunk => chunks.push(chunk));
  const annotated = Buffer.concat(chunks);
  expect(readDocumentNavigation(bytesAsArchive(annotated))).toEqual(nav);
  expect(strFromU8(unzipSync(annotated)['EPUB/part-1.xhtml'])).toMatch(/<span[^>]*>word<\/span>/);
});

it('rejects Markdown with no reading text', () => {
  for (const source of ['---', '![](https://example.org/image.png)', '<script>1</script>'])
    expect(() => readCopy(source, 'md')).toThrow('no readable content');
});

it.each([['', ' '], ['Chapter 1', '\t'], ['Chapter 1', '  \u3000']])(
  'keeps TXT with heading %j and trailing whitespace %j free of a blank final section (#1065)', (heading, tail) => {
    const paragraph = 'a'.repeat(48 * 1024) + tail;
    const source = heading ? heading + '\n' + paragraph : paragraph;
    const { bodies, nav } = readCopy(source, 'txt');
    expect(nav.chapters.map(c => c.title)).toEqual([heading || title]);
    expect(bodies.map(body => body.textContent)).toEqual([heading + paragraph]);
    const continued = readCopy(source + 'Next.', 'txt');
    expect(continued.nav.sections).toHaveLength(2);
    expect(continued.bodies.map(body => body.textContent).join('')).toBe(heading + paragraph + 'Next.');
  });
