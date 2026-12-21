import UIKit
import PDFKit

// Exercise the actual canvas without a book, network, app install or playback.
@main
struct PdfTileEdges {
  @MainActor static func main() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
    defer { try? FileManager.default.removeItem(at: url) }
    let paper = CGRect(x: 0, y: 0, width: 402, height: 532)
    try UIGraphicsPDFRenderer(bounds: paper).writePDF(to: url) { $0.beginPage() }
    let book = await ReaderPdfBook.load(url.absoluteString)!
    let canvas = ReaderPdfCanvas(book: book, width: paper.width)
    var failures = 0
    for zoom: CGFloat in [3.2, 2.6, 3.8, 1] {
      let scale = zoom * 3
      let point = CGPoint(x: 3 * 1024 / scale, y: 3 * 1024 / scale)
      let area = CGRect(origin: point, size: CGSize(width: 2, height: 2)).insetBy(dx: -30, dy: -30)
      canvas.display(area.intersection(paper).isNull ? paper : area, scale: scale, zooming: false)
      for _ in 0..<200 where canvas.subviews.contains(where: { ($0 as? UIImageView)?.image == nil }) {
        try await Task.sleep(nanoseconds: 10_000_000)
      }
      let tiles = canvas.subviews.compactMap { $0 as? UIImageView }
      precondition(!tiles.isEmpty)
      for marked in [false, true] {
        let stripe = CGRect(x: 0, y: 0, width: 402, height: 532)
        canvas.paint(sentence: marked ? [stripe] : [], word: [], sentenceColour: "#FFFF00", wordColour: "#000000")
        for tile in tiles {
          let image = tile.image!.cgImage!
          let w = image.width, h = image.height
          let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4*w,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
          ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
          let bytes = ctx.data!.assumingMemoryBound(to: UInt8.self)
          let edges = [0, w-1, (h-1)*w, h*w-1]
          if w > 1024 || h > 1024 || edges.contains(where: { bytes[4*$0] < 250 || bytes[4*$0+1] < 250 ||
              (marked ? bytes[4*$0+2] > 5 : bytes[4*$0+2] < 250) }) {
            print("FAIL zoom=\(zoom) marked=\(marked) \(w)x\(h) red=\(edges.map { bytes[4*$0] })")
            failures += 1
          }
        }
      }
      canvas.paint(sentence: [], word: [], sentenceColour: "#FFFFFF", wordColour: "#FFFFFF")
      print("zoom=\(zoom) tiles=\(tiles.count) total failures=\(failures)")
    }
    exit(failures == 0 ? 0 : 1)
  }
}
