import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { sourceDocumentId } from '../../../src/core/document/identity';
import { markdownTarget, openMarkdownArchive } from '../../../src/core/document/markdown-archive';

const source = strToU8('\ufeff# One\r\n\r\n![Map](../images/Map%201.png) [Two](two.md#next)\r\n');
const path = 'set/articles/one.md';
const href = '../images/Map%201.png';
const image = 'set/images/Map 1.png';
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);

describe('Markdown ZIP members', () => {
  it('lists nested manuscripts by normalized path and ignores metadata, directories and unsafe names', () => {
    const archive = openMarkdownArchive(zipSync({
      './b//one.MARKDOWN': source, 'a/one.Md': source, 'folder.md/': new Uint8Array(),
      'a/._one.Md': source, 'a/__MACOSX/fake.md': source, '__MACOSX/a/._one.md': source,
      'a.txt': source, 'example.mdx': source, 'image.jpg': jpeg,
      '/root.md': source, 'C:/a.md': source, 'a\\b.md': source, '../escape.md': source,
      'a/../escape.md': source, 'a/\n.md': source,
    }));
    expect(archive.paths).toEqual(['a/one.Md', 'b/one.MARKDOWN']);
    expect(archive.manuscript('b/one.MARKDOWN')).toEqual(source);
    expect(() => archive.manuscript('image.jpg')).toThrow();
    expect(() => archive.manuscript('../escape.md')).toThrow();
    expect(openMarkdownArchive(zipSync({ 'hello.txt': source })).paths).toEqual([]);
  });

  it('leaves colliding names unbound even when the same name occurs more than twice', async () => {
    const archive = openMarkdownArchive(zipSync({
      [path]: source, 'a.md': source, './a.md': source, '././a.md': source,
      [image]: png, './set/images/Map 1.png': png,
    }));
    expect(archive.paths).toEqual([path]);
    expect(() => archive.manuscript('a.md')).toThrow();
    expect((await archive.prepare(path, [href])).images.size).toBe(0);
  });

  it.each([0, 9] as const)('reads stored and deflated bytes across multiple input chunks (level %i)', level => {
    const bytes = strToU8(Array.from({ length: 12000 }, (_, i) => 'Paragraph ' + i).join('\n'));
    const zip = zipSync({ 'a.md': bytes }, { level });
    expect(zip.length).toBeGreaterThan(2048);
    expect(Buffer.from(openMarkdownArchive(zip).manuscript('a.md')).equals(bytes)).toBe(true);
  });

  it('refuses a malformed ZIP and isolates invalid or oversized members from healthy ones', async () => {
    expect(() => openMarkdownArchive(source)).toThrow();
    const zip = zipSync({ 'a.md': source, 'b.md': source, 'c.md': source, 'd.md': source, 'e.md': source, 'f.md': source });
    const data = new DataView(zip.buffer);
    const directory = data.getUint32(zip.length - 6, true);
    const header = 46 + 'a.md'.length;
    data.setUint32(directory + 24, 1000000000, true);
    data.setUint32(directory + header + 24, 2, true);
    data.setUint32(directory + 2 * header + 16, 42, true);
    data.setUint16(directory + 3 * header + 8, 1, true);
    const local = data.getUint32(directory + 4 * header + 42, true);
    zip[local + 30] = 0x7a;
    const archive = openMarkdownArchive(zip);
    expect(() => archive.manuscript('a.md')).toThrow(/too large/);
    expect(() => archive.manuscript('b.md')).toThrow(/size/);
    expect(() => archive.manuscript('c.md')).toThrow(/CRC/);
    expect(() => archive.manuscript('d.md')).toThrow(/encrypted/);
    expect(() => archive.manuscript('e.md')).toThrow(/names/);
    expect((await archive.prepare('f.md', [])).id).toBe(await sourceDocumentId(source, 'md'));
  });
});

