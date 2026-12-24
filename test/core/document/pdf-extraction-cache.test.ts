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
} else {
  do {
    print(try cache.extract(URL(fileURLWithPath: args[2]).absoluteString, id: args[3]))
  } catch {
    exit(1)
  }
}
`);
    const exe = join(dir, 'probe');
    const sources = ['PdfPrivateGlyph', 'PdfSpacing', 'PdfSource', 'PdfExtractionCache'];
    execFileSync('swiftc', [...sources.map(name => `modules/open-reader-pdf/ios/${name}.swift`), main, '-o', exe]);
    const original = sheet('First page.');
    const digest = createHash('sha256').update('openreader-pdf-v1\n').update(original).digest('hex');
    const id = 'sha256:' + digest;
    const file = join(dir, 'book.pdf'), cache = join(dir, 'cache'), record = join(cache, digest);
    const read = (root = cache) => JSON.parse(execFileSync(exe, [root, file, id, 'read'], { encoding: 'utf8' }));
    writeFileSync(file, original);
    const expected = read();
    expect(expected.pages[0].text).toContain('First page.');
    utimesSync(record, 100, 100);
    expect(read()).toEqual(expected);
    expect(statSync(record).mtimeMs).toBe(100000);

    const complete = readFileSync(record);
    const damaged = Buffer.from(complete);
    // Keep both the byte count and JSON syntax. Only an integrity check catches this.
    const at = damaged.indexOf('First page.');
    expect(at).toBeGreaterThan(0);
    damaged[at] = 'X'.charCodeAt(0);
    const stale = Buffer.from(complete);
    stale[0] ^= 1;
    for (const bad of [damaged, stale, complete.subarray(0, 20)]) {
      writeFileSync(record, bad);
      expect(read()).toEqual(expected);
      expect(statSync(record).size).toBe(complete.length);
      expect(readFileSync(record)[0]).toBe(complete[0]);
    }

    writeFileSync(file, sheet('Other page.'));
    expect(read().pages[0].text).toContain('Other page.');
    rmSync(file);
    expect(() => read()).toThrow();
    writeFileSync(file, original);
    execFileSync(exe, [cache, file, id, 'remove']);
    expect(existsSync(record)).toBe(false);
    expect(read()).toEqual(expected);
    // A regular file cannot hold cache entries. Reading must still work.
    expect(read(file)).toEqual(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
