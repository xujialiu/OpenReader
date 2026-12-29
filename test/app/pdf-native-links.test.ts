import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pdfFile, stream } from '../core/document/pdf-fixture';

// Use PDFKit's actual destination and crop transform. Capture the command
// handed to the scroll view after a tap on a local link on the first page.
function linkTargets(destinations: string[], angles: number[], direct = false, cropped = true) {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-links-'));
  try {
    const files = angles.map(angle => {
      const file = join(dir, angle + '.pdf');
      writeFileSync(file, pdfFile([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Annots [' +
          destinations.map((_, i) => (i + 6) + ' 0 R').join(' ') + '] >>',
        stream(''),
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] ' + (cropped ? '/CropBox [10 10 270 190] ' : '') +
          '/Rotate ' + angle + ' /Contents 4 0 R >>',
        ...destinations.map((dest, i) => '<< /Type /Annot /Subtype /Link /Rect [10 ' + (20 * i) +
          ' 100 ' + (20 * i + 18) + '] ' + (direct ? '/Dest [5 0 R ' + dest + ']' : '/A << /S /GoTo /D [5 0 R ' + dest + '] >>') +
          ' >>'),
      ]));
      return file;
    });
    const view = readFileSync('modules/open-reader-pdf/ios/ReaderPdfView.swift', 'utf8');
    const text = readFileSync('modules/open-reader-pdf/ios/ReaderPdfViewText.swift', 'utf8');
    const source = readFileSync('modules/open-reader-pdf/ios/PdfSource.swift', 'utf8');
    const result = execFileSync('swift', ['-', ...files], { encoding: 'utf8', input: `
import PDFKit
${source.slice(source.indexOf('enum ReaderPdfDestination'))}
${text.slice(text.indexOf('struct ReaderPdfPage'), text.indexOf('struct ReaderPdfOrder'))}
struct UITapGestureRecognizer {
  let point: CGPoint
  func location(in view: Any) -> CGPoint { point }
}
struct Canvas {
  let document: PDFDocument
  var book: Self { self }
  var frames: [CGRect] { [CGRect(x: 0, y: 0, width: 300, height: 200),
    CGRect(origin: CGPoint(x: 0, y: 208), size: ReaderPdfPage(document.page(at: 1)!)!.size)] }
  func transform(_ index: Int) -> CGAffineTransform { ReaderPdfPage(document.page(at: index)!)!.placed(in: frames[index]) }
  func page(at y: CGFloat) -> Int { 0 }
  func marked(_ index: Int, _ offset: Int) -> Bool { false }
}
struct Handles {
  var order: Self { self }
  struct Hit { let offset = 2 }
  func hit(on page: PDFPage, at point: CGPoint) -> Hit? { nil }
  func clear() -> Bool { false }
}
class View {
  var canvas: Canvas?, following: Int?
  let handles = Handles(), linksAsText = false
  var events: [String] = []
  func onPdfEvent(_ event: [String: Any]) { events.append(event["kind"] as! String) }
  func goToPage(_ index: Int) { print("page", index) }
  func goToDestination(_ index: Int, box: CGRect, position: CGFloat) {
    let frame = canvas!.frames[index]
    if !frame.contains(box) || position != 0 { print("off page") }
    print(index, box.minX, box.minY - frame.minY)
  }
  ${view.slice(view.indexOf('private func tapped('), view.indexOf('func viewForZooming('))}
  func run(_ file: String) {
    canvas = Canvas(document: PDFDocument(url: URL(fileURLWithPath: file))!)
    for i in 0..<${destinations.length} {
      events = []
      tapped(UITapGestureRecognizer(point: CGPoint(x: 50, y: 191 - 20 * i)))
      if events != ["browse"] { print(events) }
    }
  }
}
for file in CommandLine.arguments.dropFirst() { View().run(file) }
` });
    return result.trim().split('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it.runIf(process.platform === 'darwin')('preserves local PDF link coordinates at the crop edges (#972)', () => {
  expect(linkTargets(['/XYZ 30 180 null', '/XYZ 0 45 null', '/XYZ null 120 null', '/XYZ 150 null null'],
    [0, 90, 180, 270])).toEqual([
    '1 20.0 10.0', '1 0.0 145.0', '1 0.0 70.0', '1 140.0 0.0',
    '1 170.0 20.0', '1 35.0 0.0', '1 110.0 0.0', '1 0.0 140.0',
    '1 240.0 170.0', '1 259.0 35.0', '1 0.0 110.0', '1 120.0 0.0',
    '1 10.0 240.0', '1 145.0 259.0', '1 70.0 0.0', '1 0.0 120.0',
  ]);
}, 30_000);

it.runIf(process.platform === 'darwin').each([true, false])(
  'retains explicit PDF fit coordinates, direct destination = %s (#975)', direct => {
    const links = ['/FitH 145', '/FitBH 110', '/FitV 40', '/FitBV 180', '/FitR 35 25 180 100', '/Fit', '/FitH null'];
    expect.soft(linkTargets(links, [0, 90], direct)).toEqual([
      '1 0.0 45.0', '1 0.0 80.0', '1 30.0 0.0', '1 170.0 0.0', '1 25.0 90.0', '1 0.0 0.0', '1 0.0 0.0',
      '1 135.0 0.0', '1 100.0 0.0', '1 0.0 30.0', '1 0.0 170.0', '1 15.0 25.0', '1 0.0 0.0', '1 0.0 0.0',
    ]);
    expect(linkTargets(links, [0], direct, false)).toEqual([
      '1 0.0 55.0', '1 0.0 90.0', '1 40.0 0.0', '1 180.0 0.0', '1 35.0 100.0', '1 0.0 0.0', '1 0.0 0.0',
    ]);
  }, 30_000);
