import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { createLocator, readLocator, readingPositionAt, type DocumentId, type LibraryEntry } from '../../src/core/document';
import type { PositionsItem } from '../../src/core/sync/positions-file';
import { itemsOf, planAdoption, samePlace } from '../../src/app/sync-items';

/**
 * The two pure halves of adoption (issue #20): the shelf as the Positions File
 * sees it, and the file as the shelf takes it. The rule under test is the one
 * the design turned on — a position's **own** Stamp decides, never the entry's.
 */

const A = ('sha256:' + 'a'.repeat(64)) as DocumentId;
const B = ('sha256:' + 'b'.repeat(64)) as DocumentId;

const entry = (id: DocumentId, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id,
  format: 'epub',
  publicationId: 'urn:isbn:123',
  publicationIdSource: 'unique-identifier',
  title: 'A Book',
  position: readingPositionAt(createLocator('epub', 'epubcfi(/6/8[cop]!/4/2/4/4[p2])'), 'Copyright by the author. Then more.', 0, 24, { at: 100, device: 'iPhone-aaaaaaaa' }),
  // The shelf's Stamp is newer than the position's: the book was opened again since.
  stamp: { at: 500, device: 'iPhone-aaaaaaaa' },
  ...over,
});

const item = (id: DocumentId, at: number, over: Partial<PositionsItem> = {}): PositionsItem => ({
  id,
  format: 'epub',
  publicationId: null,
  locator: 'epubcfi(/6/34!/4/2/4/2/4)',
  anchor: { exact: 'A sentence from the desktop.', prefix: '', suffix: '' },
  stamp: { at, device: 'Desktop' },
  ...over,
});

describe('itemsOf', () => {
  it('writes complete Unicode characters at both outer edges of the saved context (#528)', async () => {
    const { serializePositionsFile } = await import('../../src/core/sync/positions-file');
    const prefix = 'a'.repeat(30) + ' ', suffix = ' ' + 'b'.repeat(30);
    const text = '𠮷' + prefix + 'Stop.' + suffix + '🌊';
    const start = text.indexOf('Stop.');
    const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), text, start, start + 5, { at: 1, device: 'phone' });
    const wire = serializePositionsFile(itemsOf([entry(A, { position })], 'phone'));
    expect(JSON.parse(wire).items[0].anchor).toEqual({ exact: 'Stop.', prefix, suffix });
  });

  it('writes one item per entry with a position, assertion-stripped, publicationId null, the position stamp and not the entry stamp', () => {
    const items = itemsOf([entry(A), entry(B, { position: null })], 'iPhone-bbbbbbbb');
    expect(items).toEqual([
      {
        id: A,
        format: 'epub',
        publicationId: null,
        locator: 'epubcfi(/6/8!/4/2/4/4)',
        anchor: { exact: 'Copyright by the author.', prefix: '', suffix: ' Then more.' },
        stamp: { at: 100, device: 'iPhone-aaaaaaaa' },
      },
    ]);
  });

  it('signs a position that has no device of its own with this device, keeping its time unknown', () => {
    // A version-1 Library position reads with the oldest Stamp, `{ at: 0, device: '' }`,
    // and the spec allows no empty device — an item written with one could never be
    // adopted anywhere (seen on the owner's server, 2026-09-21).
    const stampless = entry(A, { position: { ...entry(A).position!, stamp: { at: 0, device: '' } } });
    expect(itemsOf([stampless], 'iPhone-bbbbbbbb')[0].stamp).toEqual({ at: 0, device: 'iPhone-bbbbbbbb' });
    expect(itemsOf([entry(A)], 'iPhone-bbbbbbbb')[0].stamp).toEqual({ at: 100, device: 'iPhone-aaaaaaaa' });
  });
});

