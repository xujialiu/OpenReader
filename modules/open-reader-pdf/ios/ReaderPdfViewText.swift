import PDFKit

// The view and the extractor open separate PDFDocuments. Inspect a touched
// page once and keep just the source boundaries, never a copy of its text.
private final class ReaderPdfText {
  private static var key: UInt8 = 0
  private let breaks: [Int]
  let visible: [(range: NSRange, bounds: CGRect)]?

  private init(_ page: PDFPage) {
    let text = page.string ?? ""
    let analysis = PdfSpacing.analyze(page, text: text)
    breaks = analysis?.insertions?.compactMap { $0.text.contains(" ") ? $0.at : nil } ?? []
    visible = ReaderPdfSource.visibleLines(on: page, text: text, origins: analysis?.origins ?? [])
  }

  static func on(_ page: PDFPage) -> ReaderPdfText {
    if let saved = objc_getAssociatedObject(page, &key) as? ReaderPdfText { return saved }
    let result = ReaderPdfText(page)
    objc_setAssociatedObject(page, &key, result, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return result
  }

  func word(_ native: ReaderPdfRange, at offset: Int) -> ReaderPdfRange {
    var start = native.start, end = native.end
    for gap in breaks where start < gap && gap < end {
      if gap <= offset { start = gap } else { end = gap }
    }
    return ReaderPdfRange(page: native.page, start: start, end: end)
  }

  func retained(_ span: NSRange) -> [NSRange] {
    guard let visible else { return [span] }
    return visible.compactMap { line in
      let part = NSIntersectionRange(span, line.range)
      return part.length > 0 ? part : nil
    }
  }
}

struct ReaderPdfRange: Decodable, Equatable {
  let page: Int
  let start: Int
  let end: Int

  var event: [String: Int] { ["page": page, "start": start, "end": end] }

  func axis(in document: PDFDocument) -> ReaderPdfSource.Axis {
    guard page >= 0, page < document.pageCount, let source = document.page(at: page) else { return .right }
    return ReaderPdfSource.axis(on: source, start: start, end: end)
  }

  func selection(in document: PDFDocument) -> PDFSelection? {
    guard page >= 0, page < document.pageCount, let source = document.page(at: page),
          start >= 0, end > start, end <= source.numberOfCharacters else { return nil }
    return source.selection(for: NSRange(location: start, length: end - start))
  }

