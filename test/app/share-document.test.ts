import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, expect, it, vi } from 'vitest';

import { asDocumentId } from '../../src/core/document';
import { openMarkdownArchive } from '../../src/core/document/markdown-archive';
import { hasMarkdownZip, shareDocument } from '../../src/app/share-document';
import { readHighlights } from '../../src/app/saved-highlight-store';

const disk = vi.hoisted(() => new Map<string, Uint8Array>());
const sheet = vi.hoisted(() => vi.fn());
const exportPdf = vi.hoisted(() => vi.fn());
vi.mock('/src/app/pdf', () => ({ exportPdf }));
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
vi.mock('../../src/app/markdown-files', async () => {
  const { File } = await import('expo-file-system');
  return { markdownZipFile: (id: string) => new File('illustrated', id + '.zip') };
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
const pdf = { ...entry, format: 'pdf' as const };
const keptPdf = 'library/' + id + '.pdf';
const pdfBytes = strToU8('%PDF-1.7\nExisting annotation\n%%EOF');
beforeEach(() => {
  sheet.mockReset();
  exportPdf.mockReset();
  disk.clear();
  disk.set(keptPdf, pdfBytes.slice());
  for (const [format, bytes] of Object.entries({ ...source, epub: readingCopy })) disk.set('library/' + id + '.' + format, bytes);
  vi.mocked(readHighlights).mockReset().mockReturnValue([{
    id: 1, section: 0, block: 0, endBlock: 0, offset: 0, text: 'Keep', colour: 'yellow',
    chapter: 'Chapter', chapterKey: 'c', cfi: 'epubcfi(/6/2[c]!/4/2,/1:0,/1:4)', note: 'My note', noteCreatedAt: 1,
  }]);
});

it.each([true, false])('shares only the illustrated manuscript ZIP under its Library name (highlights %s)', async include => {
  const manuscript = strToU8('![A](fig/a.jpg) [Next](other.md#next)');
  const picture = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const input = zipSync({ 'article.md': manuscript, 'fig/a.jpg': picture, 'other.md': source.md });
  const { id, shareZip } = await openMarkdownArchive(input).prepare('article.md', ['fig/a.jpg']);
  const kept = 'illustrated/' + id + '.zip';
  disk.set(kept, shareZip!);
  disk.set('library/' + id + '.md', manuscript);
  expect(hasMarkdownZip(id)).toBe(true);
  await shareDocument({ id, title, format: 'md' }, include, 'zip');
  expect(sheet).toHaveBeenCalledExactlyOnceWith(outbox + 'zip', { mimeType: 'application/zip', dialogTitle: title });
  expect(unzipSync(disk.get(outbox + 'zip')!)).toEqual({ 'article.md': manuscript, 'fig/a.jpg': picture });
  expect(disk.get(kept)).toEqual(shareZip);
  expect(readHighlights).not.toHaveBeenCalled();
  await shareDocument({ id, title, format: 'md' }, include, 'md');
  expect(disk.get(outbox + 'md')).toEqual(manuscript);
  expect(disk.get(kept)).toEqual(shareZip);
});

it('refuses a missing ZIP or a ZIP requested for a different format', async () => {
  expect(hasMarkdownZip(id)).toBe(false);
  await expect(shareDocument({ ...entry, format: 'md' }, false, 'zip')).rejects.toThrow('no longer on this device');
  disk.set('illustrated/' + id + '.zip', readingCopy);
  await expect(shareDocument({ ...entry, format: 'txt' }, true, 'zip')).rejects.toThrow('cannot be shared in that format');
  expect(sheet).not.toHaveBeenCalled();
  expect(readHighlights).not.toHaveBeenCalled();
});

it.each([true, false])('keeps sibling labels inert in a shared Markdown reading copy (highlights %s)', async include => {
  const files = unzipSync(readingCopy);
  files['c.xhtml'] = strToU8(strFromU8(files['c.xhtml']).replace('</p>',
    ' <span data-or-link="two.md#intro">Next</span> <a href="#first">Here</a> <a href="https://example.org/">Web</a></p>'));
  disk.set('library/' + id + '.epub', zipSync(files));
  await shareDocument({ ...entry, format: 'md' }, include, 'epub');
  const chapter = strFromU8(unzipSync(disk.get(outbox + 'epub')!)['c.xhtml']);
  expect(chapter).toContain('>Next</span>');
  expect(chapter).not.toContain('href="two.md');
  expect(chapter).toContain('href="#first"');
  expect(chapter).toContain('href="https://example.org/"');
  expect(chapter.includes('My note')).toBe(include);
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

it.each([true, false])('shares the original PDF bytes when there are no marks to include (setting %s)', async includeHighlights => {
  if (includeHighlights) vi.mocked(readHighlights).mockReturnValue([]);
  await shareDocument(pdf, includeHighlights);
  expect(sheet).toHaveBeenCalledExactlyOnceWith(outbox + 'pdf', { mimeType: 'application/pdf', dialogTitle: title });
  expect(disk.get(outbox + 'pdf')).toEqual(pdfBytes);
  expect(readHighlights).toHaveBeenCalledTimes(includeHighlights ? 1 : 0);
  expect(exportPdf).not.toHaveBeenCalled();
});

it('passes the saved marks to native PDF export, then shares only the annotated copy', async () => {
  const marks = [{ id: 2, section: 0, block: 0, endBlock: 1, offset: 0, text: 'A passage', colour: 'blue' as const,
    chapter: 'Paper', chapterKey: 'h0', cfi: 'pdf-range', note: 'My note', noteCreatedAt: 2 }];
  vi.mocked(readHighlights).mockReturnValue(marks);
  const annotated = strToU8('%PDF-1.7\nExisting annotation\nMy note\n%%EOF');
  exportPdf.mockImplementationOnce(async (_uri: string, destination: string) => {
    expect(disk.has(destination)).toBe(false);
    await Promise.resolve();
    expect(sheet).not.toHaveBeenCalled();
    disk.set(destination, annotated);
  });
  await shareDocument(pdf, true);
  expect(readHighlights).toHaveBeenCalledExactlyOnceWith(id);
  expect(exportPdf).toHaveBeenCalledExactlyOnceWith(keptPdf, outbox + 'pdf', marks);
  expect(sheet).toHaveBeenCalledExactlyOnceWith(outbox + 'pdf', { mimeType: 'application/pdf', dialogTitle: title });
  expect(disk.get(outbox + 'pdf')).toEqual(annotated);
  expect(disk.get(keptPdf)).toEqual(pdfBytes);
  await shareDocument(pdf, false);
  expect(disk.get(outbox + 'pdf')).toEqual(pdfBytes);
  expect(exportPdf).toHaveBeenCalledOnce();
});

it.each(['epub', 'pdf'] as const)('withdraws an annotated %s before system submission and cleans up only the copy (#847)', async format => {
  const request = new AbortController();
  let finishPdf!: () => void;
  const startedPdf = new Promise<void>(started => {
    exportPdf.mockImplementationOnce((_uri: string, destination: string) => new Promise<void>(done => {
      finishPdf = () => { disk.set(destination, strToU8('Annotated PDF')); done(); };
      started();
    }));
  });
  const sharing = shareDocument({ ...entry, format }, true, format, request.signal);
  if (format === 'pdf') await startedPdf;
  else expect(disk.has(outbox + format)).toBe(true); // The EPUB writer has begun.
  request.abort();
  if (format === 'pdf') finishPdf();
  await sharing;
  expect(sheet).not.toHaveBeenCalled();
  expect(disk.has(outbox + format)).toBe(false);
  const original = format === 'pdf' ? pdfBytes : readingCopy;
  expect(disk.get('library/' + id + '.' + format)).toEqual(original);
  await shareDocument({ ...entry, format }, false);
  expect(sheet).toHaveBeenCalledOnce();
  expect(disk.get(outbox + format)).toEqual(original);
});

it('keeps a submitted copy available even if the originating Drawer goes away (#847)', async () => {
  const request = new AbortController();
  let dismiss!: () => void;
  sheet.mockReturnValueOnce(new Promise<void>(resolve => { dismiss = resolve; }));
  const sharing = shareDocument(pdf, false, 'pdf', request.signal);
  expect(sheet).toHaveBeenCalledOnce();
  request.abort();
  expect(disk.get(outbox + 'pdf')).toEqual(pdfBytes);
  dismiss();
  await sharing;
  expect(disk.get(outbox + 'pdf')).toEqual(pdfBytes);
});

it('removes partial PDF output on failure and allows retry with the original', async () => {
  exportPdf.mockImplementationOnce(async (_uri: string, destination: string) => {
    disk.set(destination, strToU8('partial'));
    throw new Error('Could not locate the passage.');
  });
  await expect(shareDocument(pdf, true)).rejects.toThrow('Could not locate the passage.');
  expect(sheet).not.toHaveBeenCalled();
  expect(disk.has(outbox + 'pdf')).toBe(false);
  expect(disk.get(keptPdf)).toEqual(pdfBytes);
  await shareDocument(pdf, false);
  expect(disk.get(outbox + 'pdf')).toEqual(pdfBytes);
});

it('refuses to share a PDF as EPUB even if a file is present', async () => {
  await expect(shareDocument(pdf, false, 'epub')).rejects.toThrow('cannot be shared in that format');
  expect(sheet).not.toHaveBeenCalled();
});

it('allows a new format choice after the system share sheet fails', async () => {
  sheet.mockRejectedValueOnce(new Error('Share unavailable'));
  const manuscript = { ...entry, format: 'md' } as const;
  await expect(shareDocument(manuscript, false, 'epub')).rejects.toThrow('Share unavailable');
  await shareDocument(manuscript, false, 'md');
  expect(sheet).toHaveBeenLastCalledWith(outbox + 'md', { mimeType: 'text/markdown', dialogTitle: title });
  expect(disk.get(outbox + 'md')).toEqual(source.md);
});
