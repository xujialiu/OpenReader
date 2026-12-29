import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { markdownTarget } from '../../../src/core/document/markdown-archive';
import { markdownReferences, type MarkdownImages } from '../../../src/core/document/text-markdown';
import { generateTextEpub } from '../../../src/core/document/text-publication';

function convert(source: string, format: 'md' | 'txt' = 'md', images?: MarkdownImages) {
  const bytes = generateTextEpub(strToU8(source), format, 'utf-8', 'Synthetic', 'urn:test:markdown', images);
  const files = unzipSync(bytes);
  const read = (path: string) => strFromU8(files['EPUB/' + path]);
  const parse = (path: string) => new DOMParser({ onError: (_, message) => { throw Error(message); } })
    .parseFromString(read(path), 'application/xml');
  const parts = Object.keys(files).filter(path => /^EPUB\/part-\d+\.xhtml$/.test(path));
  const pages = parts.map(path => parse(path.slice(5)));
  const bodies = pages.map(page => page.getElementsByTagName('body')[0]);
  return { files, read, pages, bodies, bytes, pack: parse('package.opf') };
}

it('marks only Markdown spine bodies and gives their headings unique slugs alongside stable IDs', () => {
  const { bodies, read } = convert('# *First* test!\n\n### First test\n\n## 第二节\n\nLast.');
  expect(bodies.map(body => body.getAttribute('data-or-markdown'))).toEqual(['2', '2']);
  const headings = bodies.flatMap(body => Array.from(body.childNodes).filter(n => /^h[1-6]$/.test(n.nodeName)));
  expect(headings.map(h => [h.nodeName, h.textContent])).toEqual([['h1', 'First test!'], ['h3', 'First test'], ['h2', '第二节']]);
  expect(read('part-1.xhtml')).toContain('id="h-1" data-or-slug="first-test"');
  expect(read('part-1.xhtml')).toContain('id="h-2" data-or-slug="first-test-1"');
  expect(read('part-2.xhtml')).toContain('id="h-3" data-or-slug="第二节"');
  expect(read('nav.xhtml')).not.toContain('data-or-');
  expect(convert('Chapter 1\nText', 'txt').read('part-1.xhtml')).not.toContain('data-or-');
});

