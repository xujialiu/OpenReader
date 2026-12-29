import { strFromU8, strToU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { segmentDocument } from '../../src/app/segment';
import { generateTextEpub } from '../../src/core/document/text-publication';
import { sectionChapters } from '../../src/offline/model';
import { DOCUMENT_LINK_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';
import { standInPage } from './stand-in-page';

it('reads the converted spine without table cells, TeX source or reference numbers (#902, #903)', async () => {
  const source = [
    'Study results.', '',
    '| Group | Mean |', '| --- | --- |', '| One | 8.33 |', '',
    'The change was \\( 151.3\\mu \\mathrm{m} \\).', '',
    'Lee\\( {}^{1,10} \\) reported this.', '',
    '[More](other.md#table) and https://example.org/article.',
  ].join('\n');
  const files = unzipSync(generateTextEpub(strToU8(source), 'md', 'UTF-8', 'Study', 'study'));
  const chapter = strFromU8(files['EPUB/part-1.xhtml']);
  const body = /<body data-or-markdown="2">([\s\S]*)<\/body>/.exec(chapter)![1];
  const page = standInPage({ bodyTextSize: null });
  const section = page.addSection(1, body);
  const doc = section.document;
  doc.body.setAttribute('data-or-markdown', '2');
  page.sweep();
  const utterances = segmentDocument(page.blocks(section), 'en').map(utterance => utterance.text);
  expect(utterances).toEqual(['Study results.', 'The change was 151.3 μm.', 'Lee reported this.', 'More and https://example.org/article.']);
  const preparation = await page.prepare(1);
  expect(sectionChapters(1, preparation.blocks, [], 'en')[0].texts).toEqual(utterances);
  expect(doc.getElementsByTagName('td')[1].textContent).toBe('8.33');
  page.send({ kind: 'markdownLinks', hrefs: ['other.md#table'] });
  const bound = Array.from<Element>(doc.getElementsByTagName('span')).find(node => node.hasAttribute('data-or-link'));
  expect(bound?.getAttribute('role')).toBe('link');
  page.click(section, bound);
  page.click(section, doc.getElementsByTagName('a')[0]);
  expect(page.posted.filter(message => message.type === DOCUMENT_LINK_MESSAGE).map(m => m.href))
    .toEqual(['other.md#table', 'https://example.org/article']);
  expect(page.posted.some(message => message.type === TAP_MESSAGE)).toBe(false);
});
