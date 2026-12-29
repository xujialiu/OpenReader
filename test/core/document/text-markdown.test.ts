import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { generateTextEpub } from '../../../src/core/document/text-publication';

function convert(source: string, format: 'md' | 'txt' = 'md') {
  const bytes = generateTextEpub(strToU8(source), format, 'utf-8', 'Synthetic', 'urn:test:markdown');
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
  expect(read('part-1.xhtml')).toMatch(/\.or-table-scroll\s*\{[^}]*overflow-x: auto/);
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