describe('samePlace', () => {
  const place = (cfi: string, exact: string) => readingPositionAt(createLocator('epub', cfi), `${exact} Then more.`, 0, exact.length, { at: 1, device: 'x' });

  it('is the same sentence in the same Block, whichever way the locator is spelled', () => {
    expect(samePlace(place('epubcfi(/6/8[cop]!/4/2/4/4[p2])', 'Copyright by the author.'), place('epubcfi(/6/8!/4/2/4/4)', 'Copyright by the author.'), 'epub')).toBe(true);
  });

  it('is not the same place when the Block or the sentence differs', () => {
    expect(samePlace(place('epubcfi(/6/8!/4/2/4/4)', 'Copyright by the author.'), place('epubcfi(/6/8!/4/2/4/6)', 'Copyright by the author.'), 'epub')).toBe(false);
    expect(samePlace(place('epubcfi(/6/8!/4/2/4/4)', 'Copyright by the author.'), place('epubcfi(/6/8!/4/2/4/4)', 'Then more.'), 'epub')).toBe(false);
  });

  it('distinguishes copies by both sides of the quotation, but not by Stamp or Unicode composition', () => {
    const first = place('epubcfi(/6/8!/4/2/4/4)', 'Café.');
    expect(samePlace(first, { ...first, anchor: { ...first.anchor, prefix: 'Earlier. ' } }, 'epub')).toBe(false);
    expect(samePlace(first, { ...first, anchor: { ...first.anchor, suffix: ' Later.' } }, 'epub')).toBe(false);
    const other = { ...first, anchor: { ...first.anchor, exact: 'Cafe\u0301.' }, stamp: { at: 2, device: 'other' } };
    expect(samePlace(first, other, 'epub')).toBe(true);
  });

  it('never calls two places the same across formats', () => {
    expect(samePlace(place('epubcfi(/6/8!/4/2/4/4)', 'x'), place('epubcfi(/6/8!/4/2/4/4)', 'x'), 'pdf' as never)).toBe(false);
  });
});

describe('planAdoption', () => {
  it('takes an item newer than the position, however new the entry stamp is', () => {
    // The entry was opened at 500; the desktop read at 200; the phone's own place is from 100. The desktop wins.
    const plan = planAdoption([entry(A)], [item(A, 200)]);
    expect(plan.adopted).toEqual([A]);
    const taken = plan.entries[0];
    expect(readLocator(taken.position!.locator, 'epub')).toBe('epubcfi(/6/34!/4/2/4/2/4)');
    expect(taken.position!.anchor.exact).toBe('A sentence from the desktop.');
    expect(taken.position!.stamp).toEqual({ at: 200, device: 'Desktop' });
    // The shelf's Stamp is already newer and stays.
    expect(taken.stamp).toEqual({ at: 500, device: 'iPhone-aaaaaaaa' });
  });

  it('moves the shelf stamp up when the adopted position is newer than it', () => {
    const plan = planAdoption([entry(A)], [item(A, 900)]);
    expect(plan.entries[0].stamp).toEqual({ at: 900, device: 'Desktop' });
  });

  it('keeps the local position when the item is not newer, and returns the same array', () => {
    const entries = [entry(A)];
    expect(planAdoption(entries, [item(A, 100)]).entries).toBe(entries);
    expect(planAdoption(entries, [item(A, 99)]).adopted).toEqual([]);
  });

  it('gives a Document with no position whatever the file holds', () => {
    const plan = planAdoption([entry(B, { position: null })], [item(B, 1)]);
    expect(plan.adopted).toEqual([B]);
    expect(plan.entries[0].position!.stamp.at).toBe(1);
  });

  it('ignores items for Documents not on the shelf, and items in another format', () => {
    const entries = [entry(A)];
    expect(planAdoption(entries, [item(B, 999)]).adopted).toEqual([]);
    expect(planAdoption(entries, [item(A, 999, { format: 'pdf' })]).adopted).toEqual([]);
  });
});

describe('Library rows sharing a Document Id after an earlier migration (#960)', () => {
  it.each([
    [10, 20, 0, 20], [20, 10, 0, 20], [10, 20, 15, 20], [10, 20, 30, 30],
  ])('reconciles positions %i and %i with remote %i', async (first, second, remote, expected) => {
    const { parseLibrary, serializeLibrary } = await import('../../src/core/document');
    const { serializePositionsFile } = await import('../../src/core/sync/positions-file');
    const { createPositionsTransport } = await import('../../src/core/sync/transport');
    const rows = [first, second].map((at, index) => entry(A, {
      stamp: { at: 22 - index * 2, device: 'phone' },
      position: readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), 'Local ' + at, 0, 8, { at, device: 'phone' }),
    }));
    const parsed = parseLibrary(serializeLibrary(rows));
    if (!parsed.ok) throw new Error('Library unreadable');
    let entries: readonly LibraryEntry[] = parsed.entries;
    let file = serializePositionsFile(remote ? [item(A, remote)] : []);
    const transport = createPositionsTransport({
      enabled: () => true, now: () => 100, report: () => {},
      client: async () => ({
        download: async () => file,
        upload: async (_name, text) => { file = text; },
      }),
      local: () => itemsOf(entries, 'phone'),
      adopt: items => {
        const plan = planAdoption(entries, items);
        entries = plan.entries;
        return plan.adopted;
      },
    });
    const result = await transport.flush('launch');
    const sentence = expected === 30 ? 'A sentence from the desktop.' : 'Local 20';
    expect(JSON.parse(file).items).toMatchObject([{ stamp: { at: expected }, anchor: { exact: sentence } }]);
    expect(entries.map(row => row.position?.anchor.exact)).toEqual([sentence, sentence]);
    expect(result).toMatchObject({ result: 'ok', adopted: [A] });
  });
});

