import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { generateKindleEpub } from '../../../src/core/document/kindle-publication';
import { documentIdOf, sourceDocumentId } from '../../../src/core/document/identity';
import { readDocumentNavigation } from '../../../src/core/document/navigation';
import { bytesAsArchive } from '../../../src/core/document/zip';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL('../../fixtures/kindle/' + name, import.meta.url)));

it.each(['harbour.mobi', 'harbour.azw3', 'harbour-hybrid.mobi'])('preserves navigation, picture, chapter order and cross-chapter footnote in %s', async name => {
  const source = fixture(name);
  const id = await sourceDocumentId(source, 'mobi');
  expect(await sourceDocumentId(source, 'azw')).toBe(id);
  const bytes = await generateKindleEpub(source, 'Renamed', id);
  const archive = bytesAsArchive(bytes);
  expect(documentIdOf(archive)).not.toBe(id);
  const nav = readDocumentNavigation(archive);
  expect(nav.chapters.map(ch => [ch.title, ch.section])).toEqual([['Chapter One', 0], ['Chapter Two', 1]]);
  const files = unzipSync(bytes);
  const parse = (path: string) => new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml');
  const firstPath = nav.sections[0]!.path;
  const first = parse(firstPath), second = parse(nav.sections[1]!.path);
  for (const [i, doc] of [first, second].entries()) expect(doc.getElementById(nav.chapters[i].fragment)?.textContent).toContain(nav.chapters[i].title);
  expect(first.documentElement!.textContent).toContain('海港的灯亮了。');
  const image = first.getElementsByTagName('img')[0].getAttribute('src')!;
  expect(files['EPUB/' + image].byteLength).toBeGreaterThan(20);
  const footnote = Array.from(first.getElementsByTagName('a')).find(el => el.textContent === 'Footnote one')!;
  const [target, anchor] = footnote.getAttribute('href')!.split('#');
  expect('EPUB/' + target).toBe(nav.sections[1]!.path);
  expect(second.getElementById(anchor)?.textContent).toContain('Footnote one explains the bell.');
  expect(await generateKindleEpub(source, 'Other file name', id)).toEqual(bytes);
});

it('rejects DRM, fixed layout and unrelated content before producing a reading copy', async () => {
  const bytes = fixture('harbour.azw3');
  const view = new DataView(bytes.buffer);
  const record = view.getUint32(78);
  view.setUint16(record + 12, 1);
  await expect(generateKindleEpub(bytes, 'Protected', 'id')).rejects.toThrow(/DRM/);
  view.setUint16(record + 12, 0);
  // Replace the publisher metadata field with a same-size fixed-layout declaration.
  const exth = record + 16 + view.getUint32(record + 20);
  let pos = exth + 12;
  for (let i = 0; i < view.getUint32(exth + 8); i++) {
    const length = view.getUint32(pos + 4);
    if (length >= 12) {
      view.setUint32(pos, 122);
      bytes.fill(32, pos + 8, pos + length);
      bytes.set(new TextEncoder().encode('true'), pos + 8);
      break;
    }
    pos += length;
  }
  await expect(generateKindleEpub(bytes, 'Picture book', 'id')).rejects.toThrow(/fixed page layout/);
  await expect(generateKindleEpub(new Uint8Array(120), 'Wrong type', 'id')).rejects.toThrow(/invalid/i);
});