it('keeps cells selectable in a silent scrollable table and leaves surrounding paragraphs readable', () => {
  const { bodies: [body], read } = convert([
    'Results', '', '| Left | Centre | Right |', '| :-- | :-: | --: |', '| *a* \\| b | **4** | ~~old~~ |', '', 'Notes',
  ].join('\n'));
  const wrapper = body.getElementsByTagName('div')[0];
  const table = wrapper.getElementsByTagName('table')[0];
  expect(wrapper.getAttribute('class')).toBe('or-table-scroll');
  expect(read('part-1.xhtml')).toMatch(/\.or-table-scroll[^{]*\{[^}]*overflow-x: auto/);
  expect(read('part-1.xhtml')).toContain('max-width: min(14em, 48cqi)');
  expect(table.getAttribute('data-or-silent')).toBe('true');
  expect(Array.from(table.getElementsByTagName('th')).map(cell => cell.textContent)).toEqual(['Left', 'Centre', 'Right']);
  const cells = Array.from(table.getElementsByTagName('td'));
  expect(cells.map(cell => cell.textContent)).toEqual(['a | b', '4', 'old']);
  expect(cells.map(cell => cell.getAttribute('style'))).toEqual(['text-align:left', 'text-align:center', 'text-align:right']);
  expect(cells[2].getElementsByTagName('del')[0].textContent).toBe('old');
  expect(Array.from(body.getElementsByTagName('p')).map(p => p.textContent)).toEqual(['Results', 'Notes']);
});

it('renders task markers only at unescaped list starts, without editable controls', () => {
  const { bodies: [body] } = convert('- [X] **Done**\n  1. [ ] Next\n- \\[x] literal\n- [x]closed\n\n[x] paragraph');
  const spans = Array.from(body.getElementsByTagName('span'));
  expect(spans.map(span => [span.textContent, span.getAttribute('data-or-silent')])).toEqual([['☑ ', 'true'], ['☐ ', 'true']]);
  expect(body.getElementsByTagName('input')).toHaveLength(0);
  expect(body.textContent).toContain('[x] literal[x]closed[x] paragraph');
});

it('linkifies complete web and email addresses, leaving interrupted DOIs, code and filenames alone', () => {
  const { bodies: [body] } = convert([
    'Visit https://example.org/a?b=1&c=2, www.example.org or contact reader+test@example.org.',
    'See https://doi.org/10.1234/abc. Compare https://doi.org/10.1234/ def.',
    'See notes.md or `https://example.org/code` and [https://other.example](#missing).',
  ].join('\n'));
  expect(Array.from(body.getElementsByTagName('a')).map(a => a.getAttribute('href'))).toEqual([
    'https://example.org/a?b=1&c=2', 'http://www.example.org/', 'mailto:reader+test@example.org',
    'https://doi.org/10.1234/abc', null,
  ]);
  expect(body.textContent).toContain('https://doi.org/10.1234/ def.');
});

it('returns exact parsed references, including fragments, and emits inert manuscript links (#903)', () => {
  const source = [
    '![A][fig] [*next*][chapter] [back](./Start.MD#top) [query](a.md?x=1&y=2#last)',
    '![online](https://example.org/img.jpg) [web](https://example.org/file.md) [same](#local.md)',
    '[absolute](/root.md) [other](//example.org/file.md) [book](book.epub#other.md)',
    '`![c](code.png)` \\![escaped](escaped.png) <img src="raw.png"/>',
    '', '~~~', '[no](code.md) ![no](code.png)', '~~~', '',
    '[fig]: <img/a b.png>', '[chapter]: ../part.markdown#第一节', '[unused]: unused.md',
  ].join('\n');
  const references = markdownReferences(source);
  expect(references).toEqual({
    images: ['img/a%20b.png', 'https://example.org/img.jpg'],
    links: ['../part.markdown#%E7%AC%AC%E4%B8%80%E8%8A%82', './Start.MD#top', 'a.md?x=1&y=2#last'],
  });
  const { bodies: [body] } = convert(source);
  const spans = Array.from(body.getElementsByTagName('span'));
  expect(spans.map(s => s.getAttribute('data-or-link'))).toEqual(references.links);
  expect(spans[0].getElementsByTagName('em')[0].textContent).toBe('next');
  expect(Array.from(body.getElementsByTagName('a')).map(a => a.getAttribute('href')).filter(Boolean))
    .toEqual(['https://example.org/file.md']);
});

it('packs only referenced local pictures once per destination, in manuscript order (#903)', () => {
  const source = [
    '![A *figure* & "label"](<../img/a b.png> "Title & caption") ![again](../img/a%20b.png)',
    '![B](other.jpg) ![missing](missing.png) ![remote](https://example.org/photo.png) ![unsafe](raw.svg)',
  ].join('\n');
  const png = { type: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) };
  const jpg = { type: 'image/jpeg', bytes: Uint8Array.of(255, 216, 255) };
  const images = new Map([
    ['other.jpg', jpg], ['../img/a%20b.png', png], ['unused.jpg', jpg],
    ['https://example.org/photo.png', png], ['raw.svg', { type: 'image/svg+xml', bytes: strToU8('<svg/>') }],
  ]);
  const { files, pack, bodies: [body], bytes, read } = convert(source, 'md', images);
  const included = Array.from(body.getElementsByTagName('img'));
  expect(included.map(t => t.getAttribute('src'))).toEqual(['images/1.png', 'images/1.png', 'images/2.jpg']);
  expect(included[0].getAttribute('alt')).toBe('A figure & "label"');
  expect(included[0].getAttribute('title')).toBe('Title & caption');
  expect(body.textContent).toContain('missing remote unsafe');
  expect(read('part-1.xhtml')).not.toMatch(/\.\.\/img|example\.org|raw\.svg/);
  expect(files['EPUB/images/1.png']).toEqual(png.bytes);
  expect(files['EPUB/images/2.jpg']).toEqual(jpg.bytes);
  expect(Array.from(pack.getElementsByTagName('item')).filter(i => i.getAttribute('media-type')?.startsWith('image/'))
    .map(i => [i.getAttribute('href'), i.getAttribute('media-type')])).toEqual([
    ['images/1.png', 'image/png'], ['images/2.jpg', 'image/jpeg'],
  ]);
  expect(convert(source, 'md', new Map([...images].reverse())).bytes).toEqual(bytes);
  expect(convert(source).bodies[0].textContent).toBe('A figure & "label" again\nB missing remote unsafe');
  expect(convert('![](other.jpg)', 'md', images).bodies[0].getElementsByTagName('img')).toHaveLength(1);
});

