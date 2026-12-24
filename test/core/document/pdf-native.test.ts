import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';

function writePdf(tmp: string, stream: string, font: string) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F 4 0 R /G 4 0 R >> >> /Contents 5 0 R >>',
    font,
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  let table = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  writeFileSync(join(tmp, 'test.pdf'), pdf + table + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

// Use a real content stream with 0.5 em spacing cancelled inside words.
// Supplying the collapsed string makes this independent of the installed
// PDFKit version's handling of repeated glyphs.
it.runIf(process.platform === 'darwin')('recovers only supported word breaks and repeated letters in PDF operators (#627)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-spacing-'));
  try {
    const stream = 'BT /F 10 Tf 20 100 Td 5 Tc [(s)500(m)500(a)500(l)500(lg)500(r)500(e)500(e)500(nb)500(a)500(g)] TJ 0 Tc [(Some)-255(words)-255(here)] TJ [(an)-230(e\\005cient)-240(process)] TJ ET' +
      ' BT /F 10 Tf 1 0 0 1 20 70 Tm (this) Tj /G 10 Tf 1 0 0 1 42 70 Tm [(modern)] TJ' +
      ' /F 10 Tf 1 0 0 1 74 70 Tm [(p)10(aper)] TJ 1 0 0 1 20 50 Tm (book) Tj 1 0 0 1 40 50 Tm (case) Tj 1.65 Tc [(REFERENCES)] TJ ET';
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 97 /LastChar 122 /Widths [' +
      '500 '.repeat(26) + '] >>';
    writePdf(tmp, stream, font);
    const main = join(tmp, 'main.swift');
    writeFileSync(main, `
import PDFKit
let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))!
let page = doc.page(at: 0)!
for text in ["smalgreenbag", "otherletters", "smallgreenbag smallgreenbag", "Somewordshere",
             "Somewords here", "Somewordshere too\\nSomewordshere", "Somewordshere\\nSomewordshere", "anefficientprocess",
             "thismodernpaper bookcase", "thismodernpaper thismodernpaper", "Some words here\\nSomewordshere.Next", "REFERENCES"] {
  print(String(decoding: try JSONEncoder().encode(PdfSpacing.insertions(on: page, text: text) ?? []), as: UTF8.self))
}
`);
    const exe = join(tmp, 'probe');
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', 'modules/open-reader-pdf/ios/PdfPrivateGlyph.swift', main, '-o', exe]);
    const output = execFileSync(exe, [join(tmp, 'test.pdf')], { encoding: 'utf8' });
    expect(output.trim().split('\n').map(line => JSON.parse(line))).toEqual([
      [{ at: 4, text: 'l ' }, { at: 9, text: ' ' }], [], [], [{ at: 4, text: ' ' }, { at: 9, text: ' ' }], [{ at: 4, text: ' ' }],
      [{ at: 22, text: ' ' }, { at: 27, text: ' ' }], [], [{ at: 2, text: ' ' }, { at: 11, text: ' ' }],
      [{ at: 4, text: ' ' }, { at: 10, text: ' ' }], [], [{ at: 20, text: ' ' }, { at: 25, text: ' ' }], [],
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);

function extractPdf(tmp: string): PdfSource {
  const main = join(tmp, 'main.swift');
  writeFileSync(main, `
import PDFKit
print(try ReaderPdfSource.extract(URL(fileURLWithPath: CommandLine.arguments[1]).absoluteString))
`);
  const exe = join(tmp, 'probe');
  execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', 'modules/open-reader-pdf/ios/PdfPrivateGlyph.swift', 'modules/open-reader-pdf/ios/PdfTaggedRegions.swift', 'modules/open-reader-pdf/ios/PdfSource.swift', main, '-o', exe]);
  return JSON.parse(execFileSync(exe, [join(tmp, 'test.pdf')], { encoding: 'utf8' }));
}

it.runIf(process.platform === 'darwin')('identifies unlinked raised citations while retaining measurements and ordinary digits (#628)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-citations-'));
  try {
    const stream = 'BT /F 12 Tf 20 165 Td (Results.) Tj /F 8 Tf 4 Ts (12, 13-15) Tj 0 Ts /F 12 Tf ( Next.) Tj ET' +
      ' BT /F 12 Tf 20 135 Td (Earlier studies) Tj /F 8 Tf 4 Ts (6) Tj 0 Ts /F 12 Tf ( agree.) Tj ET' +
      ' BT /F 12 Tf 20 105 Td (Area 9 cm) Tj /F 8 Tf 4 Ts (2) Tj 0 Ts /F 12 Tf ( and model3.) Tj ET' +
      ' BT /F 12 Tf 20 75 Td (Ordinary.) Tj /F 8 Tf (22) Tj /F 12 Tf ( More.) Tj ET' +
      ' BT /F 12 Tf 20 45 Td (Time in min) Tj /F 8 Tf 4 Ts (2) Tj 0 Ts /F 12 Tf ( and sin) Tj /F 8 Tf 4 Ts (2) Tj ET';
    writePdf(tmp, stream, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const { pages } = extractPdf(tmp);
    const paper = pages[0];
    expect(paper.lines.flatMap(l => l.citations ?? []).map(c => paper.text.slice(c.start, c.end))).toEqual(['12, 13-15', '6']);
    const layout = buildPdfLayout({ pages, outline: [] });
    const spoken = layout.blocks.map(b => b.text).join(' ');
    expect(spoken).toContain('Results. Next.');
    expect(spoken).toContain('Earlier studies agree.');
    expect(spoken).toContain('cm2 and model3.');
    expect(spoken).toContain('Ordinary.22');
    expect(spoken).toContain('min2 and sin2');
    expect(selectionText(layout.source, selectionOrder(layout.source)[0])).toContain('12, 13-15');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);

// A remote null glyph can stretch the preceding PDFKit line across the
// page. The middle of that box sorts above the actual first line.
it.runIf(process.platform === 'darwin')('places an inflated PDFKit range at the printed baseline (#635)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-bounds-'));
  try {
    const stream = 'BT /F 10 Tf 20 20 Td (Last line) Tj 1 0 0 1 130 165 Tm (\\000) Tj ET' +
      ' BT /F 10 Tf 20 90 Td (Middle line) Tj ET';
    writePdf(tmp, stream, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
    const source = extractPdf(tmp);
    const p = source.pages[0];
    const last = p.lines.find(l => l.start === p.text.indexOf('Last line'))!;
    expect(last.y).toBeGreaterThan(165);
    expect(last.height).toBeLessThan(20);
    expect(last.x + last.width).toBeLessThan(90);
    expect(buildPdfLayout(source).blocks.map(b => b.text).join(' ')).toMatch(/Middle line.*Last line/s);
    expect(selectionText(source, selectionOrder(source)[0])).toMatch(/Middle line.*Last line/s);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);
