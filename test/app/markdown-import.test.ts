import type { File } from 'expo-file-system';
import { strToU8, zipSync } from 'fflate';
import { Alert } from 'react-native';
import { beforeEach, expect, it, vi } from 'vitest';
import { importMarkdownArchive } from '../../src/app/markdown-import';
import { readMarkdownLinks } from '../../src/app/markdown-links';
import type { AddOptions, Library } from '../../src/app/use-library';
import { sourceDocumentId } from '../../src/core/document/identity';
import { generateTextEpub } from '../../src/core/document/text-publication';

const disk = vi.hoisted(() => ({
  copies: new Map<string, Uint8Array>(), links: new Map<string, string>(), choose: vi.fn(), report: vi.fn(),
}));
vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }));
vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }));
vi.mock('../../src/app/document', () => ({ titleFromFileName: () => 'Test' }));
vi.mock('../../src/app/markdown-choice', () => ({ chooseManuscripts: disk.choose }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson: (uri: string, text: string) => disk.links.set(uri, text),
} }));
vi.mock('../../src/app/library', () => ({
  documentFile(id: string, format: string) {
    const bytes = disk.copies.get(id)!;
    return {
      uri: id, name: id, exists: format === 'epub' ? !!bytes : disk.links.has(id), size: bytes.length,
      textSync: () => disk.links.get(id), parentDirectory: { list: () => [] },
      open: () => ({
        offset: 0, readBytesSync(length: number) { return bytes.subarray(this.offset, this.offset + length); }, close() {},
      }),
    };
  },
}));

const article = strToU8('# Start\n\n[End](./A.md#end) [Missing](A.md#lost) [Next](B.md)\n\n## End');
const sibling = strToU8('# Next');
const path = 'notes/A.md';
const library = {
  current: (id: string) => disk.copies.has(id),
  report: disk.report,
  async add(_file: File, options: AddOptions) {
    const { id, bytes, encoding, images } = options.manuscript!;
    const duplicate = disk.copies.has(id);
    if (!duplicate) disk.copies.set(id, generateTextEpub(bytes, 'md', encoding, 'Article', id, images));
    return { entry: { id }, duplicate };
  },
} as unknown as Library;

beforeEach(() => {
  disk.copies.clear();
  disk.links.clear();
  disk.report.mockClear();
  disk.choose.mockReset();
});

it.each(['only', 'selected', 'batch'])('binds the same local heading in a ZIP with selection %s (#925)', async mode => {
  const bytes = zipSync(mode === 'only' ? { [path]: article } : { [path]: article, 'notes/B.md': sibling });
  const source = { name: 'Test.zip', size: bytes.length, bytes: async () => bytes } as File;
  disk.choose.mockResolvedValue(mode === 'batch' ? [path, 'notes/B.md'] : [path]);
  const add = () => importMarkdownArchive(library, source, { move: false, folder: null }, vi.fn(), vi.fn());
  const result = await add();
  const id = await sourceDocumentId(article, 'md');
  const links = readMarkdownLinks(id);
  expect(links.get('./A.md#end')).toEqual({ id, href: 'part-2.xhtml#h-2' });
  expect(links.has('A.md#lost')).toBe(false);
  expect(links.has('B.md')).toBe(mode === 'batch');
  if (mode === 'batch') expect(result).toBeNull();
  else {
    expect(result).toEqual({ entry: { id }, duplicate: false });
    disk.links.clear();
    expect(await add()).toEqual({ entry: { id }, duplicate: true });
    expect(readMarkdownLinks(id)).toEqual(links);
  }
  expect(disk.report).not.toHaveBeenCalled();
});

it('reports a conflicting self-reference on a single reimport without redirecting the existing link (#925)', async () => {
  const bytes = zipSync({ [path]: article });
  const source = { name: 'Test.zip', size: bytes.length, bytes: async () => bytes } as File;
  const id = await sourceDocumentId(article, 'md');
  const earlier = { id: await sourceDocumentId(sibling, 'md'), href: 'part-1.xhtml#h-1' };
  disk.copies.set(id, generateTextEpub(article, 'md', 'UTF-8', 'Article', id));
  disk.links.set(id, JSON.stringify({ version: 1, links: [['./A.md#end', earlier]] }));
  const result = await importMarkdownArchive(library, source, { move: false, folder: null }, vi.fn(), vi.fn());
  expect(result?.duplicate).toBe(true);
  expect(readMarkdownLinks(id).get('./A.md#end')).toEqual(earlier);
  expect(disk.report).toHaveBeenCalledWith(expect.stringContaining('kept its earlier link'), 'import');
});

const linked = strToU8('[Link](B.md#end)');
const original = strToU8('# One\n\n## End');
const changed = strToU8('# Different');
async function importBatch(files: Record<string, Uint8Array>) {
  const bytes = zipSync(files);
  const source = { name: 'Test.zip', size: bytes.length, bytes: async () => bytes } as File;
  disk.choose.mockResolvedValue(Object.keys(files));
  const alert = vi.mocked(Alert.alert);
  alert.mockClear();
  alert.mockImplementationOnce((_title, _message, buttons) => buttons?.[0].onPress?.());
  await importMarkdownArchive(library, source, { move: false, folder: null }, vi.fn(), vi.fn());
  return alert.mock.calls[0]?.[1] ?? '';
}

it('reports a changed target Document even when its requested heading has disappeared (#1059)', async () => {
  expect(await importBatch({ 'A.md': linked, 'B.md': original })).toBe('');
  const id = await sourceDocumentId(linked, 'md');
  const target = { id: await sourceDocumentId(original, 'md'), href: 'part-2.xhtml#h-2' };
  expect(readMarkdownLinks(id).get('B.md#end')).toEqual(target);
  const notices = await importBatch({ 'A.md': linked, 'B.md': changed });
  expect(readMarkdownLinks(id).get('B.md#end')).toEqual(target);
  expect(notices).toContain('kept its earlier link');
});

it.each([true, false])('leaves a conflicting target unbound with the matching heading first = %s (#1059)', async first => {
  const notices = await importBatch({
    'one/A.md': linked, 'one/B.md': first ? original : changed,
    'two/A.md': linked, 'two/B.md': first ? changed : original,
  });
  expect(readMarkdownLinks(await sourceDocumentId(linked, 'md')).size).toBe(0);
  expect(notices).toContain('more than one destination');
});

it('leaves a unique missing heading unbound without a conflict notice (#1059)', async () => {
  expect(await importBatch({ 'A.md': linked, 'B.md': changed })).toBe('');
  expect(readMarkdownLinks(await sourceDocumentId(linked, 'md')).size).toBe(0);
});
