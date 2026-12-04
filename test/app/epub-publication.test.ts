import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { File } from 'expo-file-system';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId } from '../../src/core/document/identity';
import { discardEpubPublication, prepareEpubPublication, publicationCacheRoot } from '../../src/app/epub-publication';
import { opf, utf8, zip, type ZipEntry } from '../core/document/zip-fixture';

const io = vi.hoisted(() => ({
  cache: '', reads: [] as number[], writes: [] as number[], handles: 0,
  writing: vi.fn<(uri: string) => void>(), promoting: vi.fn<() => void>(),
}));
vi.mock('expo-file-system', async () => {
  // Exercise the pinned SDK's URI join/escape rules before touching the host filesystem.
  const { PathUtilities } = await import('../../node_modules/expo-file-system/src/pathUtilities/index');
  class Path {
    path: string;
    constructor(base: string | Path, ...names: string[]) {
      this.path = fileURLToPath(PathUtilities.join(typeof base === 'string' ? base : base.uri, ...names));
    }
    get uri() { return pathToFileURL(this.path).href; }
    get exists() { return fs.existsSync(this.path); }
  }
  class Directory extends Path {
    get uri() { return super.uri + '/'; } // Expo's iOS Directory URI has a trailing slash.
    create(options?: { intermediates?: boolean; idempotent?: boolean }) {
      if (options?.idempotent && this.exists) return;
      fs.mkdirSync(this.path, { recursive: options?.intermediates });
    }
    delete() { fs.rmSync(this.path, { recursive: true }); }
    rename(name: string) {
      io.promoting();
      const to = join(dirname(this.path), name);
      fs.renameSync(this.path, to);
      this.path = to;
    }
  }
  class File extends Path {
    get size() { return fs.statSync(this.path, { throwIfNoEntry: false })?.size ?? 0; }
    create(options?: { intermediates?: boolean }) {
      if (options?.intermediates) fs.mkdirSync(dirname(this.path), { recursive: true });
      fs.writeFileSync(this.path, '', { flag: 'wx' });
    }
    bytesSync() { return fs.readFileSync(this.path); }
    open(mode: 'r' | 'w') {
      const uri = this.uri;
      const fd = fs.openSync(this.path, mode === 'r' ? 'r' : 'r+');
      io.handles++;
      return {
        offset: 0,
        readBytesSync(length: number) {
          io.reads.push(length);
          const bytes = Buffer.alloc(length);
          const count = fs.readSync(fd, bytes, 0, length, this.offset);
          this.offset += count;
          return bytes.subarray(0, count);
        },
        writeBytesSync(bytes: Uint8Array) {
          io.writes.push(bytes.length);
          this.offset += fs.writeSync(fd, bytes, 0, bytes.length, this.offset);
          io.writing(uri);
        },
        close() { fs.closeSync(fd); io.handles--; },
      };
    }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r', WriteOnly: 'w' },
    Paths: {
      info(uri: string) { return { exists: fs.existsSync(fileURLToPath(uri)) }; },
      get cache() { return new Directory(pathToFileURL(io.cache).href); },
    },
  };
});

const id = asDocumentId('sha256:' + 'a'.repeat(64))!;
const packageName = 'Édition %/Part #1?.opf';
const packageText = opf('');
function book(entries: ZipEntry[] = [], root = packageName, level: number | 'store' = 'store') {
  return zip([
    { name: 'first.opf', data: utf8('<wrong/>') },
    { name: 'META-INF/container.xml', data: utf8(`<container><rootfiles><rootfile full-path="${root}"/></rootfiles></container>`) },
    { name: packageName, data: utf8(packageText) }, ...entries,
  ], { level });
}
let archive: File;
let documentRoot: string;
beforeEach(() => {
  io.cache = fs.mkdtempSync(join(process.cwd(), '.publication-test-'));
  archive = new File(pathToFileURL(join(io.cache, 'source.epub')).href);
  documentRoot = join(io.cache, 'openreader-publications', id.slice(7));
  io.reads.length = io.writes.length = 0;
  io.writing.mockReset();
  io.promoting.mockReset();
});
afterEach(() => {
  fs.rmSync(io.cache, { recursive: true, force: true });
  expect(io.handles).toBe(0);
});

