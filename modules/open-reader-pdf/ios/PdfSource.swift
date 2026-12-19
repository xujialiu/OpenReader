import CryptoKit
import Foundation
import PDFKit

/// The module runs these calls on one queue. Each opens its own PDFDocument,
/// independent of the displayed pages and their transient selections.
enum ReaderPdfSource {
  static let queue = DispatchQueue(label: "openreader.pdf", qos: .userInitiated)

  private enum Failure: String, LocalizedError {
    case open = "This PDF could not be opened."
    case locked = "This PDF requires a password."
    case restricted = "This PDF does not allow text extraction."
    case read = "This PDF could not be read."

    var errorDescription: String? { rawValue }
  }

  private static func open(_ uri: String) throws -> PDFDocument {
    guard let url = URL(string: uri), url.isFileURL, let document = PDFDocument(url: url) else {
      throw Failure.open
    }
    guard !document.isLocked else { throw Failure.locked }
    guard document.allowsCopying else { throw Failure.restricted }
    guard document.pageCount > 0 else { throw Failure.open }
    return document
  }

  static func inspect(_ uri: String) throws -> String {
    guard let url = try open(uri).documentURL else { throw Failure.open }
    do {
      let file = try FileHandle(forReadingFrom: url)
      defer { try? file.close() }
      var hash = SHA256()
      hash.update(data: Data("openreader-pdf-v1\n".utf8))
      while let bytes = try autoreleasepool(invoking: { try file.read(upToCount: 256 * 1024) }), !bytes.isEmpty {
        hash.update(data: bytes)
      }
      return "sha256:" + hash.finalize().map { String(format: "%02x", $0) }.joined()
    } catch {
      throw Failure.read
    }
  }

  private struct Source: Encodable {
    let pages: [Page]
    let outline: [Entry]
    let language: String?
  }

  private struct Entry: Encodable {
    let title: String
    let page, depth: Int
    let y: CGFloat?
  }

  private struct Page: Encodable {
    let text, label: String
    let width, height: CGFloat
    let lines: [Line]
  }

  private struct Line: Encodable {
    let start, end: Int
    let x, y, width, height: CGFloat

    init(_ start: Int, _ end: Int, _ bounds: CGRect) {
      self.start = start
      self.end = end
      x = bounds.minX
      y = bounds.minY
      width = bounds.width
      height = bounds.height
    }
  }

  static func extract(_ uri: String) throws -> String {
    let document = try open(uri)
    let pages = try (0..<document.pageCount).map { index in
      try autoreleasepool {
        guard let page = document.page(at: index) else { throw Failure.read }
        let crop = Crop(page)
        let text = page.string ?? ""
        let range = NSRange(location: 0, length: text.utf16.count)
        return Page(text: text, label: page.label ?? String(index + 1),
                    width: crop.size.width, height: crop.size.height,
                    lines: lines(on: page, crop: crop, text: text, range: range))
      }
    }
    let source = Source(pages: pages, outline: outline(document), language: language(document))
    guard let data = try? JSONEncoder().encode(source) else { throw Failure.read }
    return String(decoding: data, as: UTF8.self)
  }

  /// PDFKit returns unrotated page coordinates. The layout uses points from
  /// the top left of the rotated crop box, independent of view magnification.
  private struct Crop {
    let size: CGSize
    let transform: CGAffineTransform

    init(_ page: PDFPage) {
      let rotation = page.transform(for: .cropBox)
      let box = page.bounds(for: .cropBox).applying(rotation)
      size = box.size
      transform = rotation.concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: -box.minX, ty: box.maxY))
    }
  }

  private static func language(_ document: PDFDocument) -> String? {
    var value: CGPDFStringRef?
    guard let catalog = document.documentRef?.catalog,
          CGPDFDictionaryGetString(catalog, "Lang", &value), let value,
          let language = CGPDFStringCopyTextString(value) as String? else { return nil }
    return language.isEmpty ? nil : language
  }

  private static func outline(_ document: PDFDocument) -> [Entry] {
    guard let root = document.outlineRoot else { return [] }
    var entries: [Entry] = []
    var pending = [(root, -1)]
    while let (item, depth) = pending.popLast() {
      for i in (0..<item.numberOfChildren).reversed() {
        if let child = item.child(at: i) { pending.append((child, depth + 1)) }
      }
      // destination also resolves local GoTo actions. Skip external links.
      guard depth >= 0, let title = item.label?.trimmingCharacters(in: .whitespacesAndNewlines),
            !title.isEmpty, let destination = item.destination, let page = destination.page else { continue }
      let index = document.index(for: page)
      guard (0..<document.pageCount).contains(index) else { continue }
      let crop = Crop(page)
      let y = destination.point.applying(crop.transform).y
      entries.append(Entry(title: title, page: index, depth: depth, y: y >= 0 && y <= crop.size.height ? y : nil))
    }
    return entries
  }

  private static let words = try! NSRegularExpression(pattern: #"\S+"#)

  private static func lines(on page: PDFPage, crop: Crop, text: String, range: NSRange) -> [Line] {
    guard range.length > 0, let selection = page.selection(for: range) else { return [] }
    var result: [Line] = []
    for line in selection.selectionsByLine() {
      for i in 0..<line.numberOfTextRanges(on: page) {
        let part = NSIntersectionRange(range, line.range(at: i, on: page))
        guard part.length > 0 else { continue }
        var start = 0, end = 0
        var bounds = CGRect.null
        // characterBounds(at:) can drift after inserted newlines and ligatures.
        // Range selections use the same UTF-16 offsets as PDFPage.string.
        for match in words.matches(in: text, range: part) {
          guard let word = page.selection(for: match.range) else { continue }
          let box = word.bounds(for: page).applying(crop.transform)
          guard !box.isEmpty, !box.isInfinite else { continue }
          // PDFKit can turn a whole column gutter into one space in a single
          // line. Measure either direction from the last run of visible text.
          let gap = max(box.minX - bounds.maxX, bounds.minX - box.maxX)
          if !bounds.isNull && gap > max(bounds.height, box.height) {
            result.append(Line(start, end, bounds))
            bounds = .null
          }
          if bounds.isNull { start = match.range.location }
          end = NSMaxRange(match.range)
          bounds = bounds.union(box)
        }
        if !bounds.isNull { result.append(Line(start, end, bounds)) }
      }
    }
    return result
  }
}
