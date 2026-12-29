import * as fs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { File } from 'expo-file-system';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareEpubPublication, publicationRoot } from '../../src/app/epub-publication';
import { currentMarkdownNavigation, offerMarkdownUpgrade } from '../../src/app/markdown-upgrade';
import { clearDocumentHighlights, readHighlights, saveHighlight, saveHighlightNote } from '../../src/app/saved-highlight-store';
import type { Library } from '../../src/app/use-library';
import { asDocumentId } from '../../src/core/document/identity';
import type { LibraryEntry } from '../../src/core/document/library';
import { createLocator, readingPositionAt } from '../../src/core/document/position';
import { writeReadingCopy } from '../../src/core/document/reading-copy';

const io = vi.hoisted(() => ({
  base: '', archive: '', handles: 0, fault: '', action: 'Update',
  idle: vi.fn(), alert: vi.fn(), recheck: vi.fn(), beforePublish: vi.fn(),
}));
vi.mock('react-native', () => ({ Alert: {
  alert(title: string, text: string, buttons: { text: string; onPress(): void }[], options: { onDismiss(): void }) {
    io.alert(title, text);
    if (io.action === 'dismiss') options.onDismiss();
    else buttons.find(button => button.text === io.action)!.onPress();
  },
} }));
vi.mock('../../src/app/library', () => ({ documentFile: () => new File(io.archive) }));
vi.mock('../../src/offline/runtime', () => ({
  assertMarkdownIdle: io.idle,
  async recheckMarkdownCopy(id: string, navigation: unknown, publish: () => void) {
    io.recheck(id, navigation);
    io.beforePublish();
    publish();
    if (io.fault === 'commit') throw new Error('commit failed');
  },
}));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  excludeFromBackup: vi.fn(),
  replaceFile(from: string, to: string) {
    if (io.fault === 'rename' && from.endsWith('next.epub')) throw new Error('rename failed');
    fs.renameSync(fileURLToPath(from), fileURLToPath(to));
  },
} }));
vi.mock('expo-file-system', async () => {
  const { PathUtilities } = await import('../../node_modules/expo-file-system/src/pathUtilities/index');
  class Path {
    path: string;
    constructor(base: string | Path, ...names: string[]) {
      this.path = fileURLToPath(PathUtilities.join(typeof base === 'string' ? base : base.uri, ...names)).replace(/\/$/, '');
    }
    get uri() { return pathToFileURL(this.path).href; }
    get exists() { return fs.existsSync(this.path); }
  }
  class Directory extends Path {
    get uri() { return super.uri + '/'; }
    create(options?: { intermediates?: boolean }) { fs.mkdirSync(this.path, { recursive: options?.intermediates }); }
    moveSync(destination: Directory) {
      if (io.fault === 'promote' && basename(this.path) === 'next') throw new Error('promote failed');
      const to = destination.exists ? join(destination.path, basename(this.path)) : destination.path;
      fs.renameSync(this.path, to);
      this.path = to;
    }
    rename(name: string) { this.moveSync(new Directory(pathToFileURL(join(dirname(this.path), name)).href)); }
    delete() { fs.rmSync(this.path, { recursive: true }); }
  }
  class File extends Path {
    get size() { return fs.statSync(this.path).size; }
    create() {
      fs.mkdirSync(dirname(this.path), { recursive: true });
      fs.writeFileSync(this.path, '', { flag: 'wx' });
    }
    copySync(target: File) { fs.copyFileSync(this.path, target.path, fs.constants.COPYFILE_EXCL); }
    bytesSync() { return fs.readFileSync(this.path); }
    writeSync(data: Uint8Array) { fs.writeFileSync(this.path, data); }
    open(mode: 'r' | 'w') {
      const fd = fs.openSync(this.path, mode === 'r' ? 'r' : 'r+');
      io.handles++;
      return {
        offset: 0,
        readBytesSync(length: number) {
          const bytes = Buffer.alloc(length);
          const count = fs.readSync(fd, bytes, 0, length, this.offset);
          this.offset += count;
          return bytes.subarray(0, count);
        },
        writeBytesSync(data: Uint8Array) {
          if (io.fault === 'extract') throw new Error('extract failed');
          this.offset += fs.writeSync(fd, data, 0, data.length, this.offset);
        },
        close() { fs.closeSync(fd); io.handles--; },
      };
    }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths: {
    info(uri: string) { return { exists: fs.existsSync(fileURLToPath(uri)) }; },
    get cache() { return new Directory(io.base, 'Caches'); },
    get document() { return { parentDirectory: new Directory(io.base) }; },
  } };
});