it('typesets inline numbers and units once, with plain speech and silent affiliation numbers (#902)', () => {
  const { bodies, pack } = convert([
    '# Start', '', 'Author\\({}^{1,2}\\) measured \\(3 \\pm 2\\) or $4.25 \\pm 1.5\\,\\mu\\mathrm{m}$.',
    'The area was $3\\mathrm{cm}^2$. Compare \\(x<2\\), $\\frac{1}{2}$, $10\\%$ and $`2 \\times 3`$.',
    '', '## End', '', 'No formula.',
  ].join('\n'));
  const math = Array.from(bodies[0].getElementsByTagName('math'));
  expect(math).toHaveLength(8);
  const wrappers = Array.from(bodies[0].getElementsByTagName('span'));
  expect(wrappers.map(s => s.getAttribute('data-or-speech'))).toEqual([
    null, '3 ± 2', '4.25 ± 1.5 μm', '3 cm²', 'x < 2', '1/2', '10%', '2 × 3',
  ]);
  expect(wrappers.map(s => s.getAttribute('data-or-silent'))).toEqual(['true', null, null, null, null, null, null, null]);
  expect(math.every((m, i) => m.namespaceURI === 'http://www.w3.org/1998/Math/MathML' && m.parentNode === wrappers[i])).toBe(true);
  expect(math[0].getElementsByTagName('msup')[0].textContent).toBe('1,2');
  expect(bodies[0].getElementsByTagName('annotation')).toHaveLength(0);
  expect(bodies[0].textContent).not.toMatch(/[\\$]/);
  expect(pack.getElementById('s1')?.getAttribute('properties')).toBe('mathml');
  expect(pack.getElementById('s2')?.hasAttribute('properties')).toBe(false);
});

it('keeps display math and complex inline math visible and silent without hidden TeX or scripts', () => {
  const { bodies: [body], read } = convert([
    'Before \\(\\sqrt{a^2+b^2}\\).', '\\[', '  \\frac{x}{2}', '  + 1', '\\]', 'After.',
    '', '$$\\sum_{i=0}^n i$$', '', '$$', '\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}', '$$',
    '', '~~~math', '\\sqrt{2}', '~~~',
  ].join('\n'));
  const math = Array.from(body.getElementsByTagName('math'));
  expect(math.map(m => m.getAttribute('display'))).toEqual([null, 'block', 'block', 'block', 'block']);
  expect(body.getElementsByTagName('msqrt')).toHaveLength(2);
  expect(body.getElementsByTagName('mfrac')).toHaveLength(1);
  expect(body.getElementsByTagName('mtable')).toHaveLength(1);
  expect(Array.from(body.getElementsByTagName('span')).map(span => span.getAttribute('data-or-silent'))).toEqual(Array(5).fill('true'));
  expect(read('part-1.xhtml')).not.toMatch(/data-or-speech|<script|<annotation|\\frac|\\sqrt|\\sum/);
});

