import PDFKit
import UIKit

// Keep PDFKit's interactive forms, automatic links and edit menu out of
// the responder chain. Only PDFPage.draw paints the imported annotations.
// The renderer owns a separate document from the one used for hits.
final class ReaderPdfBook {
  let document: PDFDocument
  let pages: [ReaderPdfPage]
  let geometryMs: Double
  fileprivate let renderer: PageRenderer

  @concurrent static func load(_ uri: String) async -> sending ReaderPdfBook? {
    ReaderPdfBook(uri)
  }

  private init?(_ uri: String) {
    guard let url = URL(string: uri), url.isFileURL,
          let document = PDFDocument(url: url), !document.isLocked, document.allowsCopying,
          document.pageCount > 0, let renderer = PageRenderer(url) else { return nil }
    var pages: [ReaderPdfPage] = []
    let start = ProcessInfo.processInfo.systemUptime
    for index in 0..<document.pageCount {
      guard !Task.isCancelled, let geometry = autoreleasepool(invoking: {
        document.page(at: index).flatMap(ReaderPdfPage.init)
      }) else { return nil }
      pages.append(geometry)
    }
    self.document = document
    self.renderer = renderer
    self.pages = pages
    geometryMs = (ProcessInfo.processInfo.systemUptime - start) * 1000
  }
}

// A clipped frame can be a fraction above 1024 pixels. UIKit rounds up
// when allocating the bitmap, leaving an unpainted black row or column.
// Map the whole logical frame onto an integral bitmap, including edge tiles.
private func tileImage(size: CGSize, pixels: CGSize, draw: (CGContext) -> Void) -> UIImage {
  let format = UIGraphicsImageRendererFormat()
  format.opaque = true
  format.scale = 1
  return UIGraphicsImageRenderer(size: pixels, format: format).image { renderer in
    let context = renderer.cgContext
    context.scaleBy(x: pixels.width / size.width, y: pixels.height / size.height)
    draw(context)
  }
}

private actor PageRenderer {
  private let document: PDFDocument

  init?(_ url: URL) {
    guard let pdf = PDFDocument(url: url) else { return nil }
    document = pdf
  }

  func draw(page index: Int, pageFrame: CGRect, tile: CGRect, factor: CGFloat, resolution: CGFloat) -> UIImage? {
    guard !Task.isCancelled, let page = document.page(at: index) else { return nil }
    let pixels = CGSize(width: max(1, (tile.width * resolution).rounded()),
                        height: max(1, (tile.height * resolution).rounded()))
    return tileImage(size: tile.size, pixels: pixels) { context in
      context.setFillColor(UIColor.white.cgColor)
      context.fill(CGRect(origin: .zero, size: tile.size))
      context.translateBy(x: -tile.minX, y: pageFrame.maxY - tile.minY)
      context.scaleBy(x: factor, y: -factor)
      page.draw(with: .cropBox, to: context)
    }
  }
}

struct ReaderPdfMark: Decodable {
  let ranges: [ReaderPdfRange]
  let colour: String
  let hasNote: Bool
}

private struct Ink: Equatable {
  enum Style { case saved, note, speech, selection }
  let box: CGRect
  let colour: UIColor
  let style: Style
}

private extension UIColor {
  convenience init?(pdfHex hex: String) {
    guard hex.first == "#", hex.count == 7 || hex.count == 9,
          let rgba = UInt32(hex.dropFirst() + (hex.count == 7 ? "ff" : ""), radix: 16) else { return nil }
    self.init(red: CGFloat(rgba >> 24) / 255, green: CGFloat((rgba >> 16) & 255) / 255,
              blue: CGFloat((rgba >> 8) & 255) / 255, alpha: CGFloat(rgba & 255) / 255)
  }
}

// Retain the unmarked tile so a word change never re-renders the PDF.
// Multiply preserves the ink even at full highlight opacity.
private final class Tile: UIImageView {
  var request: Task<Void, Never>?
  var imageAtMs: Double?
  deinit { request?.cancel() }
  var original: UIImage? { didSet { repaint() } }
  var ink: [Ink] = [] { didSet { if ink != oldValue { repaint() } } }

