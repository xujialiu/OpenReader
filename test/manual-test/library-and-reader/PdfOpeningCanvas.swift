import UIKit

// Run the production tile renderer offscreen in a Mac Catalyst process.
// Compare initial and target-page rasters separately from Library measurements.
@main
enum PdfOpeningCanvas {
  @MainActor static func main() async throws {
    let args = CommandLine.arguments
    guard args.count == 3, let page = Int(args[2]), page >= 0 else {
      fatalError("Pass a local PDF and zero-based target page")
    }
    let clock = ContinuousClock()
    let start = clock.now
    let uri = URL(fileURLWithPath: args[1]).absoluteString
    guard let book = await ReaderPdfBook.load(uri), book.pages.indices.contains(page) else {
      fatalError("Could not open the target page")
    }
    let canvas = ReaderPdfCanvas(book: book, width: 402)
    canvas.measureOpeningTiles = true
    print("pages=\(book.pages.count) geometryMs=\(book.geometryMs) canvasAfter=\(start.duration(to: clock.now))")
    for index in Array([0, page].prefix(page == 0 ? 1 : 2)) {
      let viewport = CGRect(x: 0, y: min(canvas.frames[index].minY, max(0, canvas.bounds.height - 620)),
                            width: 402, height: 620)
      let began = clock.now
      canvas.display(viewport, scale: 3, zooming: false)
      var sample = canvas.openingTiles(in: viewport)
      let readyAtDispatch = sample["complete"] as? Bool == true
      while sample["complete"] as? Bool != true {
        guard clock.now < began.advanced(by: .seconds(30)) else { fatalError("Tiles remained incomplete") }
        try await Task.sleep(for: .milliseconds(2))
        sample = canvas.openingTiles(in: viewport)
      }
      guard let pages = sample["pages"] as? [Int], pages.contains(index) else {
        fatalError("Tile coverage omitted the target page")
      }
      print("page=\(index) visiblePages=\(pages) images=\(sample["images"]!) completeAtDispatch=\(readyAtDispatch) imagesAfterDispatch=\(began.duration(to: clock.now))")
    }
  }
}