it('opens the declared package and restores stored and deflated resources at their literal names', async () => {
  const bytes = Buffer.alloc(8192, 0xe3);
  const name = 'Édition %/images/figure%20a #1.jpg';
  for (const level of ['store', 6] as const) {
    fs.writeFileSync(fileURLToPath(archive.uri), book([{ name, data: bytes }], packageName, level));
    expect(publicationCacheRoot(id)).toBe(pathToFileURL(documentRoot).href);
    const uri = await prepareEpubPublication(id, archive);
    expect(uri).toBe(pathToFileURL(documentRoot).href + '/publication/%C3%89dition%20%25/Part%20%231%3F.opf');
    expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
    expect(fs.readFileSync(join(documentRoot, 'publication', name))).toEqual(bytes);
    fs.rmSync(documentRoot, { recursive: true });
  }
});

it('opens a publication whose container is UTF-16 (#469)', async () => {
  const contents = '<container><rootfile full-path="book.opf"/></container>';
  fs.writeFileSync(fileURLToPath(archive.uri), zip([
    { name: 'META-INF/container.xml', data: Buffer.from('\uFEFF' + contents, 'utf16le') },
    { name: 'book.opf', data: utf8(packageText) },
  ]));
  const uri = await prepareEpubPublication(id, archive);
  expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
});

it('bounds ZIP directory reads, payload reads and inflated writes and gives the UI a turn during extraction', async () => {
  const entries: ZipEntry[] = Array.from({ length: 450 }, (_, i) => ({
    name: 'assets/' + 'x'.repeat(160) + i, data: utf8('asset'),
  }));
  const large = Buffer.alloc(3 * 1024 * 1024, 42);
  // Enough incompressible input to span multiple disk reads and highly compressed output to span many writes.
  const binary = randomBytes(192 * 1024);
  fs.writeFileSync(fileURLToPath(archive.uri), book([...entries, { name: 'binary', data: binary }, { name: 'large', data: large }], packageName, 6));
  let turns = 0;
  const timer = setInterval(() => { turns++; }, 0);
  try { await prepareEpubPublication(id, archive); }
  finally { clearInterval(timer); }
  expect(turns).toBeGreaterThan(0);
  expect(Math.max(...io.reads)).toBeLessThanOrEqual(65_557); // ZIP end record plus maximum comment
  expect(Math.max(...io.writes)).toBeLessThanOrEqual(64 * 1024);
  expect(fs.readFileSync(join(documentRoot, 'publication/large')).equals(large)).toBe(true);
  expect(fs.readFileSync(join(documentRoot, 'publication/binary')).equals(binary)).toBe(true);
});

it('shares one extraction, reuses a complete publication, and repairs an evicted resource beside both reader pages', async () => {
  const sourcePath = fileURLToPath(archive.uri);
  fs.writeFileSync(sourcePath, book([{ name: 'photo.jpg', data: utf8('complete image') }]));
  for (const page of ['visible', 'offline']) {
    fs.mkdirSync(join(documentRoot, page), { recursive: true });
    fs.writeFileSync(join(documentRoot, page, 'index.html'), page);
  }
  const open = vi.spyOn(archive, 'open');
  const first = prepareEpubPublication(id, archive);
  const second = prepareEpubPublication(id, archive);
  const [visible, offline] = await Promise.all([first, second]);
  expect(visible).toBe(offline);
  expect(open).toHaveBeenCalledTimes(1);

  io.writes.length = 0;
  expect(await prepareEpubPublication(id, archive)).toBe(visible);
  expect(io.writes).toEqual([]);
  fs.unlinkSync(join(documentRoot, 'publication/photo.jpg'));
  expect(await prepareEpubPublication(id, archive)).toBe(visible);
  expect(fs.readFileSync(join(documentRoot, 'publication/photo.jpg'), 'utf8')).toBe('complete image');
  expect(fs.readdirSync(documentRoot).sort()).toEqual(['offline', 'publication', 'visible']);
  for (const page of ['visible', 'offline']) expect(fs.readFileSync(join(documentRoot, page, 'index.html'), 'utf8')).toBe(page);
});

