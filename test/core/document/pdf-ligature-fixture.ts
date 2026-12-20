/** One isolated simple-font glyph at [5,6) in “A proﬁle is printed.”
 * The glyph occupies x=100…106 on the y=160 baseline. PDFKit on macOS
 * can expose a blank there, while the font and CMap both identify fi.
 */
export function ligaturePdf({
  glyph = 'fi',
  unicode = 'FB01',
  body = 'BT /F 10 Tf 70 160 Td (A pro) Tj /G 10 Tf 30 0 Td (\\001) Tj /F 10 Tf 6 0 Td (le is printed.) Tj ET',
}: { glyph?: string; unicode?: string; body?: string } = {}) {
  const map = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Test) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Test def /CMapType 2 def',
    '1 begincodespacerange <01> <03> endcodespacerange',
    '2 beginbfchar', '<01> <' + unicode + '>', '<03> <FB02>', 'endbfchar',
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
  const stream = (value: string) => '<< /Length ' + value.length + ' >>\nstream\n' + value + '\nendstream';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F 4 0 R /G 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+Sans-Regular /FirstChar 1 /LastChar 3 ' +
      '/Widths [600 0 600] /Encoding << /Differences [1 /' + glyph + ' 3 /uniFB02] >> /ToUnicode 7 0 R >>',
    stream(body), stream(map),
  ];
  let pdf = '%PDF-1.4\n';
  let table = 'xref\n0 8\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return pdf + table + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n';
}
