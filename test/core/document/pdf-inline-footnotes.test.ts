import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

describe.runIf(process.platform === 'darwin')('inline PDF footnotes', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pdf-inline-notes-'));
    const main = join(tmp, 'main.swift');
    writeFileSync(main, 'import PDFKit\nprint(try ReaderPdfSource.extract(URL(fileURLWithPath: CommandLine.arguments[1]).absoluteString))');
    execFileSync('swiftc', ['-j', '1', 'modules/open-reader-pdf/ios/PdfSpacing.swift', 'modules/open-reader-pdf/ios/PdfPrivateGlyph.swift',
      'modules/open-reader-pdf/ios/PdfTaggedRegions.swift', 'modules/open-reader-pdf/ios/PdfSource.swift', main, '-o', join(tmp, 'read')]);
    return () => rmSync(tmp, { recursive: true, force: true });
  }, 30000);

  function extract(stream: string, links: string[] = []): PdfSource {
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R /Names << /Dests << /Names [(Chapter.1) [3 0 R /Fit] (Hfootnote.42) [3 0 R /Fit]] >> >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 500] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R ' +
        '/Annots [' + links.map((_, i) => (6 + i) + ' 0 R').join(' ') + '] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
      ...links,
    ];
    let pdf = '%PDF-1.4\n';
    let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    for (const [i, object] of objects.entries()) {
      xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    const file = join(tmp, 'test.pdf');
    writeFileSync(file, pdf + xref + 'trailer\n<< /Size ' + (objects.length + 1) +
      ' /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
    return JSON.parse(execFileSync(join(tmp, 'read'), [file], { encoding: 'utf8' }));
  }

  function check(source: PdfSource, raw: string, spoken: string, digit: string) {
    const page = source.pages[0];
    expect(page.text).toContain(raw);
    const start = page.text.indexOf(raw) + raw.indexOf(digit);
    expect(page.lines.flatMap(line => line.citations ?? [])).toEqual([{ start, end: start + 1 }]);
    expect(selectionText(source, selectionOrder(source)[0])).toContain(raw);
    const layout = buildPdfLayout(source);
    expect(pdfHit(layout, 0, start)).toBeNull();
    expect(pdfHit(layout, 0, start - 1)).not.toBeNull();
    const right = page.text[start + 1] === ' ' ? start + 2 : start + 1;
    const hit = pdfHit(layout, 0, right)!;
    expect(pdfRanges(layout, hit.block, hit.offset, hit.offset + 1)).toEqual([{ page: 0, start: right, end: right + 1 }]);
    expect(layout.blocks[hit.block].text).toContain(spoken);
    expect(pdfPlan(layout, pdfRanges).chapters.flatMap(c => c.texts).join(' ')).toContain(spoken);
  }

  it('matches a narrow footnote link at the leading edge of a raised number (#726)', () => {
    const row = (y: number, text: string) => 'BT /F 12 Tf 20 ' + y + ' Td ' + text + ' ET ';
    const link = (y: number, destination = 'Hfootnote.42', x = 63.2) =>
      '<< /Type /Annot /Subtype /Link /Rect [' + [x - 1, y - 2, x + 1, y + 11].join(' ') +
      '] /A << /S /GoTo /D (' + destination + ') >> >>';
    const source = extract(
      row(440, '(Clouds) Tj /F 8 Tf 4 Ts (6) Tj 0 Ts /F 12 Tf (gather overhead.) Tj') +
      row(400, '(Stones) Tj /F 8 Tf 4 Ts (2) Tj 0 Ts /F 12 Tf (remain cold.) Tj') +
      row(360, '(Houses9stand empty.) Tj') +
      row(320, '(Fields) Tj /F 8 Tf 4 Ts (2x) Tj 0 Ts /F 12 Tf ( continue.) Tj') +
      row(280, '(Area m) Tj /F 8 Tf 4 Ts (2) Tj 0 Ts /F 12 Tf ( per bed.) Tj') +
      row(240, '(Leaves) Tj /F 8 Tf 4 Ts (4) Tj 0 Ts /F 12 Tf (cover grass.) Tj'),
      [link(440), link(400, 'Chapter.1'), link(360), link(320), link(280), link(240, 'Hfootnote.42', 78)]);
    check(source, 'Clouds6gather overhead.', 'Clouds gather overhead.', '6');
    const afterBracket = extract(
      row(440, '(Grass\\)) Tj /F 8 Tf 4 Ts (4 ) Tj 0 Ts /F 12 Tf (grows.) Tj'), [link(440)]);
    check(afterBracket, 'Grass)4 grows.', 'Grass) grows.', '4');
  });

  it('requires a matching lower note for a raised digit after a mixed-case name (#727)', () => {
    const body = 'BT /F 12 Tf 20 440 Td (ABay) Tj /F 7 Tf 4 Ts (3) Tj 0 Ts /F 12 Tf ( has birds.) Tj ET ' +
      'BT /F 12 Tf 20 400 Td (Area m) Tj /F 7 Tf 4 Ts (3) Tj 0 Ts /F 12 Tf ( per box.) Tj ET ' +
      'BT /F 12 Tf 20 360 Td (ABay3 has fish.) Tj ET ' +
      'BT /F 12 Tf 20 320 Td (AShip) Tj /F 7 Tf 4 Ts (8) Tj 0 Ts /F 12 Tf ( is ready.) Tj ET ';
    const note = 'BT /F 9 Tf 20 45 Td (3. A small harbour.) Tj ET';
    check(extract(body + note), 'ABay3 has birds.', 'ABay has birds.', '3');
    for (const text of [body, body + note.replace('3.', '4.'), body + note.replace('20 45', '20 280')]) {
      expect(extract(text).pages[0].lines.flatMap(line => line.citations ?? [])).toEqual([]);
    }
  });
});