it('orders deletion after an ongoing open and a new open after deletion', async () => {
  fs.writeFileSync(fileURLToPath(archive.uri), book());
  const open = vi.spyOn(archive, 'open');
  const first = prepareEpubPublication(id, archive);
  const deleting = discardEpubPublication(id);
  await Promise.all([first, deleting]);
  expect(fs.existsSync(documentRoot)).toBe(false);

  fs.mkdirSync(join(documentRoot, 'visible'), { recursive: true });
  const before = prepareEpubPublication(id, archive);
  const deletingAgain = discardEpubPublication(id);
  const after = prepareEpubPublication(id, archive);
  const duplicate = prepareEpubPublication(id, archive);
  const [, , uri, joined] = await Promise.all([before, deletingAgain, after, duplicate]);
  expect(joined).toBe(uri);
  expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
  expect(fs.readdirSync(documentRoot)).toEqual(['publication']);
  expect(open).toHaveBeenCalledTimes(3);
});

it.each(['write', 'promotion'])('removes partial output after a disk %s failure and both readers can retry', async failure => {
  const bytes = book([{ name: 'last.jpg', data: utf8('image') }]);
  fs.writeFileSync(fileURLToPath(archive.uri), bytes);
  fs.mkdirSync(join(documentRoot, 'offline'), { recursive: true });
  // A previous process was killed mid-extraction.
  fs.mkdirSync(join(documentRoot, 'publication.partial'));
  fs.writeFileSync(join(documentRoot, 'publication.partial/abandoned'), 'partial');
  io.writing.mockImplementation(uri => {
    expect(fs.existsSync(join(documentRoot, 'publication'))).toBe(false);
    if (failure === 'write' && uri.endsWith('/last.jpg')) throw new Error('No space left');
  });
  if (failure === 'promotion') io.promoting.mockImplementationOnce(() => { throw new Error('Rename refused'); });
  const both = await Promise.allSettled([prepareEpubPublication(id, archive), prepareEpubPublication(id, archive)]);
  expect(both.map(result => result.status === 'rejected' && result.reason.message))
    .toEqual(Array(2).fill(failure === 'write' ? 'No space left' : 'Rename refused'));
  expect(fs.readdirSync(documentRoot)).toEqual(['offline']);
  expect(fs.readFileSync(fileURLToPath(archive.uri)).equals(bytes)).toBe(true);
  io.writing.mockReset();
  const uri = await prepareEpubPublication(id, archive);
  expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
  expect(fs.existsSync(join(documentRoot, 'publication/abandoned'))).toBe(false);
});
it('refuses a changed payload even when its length matches the ZIP directory', async () => {
  const bytes = Buffer.from(book([{ name: 'art.jpg', data: utf8('original picture') }]));
  bytes[bytes.indexOf('original picture')] ^= 1;
  fs.writeFileSync(fileURLToPath(archive.uri), bytes);
  await expect(prepareEpubPublication(id, archive)).rejects.toThrow(/CRC-32/);
  expect(fs.readdirSync(documentRoot)).toEqual([]);
});

it.each(['../visible/index.html', '/absolute', 'back\\slash', 'alias//file', 'folder/./alias'])(
  'refuses a non-relative or ambiguous member %s and preserves reader files', async name => {
    fs.mkdirSync(join(documentRoot, 'visible'), { recursive: true });
    fs.writeFileSync(join(documentRoot, 'visible/index.html'), 'reader');
    fs.writeFileSync(fileURLToPath(archive.uri), book([{ name, data: utf8('book') }]));
    await expect(prepareEpubPublication(id, archive)).rejects.toThrow(/relative publication path/);
    expect(fs.readdirSync(documentRoot)).toEqual(['visible']);
    expect(fs.readFileSync(join(documentRoot, 'visible/index.html'), 'utf8')).toBe('reader');
  });