it('renders unsupported and untrusted formulas literally, without parsing destinations in them', () => {
  const formulas = [
    '\\(\\unknown{<img src="file:///bad">}\\)', '$\\href{https://example.org}{web}$',
    '$\\includegraphics{remote.png}$', '$\\htmlId{h-1}{bad}$', '\\(\\frac{1}\\)',
    '\\(\\bad{![ignored](raw.png) [x](unlinked.md)}\\)',
  ];
  const { bodies: [body], pack } = convert(formulas.join(' '));
  const fallback = Array.from(body.getElementsByTagName('span'));
  expect(fallback.map(span => span.textContent)).toEqual(formulas);
  expect(fallback.every(span => span.getAttribute('data-or-silent') === 'true')).toBe(true);
  expect(body.getElementsByTagName('img')).toHaveLength(0);
  expect(body.getElementsByTagName('a')).toHaveLength(0);
  expect(pack.getElementById('s1')?.hasAttribute('properties')).toBe(false);
  expect(markdownReferences(formulas.join(' '))).toEqual({ images: [], links: [] });
});

it('leaves prices, escaped delimiters and code alone next to inline math', () => {
  const { bodies: [body] } = convert([
    'Pay $5 and $10 or \\$12. `$x$` `\\(x\\)` \\$x\\$ \\\\(x\\\\) and \\(x_1\\).',
    '', '~~~js', '$3 + 2$ and \\(3 \\pm 2\\)', '~~~',
  ].join('\n'));
  expect(body.getElementsByTagName('math')).toHaveLength(1);
  expect(body.getElementsByTagName('span')[0].getAttribute('data-or-speech')).toBe('x₁');
  expect(body.textContent).toContain('Pay $5 and $10 or $12. $x$ \\(x\\) $x$ \\(x\\) and ');
  expect(body.getElementsByTagName('pre')[0].textContent).toBe('$3 + 2$ and \\(3 \\pm 2\\)\n');
});

it('keeps a long run of math intact and declares MathML in every continued section', () => {
  const { bodies, pack } = convert(('Value \\(3 \\pm 2\\). ').repeat(1000));
  expect(bodies.length).toBeGreaterThan(1);
  expect(bodies.flatMap(body => Array.from(body.getElementsByTagName('math')))).toHaveLength(1000);
  for (const [i, body] of bodies.entries()) {
    expect(pack.getElementById('s' + (i + 1))?.getAttribute('properties')).toBe('mathml');
    expect(Array.from(body.getElementsByTagName('span')).every(s => s.textContent === '3±2')).toBe(true);
  }
});

it('keeps the original destination when a ZIP manuscript extension contains escapes (#906)', () => {
  const links = ['book%2Emd#here', 'book.m%64', '../part%23two.MARK%44OWN?q=1#end'];
  const ignored = ['other%252Emd', 'other.txt#book%2Emd', 'https://example.org/book%2Emd', 'bad%FF%2Emd'];
  const source = [...links, ...ignored].map((href, i) => '[label' + i + '](' + href + ')').join(' ');
  const references = markdownReferences(source).links;
  expect(references).toEqual(links);
  expect(references.map(href => markdownTarget('dir/A.md', href))).toEqual([
    { path: 'dir/book.md', fragment: 'here' }, { path: 'dir/book.md', fragment: '' },
    { path: 'part#two.MARKDOWN', fragment: 'end' },
  ]);
  const { bodies: [body] } = convert(source);
  expect(Array.from(body.getElementsByTagName('span'), span => span.getAttribute('data-or-link'))).toEqual(links);
});

