import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { PdfSource } from '../../../src/core/document/pdf';
import { pdfFile, stream } from './pdf-fixture';

// The same physical page keeps its content, orientation and printed label
// when written into a shorter control that takes the serial extraction path.
function sheets(first: number, count: number) {
  const pageObject = (index: number) => 7 + 2 * index;
  const kids = Array.from({ length: count }, (_, i) => pageObject(i) + ' 0 R');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Lang (en-US) /Outlines 5 0 R ' +
      '/PageLabels << /Nums [0 << /S /D /St ' + (first + 1) + ' >>] >> >>',
    '<< /Type /Pages /Count ' + count + ' /Kids [' + kids.join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    stream('ABCDEF>', '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB ' +
      '/BitsPerComponent 8 /Filter /ASCIIHexDecode'),
    '<< /Type /Outlines /Count 1 /First 6 0 R /Last 6 0 R >>',
    '<< /Title (Last page) /Parent 5 0 R /Dest [' + pageObject(count - 1) + ' 0 R /Fit] >>',
  ];
  for (let i = 0; i < count; i++) {
    const n = first + i;
    const text = ' BT /F 12 Tf 40 150 Td (Sheet ' + n + '.Aboat crossed.) Tj ET';
    const image = 'q 30 0 0 40 15 45 cm /I Do Q';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 480] /Resources << ' +
      '/Font << /F 3 0 R >> /XObject << /I 4 0 R >> >> /Rotate ' + (n % 4 === 0 ? 90 : 0) +
      ' /Contents ' + (pageObject(i) + 1) + ' 0 R >>',
    stream(n % 5 === 0 ? image : image + text));
  }
  return pdfFile(objects);
}

it.runIf(process.platform === 'darwin')('extracts complete large PDFs in physical order with the serial text and geometry (#741)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-batches-'));
  try {
    const main = join(dir, 'main.swift');
    writeFileSync(main, `import PDFKit
let uri = URL(fileURLWithPath: CommandLine.arguments[1]).absoluteString
FileHandle.standardOutput.write(try ReaderPdfSource.extractData(uri))
`);
    const exe = join(dir, 'extract');
    execFileSync('swiftc', [...['PdfSpacing', 'PdfPrivateGlyph', 'PdfTaggedRegions', 'PdfSource'].map(name =>
      'modules/open-reader-pdf/ios/' + name + '.swift'), main, '-o', exe]);
    function read(first: number, count: number): PdfSource {
      const file = join(dir, 'book.pdf');
      writeFileSync(file, sheets(first, count));
      return JSON.parse(execFileSync(exe, [file], { encoding: 'utf8' }));
    }
    const large = read(0, 409);
    const expected = [read(0, 139), read(139, 139), read(278, 131)].flatMap(source => source.pages);
    expect(large.language).toBe('en-US');
    expect(large.outline).toEqual([expect.objectContaining({ title: 'Last page', page: 408, depth: 0 })]);
    expect(large.pages).toEqual(expected);
    expect(large.pages[105].text).toBe('');
    expect(large.pages[106].text).toContain('Sheet 106.');
    expect(large.pages[106].insertions).toEqual([{ at: 'Sheet 106.'.length, text: ' ' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
