import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

function stream(content: string, attributes = '') {
  return `<< ${attributes} /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

// The second page is solid black and labelled "1".
function pdf(first: string, content: string, ...extra: string[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /r >> 1 << /S /D >>] >> >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /Contents 4 0 R ${first} >>`,
    stream(content),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Contents 6 0 R >>',
    stream('0 0 300 300 re f'),
    ...extra,
  ];
  let data = '%PDF-1.4\n';
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [i, obj] of objects.entries()) {
    table += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return data + table + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`;
}

describe.runIf(process.platform === 'darwin')('PDF Cover JPEG (#739)', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdf-cover-'));
    const sources = ['PdfSpacing', 'PdfPrivateGlyph', 'PdfSource', 'ReaderPdfViewText', 'PdfCover'];
    execFileSync('swiftc', [
      ...sources.map(name => `modules/open-reader-pdf/ios/${name}.swift`),
      'test/core/document/pdf-cover-probe.swift', '-o', join(dir, 'probe'),
    ]);
  }, 30000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function cover(data: string) {
    const file = join(dir, 'original copy.pdf');
    writeFileSync(file, data);
    return JSON.parse(execFileSync(join(dir, 'probe'), [file], { encoding: 'utf8', stdio: 'pipe' }));
  }

  // Allow for JPEG compression.
  const on = expect.closeTo(1, 1), off = expect.closeTo(0, 1);

  it('keeps the rotated scan, all four crop edges and the imported annotation', () => {
    const scan = pdf(
      '/MediaBox [0 0 320 480] /CropBox [50 25 250 425] /Rotate 90 ' +
      '/Resources << /XObject << /Scan 7 0 R >> >> /Annots [8 0 R]',
      'q 200 0 0 400 50 25 cm /Scan Do Q',
      stream('ff0000 00ff00 0000ff ffff00>', '/Type /XObject /Subtype /Image /Width 2 /Height 2 ' +
        '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode'),
      '<< /Type /Annot /Subtype /Square /Rect [125 200 175 250] /IC [1 0 1] /F 4 >>',
    );
    // Red / green above blue / yellow, turned clockwise. Magenta is only in the annotation.
    expect(cover(scan)).toEqual({
      width: 1024, height: 512,
      samples: [[off, off, on], [on, off, off], [on, on, off], [off, on, off], [on, off, on]],
    });
  });

  it('keeps the default ink black on a white landscape slide', () => {
    const slide = pdf(
      '/MediaBox [0 0 1600 900] /Resources << /Font << /F 7 0 R >> >>',
      // The stem of the first letter crosses the centre of the slide.
      'BT /F 160 Tf 778 392 Td (I read on.) Tj ET',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    );
    const white = [on, on, on];
    expect(cover(slide)).toEqual({
      width: 1024, height: 576,
      samples: [white, white, white, white, [off, off, off]],
    });
  });

  it('distinguishes an unreadable original from a blank first page before page “1”', () => {
    expect(cover('not a PDF')).toBeNull();
    const blank = pdf('/MediaBox [0 0 360 640] /Resources << >>', '');
    expect(cover(blank)).toEqual({
      width: 576, height: 1024,
      samples: Array(5).fill([on, on, on]),
    });
  });
});