  private func repaint() {
    guard let original else { return }
    guard !ink.isEmpty else { image = original; return }
    image = tileImage(size: bounds.size, pixels: original.size) { context in
      original.draw(in: bounds)
      context.translateBy(x: -frame.minX, y: -frame.minY)
      context.setBlendMode(.multiply)
      let speech = ink.filter { $0.style == .speech && $0.colour.cgColor.alpha > 0 }
      for item in ink {
        let box = item.box
        item.colour.setFill()
        if item.style == .saved || item.style == .note {
          context.setAlpha(0.4)
          context.fill(box)
          context.setAlpha(1)
          for spoken in speech {
            let overlap = box.intersection(spoken.box)
            if overlap.isEmpty { continue }
            // Restore the original under speech, retaining the saved underline.
            context.saveGState()
            context.clip(to: overlap)
            original.draw(in: frame, blendMode: .copy, alpha: 1)
            context.restoreGState()
            context.fill(CGRect(x: overlap.minX, y: box.maxY - 1, width: overlap.width, height: 1))
          }
          if item.style == .note {
            let side = min(8, box.height * 0.4, box.width)
            context.move(to: CGPoint(x: box.maxX - side, y: box.minY))
            context.addLine(to: CGPoint(x: box.maxX, y: box.minY + side))
            context.addLine(to: CGPoint(x: box.maxX - side, y: box.minY + side))
            context.fillPath()
          }
        } else {
          context.fill(box)
        }
      }
    }
  }
}

final class ReaderPdfCanvas: UIView {
  let book: ReaderPdfBook
  let frames: [CGRect]
  var measureOpeningTiles = false
  private var tiles: [TileKey: Tile] = [:]
  private var previousLevel: [Tile] = []
  private var resolution: CGFloat = 0
  private var marks: [Int: [ReaderPdfMark]] = [:]
  private var saved: [Int: [Ink]] = [:]
  private var speech: [Ink] = []
  private var selection: [Ink] = []

  private struct TileKey: Hashable {
    let page: Int
    let column: Int
    let row: Int
  }

