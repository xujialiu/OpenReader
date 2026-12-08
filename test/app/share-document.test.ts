import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, expect, it, vi } from 'vitest';

import { asDocumentId } from '../../src/core/document';
import { shareDocument } from '../../src/app/share-document';
import { readHighlights } from '../../src/app/saved-highlight-store';

const disk = vi.hoisted(() => new Map<string, Uint8Array>());
const sheet = vi.hoisted(() => vi.fn());
vi.mock('expo-sharing', () => ({ shareAsync: sheet }));
vi.mock('../../src/app/document', () => ({ EPUB_MEDIA_TYPE: 'application/epub+zip' }));
vi.mock('../../src/app/saved-highlight-store', () => ({ readHighlights: vi.fn() }));
vi.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(directory: string | { uri: string }, readonly name: string) {
      this.uri = (typeof directory === 'string' ? directory : directory.uri) + '/' + name;
    }
    get exists() { return disk.has(this.uri); }
    get bytes() { return disk.get(this.uri)!; }
    get size() { return this.bytes.length; }
    create() { disk.set(this.uri, new Uint8Array()); }
    delete() { disk.delete(this.uri); }
    copySync(to: File) { disk.set(to.uri, this.bytes.slice()); }
    open() {
      const file = this;
      return {
        offset: 0,
        readBytesSync(length: number) { return file.bytes.subarray(this.offset, this.offset + length); },
        writeBytesSync(chunk: Uint8Array) { disk.set(file.uri, Buffer.concat([file.bytes, chunk])); },
        close() {},
      };
    }
  }
  class Directory {
    uri: string;
    constructor(base: string, name: string) { this.uri = base + '/' + name; }
    get exists() { return [...disk.keys()].some(uri => uri.startsWith(this.uri + '/')); }
    create() {}
    delete() { for (const uri of disk.keys()) if (uri.startsWith(this.uri + '/')) disk.delete(uri); }
  }
  return { File, Directory, Paths: { cache: 'cache' }, FileMode: { ReadOnly: 'r', WriteOnly: 'w' } };
});
vi.mock('../../src/app/library', async () => {
  const { File } = await import('expo-file-system');
  return { documentFile: (id: string, format: string) => new File('library', id + '.' + format) };
});

const id = asDocumentId('sha256:' + 'a'.repeat(64))!;
const title = 'Renamed / manuscript';
const entry = { id, title };
const kindle = new Uint8Array(readFileSync(new URL('../fixtures/kindle/harbour.mobi', import.meta.url)));
const source = {
  mobi: kindle, azw: kindle, azw3: new Uint8Array(readFileSync(new URL('../fixtures/kindle/harbour.azw3', import.meta.url))),
  txt: new Uint8Array([0xff, 0xfe, 0xe9, 0, 13, 0, 10, 0]),
  md: strToU8('\uFEFF# Heading\r\n\r\n*Keep* [this](#heading).\r\n'),
};
const readingCopy = zipSync({
  mimetype: strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8('<container><rootfile full-path="book.opf"/></container>'),
  'book.opf': strToU8('<package version="3.0"><manifest><item id="c" href="c.xhtml"/></manifest><spine><itemref idref="c"/></spine></package>'),
  'c.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head/><body><p>Keep this.</p></body></html>'),
});
const outbox = 'cache/share/Renamed - manuscript.';
beforeEach(() => {
  sheet.mockReset();
  disk.clear();
  for (const [format, bytes] of Object.entries({ ...source, epub: readingCopy })) disk.set('library/' + id + '.' + format, bytes);
  vi.mocked(readHighlights).mockReset().mockReturnValue([{
    id: 1, section: 0, block: 0, endBlock: 0, offset: 0, text: 'Keep', colour: 'yellow',
    chapter: 'Chapter', chapterKey: 'c', cfi: 'epubcfi(/6/2[c]!/4/2,/1:0,/1:4)', note: 'My note', noteCreatedAt: 1,
  }]);
});

it.each([['txt', 'text/plain'], ['md', 'text/markdown'], ['mobi', 'application/x-mobipocket-ebook'], ['azw', 'application/vnd.amazon.ebook'], ['azw3', 'application/vnd.amazon.mobi8-ebook']] as const)('shares exact imported %s bytes under the Library name with annotations enabled', async (format, mimeType) => {
  await shareDocument({ ...entry, format }, true, format);
  expect(sheet).toHaveBeenCalledExactlyOnceWith(outbox + format, { mimeType, dialogTitle: title });
  expect(disk.get(outbox + format)).toEqual(source[format]);
  expect(readHighlights).not.toHaveBeenCalled();
});

it.each(['txt', 'md', 'epub', 'mobi', 'azw', 'azw3'] as const)('shares the annotated EPUB for a %s import and leaves both kept files intact', async format => {
  await shareDocument({ ...entry, format }, true, 'epub');
  expect(sheet).toHaveBeenCalledExactlyOnceWith(outbox + 'epub', { mimeType: 'application/epub+zip', dialogTitle: title });
  expect(readHighlights).toHaveBeenCalledExactlyOnceWith(id);
  const chapter = strFromU8(unzipSync(disk.get(outbox + 'epub')!)['c.xhtml']);
  expect(chapter).toContain('#ffc64c');
  expect(chapter).toContain('My note');
  expect(disk.get('library/' + id + '.epub')).toEqual(readingCopy);
  if (format !== 'epub') expect(disk.get('library/' + id + '.' + format)).toEqual(source[format]);
});

it.each([true, false])('shares the byte-identical reading copy with no marks to include (setting %s)', async includeHighlights => {
  if (includeHighlights) vi.mocked(readHighlights).mockReturnValue([]);
  await shareDocument({ ...entry, format: 'md' }, includeHighlights, 'epub');
  expect(disk.get(outbox + 'epub')).toEqual(readingCopy);
  expect(readHighlights).toHaveBeenCalledTimes(includeHighlights ? 1 : 0);
});

it('allows a new format choice after the system share sheet fails', async () => {
  sheet.mockRejectedValueOnce(new Error('Share unavailable'));
  const manuscript = { ...entry, format: 'md' } as const;
  await expect(shareDocument(manuscript, false, 'epub')).rejects.toThrow('Share unavailable');
  await shareDocument(manuscript, false, 'md');
  expect(sheet).toHaveBeenLastCalledWith(outbox + 'md', { mimeType: 'text/markdown', dialogTitle: title });
  expect(disk.get(outbox + 'md')).toEqual(source.md);
});