it('refuses conflicting file and directory members', async () => {
  fs.writeFileSync(fileURLToPath(archive.uri), book([{ name: 'images/photo', data: utf8('image') }, { name: 'images', data: utf8('text') }]));
  await expect(prepareEpubPublication(id, archive)).rejects.toThrow(/share a filesystem path/);
  expect(fs.readdirSync(documentRoot)).toEqual([]);
});

it('requires the actual package named by the container, including literal # characters', async () => {
  fs.writeFileSync(fileURLToPath(archive.uri), book([], 'first.opf#missing'));
  await expect(prepareEpubPublication(id, archive)).rejects.toThrow(/missing/);
  expect(fs.readdirSync(documentRoot)).toEqual([]);
});

it('distinguishes literal percent escapes from an encoded package reference and decodes XML entities', async () => {
  const literal = "Contents/A%2FB & '100%'.opf";
  const xmlPath = "Contents/A%2FB &amp; '100%'.opf";
  const encoded = 'Contents/A%252FB%20%26%20%27100%25%27.opf';
  for (const root of [xmlPath, encoded]) {
    fs.writeFileSync(fileURLToPath(archive.uri), book([{ name: literal, data: utf8(packageText) }], root));
    const uri = await prepareEpubPublication(id, archive);
    expect(uri).toBe(publicationCacheRoot(id) + '/publication/' + encoded);
    expect(fileURLToPath(uri)).toBe(join(documentRoot, 'publication', literal));
    expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
    await discardEpubPublication(id);
  }
});

it('rebuilds an unreadable cached container of the expected size from the kept EPUB', async () => {
  fs.writeFileSync(fileURLToPath(archive.uri), book());
  const uri = await prepareEpubPublication(id, archive);
  const container = join(documentRoot, 'publication/META-INF/container.xml');
  fs.writeFileSync(container, Buffer.alloc(fs.statSync(container).size, 32));
  expect(await prepareEpubPublication(id, archive)).toBe(uri);
  expect(fs.readFileSync(container, 'utf8')).toContain('<rootfile ');
});

it('keeps the final path unpublished if a staged resource disappears during extraction', async () => {
  fs.writeFileSync(fileURLToPath(archive.uri), book([{ name: 'last.jpg', data: utf8('image') }]));
  io.writing.mockImplementation(uri => {
    if (uri.endsWith('/last.jpg')) fs.unlinkSync(join(dirname(fileURLToPath(uri)), packageName));
  });
  await expect(prepareEpubPublication(id, archive)).rejects.toThrow(/incomplete/);
  expect(fs.readdirSync(documentRoot)).toEqual([]);
  io.writing.mockReset();
  expect(fs.readFileSync(new URL(await prepareEpubPublication(id, archive)), 'utf8')).toBe(packageText);
});

it('extracts data-descriptor entries, a directory and a zero-length file', async () => {
  const parts: Uint8Array[] = [];
  const writer = new Zip((error, bytes) => {
    if (error) throw error;
    parts.push(bytes);
  });
  for (const [name, text] of [
    ['META-INF/container.xml', '<container><rootfile full-path="text/book.opf"/></container>'],
    ['text/', ''], ['text/book.opf', packageText], ['text/empty.css', ''],
  ]) {
    const entry = name === 'text/book.opf' ? new ZipDeflate(name) : new ZipPassThrough(name);
    writer.add(entry);
    entry.push(utf8(text), true);
  }
  writer.end();
  fs.writeFileSync(fileURLToPath(archive.uri), Buffer.concat(parts));
  const uri = await prepareEpubPublication(id, archive);
  expect(fs.readFileSync(new URL(uri), 'utf8')).toBe(packageText);
  expect(fs.statSync(join(documentRoot, 'publication/text/empty.css')).size).toBe(0);
});

it('refuses an invalid document identity before accessing or deleting its cache', async () => {
  const invalid = 'sha256:../another-book' as typeof id;
  expect(() => publicationCacheRoot(invalid)).toThrow(/Invalid Document Id/);
  await expect(prepareEpubPublication(invalid, archive)).rejects.toThrow(/Invalid Document Id/);
  await expect(discardEpubPublication(invalid)).rejects.toThrow(/Invalid Document Id/);
  expect(fs.readdirSync(io.cache)).toEqual([]);
});
