import PDFKit

// The view and the extractor open separate PDFDocuments. Inspect a touched
// page once and keep just the source boundaries, never a copy of its text.
private final class ReaderPdfText {
  private static var key: UInt8 = 0
  private let breaks: [Int]
  let repaired: [(range: NSRange, bounds: CGRect)]
  let visible: [(range: NSRange, bounds: CGRect)]?

  private init(_ page: PDFPage) {
    let text = page.string ?? ""
    let analysis = PdfSpacing.analyze(page, text: text)
    breaks = analysis?.insertions?.compactMap { $0.text.contains(" ") ? $0.at : nil } ?? []
    let lines = ReaderPdfSource.visibleLines(on: page, text: text, origins: analysis?.origins ?? [])
    visible = lines
    // A verified one-unit ligature may be a space in PDFKit. Keep only
    // corrected words and their boxes so both halves and the glyph itself
    // resolve to the same original interval.
    if analysis?.alignedText != nil || analysis?.expansions != nil {
      let raw = text as NSString
      let aligned = NSMutableString(string: analysis?.alignedText ?? text)
      // A single letter suffices for word boundaries. Selection and
      // Reading expand the full spelling at the same original offset.
      for glyph in analysis?.expansions ?? [] {
        aligned.replaceCharacters(in: NSRange(location: glyph.at, length: 1), with: String(glyph.text.prefix(1)))
      }
      let range = NSRange(location: 0, length: raw.length)
      repaired = ReaderPdfRange.words.matches(in: aligned as String, range: range).compactMap { match in
        let span = match.range
        guard raw.substring(with: span) != aligned.substring(with: span),
              lines?.contains(where: { NSIntersectionRange($0.range, span) == span }) != false,
              let bounds = page.selection(for: span)?.bounds(for: page) else { return nil }
        return (span, bounds)
      }
    } else { repaired = [] }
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
    if let rect = ReaderPdfSource.correctedRect(span, in: split, pageSpace: true) {
      return rect.isEmpty ? [] : [rect]
    }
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
          let whole = text.rangeOfComposedCharacterSequences(for: NSUnionRange(first, last))
          result.append(ReaderPdfRange(page: index, start: whole.location, end: NSMaxRange(whole)))
        }
      }
    }
    return result
  }

  fileprivate static let words = try! NSRegularExpression(pattern: #"[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|\S"#)
  private static let tokens = try! NSRegularExpression(pattern: #"\S+"#)

  // characterIndex(at:) and characterBounds(at:) can count a surrogate pair
  // once. PDFSelection ranges, including the slices below, use NSString offsets.
  static func hit(on page: PDFPage, at point: CGPoint) -> (word: ReaderPdfRange, offset: Int)? {
    let info = ReaderPdfText.on(page)
    for candidate in info.repaired where candidate.bounds.contains(point) {
      guard let index = page.document?.index(for: page), let text = page.string as NSString? else { continue }
      let word = ReaderPdfRange(page: index, start: candidate.range.location, end: NSMaxRange(candidate.range))
      if let offset = word.offset(on: page, at: point, text: text) {
        return (info.word(word, at: offset), offset)
      }
    }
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
    // PDFKit treats some date expressions as one word. Keep the term
    // under the press without splitting contractions or possessives.
    let span = NSRange(location: word.start, length: word.end - word.start)
    let match = tokens.matches(in: text as String, range: span).first { NSLocationInRange(offset, $0.range) }
    guard let token = match?.range else { return nil }
    return (ReaderPdfRange(page: word.page, start: token.location, end: NSMaxRange(token)), offset)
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
    guard number >= 0, number < document.pageCount, let geometry = ReaderPdfPage(target) else { return nil }
    // The displayed top left may be a different crop corner after rotation.
    let origin = CGPoint.zero.applying(geometry.transform.inverted())
    var anchor = destination.point
    if anchor.x == kPDFDestinationUnspecifiedValue, anchor.y == kPDFDestinationUnspecifiedValue,
       let fit = geometry.fitAnchor(for: link, on: page, target: target, origin: origin) {
      return (number, fit)
    }
    if anchor.x == kPDFDestinationUnspecifiedValue { anchor.x = origin.x }
    if anchor.y == kPDFDestinationUnspecifiedValue { anchor.y = origin.y }
    return (number, anchor)
  }

  // PDFKit resolves the page for FitH, FitV and FitR but drops their
  // coordinates. Recover only an explicit destination of this same link.
  private func fitAnchor(for link: PDFAnnotation, on page: PDFPage, target: PDFPage, origin: CGPoint) -> CGPoint? {
    var annotations: CGPDFArrayRef?
    guard let dictionary = page.pageRef?.dictionary, let targetPage = target.pageRef?.dictionary,
          CGPDFDictionaryGetArray(dictionary, "Annots", &annotations), let annotations,
          CGPDFArrayGetCount(annotations) <= 2048 else { return nil }
    func number(_ array: CGPDFArrayRef, _ index: Int) -> CGFloat? {
      var value: CGFloat = 0
      return CGPDFArrayGetNumber(array, index, &value) && value.isFinite ? value : nil
    }
    func rectangle(_ array: CGPDFArrayRef, _ start: Int) -> CGRect? {
      guard let x = number(array, start), let y = number(array, start + 1),
            let right = number(array, start + 2), let top = number(array, start + 3),
            right > x, top > y else { return nil }
      return CGRect(x: x, y: y, width: right - x, height: top - y)
    }

    var match: CGPDFDictionaryRef?
    for i in 0..<CGPDFArrayGetCount(annotations) {
      var item: CGPDFDictionaryRef?, type: UnsafePointer<CChar>?, rect: CGPDFArrayRef?
      guard CGPDFArrayGetDictionary(annotations, i, &item), let item,
            CGPDFDictionaryGetName(item, "Subtype", &type), let type, String(cString: type) == "Link",
            CGPDFDictionaryGetArray(item, "Rect", &rect), let rect, rectangle(rect, 0) == link.bounds else { continue }
      if match != nil { return nil }
      match = item
    }
    guard let match else { return nil }
    // PDFKit can synthesize the other form of the link using a name.
    // Require the actual page dictionary in the original destination.
    func verified(_ item: CGPDFDictionaryRef, _ key: String) -> CGPDFArrayRef? {
      var array: CGPDFArrayRef?, referred: CGPDFDictionaryRef?
      guard CGPDFDictionaryGetArray(item, key, &array), let array,
            CGPDFArrayGetDictionary(array, 0, &referred), referred == targetPage else { return nil }
      return array
    }
    var action: CGPDFDictionaryRef?, dest: CGPDFArrayRef?, name: UnsafePointer<CChar>?
    if CGPDFDictionaryGetDictionary(match, "A", &action), let action {
      guard CGPDFDictionaryGetName(action, "S", &name), let name, String(cString: name) == "GoTo" else { return nil }
      dest = verified(action, "D")
    }
    guard let dest = dest ?? verified(match, "Dest"), CGPDFArrayGetName(dest, 1, &name), let name else { return nil }
    switch String(cString: name) {
    case "FitH", "FitBH": return number(dest, 2).map { CGPoint(x: origin.x, y: $0) }
    case "FitV", "FitBV": return number(dest, 2).map { CGPoint(x: $0, y: origin.y) }
    case "FitR":
      guard let rect = rectangle(dest, 2) else { return nil }
      return rect.applying(transform).origin.applying(transform.inverted())
    default: return nil
    }
  }
}

/// A PDF text stream can interleave its columns. Use PDFKit to identify the
/// two touched characters, then walk the intervening lines in visual order.
struct ReaderPdfOrder {
  private let pages: [Int: [ReaderPdfRange]]
  private let margins: [Int: [ReaderPdfRange]]
  private let ready: Bool

  init(_ lines: [ReaderPdfRange]? = nil, margins: [ReaderPdfRange] = []) {
    ready = lines != nil
    pages = Dictionary(grouping: lines ?? [], by: \.page)
    self.margins = Dictionary(grouping: margins, by: \.page)
  }

  func hit(on page: PDFPage, at point: CGPoint) -> (word: ReaderPdfRange, offset: Int)? {
    guard let hit = ReaderPdfRange.hit(on: page, at: point) else { return nil }
    if !ready {
      // Taps can be queued while the source loads. Defer subpixel
      // targets until the layout pass tells us which ones are printed.
      let span = NSRange(location: hit.offset, length: 1)
      guard let box = page.selection(for: span)?.bounds(for: page), min(box.width, box.height) >= 0.01 else { return nil }
      return hit
    }
    let word = hit.word
    let contains = { (line: ReaderPdfRange) in line.start <= hit.offset && hit.offset < line.end }
    guard let line = pages[word.page]?.first(where: contains) ?? margins[word.page]?.first(where: contains) else { return nil }
    return (ReaderPdfRange(page: word.page, start: max(word.start, line.start), end: min(word.end, line.end)), hit.offset)
  }

  // A drag ending in whitespace can return one raw PDFKit range across
  // the page. Only retain printed intervals, including deliberate margins.
  func ranges(of selection: PDFSelection) -> [ReaderPdfRange] {
    guard ready else { return [] }
    return ReaderPdfRange.ranges(of: selection).flatMap { raw in
      let lines = (pages[raw.page] ?? []) + (margins[raw.page] ?? [])
      return lines.compactMap { line -> ReaderPdfRange? in
        let start = max(raw.start, line.start), end = min(raw.end, line.end)
        return start < end ? ReaderPdfRange(page: raw.page, start: start, end: end) : nil
      }.sorted { $0.start < $1.start }
    }
  }

  private struct Endpoint {
    let page, line: Int
    let glyph: NSRange

    func precedes(_ other: Endpoint) -> Bool {
      (page, line, glyph.location) < (other.page, other.line, other.glyph.location)
    }
  }

  private func endpoint(_ index: Int, _ offset: Int, in document: PDFDocument) -> Endpoint? {
    guard let lines = pages[index],
          let line = lines.firstIndex(where: { $0.start <= offset && offset < $0.end }),
          let page = document.page(at: index), let text = page.string as NSString?,
          offset >= 0, offset < text.length else { return nil }
    var glyph = text.rangeOfComposedCharacterSequence(at: offset)
    // One printed ligature may map to several source letters. Only extend
    // within the line when the entire glyph rectangle is identical.
    if let rect = page.selection(for: glyph)?.bounds(for: page), !rect.isEmpty {
      while glyph.location > lines[line].start {
        let prior = text.rangeOfComposedCharacterSequence(at: glyph.location - 1)
        guard text.rangeOfCharacter(from: .controlCharacters, options: [], range: prior).location == NSNotFound,
              page.selection(for: prior)?.bounds(for: page) == rect else { break }
        glyph = NSUnionRange(prior, glyph)
      }
      while NSMaxRange(glyph) < min(lines[line].end, text.length) {
        let next = text.rangeOfComposedCharacterSequence(at: NSMaxRange(glyph))
        guard text.rangeOfCharacter(from: .controlCharacters, options: [], range: next).location == NSNotFound,
              page.selection(for: next)?.bounds(for: page) == rect else { break }
        glyph = NSUnionRange(glyph, next)
      }
    }
    return Endpoint(page: index, line: line, glyph: glyph)
  }

  func drag(from fixed: ReaderPdfRange, start: Bool, at anchor: CGPoint,
            to page: PDFPage, at point: CGPoint, in document: PDFDocument, pressing: Bool = false) -> [ReaderPdfRange] {
    guard let source = document.page(at: fixed.page) else { return [] }
    let offset = start ? fixed.start : fixed.end - 1
    let hit = hit(on: page, at: point)
    var destination = hit.flatMap { endpoint($0.word.page, $0.offset, in: document) }
    var pin = endpoint(fixed.page, offset, in: document)
    if pin == nil || destination == nil {
      guard let native = document.selection(from: source, at: anchor, to: page, at: point) else { return [] }
      let ranges = ranges(of: native)
      // A deliberate selection in a running header must remain selectable.
      guard let pin, let first = ranges.first, let last = ranges.last else { return ranges }
      let leading = first.page != fixed.page ||
        (last.page == fixed.page && abs(first.start - offset) > abs(last.end - 1 - offset))
      let index = leading ? first.page : last.page
      let boundary = leading ? first.start : last.end - 1
      guard let other = endpoint(index, boundary, in: document) else { return ranges }
      destination = other
      // Between words PDFKit returns an insertion boundary. When column
      // order reverses the interval, the selected side reverses too.
      if pin.page == index, pin.line != other.line, pin.precedes(other) == leading,
         let lines = pages[index] {
        let line = lines[other.line]
        var next = leading ? other.glyph.location - 1 : NSMaxRange(other.glyph)
        if next < line.start, other.line > 0 { next = lines[other.line - 1].end - 1 }
        else if next >= line.end, other.line + 1 < lines.count { next = lines[other.line + 1].start }
        destination = endpoint(index, next, in: document) ?? other
      }
    }
    guard let target = destination, let original = pin else { return [] }
    // A press moving up the screen can be moving forward into the
    // second column. A handle drag always keeps its opposite end fixed.
    if pressing, original.line != target.line || original.page != target.page {
      let offset = original.precedes(target) ? fixed.start : fixed.end - 1
      pin = endpoint(fixed.page, offset, in: document)
    }
    return ordered(pin ?? original, target)
  }

  private func ordered(_ a: Endpoint, _ b: Endpoint) -> [ReaderPdfRange] {
    let (first, last) = a.precedes(b) ? (a, b) : (b, a)
    var result: [ReaderPdfRange] = []
    for page in first.page...last.page {
      guard let lines = pages[page], !lines.isEmpty else { continue }
      let from = page == first.page ? first.line : 0
      let to = page == last.page ? last.line : lines.count - 1
      for i in from...to {
        let start = page == first.page && i == from ? first.glyph.location : lines[i].start
        let end = page == last.page && i == to ? NSMaxRange(last.glyph) : lines[i].end
        if end > start { result.append(ReaderPdfRange(page: page, start: start, end: end)) }
      }
    }
    return result
  }
}
