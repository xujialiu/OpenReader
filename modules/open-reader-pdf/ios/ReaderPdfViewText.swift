import PDFKit

struct ReaderPdfRange: Decodable, Equatable {
  let page: Int
  let start: Int
  let end: Int

  var event: [String: Int] { ["page": page, "start": start, "end": end] }

  func selection(in document: PDFDocument) -> PDFSelection? {
    guard page >= 0, page < document.pageCount, let source = document.page(at: page),
          start >= 0, end > start, end <= source.numberOfCharacters else { return nil }
    return source.selection(for: NSRange(location: start, length: end - start))
  }

  func lines(in document: PDFDocument) -> [CGRect] {
    guard let selection = selection(in: document), let source = document.page(at: page) else { return [] }
    return selection.selectionsByLine().map { $0.bounds(for: source) }.filter { !$0.isEmpty }
  }

  // Keep every native text range. A selection can contain gaps, including
  // other text at the same height in an adjacent column.
  static func ranges(of selection: PDFSelection) -> [ReaderPdfRange] {
    var result: [ReaderPdfRange] = []
    for page in selection.pages {
      guard let index = page.document?.index(for: page) else { continue }
      let text = (page.string ?? "") as NSString
      for i in 0..<selection.numberOfTextRanges(on: page) {
        let range = selection.range(at: i, on: page)
        guard range.location < text.length, range.length <= text.length - range.location else { continue }
        // PDFKit can include the newline after a word in its range.
        let first = text.rangeOfCharacter(from: .whitespacesAndNewlines.inverted, options: [], range: range)
        guard first.location != NSNotFound else { continue }
        let last = text.rangeOfCharacter(from: .whitespacesAndNewlines.inverted, options: .backwards, range: range)
        result.append(ReaderPdfRange(page: index, start: first.location, end: NSMaxRange(last)))
      }
    }
    return result
  }

  // characterIndex(at:) and characterBounds(at:) can count a surrogate pair
  // once. PDFSelection ranges, including the slices below, use NSString offsets.
  static func hit(on page: PDFPage, at point: CGPoint) -> (word: ReaderPdfRange, offset: Int)? {
    guard let selection = page.selectionForWord(at: point),
          let word = ranges(of: selection).first, let text = page.string as NSString? else { return nil }
    var offset = word.start
    while offset < word.end {
      let character = text.rangeOfComposedCharacterSequence(at: offset)
      if let box = page.selection(for: character)?.bounds(for: page), box.contains(point) {
        return (word, offset)
      }
      offset = NSMaxRange(character)
    }
    return nil
  }
}

// Layout is in the scroll view's unzoomed canvas. PDFPage.draw already
// accounts for the crop and rotation. Apply that same transform to text
// and link geometry, then flip the vertical axis for UIKit.
struct ReaderPdfPage {
  let size: CGSize
  let transform: CGAffineTransform

  init?(_ page: PDFPage) {
    let crop = page.bounds(for: .cropBox)
    let rotation = page.transform(for: .cropBox)
    size = crop.applying(rotation).size
    guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0,
          (size.height / size.width).isFinite else { return nil }
    transform = rotation.concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: size.height))
  }

  func placed(in frame: CGRect) -> CGAffineTransform {
    let scale = frame.width / size.width
    return transform.concatenating(CGAffineTransform(a: scale, b: 0, c: 0, d: scale, tx: frame.minX, ty: frame.minY))
  }

  // Read the destination, never execute the annotation's action chain.
  // The subtype key is "/Link", whereas PDFAnnotation.type returns "Link".
  static func localLink(on page: PDFPage, at point: CGPoint) -> (page: Int, point: CGPoint)? {
    guard let document = page.document, let link = page.annotation(at: point),
          link.value(forAnnotationKey: .subtype) as? String == PDFAnnotationSubtype.link.rawValue,
          let destination = (link.action as? PDFActionGoTo)?.destination ?? link.destination,
          let target = destination.page, target.document === document else { return nil }
    let number = document.index(for: target)
    guard number >= 0, number < document.pageCount else { return nil }
    let crop = target.bounds(for: .cropBox)
    var anchor = destination.point
    if anchor.x == kPDFDestinationUnspecifiedValue { anchor.x = crop.minX }
    if anchor.y == kPDFDestinationUnspecifiedValue { anchor.y = crop.maxY }
    return (number, anchor)
  }
}

/// A PDF text stream can interleave its columns. Use PDFKit to identify the
/// two touched characters, then walk the intervening lines in visual order.
struct ReaderPdfOrder {
  private let pages: [Int: [ReaderPdfRange]]

  init(_ lines: [ReaderPdfRange] = []) {
    pages = Dictionary(grouping: lines, by: \.page)
  }

  func selection(_ native: [ReaderPdfRange], in document: PDFDocument) -> [ReaderPdfRange] {
    guard let first = native.first, let last = native.last,
          first.page <= last.page, last.page < document.pageCount,
          let startLines = pages[first.page], let endLines = pages[last.page],
          let startIndex = startLines.firstIndex(where: { $0.start <= first.start && first.start < $0.end }),
          let endIndex = endLines.firstIndex(where: { $0.start < last.end && last.end <= $0.end }) else {
      // A deliberate selection in a running header must remain selectable.
      return native
    }
    var lower = startIndex
    var upper = endIndex
    var start = first.start
    var end = last.end
    if first.page == last.page {
      if lower == upper { return native }
      if lower > upper {
        guard let text = document.page(at: first.page)?.string as NSString?,
              end <= text.length, start < text.length else { return native }
        swap(&lower, &upper)
        // PDFKit included the two endpoints in the opposite direction.
        let left = text.rangeOfComposedCharacterSequence(at: end - 1)
        let right = text.rangeOfComposedCharacterSequence(at: start)
        start = left.location
        end = NSMaxRange(right)
      }
    }
    var result: [ReaderPdfRange] = []
    for page in first.page...last.page {
      guard let lines = pages[page], !lines.isEmpty else { continue }
      let from = page == first.page ? lower : 0
      let to = page == last.page ? upper : lines.count - 1
      for i in from...to {
        let line = lines[i]
        let a = page == first.page && i == lower ? start : line.start
        let b = page == last.page && i == upper ? end : line.end
        if b > a { result.append(ReaderPdfRange(page: page, start: a, end: b)) }
      }
    }
    return result
  }
}