it('keeps Markdown table headings with the first data row near a section break (#909)', () => {
  const { bodies } = convert('a'.repeat(49140) + '\n\n| Label | Rank |\n|---|---|\n| Alice | 2 |\n| Bob | 3 |\n\nAfter.');
  for (const body of bodies) for (const table of Array.from(body.getElementsByTagName('table'))) {
    expect(Array.from(table.getElementsByTagName('th'), node => node.textContent)).toEqual(['Label', 'Rank']);
    expect(table.getElementsByTagName('td').length).toBeGreaterThan(0);
  }
  expect(bodies.flatMap(body => Array.from(body.getElementsByTagName('td'), node => node.textContent)))
    .toEqual(['Alice', '2', 'Bob', '3']);
  expect(bodies.at(-1)?.textContent).toMatch(/After\.$/);
});

it('keeps a long middle cell in its column and resumes the next Markdown row with its header (#909)', () => {
  const note = 'x'.repeat(98305);
  const { bodies, pack } = convert([
    '| [Name](#end) | Notes | $x$ |', '|---|---|---|', '| Alice | ' + note + ' | $2$ |', '| Bob | small | 3 |',
    '', '## End',
  ].join('\n'));
  const tables = bodies.flatMap(body => Array.from(body.getElementsByTagName('table')));
  expect(tables).toHaveLength(2);
  expect(tables.map(table => Array.from(table.getElementsByTagName('td'), node => node.textContent?.length)))
    .toEqual([[5, note.length, 1], [3, 5, 1]]);
  for (const [i, table] of tables.entries()) {
    expect(table.getAttribute('data-or-silent')).toBe('true');
    expect(Array.from(table.getElementsByTagName('th'), node => node.textContent)).toEqual(['Name', 'Notes', 'x']);
    expect(table.getElementsByTagName('a')[0].getAttribute('href')).toBe('part-3.xhtml#h-1');
    expect(pack.getElementById('s' + (i + 1))?.getAttribute('properties')).toBe('mathml');
  }
  expect(pack.getElementById('s3')?.hasAttribute('properties')).toBe(false);
});

it('keeps every data row in order across long Markdown table continuations (#909)', () => {
  const rows = Array.from({ length: 1250 }, (_, i) => [String(i), 'test'.repeat(24)]);
  const { bodies } = convert(['> Name | Observation', '> ---|---', ...rows.map(row => '> ' + row.join(' | '))].join('\n'));
  expect(bodies.length).toBeGreaterThan(2);
  const values = bodies.flatMap(body => {
    const table = body.getElementsByTagName('blockquote')[0].getElementsByTagName('table')[0];
    expect(Array.from(table.getElementsByTagName('th'), node => node.textContent)).toEqual(['Name', 'Observation']);
    return Array.from(table.getElementsByTagName('td'), node => node.textContent);
  });
  expect(values).toEqual(rows.flat());
});

it.each([
  'https://doi.org/10. 1234/abc', 'http://dx.doi.org/10 .1234/abc', 'https://doi.org/ 10.1234/abc',
  'https://doi.org /10.1234/abc', 'www.doi.org/10.1234/ abc', 'https://doi.org/10.1234/ abc',
])('keeps an interrupted DOI %s entirely as text (#1055)', reference => {
  const { bodies: [body] } = convert('See ' + reference + ' and https://doi.org/10.1234/abc.');
  expect(body.textContent).toBe('See ' + reference + ' and https://doi.org/10.1234/abc.');
  expect(Array.from(body.getElementsByTagName('a'), link => link.getAttribute('href')))
    .toEqual(['https://doi.org/10.1234/abc']);
});

it('preserves complete web addresses and explicit links around interrupted DOIs (#1055)', () => {
  const { bodies: [body] } = convert('See https://doi.org/ for details. https://example.org/10. ' +
    '[entry](https://doi.org/10) www.doi.org/10.1234/abc and https://dx.doi.org/10.1234/xyz.');
  expect(Array.from(body.getElementsByTagName('a'), link => link.getAttribute('href'))).toEqual([
    'https://doi.org/', 'https://example.org/10', 'https://doi.org/10',
    'http://www.doi.org/10.1234/abc', 'https://dx.doi.org/10.1234/xyz',
  ]);
});