  init(book: ReaderPdfBook, width: CGFloat) {
    self.book = book
    var y: CGFloat = 0
    frames = book.pages.map { page in
      let frame = CGRect(x: 0, y: y, width: width, height: width * page.size.height / page.size.width)
      y = frame.maxY + 8
      return frame
    }
    super.init(frame: CGRect(x: 0, y: 0, width: width, height: y - 8))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func transform(_ page: Int) -> CGAffineTransform {
    book.pages[page].placed(in: frames[page])
  }

  func page(at y: CGFloat) -> Int {
    var lo = 0, hi = frames.count - 1
    while lo < hi {
      let mid = (lo + hi) / 2
      if y < frames[mid].maxY { hi = mid } else { lo = mid + 1 }
    }
    return lo
  }

  func boxes(_ ranges: [ReaderPdfRange]) -> [CGRect] {
    ranges.flatMap { range in
      range.lines(in: book.document).map { $0.applying(transform(range.page)) }
    }
  }

  func setMarks(_ all: [ReaderPdfMark]) {
    marks.removeAll()
    for mark in all {
      for page in Set(mark.ranges.map(\.page)) { marks[page, default: []].append(mark) }
    }
    saved.removeAll()
    repaint()
  }

  func marked(_ page: Int, _ offset: Int) -> Bool {
    marks[page]?.contains { mark in
      mark.ranges.contains { $0.page == page && $0.start <= offset && offset < $0.end }
    } ?? false
  }

  func paint(sentence: [CGRect], word: [CGRect], sentenceColour: String, wordColour: String) {
    let background = UIColor(pdfHex: sentenceColour) ?? .clear
    let foreground = UIColor(pdfHex: wordColour) ?? .clear
    speech = sentence.map { Ink(box: $0, colour: background, style: .speech) }
      + word.map { Ink(box: $0, colour: foreground, style: .speech) }
    repaint()
  }

  func select(_ boxes: [CGRect]) {
    selection = boxes.map { Ink(box: $0, colour: tintColor.withAlphaComponent(0.28), style: .selection) }
    repaint()
  }

  private func repaint() {
    for (key, tile) in tiles { paint(tile, on: key.page) }
  }

  private func paint(_ tile: Tile, on index: Int) {
    if saved[index] == nil {
      var ink: [Ink] = []
      for mark in marks[index] ?? [] {
        guard let colour = UIColor(pdfHex: mark.colour) else { continue }
        let lines = boxes(mark.ranges.filter { $0.page == index })
        for (i, box) in lines.enumerated() {
          let note = mark.hasNote && index == mark.ranges.last?.page && i == lines.count - 1
          ink.append(Ink(box: box, colour: colour, style: note ? .note : .saved))
        }
      }
      saved[index] = ink
    }
    tile.ink = ((saved[index] ?? []) + speech + selection).filter { tile.frame.intersects($0.box) }
  }

  // Only visible tiles and a small scroll margin are live. While pinching
  // UIKit scales the previous level. Rasterize at the final zoom on release.
  func display(_ visible: CGRect, scale: CGFloat, zooming: Bool) {
    guard scale > 0, !visible.isEmpty else { return }
    let area = visible.insetBy(dx: -32 / scale, dy: -64 / scale).intersection(bounds)
    guard !area.isEmpty else { return }
    // A pinch from maximum to minimum zoom must not allocate an entire
    // page of maximum-resolution tiles before the fingers lift.
    if resolution == 0 || resolution > 2 * scale || (!zooming && resolution != scale) {
      for old in previousLevel { old.removeFromSuperview() }
      previousLevel.removeAll()
      for tile in tiles.values {
        tile.request?.cancel()
        if tile.image != nil && tile.frame.intersects(area) {
          // Keep the previous level behind the fresh tiles until they arrive.
          previousLevel.append(tile)
        } else { tile.removeFromSuperview() }
      }
      tiles.removeAll()
      resolution = scale
    }
    let step = 1024 / resolution
    var visibleKeys = Set<TileKey>()
    for index in page(at: area.minY)...page(at: area.maxY) {
      let page = frames[index]
      let clipped = page.intersection(area)
      guard !clipped.isEmpty else { continue }
      let top = Int((clipped.minY - page.minY) / step)
      let bottom = Int((clipped.maxY - page.minY) / step)
      for row in top...bottom {
        for column in Int(clipped.minX / step)...Int(clipped.maxX / step) {
          let key = TileKey(page: index, column: column, row: row)
          visibleKeys.insert(key)
          if tiles[key] != nil { continue }
          let frame = CGRect(x: CGFloat(column) * step, y: page.minY + CGFloat(row) * step,
                             width: step, height: step).intersection(page)
          if frame.isEmpty { continue }
          let tile = Tile(frame: frame)
          tiles[key] = tile
          addSubview(tile)
          paint(tile, on: index)
          render(tile, on: index)
        }
      }
    }
    for key in tiles.keys where !visibleKeys.contains(key) {
      guard let tile = tiles.removeValue(forKey: key) else { continue }
      tile.request?.cancel()
      tile.removeFromSuperview()
    }
  }

  private func render(_ tile: Tile, on index: Int) {
    let frame = tile.frame
    let pageFrame = frames[index]
    let factor = pageFrame.width / book.pages[index].size.width
    tile.request = Task { [weak self, weak tile, renderer = book.renderer, resolution] in
      let image = await renderer.draw(page: index, pageFrame: pageFrame, tile: frame,
                                      factor: factor, resolution: resolution)
      guard let self, let tile, !Task.isCancelled else { return }
      tile.original = image
      if measureOpeningTiles, image != nil { tile.imageAtMs = Date().timeIntervalSince1970 * 1000 }
      if tiles.values.allSatisfy({ $0.original != nil }) {
        for old in previousLevel { old.removeFromSuperview() }
        previousLevel.removeAll()
      }
    }
  }

  // Sample once on the first one-finger drag. Count only raster belonging to
  // the current scale in the unobscured viewport, including adjacent pages.
  func openingTiles(in viewport: CGRect) -> [String: Any] {
    let area = viewport.intersection(bounds)
    var event: [String: Any] = ["kind": "openingTiles", "complete": false]
    guard !area.isEmpty else { return event }
    var expected: CGFloat = 0, installed: CGFloat = 0
    var count = 0, lastImageAt: Double = 0
    var pages: [Int] = []
    for page in page(at: area.minY)...page(at: area.maxY) {
      let part = frames[page].intersection(area)
      if !part.isEmpty {
        pages.append(page)
        expected += part.width * part.height
      }
    }
    for tile in tiles.values {
      let part = tile.frame.intersection(area)
      guard !part.isEmpty, let at = tile.imageAtMs else { continue }
      count += 1
      installed += part.width * part.height
      lastImageAt = max(lastImageAt, at)
    }
    event["pages"] = pages
    event["images"] = count
    if expected > 0 && count > 0 && abs(expected - installed) < 0.001 {
      event["complete"] = true
      event["lastImageAtMs"] = lastImageAt
    }
    return event
  }
}
