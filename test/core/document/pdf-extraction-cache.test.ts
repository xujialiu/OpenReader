import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pdfFile, stream } from './pdf-fixture';

function sheet(text: string) {
  return pdfFile([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 480] /Resources << /Font << /F 5 0 R >> >> /Contents 4 0 R >>',
    stream(`BT /F 12 Tf 40 240 Td (${text}) Tj ET`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]);
}

it.runIf(process.platform === 'darwin')('reuses a PDF source across processes and recovers from cache loss or damage (#740)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-extraction-cache-'));
  try {
    const main = join(dir, 'main.swift');
    writeFileSync(main, `
import Foundation
let args = CommandLine.arguments
let cache = PdfExtractionCache(directory: URL(fileURLWithPath: args[1]))
if args[4] == "remove" {
  cache.remove(args[3])
} else if args[4] == "store" {
  cache.storePreparedPart(args[7], id: args[3], stamp: args[6], revision: args[5], part: PdfDerivedCache.Part(rawValue: args[8])!)
} else if args[4] == "layout" {
  do {
    let parts = try cache.read(URL(fileURLWithPath: args[2]).absoluteString, id: args[3], layoutRevision: args[5])
    print(String(decoding: try JSONEncoder().encode(parts), as: UTF8.self))
  } catch { exit(1) }
} else {
  do {
    print(try cache.extract(URL(fileURLWithPath: args[2]).absoluteString, id: args[3]))
  } catch {
    exit(1)
  }
}
`);
    const exe = join(dir, 'probe');
    const sources = ['PdfPrivateGlyph', 'PdfSpacing', 'PdfTaggedRegions', 'PdfSource', 'PdfDerivedCache', 'PdfExtractionCache'];
    execFileSync('swiftc', [...sources.map(name => `modules/open-reader-pdf/ios/${name}.swift`), main, '-o', exe]);
    const original = sheet('First page.');
    const digest = createHash('sha256').update('openreader-pdf-v1\n').update(original).digest('hex');
    const id = 'sha256:' + digest;
    const file = join(dir, 'book.pdf'), cache = join(dir, 'cache'), record = join(cache, digest);
    const read = (root = cache) => JSON.parse(execFileSync(exe, [root, file, id, 'read'], { encoding: 'utf8' }));
    const layout = (revision = '1/11', root = cache): string[] =>
      JSON.parse(execFileSync(exe, [root, file, id, 'layout', revision], { encoding: 'utf8' }));
    const store = (stamp: string, json: string, part = 'layout') => execFileSync(exe, [cache, file, id, 'store', '1/11', stamp, json, part]);
    writeFileSync(file, original);
    const expected = read();
    expect(expected.pages[0].text).toContain('First page.');
    utimesSync(record, 100, 100);
    expect(read()).toEqual(expected);
    expect(statSync(record).mtimeMs).toBe(100000);

    const [source, stamp] = layout();
    const snapshot = '{"blocks":["fixture"]}';
    store(stamp, '{"content":[]}', 'sdt');
    expect(existsSync(record + '.sdt')).toBe(true);
    const companion = record + '.layout';
    store(stamp, snapshot);
    expect(layout()).toEqual([source, stamp, snapshot, '', '']);
    store(stamp, 'split', 'narration');
    store(stamp, 'order', 'selection');
    expect(layout()).toEqual([source, stamp, snapshot, 'split', 'order']);
    writeFileSync(record + '.narration', readFileSync(record + '.selection'));
    expect(layout()).toEqual([source, stamp, snapshot, '', 'order']);
    rmSync(record + '.selection');
    expect(layout()).toEqual([source, stamp, snapshot, '', '']);
    expect(layout('1/12')).toEqual([source, stamp]);
    const intact = readFileSync(companion);
    const corrupt = Buffer.from(intact);
    corrupt[corrupt.length - 2] ^= 1;
    for (const bad of [corrupt, intact.subarray(0, 19)]) {
      writeFileSync(companion, bad);
      expect(layout()).toEqual([source, stamp]);
      store(stamp, snapshot);
      expect(layout().at(2)).toBe(snapshot);
    }

    // Two intact source records can belong to the same original, e.g. after
    // a language correction. The derived result belongs only to its exact bytes.
    const originalRecord = readFileSync(record);
    const start = originalRecord.indexOf(source);
    expect(start).toBeGreaterThan(32);
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(source), language: 'de' }));
    writeFileSync(record, Buffer.concat([originalRecord.subarray(0, start - 32), createHash('sha256').update(changed).digest(), changed]));
    expect(layout()).toHaveLength(2);
    store(stamp, 'late completion');
    expect(readFileSync(companion)).toEqual(intact);
    writeFileSync(record, originalRecord);

    const complete = readFileSync(record);
    const damaged = Buffer.from(complete);
    // Keep both the byte count and JSON syntax. Only an integrity check catches this.
    const at = damaged.indexOf('First page.');
    expect(at).toBeGreaterThan(0);
    damaged[at] = 'X'.charCodeAt(0);
    const stale = Buffer.from(complete);
    stale[0] ^= 1;
    // Revision 4 dropped explicit FitH coordinates from outline entries (#680).
    const earlier = Buffer.from(complete);
    const headerLength = earlier.write('OpenReader PDF source 4\n');
    expect(earlier).not.toEqual(complete);
    for (const bad of [damaged, stale, earlier, complete.subarray(0, 20)]) {
      writeFileSync(record, bad);
      expect(read()).toEqual(expected);
      expect(statSync(record).size).toBe(complete.length);
      expect(readFileSync(record).subarray(0, headerLength)).toEqual(complete.subarray(0, headerLength));
    }

    writeFileSync(file, sheet('Other page.'));
    expect(read().pages[0].text).toContain('Other page.');
    expect(layout()).toHaveLength(1);
    rmSync(file);
    expect(() => read()).toThrow();
    expect(() => layout()).toThrow();
    writeFileSync(file, original);
    execFileSync(exe, [cache, file, id, 'remove']);
    expect(existsSync(record + '.sdt')).toBe(false);
    expect(existsSync(record)).toBe(false);
    store(stamp, snapshot);
    expect(existsSync(companion)).toBe(false);
    expect(existsSync(record + '.narration')).toBe(false);
    expect(existsSync(record + '.selection')).toBe(false);
    expect(read()).toEqual(expected);
    // A regular file cannot hold cache entries. Reading must still work.
    expect(read(file)).toEqual(expected);
    expect(layout('1/11', file)).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