  func lines(in document: PDFDocument) -> [CGRect] {
    guard let selection = selection(in: document), let source = document.page(at: page) else { return [] }
    let span = NSRange(location: start, length: end - start)
    let split = ReaderPdfSource.splitLines(on: source)
    return selection.selectionsByLine().flatMap { native -> [CGRect] in
      if !split.isEmpty, native.numberOfTextRanges(on: source) == 1 {
        let part = NSIntersectionRange(native.range(at: 0, on: source), span)
        let corrected = split.compactMap { $0.rect(part)?.applying($0.transform.inverted()) }
        if !corrected.isEmpty { return corrected }
      }
      let box = native.bounds(for: source)
      return box.isEmpty ? [] : [box]
    }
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
        for part in ReaderPdfText.on(page).retained(range) {
          // PDFKit can include the newline after a word in its range.
          let first = text.rangeOfCharacter(from: .whitespacesAndNewlines.inverted, options: [], range: part)
          guard first.location != NSNotFound else { continue }
          let last = text.rangeOfCharacter(from: .whitespacesAndNewlines.inverted, options: .backwards, range: part)
          result.append(ReaderPdfRange(page: index, start: first.location, end: NSMaxRange(last)))
        }
      }
    }
    return result
  }

  private static let words = try! NSRegularExpression(pattern: #"[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|\S"#)

  // characterIndex(at:) and characterBounds(at:) can count a surrogate pair
  // once. PDFSelection ranges, including the slices below, use NSString offsets.
  static func hit(on page: PDFPage, at point: CGPoint) -> (word: ReaderPdfRange, offset: Int)? {
    let info = ReaderPdfText.on(page)
    if let (word, offset) = nativeHit(on: page, at: point) {
      return (info.word(word, at: offset), offset)
    }
    // PDFKit can prefer an invisible word over a printed one underneath.
    // Require a real character box in a retained line at the same point.
    guard let visible = info.visible, let text = page.string as NSString?,
          let index = page.document?.index(for: page) else { return nil }
    for line in visible where line.bounds.contains(point) {
      for match in words.matches(in: text as String, range: line.range) {
        guard page.selection(for: match.range)?.bounds(for: page).contains(point) == true else { continue }
        let word = ReaderPdfRange(page: index, start: match.range.location, end: NSMaxRange(match.range))
        if let offset = word.offset(on: page, at: point, text: text) {
          return (info.word(word, at: offset), offset)
        }
      }
    }
    return nil
  }

  private static func nativeHit(on page: PDFPage, at point: CGPoint) -> (ReaderPdfRange, Int)? {
    let split = ReaderPdfSource.splitLines(on: page)
    for line in split {
      guard let offset = line.offset(at: point), let text = page.string,
            let index = page.document?.index(for: page) else { continue }
      let match = words.matches(in: text, range: line.range).first { NSLocationInRange(offset, $0.range) }
      guard let range = match?.range else { return nil }
      return (ReaderPdfRange(page: index, start: range.location, end: NSMaxRange(range)), offset)
    }
    guard let selection = page.selectionForWord(at: point),
          let word = ranges(of: selection).first, let text = page.string as NSString?,
          !split.contains(where: { NSLocationInRange(word.start, $0.range) }) else { return nil }
    guard let offset = word.offset(on: page, at: point, text: text) else { return nil }
    return (word, offset)
  }

  private func offset(on page: PDFPage, at point: CGPoint, text: NSString) -> Int? {
    var offset = start
    while offset < end {
      let character = text.rangeOfComposedCharacterSequence(at: offset)
      if let box = page.selection(for: character)?.bounds(for: page), box.contains(point) {
        return offset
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

  func drag(from fixed: ReaderPdfRange, start: Bool, at anchor: CGPoint,
            to page: PDFPage, at point: CGPoint, in document: PDFDocument) -> [ReaderPdfRange] {
    guard let source = document.page(at: fixed.page) else { return [] }
    // A native drag across the tab can report the separator for either
    // endpoint. Use the fixed source character and the actual point hit.
    let offset = start ? fixed.start : fixed.end - 1
    let target = ReaderPdfSource.splitLines(on: page)
    if ReaderPdfSource.splitLines(on: source).contains(where: { NSLocationInRange(offset, $0.range) }) ||
        target.contains(where: { $0.offset(at: point) != nil }),
       let hit = ReaderPdfRange.hit(on: page, at: point),
       let from = source.string as NSString?, let to = page.string as NSString?,
       offset >= 0, offset < from.length, hit.offset < to.length,
       pages[fixed.page]?.contains(where: { $0.start <= offset && offset < $0.end }) == true,
       pages[hit.word.page]?.contains(where: { $0.start <= hit.offset && hit.offset < $0.end }) == true {
      let a = from.rangeOfComposedCharacterSequence(at: offset)
      let b = to.rangeOfComposedCharacterSequence(at: hit.offset)
      let left = ReaderPdfRange(page: fixed.page, start: a.location, end: NSMaxRange(a))
      let right = ReaderPdfRange(page: hit.word.page, start: b.location, end: NSMaxRange(b))
      if left.page == right.page {
        return selection([ReaderPdfRange(page: left.page, start: min(left.start, right.start),
                                         end: max(left.end, right.end))], in: document)
      }
      return selection(left.page < right.page ? [left, right] : [right, left], in: document)
    }
    guard let native = document.selection(from: source, at: anchor, to: page, at: point) else { return [] }
    return selection(ReaderPdfRange.ranges(of: native), in: document)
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
