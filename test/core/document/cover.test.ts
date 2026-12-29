import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readDocumentCover } from '../../../src/core/document/cover';
import { bytesAsArchive } from '../../../src/core/document/zip';

function epub(packageXml: string, options: { imageName?: string; packageName?: string; root?: string; prologue?: string } = {}) {
  const { imageName = 'OPS/images/cover.png', packageName = 'OPS/package.opf', root = packageName, prologue = '' } = options;
  return zipSync({
    'META-INF/container.xml': strToU8(prologue + '<container><rootfiles><rootfile full-path="' + root + '" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    [packageName]: strToU8(packageXml),
    [imageName]: new Uint8Array([137, 80, 78, 71]),
    'OPS/large-chapter.xhtml': strToU8('not needed for the cover'.repeat(20000)),
  });
}
describe('local EPUB covers', () => {
  it('reads an EPUB 3 cover without inflating chapters', () => {
    const bytes = epub('<package><manifest><item id="art" properties="nav cover-image" href="images/cover.png" media-type="image/png"/></manifest></package>');
    expect(readDocumentCover(bytesAsArchive(bytes))).toEqual({ extension: 'png', bytes: new Uint8Array([137, 80, 78, 71]) });
  });
  it.each([
    ['<manifest><item properties="cover-image" href="images/cover.png" media-type="image/PNG"/></manifest>'],
    ['<metadata><meta name="cover" content="art"/></metadata><manifest><item id="art" href="images/cover.png" media-type="IMAGE/png"/></manifest>'],
  ])('recognises the declared Cover media type regardless of case in %s (#509)', manifest => {
    const bytes = epub('<package>' + manifest + '</package>');
    expect(readDocumentCover(bytesAsArchive(bytes))).toEqual({ extension: 'png', bytes: new Uint8Array([137, 80, 78, 71]) });
  });
  it.each([
    ['image/png; name=art.png', true],
    [' IMAGE/PNG ; name=other.png', false],
    [' image/png ', true],
    ['image/png\t', false],
  ] as const)('recognises a padded or parameterized Cover type %j (#997)', (type, epub3) => {
    const declaration = epub3 ? '' : '<metadata><meta name="cover" content="art"/></metadata>';
    const property = epub3 ? 'properties="cover-image"' : '';
    const bytes = epub(`<package>${declaration}<manifest><item id="art" ${property} href="art" media-type="${type}"/></manifest></package>`,
      { imageName: 'OPS/art' });
    expect(readDocumentCover(bytesAsArchive(bytes))).toEqual({ extension: 'png', bytes: new Uint8Array([137, 80, 78, 71]) });
  });
  it.each(['image/pngx; name=art.png', 'application/octet-stream; type=image/png'])('keeps unsupported Cover type %j unavailable (#997)', type => {
    const bytes = epub(`<package><manifest><item properties="cover-image" href="images/cover.png" media-type="${type}"/></manifest></package>`);
    expect(readDocumentCover(bytesAsArchive(bytes))).toBeNull();
  });
  it('resolves an EPUB 2 metadata reference and escaped relative paths', () => {
    const bytes = epub('<package><metadata><meta name="cover" content="art"/></metadata><manifest><item id="art" href="../Pictures/my%20cover.png" media-type="image/png"/></manifest></package>', { imageName: 'Pictures/my cover.png' });
    expect(readDocumentCover(bytesAsArchive(bytes))?.extension).toBe('png');
  });
  it.each(['OPS/Edition 100%.opf', 'OPS/Edition%20100%25.opf'])('reads the Cover through package reference %s (#474)', root => {
    const bytes = epub('<package><manifest><item properties="cover-image" href="images/cover.png" media-type="image/png"/></manifest></package>',
      { packageName: 'OPS/Edition 100%.opf', root });
    expect(readDocumentCover(bytesAsArchive(bytes))).toEqual({ extension: 'png', bytes: new Uint8Array([137, 80, 78, 71]) });
  });
  it.each([
    [' \n images/cover.png\t ', 'OPS/images/cover.png'],
    [' images/cover.png%20 ', 'OPS/images/cover.png '],
    ['images/cover.png\u3000', 'OPS/images/cover.png\u3000'],
  ])('ignores only surrounding ASCII whitespace in the Cover href %j (#621)', (href, imageName) => {
    const bytes = epub(`<package><manifest><item properties="cover-image" href="${href}" media-type="image/png"/></manifest></package>`, { imageName });
    expect(readDocumentCover(bytesAsArchive(bytes))?.extension).toBe('png');
  });
  it('still rejects a remote Cover surrounded by spaces (#621)', () => {
    const bytes = epub('<package><manifest><item properties="cover-image" href=" https://example.org/p.png " media-type="image/png"/></manifest></package>');
    expect(() => readDocumentCover(bytesAsArchive(bytes))).toThrow('inside its document');
  });
  it('keeps escaped OCF package names separate from an escaped slash inside a Cover URL (#831)', () => {
    const pack = (href: string) => epub(`<package><manifest><item properties="cover-image" href="${href}" media-type="image/png"/></manifest></package>`,
      { root: 'OPS%2Fpackage.opf' });
    expect(readDocumentCover(bytesAsArchive(pack('images/cover.png')))?.extension).toBe('png');
    expect(() => readDocumentCover(bytesAsArchive(pack('images%2Fcover.png')))).toThrow();
  });
  it('resolves a parent step over an empty segment in a Cover URL (#990)', () => {
    const bytes = epub('<package><manifest><item properties="cover-image" href="images//../cover.png" media-type="image/png"/></manifest></package>');
    expect(readDocumentCover(bytesAsArchive(bytes))?.bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
  });
  it('returns no cover for documents without one', () => {
    expect(readDocumentCover(bytesAsArchive(epub('<package><manifest/></package>')))).toBeNull();
  });
  it.each([
    ['<!DOCTYPE package>', ''],
    ['', '<?xml version="1.0"?>\n<!DOCTYPE   container  >\n'],
  ])('keeps a Cover with bare XML declarations %s %s (#510)', (pack, container) => {
    const xml = '<package><manifest><item properties="cover-image" href="images/cover.png" media-type="image/png"/></manifest></package>';
    const bytes = epub(pack + xml, { prologue: container });
    expect(readDocumentCover(bytesAsArchive(bytes))).toEqual({ extension: 'png', bytes: new Uint8Array([137, 80, 78, 71]) });
  });
  it.each([
    '<!DOCTYPE package SYSTEM "urn:example:external">',
    '<!DOCTYPE package [<!ELEMENT package ANY>]>',
    '<!DOCTYPE package [<!ENTITY cover "test">]>',
  ])('still refuses Cover metadata with %s (#510)', declaration => {
    const bytes = epub(declaration + '<package><manifest/></package>');
    expect(() => readDocumentCover(bytesAsArchive(bytes))).toThrow('document type');
  });
  it('does not follow remote cover addresses', () => {
    expect(() => readDocumentCover(bytesAsArchive(epub('<package><manifest><item properties="cover-image" href="https://example.com/art.png" media-type="image/png"/></manifest></package>')))).toThrow('inside its document');
  });
  it('refuses members above the image size budget before reading them', () => {
    const bytes = epub('<package><manifest><item properties="cover-image" href="images/cover.png" media-type="image/png"/></manifest></package>');
    const copy = bytes.slice();
    const view = new DataView(copy.buffer);
    for (let at = 0; at < copy.length - 46; at++) {
      if (view.getUint32(at, true) !== 0x02014b50) continue;
      const name = new TextDecoder().decode(copy.subarray(at + 46, at + 46 + view.getUint16(at + 28, true)));
      if (name === 'OPS/images/cover.png') view.setUint32(at + 24, 9 * 1024 * 1024, true);
    }
    expect(() => readDocumentCover(bytesAsArchive(copy))).toThrow('too large');
  });
});
