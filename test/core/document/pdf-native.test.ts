import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Use a real content stream with 0.5 em spacing cancelled inside words.
// Supplying the collapsed string makes this independent of the installed
// PDFKit version's handling of repeated glyphs.
it.runIf(process.platform === 'darwin')('recovers only supported word breaks and repeated letters in PDF operators (#627)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-spacing-'));
  try {
    const stream = 'BT /F 10 Tf 20 100 Td 5 Tc [(s)500(m)500(a)500(l)500(lg)500(r)500(e)500(e)500(nb)500(a)500(g)] TJ 0 Tc [(Some)-255(words)-255(here)] TJ ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    ];
    let pdf = '%PDF-1.4\n';
    let table = 'xref\n0 6\n0000000000 65535 f \n';
    for (const [i, object] of objects.entries()) {
      table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    writeFileSync(join(tmp, 'test.pdf'), pdf + table + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
    const main = join(tmp, 'main.swift');
    writeFileSync(main, `
import PDFKit
let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))!
let page = doc.page(at: 0)!
for text in ["smalgreenbag", "otherletters", "smallgreenbag smallgreenbag", "Somewordshere", "Somewords here"] {
  print(String(decoding: try JSONEncoder().encode(PdfSpacing.insertions(on: page, text: text) ?? []), as: UTF8.self))
}
`);
    const exe = join(tmp, 'probe');
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', main, '-o', exe]);
    const output = execFileSync(exe, [join(tmp, 'test.pdf')], { encoding: 'utf8' });
    expect(output.trim().split('\n').map(line => JSON.parse(line))).toEqual([
      [{ at: 4, text: 'l ' }, { at: 9, text: ' ' }], [], [], [{ at: 4, text: ' ' }, { at: 9, text: ' ' }], [{ at: 4, text: ' ' }],
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);