describe('positions in generated reading copies', () => {
  it.each(['azw', 'azw3'] as const)('settles after syncing a MOBI also imported as %s (#1084)', async format => {
    const { sourceDocumentId } = await import('../../src/core/document/identity');
    const { serializePositionsFile } = await import('../../src/core/sync/positions-file');
    const { createPositionsTransport } = await import('../../src/core/sync/transport');
    const bytes = readFileSync(new URL('../fixtures/kindle/harbour.mobi', import.meta.url));
    const id = await sourceDocumentId(bytes, 'mobi');
    expect(await sourceDocumentId(bytes, format)).toBe(id);
    let file = serializePositionsFile([]);
    function device(source: 'mobi' | 'azw' | 'azw3') {
      let rows: readonly LibraryEntry[] = [entry(id, { format: source, position: null })];
      const transport = createPositionsTransport({
        enabled: () => true, now: Date.now, report: () => {},
        client: async () => ({ download: async () => file, upload: async (_, text) => { file = text; } }),
        local: () => itemsOf(rows, source),
        adopt: items => {
          const plan = planAdoption(rows, items);
          rows = plan.entries;
          return plan.adopted;
        },
      });
      return {
        sync: () => transport.flush('open'),
        read(text: string, at: number) {
          const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), text, 0, text.length, { at, device: source });
          rows = [{ ...rows[0], position }];
        },
        entry: () => rows[0],
      };
    }

    const first = device('mobi'), second = device(format);
    first.read('First.', 42);
    expect(await first.sync()).toMatchObject({ uploaded: true });
    expect(await second.sync()).toMatchObject({ adopted: [id], uploaded: false });
    const original = file;
    for (const copy of [second, first, second, first]) {
      expect(await copy.sync()).toMatchObject({ adopted: [], uploaded: false });
      expect(file).toBe(original);
    }
    expect(second.entry().format).toBe(format);
    second.read('Second.', 43);
    expect(await second.sync()).toMatchObject({ uploaded: true });
    expect(await first.sync()).toMatchObject({ adopted: [id], uploaded: false });
    expect(first.entry().position?.anchor.exact).toBe('Second.');
    expect(first.entry().format).toBe('mobi');
    expect(await first.sync()).toMatchObject({ uploaded: false });

    first.read('Different.', 43);
    expect(await first.sync()).toMatchObject({ uploaded: true, adopted: [] });
    expect(JSON.parse(file).items).toMatchObject([{ format: 'mobi', anchor: { exact: 'Different.' } }]);
  });

  it.each(['txt', 'md', 'mobi', 'azw', 'azw3'] as const)('resumes the EPUB locator after syncing a %s original to another device', async format => {
    const { parsePositionsFile, serializePositionsFile, usableItems } = await import('../../src/core/sync/positions-file');
    const { parseLibrary, serializeLibrary } = await import('../../src/core/document');
    const source = entry(A, { format });
    const wire = parsePositionsFile(serializePositionsFile(itemsOf([source], 'first')));
    if (!wire.ok) throw new Error('Positions File unreadable');
    const result = planAdoption([entry(A, { format, title: 'Renamed', position: null })], usableItems(wire.items));
    expect(result.adopted).toEqual([A]);
    const disk = parseLibrary(serializeLibrary(result.entries));
    if (!disk.ok) throw new Error('Library unreadable');
    const position = disk.entries[0].position!;
    expect(readLocator(position.locator, 'epub')).toBe('epubcfi(/6/8!/4/2/4/4)');
    expect(position.anchor).toEqual(source.position!.anchor);
  });
});

it('removes the entire ID assertion on each element step before upload (#531)', () => {
  const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2[c0]!/4/2[x[1]]/6[y]z]/4[last])'),
    'The passage.', 0, 12, { at: 1, device: 'phone' });
  expect(itemsOf([entry(A, { position })], 'phone')[0].locator).toBe('epubcfi(/6/2!/4/2/6/4)');
});