describe('illustrated Markdown', () => {
  it('shares the one source verbatim with only its local pictures and keeps sibling links in the original', async () => {
    const sibling = 'set/articles/two.md';
    const other = strToU8('# Two\n![Map](../images/Map%201.png)');
    const archive = openMarkdownArchive(zipSync({
      [path]: source, [image]: png, [sibling]: other, 'set/images/unrelated.png': png, 'set/notes.txt': source,
    }));
    const one = await archive.prepare(path, [href]);
    expect(one.images.get(href)).toEqual({ bytes: png, type: 'image/png' });
    expect(unzipSync(one.shareZip!)).toEqual({ [path]: source, [image]: png });
    const again = openMarkdownArchive(one.shareZip!);
    expect((await again.prepare(path, [href])).id).toEqual(one.id);
    const two = await archive.prepare(sibling, [href]);
    one.shareZip!.fill(0);
    one.images.get(href)!.bytes.fill(0);
    expect(unzipSync(two.shareZip!)).toEqual({ [sibling]: other, [image]: png });
    expect(two.images.get(href)!.bytes).toEqual(png);
  });

  it('looks up escaped Unicode, reserved characters and aliases without rewriting parser keys', async () => {
    const key = './cafe%CC%81/%23%3F%2520.JPG?rev=2#small';
    const alias = 'caf%C3%A9/%23%3F%2520.JPG';
    const archive = openMarkdownArchive(zipSync({
      'one.md': source, 'cafe\u0301/#?%20.JPG': jpeg, 'a.gif': strToU8('GIF89a'), 'b.webp': strToU8('RIFF0000WEBP'),
    }));
    const result = await archive.prepare('one.md', [key, alias, key, 'a.gif', 'b.webp']);
    expect([...result.images.keys()]).toEqual([key, alias, 'a.gif', 'b.webp']);
    expect(result.images.get(key)).toEqual({ bytes: jpeg, type: 'image/jpeg' });
    expect(result.images.get(alias)).toBe(result.images.get(key));
    expect(result.images.get('a.gif')?.type).toBe('image/gif');
    expect(result.images.get('b.webp')?.type).toBe('image/webp');
    expect(Object.keys(unzipSync(result.shareZip!))).toHaveLength(4);
  });

  it('retains standalone identity and omits ZIP when no local picture resolves', async () => {
    const archive = openMarkdownArchive(zipSync({
      [path]: source, 'pic.png': png, 'set/articles/fake.jpg': strToU8('<svg/>'), 'set/articles/two.md': source,
      'set/articles/script.svg': strToU8('<svg/>'), 'set/articles/__MACOSX/map.png': png,
    }));
    const result = await archive.prepare(path, [href, '/pic.png', 'file:///pic.png', 'https://host/pic.png',
      '//host/pic.png', 'data:image/png,not-local', '../../../pic.png', '..%2f../pic.png', 'two.md', 'script.svg',
      'fake.jpg', '__MACOSX/map.png']);
    expect(result.id).toBe(await sourceDocumentId(source, 'md'));
    expect(result.images.size).toBe(0);
    expect(result.shareZip).toBeUndefined();
  });

  it('bounds expansion across distinct destinations and reads a repeated reference only once', async () => {
    const large = new Uint8Array(256 * 1024);
    large.set(png);
    const archive = openMarkdownArchive(zipSync({ [path]: source, [image]: large }));
    const aliases = Array.from({ length: 129 }, (_, i) => href + '?i=' + i);
    await expect(archive.prepare(path, aliases)).rejects.toThrow(/too large/);
    const result = await archive.prepare(path, aliases.map(() => href));
    expect(result.images.size).toBe(1);
    expect(result.images.get(href)?.bytes.length).toBe(large.length);
  });

  it('identifies the mapping independently of compression, directory prefix, entry order, unrelated files and link targets', async () => {
    const original = strToU8('![A](a.png) ![B](b.png) [Next](two.md)');
    const changed = png.slice();
    changed[changed.length - 1] ^= 1;
    const first = openMarkdownArchive(zipSync({
      'one.md': original, 'a.png': png, 'b.png': changed, 'two.md': source,
    }, { level: 9 }));
    const second = openMarkdownArchive(zipSync({
      'p/q/b.png': changed, 'p/q/two.md': strToU8('Different'), 'p/q/a.png': png,
      'p/q/extra.jpg': jpeg, 'p/q/new.markdown': original,
    }, { level: 0 }));
    const refs = ['a.png', 'b.png'];
    const { id } = await first.prepare('one.md', refs);
    expect(id).toBe('sha256:f0f980a967ba97f13d72fbc6f5016f65dd0f3fb2dfb46635727d8fbead4e853b');
    expect(id).not.toBe(await sourceDocumentId(original, 'md'));
    expect((await second.prepare('p/q/new.markdown', ['b.png', 'a.png', 'b.png'])).id).toBe(id);
    for (const edit of [
      { 'one.md': original, 'a.png': changed, 'b.png': png },
      { 'one.md': original, 'a.png': png, 'b.png': png },
      { 'one.md': source, 'a.png': png, 'b.png': changed },
    ]) {
      expect((await openMarkdownArchive(zipSync(edit)).prepare('one.md', refs)).id).not.toBe(id);
    }
  });
});

describe('Markdown links', () => {
  it('decodes sibling paths and heading fragments once', () => {
    expect(markdownTarget(path, '.././Other%20Articles/Two%23.MARKDOWN?q=2#%E7%AB%A0%201%23%2520'))
      .toEqual({ path: 'set/Other Articles/Two#.MARKDOWN', fragment: '章 1#%20' });
    expect(markdownTarget(path, '%2e%2e/intro.md')).toEqual({ path: 'set/intro.md', fragment: '' });
    expect(markdownTarget(path, 'two.md')).toEqual({ path: 'set/articles/two.md', fragment: '' });
  });

  it.each(['#same', 'file:/tmp/a.md', 'https://site/a.md', '//host/a.md', '/a.md', 'C:\\a.md', 'a.md/',
    '../../../a.md', '../../%2e%2E/a.md', '..%2Ftwo.md', '..%5Ctwo.md', 'a%00.md', 'bad%.md', 'a.md#%',
    'file%3Aother.md', 'sibling.md.html', 'a.txt', '?a.md'])('leaves %s unbound', link => {
    expect(markdownTarget(path, link)).toBeNull();
  });
});
