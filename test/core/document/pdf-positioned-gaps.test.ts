import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

describe.runIf(process.platform === 'darwin')('narrow and separately positioned PDF word gaps', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pdf-positioned-'));
    const main = join(tmp, 'main.swift');
    writeFileSync(main, `
import PDFKit
let args = CommandLine.arguments
let page = PDFDocument(url: URL(fileURLWithPath: args[1]))!.page(at: 0)!
let edits = PdfSpacing.insertions(on: page, text: args[2]) ?? []
print(String(decoding: try JSONEncoder().encode(edits), as: UTF8.self))
`);
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', main, '-o', join(tmp, 'read')]);
    return () => rmSync(tmp, { recursive: true, force: true });
  }, 30000);

  // Supply the collapsed PDFKit string so the test is independent of the
  // installed system's handling of the space-only font.
  function edits(body: string, text: string, encoding = '/WinAnsiEncoding') {
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F 4 0 R /S 5 0 R >> >> /Contents 6 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 32 /LastChar 122 /Widths [' + '600 '.repeat(91) + '] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 32 /Widths [278] /Encoding ' + encoding + ' >>',
      '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
    ];
    let pdf = '%PDF-1.4\n';
    let table = 'xref\n0 7\n0000000000 65535 f \n';
    for (const [i, object] of objects.entries()) {
      table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    const file = join(tmp, 'test.pdf');
    writeFileSync(file, pdf + table + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
    return JSON.parse(execFileSync(join(tmp, 'read'), [file, text], { encoding: 'utf8' }));
  }

  it('uses an explicit space at the measured word end under tight justification (#721)', () => {
    const row = 'BT /F 10 Tf 20 120 Td (Candle) Tj /S 6 Tf 36 0 Td ( ) Tj ' +
      '/F 10 Tf 1.49 0 Td (flames) Tj /S 6 Tf 36 0 Td [( )] TJ ' +
      '/F 10 Tf 1.49 0 Td (cast) Tj 25.8 0 Td (long) Tj 25.9 0 Td (shadows.) Tj ET';
    expect(edits(row, '🌱 Candleflamescastlongshadows.')).toEqual([
      { at: 9, text: ' ' }, { at: 15, text: ' ' }, { at: 19, text: ' ' }, { at: 23, text: ' ' },
    ]);
    expect(edits(row, 'Candle flamescast long shadows.')).toEqual([{ at: 13, text: ' ' }]);
    expect(edits(row, 'Candle flames cast long shadows.')).toEqual([]);
    const repeated = 'Candleflamescastlongshadows.';
    expect(edits(row, repeated + '\n' + repeated)).toEqual([]);
  });

  it('declines kerning, a displaced or recoded space, and individual letters (#721)', () => {
    const word = 'BT /F 10 Tf 20 90 Td (Water) Tj /S 6 Tf 30 0 Td ( ) Tj /F 10 Tf 1.4 0 Td (fall) Tj ET';
    expect(edits(word.replace('1.4', '0.4'), 'Waterfall')).toEqual([]);
    expect(edits(word.replace('30 0', '30 2').replace('1.4 0', '1.4 -2'), 'Waterfall')).toEqual([]);
    expect(edits(word.replace('30 0', '29 0').replace('1.4 0', '2.4 0'), 'Waterfall')).toEqual([]);
    expect(edits(word, 'Waterfall', '<< /Differences [32 /alpha] >>')).toEqual([]);
    expect(edits('BT /F 10 Tf 20 90 Td (Water) Tj 31.4 0 Td (fall) Tj ET', 'Waterfall')).toEqual([]);
    const tracked = [...'TELESCOPE'].map(c => '/F 10 Tf 1.4 0 Td (' + c + ') Tj /S 6 Tf 6 0 Td ( ) Tj').join(' ');
    expect(edits('BT 20 90 Td ' + tracked + ' ET', 'TELESCOPE')).toEqual([]);
  });
});