const id = asDocumentId('sha256:' + 'a'.repeat(64))!;
const stamp = { at: 9, device: 'test' };
const text = 'One sentence.';
const entry: LibraryEntry = {
  id, title: 'Article', format: 'md', stamp, publicationId: null, publicationIdSource: 'none',
  position: readingPositionAt(createLocator('md', 'epubcfi(/6/2!/4/2)'), text, 0, text.length, stamp),
};
let current: LibraryEntry | null;
const library = { current: () => current, assertWritable: vi.fn() } as unknown as Library;
const part = 'EPUB/part-1.xhtml';
function copy(version: boolean, extra = '') {
  const files = unzipSync(writeReadingCopy({ id, title: entry.title, language: 'und',
    sections: [{ href: 'part-1.xhtml', title: 'Title', body: '<p>One sentence.</p><p>Another.</p>' + extra }],
    contents: '<ol><li><a href="part-1.xhtml">Title</a></li></ol>',
  }));
  // Same length to exercise replacement even when reuse by member size would succeed.
  const marker = ' data-or-markdown="2"';
  files[part] = strToU8(strFromU8(files[part]).replace('<body>', '<body' + (version ? marker : ' '.repeat(marker.length)) + '>'));
  return zipSync(files);
}
const original = copy(false);
const candidate = copy(true);
const makeCopy = vi.fn(async () => candidate);
let root: string;
let prepared: string;
let mark: number;
beforeEach(async () => {
  vi.clearAllMocks();
  current = entry;
  io.action = 'Update';
  io.fault = '';
  io.base = pathToFileURL(fs.mkdtempSync(join(process.cwd(), '.upgrade-test-'))).href;
  io.archive = io.base + '/reading.epub';
  fs.writeFileSync(fileURLToPath(io.archive), original);
  root = fileURLToPath(publicationRoot(id));
  prepared = join(root, 'publication', part);
  await prepareEpubPublication(id, new File(io.archive));
  mark = saveHighlight(id, { cfi: 'epubcfi(/6/2[s1]!/4/4,/1:0,/1:7)', text: 'Another', section: 0,
    block: 1, endBlock: 1, offset: 0 }, 'Title', 'chapter-0', 'pink');
  saveHighlightNote(id, mark, 'Remember this.', 7);
});
afterEach(() => {
  clearDocumentHighlights(id);
  const remnants = fs.readdirSync(dirname(root));
  fs.rmSync(fileURLToPath(io.base), { recursive: true });
  expect(remnants).toEqual([id.slice(7)]);
  expect(io.handles).toBe(0);
});
function retained() {
  expect(fs.readFileSync(fileURLToPath(io.archive))).toEqual(Buffer.from(original));
  expect(fs.readFileSync(prepared)).toEqual(Buffer.from(unzipSync(original)[part]));
}

it('upgrades the same Document once, including an equal-length package, without rewriting its records', async () => {
  const marks = readHighlights(id);
  const position = current?.position;
  expect(currentMarkdownNavigation(id)).toBeNull();
  expect(await offerMarkdownUpgrade(library, entry, makeCopy)).toBe(true);
  expect(currentMarkdownNavigation(id)?.sections[0]?.path).toBe(part);
  expect(fs.readFileSync(fileURLToPath(io.archive))).toEqual(Buffer.from(candidate));
  expect(fs.readFileSync(prepared)).toEqual(Buffer.from(unzipSync(candidate)[part]));
  expect(current?.position).toBe(position);
  expect(readHighlights(id)).toEqual(marks);
  expect(io.recheck).toHaveBeenCalledWith(id, expect.objectContaining({ sections: [{ href: 'part-1.xhtml', path: part }] }));
  expect(await offerMarkdownUpgrade(library, entry, makeCopy)).toBe(false);
  expect(io.alert).toHaveBeenCalledOnce();
  expect(makeCopy).toHaveBeenCalledOnce();
});

it.each(['Keep existing', 'dismiss'])('keeps conversion lazy on %s and ignores other formats', async action => {
  io.action = action;
  for (const format of ['md', 'txt', 'azw3', 'epub'] as const) {
    expect(await offerMarkdownUpgrade(library, { ...entry, format }, makeCopy)).toBe(false);
  }
  retained();
  expect(io.alert).toHaveBeenCalledOnce();
  expect(makeCopy).not.toHaveBeenCalled();
  expect(io.recheck).not.toHaveBeenCalled();
});

it('does not publish on encoding cancellation, conversion failure or ambiguous Note', async () => {
  expect(await offerMarkdownUpgrade(library, entry, async () => null)).toBe(false);
  await expect(offerMarkdownUpgrade(library, entry, async () => { throw new Error('conversion failed'); })).rejects.toThrow(/conversion/);
  await expect(offerMarkdownUpgrade(library, entry, async () => copy(true, '<p>Another.</p>'))).rejects.toThrow(/Saved Highlight/);
  retained();
  expect(io.recheck).not.toHaveBeenCalled();
  expect(readHighlights(id)[0].note).toBe('Remember this.');
});

it.each(['extract', 'rename', 'promote', 'commit'])('restores the full previous copy on a failed %s', async fault => {
  io.fault = fault;
  const marks = readHighlights(id);
  const legacy = join(fileURLToPath(io.base), 'Caches', 'openreader-publications', id.slice(7));
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(join(legacy, 'index.html'), 'old');
  await expect(offerMarkdownUpgrade(library, entry, makeCopy)).rejects.toThrow(fault + ' failed');
  retained();
  expect(readHighlights(id)).toEqual(marks);
  expect(fs.readFileSync(join(legacy, 'index.html'), 'utf8')).toBe('old');
  await prepareEpubPublication(id, new File(io.archive));
  retained();
});

it('protects a concurrent Note edit or Library change through the last synchronous check', async () => {
  io.beforePublish.mockImplementationOnce(() => saveHighlightNote(id, mark, 'Edited.', 8));
  await expect(offerMarkdownUpgrade(library, entry, makeCopy)).rejects.toThrow(/changed/);
  expect(readHighlights(id)[0].note).toBe('Edited.');
  io.beforePublish.mockImplementationOnce(() => { current = null; });
  await expect(offerMarkdownUpgrade(library, entry, makeCopy)).rejects.toThrow(/changed/);
  retained();
});

it('allows an open queued during replacement to use the original package safely', async () => {
  let open!: Promise<string>;
  io.beforePublish.mockImplementationOnce(() => { open = prepareEpubPublication(id, new File(io.archive)); });
  await expect(offerMarkdownUpgrade(library, entry, makeCopy)).rejects.toThrow(/in use/);
  expect(await open).toContain('package.opf');
  retained();
});
