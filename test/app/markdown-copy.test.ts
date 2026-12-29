import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { markdownCopy, verifyMarkdownUpdate } from '../../src/app/markdown-copy';
import { asDocumentId } from '../../src/core/document/identity';
import type { LibraryEntry } from '../../src/core/document/library';
import { createLocator, readingPositionAt } from '../../src/core/document/position';
import { writeReadingCopy } from '../../src/core/document/reading-copy';
import type { SavedHighlight } from '../../src/core/document/saved-highlight';
import { bytesAsArchive } from '../../src/core/document/zip';

const id = asDocumentId('sha256:' + 'b'.repeat(64))!;
const stamp = { at: 4, device: 'test' };
const sentence = 'A precise sentence.';
const entry: LibraryEntry = {
  id, title: 'Paper', format: 'md', publicationId: null, publicationIdSource: 'none', stamp,
  position: readingPositionAt(createLocator('md', 'epubcfi(/6/2[s1]!/4/2)'), sentence, 0, sentence.length, stamp),
};
const mark: SavedHighlight = {
  id: 1, colour: 'pink', block: 1, endBlock: 1, offset: 2, chapter: 'Paper', chapterKey: 'chapter-0',
  section: 0, text: 'marked phrase', cfi: 'epubcfi(/6/2[s1]!/4/4,/1:2,/2/1:6)', note: 'Keep this.', noteCreatedAt: 7,
};
const body = '<p>A precise sentence.</p><p>A marked <em>phrase</em>.</p>';
function copy(text = body, tag = '', other = 'Elsewhere.') {
  const files = unzipSync(writeReadingCopy({ id, title: entry.title, language: 'und',
    sections: [text, '<p>' + other + '</p>'].map((content, i) => ({
      body: content, href: 'part-' + (i + 1) + '.xhtml', title: 'Part',
    })), contents: '<ol><li><a href="part-1.xhtml">Paper</a></li></ol>',
  }));
  for (const name of ['EPUB/part-1.xhtml', 'EPUB/part-2.xhtml']) {
    if (tag) files[name] = strToU8(strFromU8(files[name]).replace('<' + tag, '<' + tag + ' data-or-markdown="2"'));
  }
  return bytesAsArchive(zipSync(files));
}

it.each(['body', 'html'])('verifies an unchanged sentence and multi-node Note while other markup changes (%s)', async tag => {
  const candidate = copy(body + '<table><tbody><tr><td>42</td></tr></tbody></table>', tag);
  const snapshot = JSON.stringify([entry, mark]);
  expect((await verifyMarkdownUpdate(entry, [mark], copy(), candidate)).sections).toHaveLength(2);
  expect(JSON.stringify([entry, mark])).toBe(snapshot);
  expect(markdownCopy(candidate, id).current).toBe(true);
});

it('checks the generated spine marker and identity, ignoring literal text', async () => {
  expect(markdownCopy(copy('<p>data-or-markdown="2"</p>'), id).current).toBe(false);
  expect(() => markdownCopy(copy(), 'another')).toThrow(/verified/);
  await expect(verifyMarkdownUpdate(entry, [mark], copy(), copy())).rejects.toThrow(/verified/);
});

it('refuses an unverified, shifted, silent or ambiguous Reading Position', async () => {
  for (const after of [copy(body.replace('precise', 'different'), 'body'), copy('<hr/>' + body, 'body'),
    copy('<table><tbody><tr><td>' + sentence + '</td></tr></tbody></table>', 'body'),
    copy(body, 'body', sentence)]) {
    await expect(verifyMarkdownUpdate(entry, [], copy(), after)).rejects.toThrow(/Reading Position/);
  }
  await expect(verifyMarkdownUpdate(entry, [], copy(body, '', sentence), copy(body, 'body'))).rejects.toThrow(/Reading Position/);
  const stale = { ...entry.position!, anchor: { exact: sentence, prefix: 'Earlier text. ', suffix: '' } };
  await expect(verifyMarkdownUpdate({ ...entry, position: stale }, [], copy(), copy(body, 'body'))).rejects.toThrow(/Reading Position/);
});

it('requires every highlight to agree on the exact DOM Range in both copies and rejects any duplicate', async () => {
  const before = copy();
  for (const after of [copy(body.replace('phrase', 'parcel'), 'body'), copy('<hr/>' + body, 'body'),
    copy(body, 'body', 'Another marked phrase.')]) {
    await expect(verifyMarkdownUpdate({ ...entry, position: null }, [mark], before, after)).rejects.toThrow(/Saved Highlight/);
  }
  const candidate = copy(body, 'html');
  const stale = { ...mark, cfi: mark.cfi.replace('[s1]', '[s23]') };
  await expect(verifyMarkdownUpdate(entry, [stale], before, candidate)).rejects.toThrow(/Saved Highlight/);
  await expect(verifyMarkdownUpdate(entry, [mark, { ...mark, id: 2, section: 3 }], before, candidate)).rejects.toThrow(/Saved Highlight/);
  await expect(verifyMarkdownUpdate(entry, [mark], copy(body.replace('marked', 'broken')), candidate)).rejects.toThrow(/Saved Highlight/);
});
