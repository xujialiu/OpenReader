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
let document = PDFDocument(url: URL(fileURLWithPath: args[1]))!
let page = document.page(at: 0)!
let edits = PdfSpacing.insertions(on: page, text: args[2]) ?? []
print(String(decoding: try JSONEncoder().encode(edits), as: UTF8.self))
`);
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', 'modules/open-reader-pdf/ios/PdfPrivateGlyph.swift', main, '-o', join(tmp, 'read')]);
    return () => rmSync(tmp, { recursive: true, force: true });
  }, 30000);

  // Supply the collapsed PDFKit string so the test is independent of the
  // installed system's handling of the space-only font.
  function edits(body: string, text: string, encoding = '/WinAnsiEncoding', spaceFont = 'Helvetica') {
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F 4 0 R /S 5 0 R /G 7 0 R >> >> /Contents 6 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 32 /LastChar 122 /Widths [' + '600 '.repeat(91) + '] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /' + spaceFont + ' /FirstChar 32 /LastChar 32 /Widths [278] /Encoding ' + encoding + ' >>',
      '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol /FirstChar 100 /LastChar 100 /Widths [494] /Encoding << /Differences [100 /delta] >> >>',
    ];
    let pdf = '%PDF-1.4\n';
    let table = 'xref\n0 8\n0000000000 65535 f \n';
    for (const [i, object] of objects.entries()) {
      table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    const file = join(tmp, 'test.pdf');
    writeFileSync(file, pdf + table + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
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

  it('measures a kerned pair at its final glyph before the next drawn space (#721)', () => {
    const pair = 'BT /F 10 Tf 20 90 Td (Birds) Tj /S 6 Tf 30 0 Td ( ) Tj ' +
      '/F 10 Tf 1.4 0 Td -0.7 Tc (go) Tj 0 Tc /S 6 Tf 11.3 0 Td ( ) Tj /F 10 Tf 1.4 0 Td (home) Tj ET';
    expect(edits(pair, 'Birdsgohome')).toEqual([{ at: 5, text: ' ' }, { at: 7, text: ' ' }]);
    expect(edits(pair.replace('(go)', '(GO)'), 'BirdsGOhome')).toEqual([]);
    expect(edits(pair.replaceAll('( ) Tj', ''), 'Birdsgohome')).toEqual([]);
  });

  it('preserves independently matched phrases if one side of the narrow gap differs (#721)', () => {
    const row = 'BT /F 10 Tf 20 80 Td (Copper) Tj 38 0 Td (leaves) Tj /S 6 Tf 36 0 Td ( ) Tj ' +
      '/F 10 Tf 1.4 0 Td (fade) Tj 26 0 Td (slowly.) Tj ET';
    expect(edits(row, 'Copperleavesfadeslowly.')).toEqual([6, 12, 16].map(at => ({ at, text: ' ' })));
    expect(edits(row, 'Copperleavesdriftslowly.')).toEqual([{ at: 6, text: ' ' }]);
    expect(edits(row, 'Goldenleavesfadeslowly.')).toEqual([{ at: 16, text: ' ' }]);
    expect(edits(row, 'Copperleavesdriftslowly.\nCopperleaves')).toEqual([]);
  });

  it('separates a verified Greek variable from prose while keeping its subscript attached (#722)', () => {
    const row = 'BT /F 10 Tf 20 80 Td [(Look)-241(above)-241(for)] TJ ' +
      '/G 10 Tf 79.23 0 Td (d) Tj /F 6 Tf 4.94 -1.5 Td (i) Tj ET';
    const internal = [{ at: 4, text: ' ' }, { at: 9, text: ' ' }];
    const compact = 'Lookaboveforδi';
    expect(edits(row, compact)).toEqual([...internal, { at: 12, text: ' ' }]);
    expect(edits(row, 'Lookaboveforθi')).toEqual(internal);
    expect(edits(row, 'Lookabovefor δi')).toEqual(internal);
    expect(edits(row.replace('79.23', '77.3'), compact)).toEqual(internal);
    expect(edits(row.replace('79.23', '78.6'), compact)).toEqual(internal);
    expect(edits(row.replace('79.23 0', '79.23 1'), compact)).toEqual(internal);
    expect(edits(row.replace('(Look)-241(above)-241(for)', '(x)-241(z)-241(p)').replace('79.23', '25.23'), 'xzpδi')).toEqual([]);
  });

  it('retains the short words on both sides of a variable in a sentence (#722)', () => {
    const body = 'BT /F 10 Tf 20 80 Td [(Observe,)-240(and)] TJ /G 10 Tf 70.8 0 Td (d) Tj ' +
      '/F 10 Tf 7.34 0 Td [(is)-240(the)-240(distance)] TJ ET';
    expect(edits(body, 'Observe,andδ isthedistance')).toEqual(
      [8, 11, 15, 18].map(at => ({ at, text: ' ' })),
    );
  });

  it('verifies the final advance of compensated prose before a variable (#722)', () => {
    const body = 'BT /F 10 Tf 20 80 Td 2.6 Tc [(G)260(i)260(v)260(e)260(n)] TJ ' +
      '/G 10 Tf 32.6 0 Td 0 Tc (d) Tj /F 6 Tf 4.94 -1.5 Td (i) Tj ET';
    expect(edits(body, 'Givenδi')).toEqual([{ at: 5, text: ' ' }]);
    expect(edits(body.replace('32.6', '30'), 'Givenδi')).toEqual([]);
    expect(edits(body.replaceAll('260', '0'), 'Givenδi')).toEqual([]);
  });

  it('checks a separately drawn space across tagged text objects (#724)', () => {
    const left = '/P BMC BT /F 10 Tf 20 160 Td (Before) Tj /S 6 Tf 36 0 Td ( ) Tj ET EMC ';
    const right = '/Formula BMC BT /F 10 Tf 57.7 160 Td (x) Tj ET EMC';
    // This space-only font has no metrics for PDFKit to select.
    const check = (body: string, text = 'Beforex') => edits(body, text, '/WinAnsiEncoding', 'SyntheticBlank');
    expect(check(left + right)).toEqual([{ at: 6, text: ' ' }]);
    const middle = right.replace(' ET', ' /S 6 Tf 6 0 Td ( ) Tj ET') +
      ' /P BMC BT /F 10 Tf 65.4 160 Td (and) Tj /S 6 Tf 18 0 Td ( ) Tj ET EMC ';
    expect(check(left + middle + right.replace('57.7', '85.1').replace('(x)', '(y)'), 'Beforexandy'))
      .toEqual([6, 7, 10].map(at => ({ at, text: ' ' })));
    expect(check(left + right.replace('57.7', '56.1'))).toEqual([]);
    expect(check(left + right.replace('160', '140'))).toEqual([]);
    expect(check(left + '1 0 0 1 0.1 0 cm ' + right)).toEqual([]);
    expect(check(left + right.replace('(x)', '(.)'), 'Before.')).toEqual([]);
    expect(check(left + right, 'Beforey')).toEqual([]);
    expect(edits(left + right, 'Before x')).toEqual([]);
  });
});
