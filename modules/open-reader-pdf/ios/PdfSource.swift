import CoreText
import CryptoKit
import Foundation
import PDFKit

/// Inspection, extraction and Share requests run serially, independently of
/// the displayed pages and Cover. A large extraction owns its worker documents.
enum ReaderPdfSource {
  static let queue = DispatchQueue(label: "openreader.pdf", qos: .userInitiated)

  private enum Failure: String, LocalizedError {
    case open = "This PDF could not be opened."
    case locked = "This PDF requires a password."
    case restricted = "This PDF does not allow text extraction."
    case read = "This PDF could not be read."
    case commenting = "This PDF does not allow highlights or notes."
    case mark = "A saved highlight could not be matched to this PDF."
    case write = "A separate copy of this PDF could not be saved."

    var errorDescription: String? { rawValue }
  }

  static func open(_ uri: String) throws -> PDFDocument {
    guard let url = URL(string: uri), url.isFileURL, let document = PDFDocument(url: url) else {
      throw Failure.open
    }
    guard !document.isLocked else { throw Failure.locked }
    guard document.allowsCopying else { throw Failure.restricted }
    guard document.pageCount > 0 else { throw Failure.open }
    return document
  }

  private static func identityDigest() -> SHA256 {
    var hash = SHA256()
    hash.update(data: Data("openreader-pdf-v1\n".utf8))
    return hash
  }

  private static func finishIdentity(_ hash: SHA256) -> String {
    "sha256:" + hash.finalize().map { String(format: "%02x", $0) }.joined()
  }

  static func identity(_ snapshot: Data) -> String {
    var hash = identityDigest()
    hash.update(data: snapshot)
    return finishIdentity(hash)
  }

  static func inspect(_ uri: String) throws -> String {
    guard let url = try open(uri).documentURL else { throw Failure.open }
    do {
      let file = try FileHandle(forReadingFrom: url)
      defer { try? file.close() }
      var hash = identityDigest()
      while let bytes = try autoreleasepool(invoking: { try file.read(upToCount: 256 * 1024) }), !bytes.isEmpty {
        hash.update(data: bytes)
      }
      return finishIdentity(hash)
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
    let x, y: CGFloat?
  }

  private struct Page: Encodable {
    let text, label: String
    let originalText: String?
    let width, height: CGFloat
    let pdfTransform: [CGFloat]
    let textRotation: Int?
    let lines: [Line]
    let insertions: [PdfInsertion]?
    let expansions: [PdfInsertion]?
    let allTextClipped: Bool?
    let clippedLines: [Line]?
  }

  private struct Citation: Encodable {
    let start, end: Int
  }

  private struct Line: Encodable {
    var taggedObject: Bool?
    var citations: [Citation]?
    let start, end: Int
    let x, y, width, height: CGFloat
    var bounds: CGRect { CGRect(x: x, y: y, width: width, height: height) }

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
    String(decoding: try extractData(uri), as: UTF8.self)
  }

  static func extractData(_ uri: String) throws -> Data {
    let document = try open(uri)
    let source = try batchedSource(document) ?? Source(
      pages: readPages(document, range: 0..<document.pageCount, regions: PdfTaggedRegions.read(document.documentRef)),
      outline: outline(document), language: language(document))
    guard let data = try? JSONEncoder().encode(source) else { throw Failure.read }
    return data
  }

  private static func readPages(_ document: PDFDocument, range: Range<Int>,
                                regions: [Int: [PdfTaggedRegion]]) throws -> [Page] {
    try range.map { index in
      try autoreleasepool {
        guard let page = document.page(at: index) else { throw Failure.read }
        let crop = Crop(page)
        let text = page.string ?? ""
        let range = NSRange(location: 0, length: text.utf16.count)
        let analysis = PdfSpacing.analyze(page, text: text)
        let measured = readingLines(on: page, crop: crop, text: text, range: range, origins: analysis?.origins ?? [])
        var lines = measured.lines
        if let regions = regions[index] {
          let displayed = CGRect(origin: .zero, size: crop.size)
          let boxes = regions.compactMap { $0.displayed(in: displayed, transform: crop.transform) }
          for i in lines.indices {
            // Preserve a mixed line that extends outside the printed object.
            // PDFKit's typographic rectangle can overhang a glyph slightly.
            let rect = lines[i].bounds
            if !rect.isEmpty && boxes.contains(where: { $0.insetBy(dx: -1, dy: -1).contains(rect) }) {
              lines[i].taggedObject = true
            }
          }
        }
        return Page(text: analysis?.alignedText ?? text, label: page.label ?? String(index + 1),
                    originalText: analysis?.alignedText == nil ? nil : text,
                    width: crop.size.width, height: crop.size.height,
                    pdfTransform: [crop.transform.a, crop.transform.b, crop.transform.c, crop.transform.d, crop.transform.tx, crop.transform.ty],
                    textRotation: textRotation(on: page, crop: crop, text: text, lines: measured.lines),
                    lines: lines, insertions: analysis?.insertions, expansions: analysis?.expansions,
                    allTextClipped: measured.allTextClipped ? true : nil,
                    clippedLines: measured.clippedLines.isEmpty ? nil : measured.clippedLines)
      }
    }
  }

  // PDFKit retains decoded page layouts on their document. A new document
  // per chunk bounds that working set. Both workers read the same immutable
  // bytes, and each PDFKit object stays on the thread that opened it.
  private static let pageBudget = 192

  // Each concurrentPerform iteration writes only its own batch. Its caller
  // reads the results after every iteration has returned.
  private final class PageBatch: @unchecked Sendable {
    let range: Range<Int>
    var pages: [Page]?
    init(_ range: Range<Int>) { self.range = range }
  }

  private static func batchedSource(_ original: PDFDocument) -> Source? {
    let count = original.pageCount
    guard count >= pageBudget, let url = original.documentURL,
          let bytes = snapshot(url), let metadata = PDFDocument(data: bytes),
          !metadata.isLocked, metadata.allowsCopying, metadata.pageCount == count else { return nil }
    let regions = PdfTaggedRegions.read(metadata.documentRef)
    let system = ProcessInfo.processInfo
    let conservePower = system.isLowPowerModeEnabled || system.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    // Only add workers when each has enough pages to amortize opening PDFKit
    // documents. Share the same decoded-page budget and leave cores for the UI.
    let workers = conservePower ? 2 : min(4, count / 96, max(2, system.activeProcessorCount - 2))
    let chunkSize = pageBudget / workers
    let batches = (0..<workers).map { worker in
      PageBatch((worker * count / workers)..<((worker + 1) * count / workers))
    }
    DispatchQueue.concurrentPerform(iterations: batches.count) { i in
      let batch = batches[i]
      var pages: [Page] = []
      for start in stride(from: batch.range.lowerBound, to: batch.range.upperBound, by: chunkSize) {
        let end = min(start + chunkSize, batch.range.upperBound)
        let chunk: [Page]? = autoreleasepool {
          guard let document = PDFDocument(data: bytes), !document.isLocked,
                document.allowsCopying, document.pageCount == count else { return nil }
          return try? readPages(document, range: start..<end, regions: regions)
        }
        guard let chunk else { return }
        pages.append(contentsOf: chunk)
      }
      batch.pages = pages
    }
    var ordered: [Page] = []
    ordered.reserveCapacity(count)
    for batch in batches {
      guard let pages = batch.pages else { return nil }
      ordered.append(contentsOf: pages)
    }
    return Source(pages: ordered, outline: outline(metadata), language: language(metadata))
  }

  // Cap the extra input allocation for large scans. A short read, growing
  // file or unavailable snapshot falls back to the already opened document.
  private static func snapshot(_ url: URL) -> Data? {
    do {
      let file = try FileHandle(forReadingFrom: url)
      defer { try? file.close() }
      let size = try file.seekToEnd()
      guard size > 0, size <= 96 * 1024 * 1024 else { return nil }
      try file.seek(toOffset: 0)
      guard let bytes = try file.read(upToCount: Int(size) + 1), bytes.count == size else { return nil }
      return bytes
    } catch { return nil }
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

  private static let english = try! NSRegularExpression(pattern: #"[A-Za-z]{2,}"#)

  // /Rotate also occurs on landscape pages whose text is already upright.
  // Measure separated letters in original UTF-16 ranges after applying the
  // displayed crop transform. A mixed page has no single reading direction.
  private static func textRotation(on page: PDFPage, crop: Crop, text: String, lines: [Line]) -> Int? {
    func center(_ index: Int) -> CGPoint? {
      guard let box = page.selection(for: NSRange(location: index, length: 1))?.bounds(for: page),
            !box.isEmpty, !box.isInfinite else { return nil }
      return CGPoint(x: box.midX, y: box.midY).applying(crop.transform)
    }
    var angle: Int?
    var count = 0
    for line in lines where line.end - line.start >= 10 {
      let range = NSRange(location: line.start, length: line.end - line.start)
      let words = english.matches(in: text, range: range)
      guard words.count >= 2, words.reduce(0, { $0 + $1.range.length }) >= 8,
            let first = words.first, let last = words.last else { continue }
      guard let start = center(first.range.location), let end = center(NSMaxRange(last.range) - 1) else { return nil }
      let dx = end.x - start.x, dy = end.y - start.y
      guard max(abs(dx), abs(dy)) > max(line.width, line.height) * 0.5 else { return nil }
      let direction: Int
      if abs(dy) > abs(dx) * 5 { direction = dy > 0 ? 90 : 270 }
      else if -dx > abs(dy) * 5 { direction = 180 }
      else { return nil }
      if let angle, angle != direction { return nil }
      angle = direction
      count += 1
    }
    return count >= 2 ? angle : nil
  }

  private static func outline(_ document: PDFDocument) -> [Entry] {
    guard let root = document.outlineRoot else { return [] }
    // A fixed-width title can end in NULs that survive whitespace trimming.
    let padding = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\0"))
    func dictionary(_ parent: CGPDFDictionaryRef?, _ key: String) -> CGPDFDictionaryRef? {
      var result: CGPDFDictionaryRef?
      guard let parent, CGPDFDictionaryGetDictionary(parent, key, &result) else { return nil }
      return result
    }
    var entries: [Entry] = []
    var pending = [(root, -1, dictionary(document.documentRef?.catalog, "Outlines"))]
    while let (item, depth, bookmark) = pending.popLast() {
      // Match siblings before omitting any parents without a local destination.
      var siblings: [CGPDFDictionaryRef] = []
      var next = dictionary(bookmark, "First")
      while let child = next, siblings.count < item.numberOfChildren {
        siblings.append(child)
        next = dictionary(child, "Next")
      }
      let paired = next == nil && siblings.count == item.numberOfChildren
      for i in (0..<item.numberOfChildren).reversed() {
        guard let child = item.child(at: i) else { continue }
        var rawTitle: CGPDFStringRef?
        let matches = paired && CGPDFDictionaryGetString(siblings[i], "Title", &rawTitle) &&
          rawTitle.flatMap { CGPDFStringCopyTextString($0) as String? } == child.label
        pending.append((child, depth + 1, matches ? siblings[i] : nil))
      }
      // destination also resolves local GoTo actions. Skip external links.
      guard depth >= 0, let title = item.label?.trimmingCharacters(in: padding),
            !title.isEmpty, let destination = item.destination, let page = destination.page else { continue }
      let index = document.index(for: page)
      guard (0..<document.pageCount).contains(index) else { continue }
      let crop = Crop(page)
      var point = destination.point
      if point.x == kPDFDestinationUnspecifiedValue, point.y == kPDFDestinationUnspecifiedValue,
         let bookmark, let target = page.pageRef?.dictionary,
         let fit = ReaderPdfDestination.fitPoint(bookmark, target: target, transform: crop.transform) {
        point = fit
      }
      // A quarter turn puts the height from a FitH bookmark on the
      // horizontal axis. Keep both displayed coordinates independently.
      let displayed = point.applying(crop.transform)
      entries.append(Entry(title: title, page: index, depth: depth,
                           x: (0...crop.size.width).contains(displayed.x) ? displayed.x : nil,
                           y: (0...crop.size.height).contains(displayed.y) ? displayed.y : nil))
    }
    return entries
  }

  private static let marker = try! NSRegularExpression(pattern: #"(?<=[\p{L});])\d{1,3}(?:[,–-]\d{1,3})*(?!\d)"#)
  private static let joinedRange = try! NSRegularExpression(
    pattern: #"(?:(?:\p{L}{2}|\))[.,;:] ?)([1-9]\d{0,2}(?:,[1-9]\d{0,2})*\p{L}[1-9]\d{0,2}(?:[,\p{L}][1-9]\d{0,2})*)(?=$|[\s,;:.)])"#
  )
  private static let number = try! NSRegularExpression(pattern: #"\d+"#)
  private static let sentenceEnd = try! NSRegularExpression(pattern: #"\p{L}{2}[.!?]$"#)
  private static let beforeCapital = try! NSRegularExpression(pattern: #"(?:\p{L}{2}|\))[.!?]([1-9]\d{0,2})(?=[A-Z])"#)
  private static let inlineNote = try! NSRegularExpression(
    pattern: #"(?:[a-z]{3}|[a-z]{2}\))([1-9]\d{0,2})(?=[a-z]{2}|[\s,.;:])"#
  )
  private static let mixedCaseNote = try! NSRegularExpression(
    pattern: #"\b[A-Z][A-Za-z]*[A-Z][a-z]{2,3}([1-9]\d{0,2})(?= +[a-z]{2})"#
  )

  // Some typesetters link just the insertion point before a footnote.
  // PDFKit resolves the destination to a page, losing its original name.
  private static func footnoteLinks(on page: PDFPage) -> [CGRect] {
    var items: CGPDFArrayRef?
    guard let dictionary = page.pageRef?.dictionary,
          CGPDFDictionaryGetArray(dictionary, "Annots", &items), let items,
          CGPDFArrayGetCount(items) <= 2048 else { return [] }
    return (0..<CGPDFArrayGetCount(items)).compactMap { index in
      var item: CGPDFDictionaryRef?, action: CGPDFDictionaryRef?
      var kind: UnsafePointer<CChar>?, subtype: UnsafePointer<CChar>?
      var target: CGPDFStringRef?, rect: CGPDFArrayRef?
      guard CGPDFArrayGetDictionary(items, index, &item), let item,
            CGPDFDictionaryGetName(item, "Subtype", &subtype), let subtype, String(cString: subtype) == "Link",
            CGPDFDictionaryGetDictionary(item, "A", &action), let action,
            CGPDFDictionaryGetName(action, "S", &kind), let kind, String(cString: kind) == "GoTo",
            CGPDFDictionaryGetString(action, "D", &target), let target, CGPDFStringGetLength(target) <= 64,
            let name = CGPDFStringCopyTextString(target) as String?,
            name.range(of: #"^H?footnote[.:-]\d+$"#, options: [.regularExpression, .caseInsensitive]) != nil,
            CGPDFDictionaryGetArray(item, "Rect", &rect), let rect else { return nil }
      var x: CGFloat = 0, y: CGFloat = 0, right: CGFloat = 0, top: CGFloat = 0
      guard CGPDFArrayGetNumber(rect, 0, &x), CGPDFArrayGetNumber(rect, 1, &y),
            CGPDFArrayGetNumber(rect, 2, &right), CGPDFArrayGetNumber(rect, 3, &top),
            right > x, top > y else { return nil }
      return CGRect(x: x, y: y, width: right - x, height: top - y)
    }
  }

  // PDFKit can give every character on the line the same box. For unlinked
  // references check the actual type size and baseline throughout the marker.
  // Require prose context to protect powers, units, decimals and identifiers.
  private static let unlinked = try! NSRegularExpression(
    pattern: #"(?:(?:\p{L}{2}|\))[.,;:]|[a-z]{4})([1-9]\d{0,2}(?:[,–-] *[1-9]\d{0,2})*)(?=$|[\s,;:.)])"#
  )

  private static func metrics(_ index: Int, in string: NSAttributedString) -> (size: CGFloat, baseline: CGFloat)? {
    let key = NSAttributedString.Key(kCTBaselineOffsetAttributeName as String)
    let attributes = string.attributes(at: index, effectiveRange: nil)
    guard let font = attributes[.font], CFGetTypeID(font as CFTypeRef) == CTFontGetTypeID() else { return nil }
    let offset = attributes[key] as? NSNumber
    return (CTFontGetSize(font as! CTFont), CGFloat(offset?.doubleValue ?? 0))
  }

  private static func raised(_ range: NSRange, in string: NSAttributedString) -> Bool {
    guard let base = metrics(range.location - 1, in: string), base.size > 0 else { return false }
    for index in range.location..<NSMaxRange(range) {
      guard let glyph = metrics(index, in: string), glyph.size < base.size * 0.9,
            glyph.baseline - base.baseline > base.size * 0.15 else { return false }
    }
    return true
  }

  private static func readingLines(on page: PDFPage, crop: Crop, text: String, range: NSRange,
                                   origins: [PdfSpacing.Origin]) -> (lines: [Line], allTextClipped: Bool, clippedLines: [Line]) {
    // Use the raised link rectangle first. Embedded fonts sometimes
    // lose their baseline information while preserving the link.
    let links = page.annotations.compactMap { item -> CGRect? in
      guard item.action is PDFActionGoTo else { return nil }
      return item.bounds.applying(crop.transform)
    }
    func raisedLink(at index: Int) -> Int? {
      let first = NSRange(location: index, length: 1)
      guard let box = page.selection(for: first)?.bounds(for: page).applying(crop.transform) else { return nil }
      return links.firstIndex { link in
        link.minX <= box.midX && link.maxX >= box.midX &&
          link.intersects(box) && link.height < box.height * 0.85 &&
          link.maxY < box.maxY - box.height * 0.15
      }
    }
    lazy var notes = footnoteLinks(on: page)
    func linkedNote(_ digits: NSRange) -> Bool {
      guard !notes.isEmpty, let box = page.selection(for: digits)?.bounds(for: page) else { return false }
      return notes.contains { link in
        link.intersects(box) && link.width < box.height * 0.4 && abs(link.midX - box.minX) < box.height * 0.05
      }
    }
    // Read attributes only for a candidate whose position needs checking.
    lazy var styled: NSAttributedString? = {
      guard let string = page.attributedString, string.string.utf16.elementsEqual(text.utf16) else { return nil }
      return string
    }()
    var excluded: [Line] = []
    var result = lines(on: page, crop: crop, text: text, range: range, omit: { group in
      guard !origins.isEmpty, let styled, clipped(group, by: origins, crop: crop, styled: styled) else { return false }
      excluded.append(contentsOf: group)
      return true
    })
    // An empty list normally means that PDFKit could not supply bounds.
    // Only disable source-order recovery if every word was accounted for.
    if result.isEmpty {
      var omitted = IndexSet()
      for line in excluded { omitted.insert(integersIn: line.start..<line.end) }
      let allClipped = !omitted.isEmpty && words.matches(in: text, range: range).allSatisfy {
        omitted.contains(integersIn: $0.range.location..<NSMaxRange($0.range))
      }
      return ([], allClipped, excluded)
    }
    if !origins.isEmpty, let styled {
      for (i, line) in result.enumerated() {
        if let prefix = visiblePrefix(line, on: page, crop: crop, styled: styled, origins: origins) {
          result[i] = prefix
          let suffix = NSRange(location: prefix.end, length: line.end - prefix.end)
          if let box = page.selection(for: suffix)?.bounds(for: page), !box.isEmpty, !box.isInfinite {
            excluded.append(Line(prefix.end, line.end, box.applying(crop.transform)))
          }
        }
      }
    }
    let width = crop.size.width
    if result.contains(where: { ($0.width > width && $0.x < 0) || $0.height > crop.size.height * 0.08 }), let styled {
      result = result.flatMap { line in
        separateTab(line, among: result, on: page, crop: crop, styled: styled) ??
          separateTitle(line, on: page, crop: crop, styled: styled) ?? [line]
      }
    }
    for (i, line) in result.enumerated() {
      let span = NSRange(location: line.start, length: line.end - line.start)
      var citations: [Citation] = []
      if span.length <= 3, number.firstMatch(in: text, range: span)?.range == span,
         detachedMarker(line, among: result, text: text, height: crop.size.height) {
        result[i].citations = [Citation(start: line.start, end: line.end)]
        continue
      }
      // A font may decode a range dash as a letter. Require independent
      // raised links on every number and check the separator's type too.
      if links.count >= 2 {
        for match in joinedRange.matches(in: text, range: span) {
          let group = match.range(at: 1)
          let parts = number.matches(in: text, range: group)
          let targets = Set(parts.compactMap { raisedLink(at: $0.range.location) })
          guard targets.count == parts.count, let styled, raised(group, in: styled) else { continue }
          citations.append(Citation(start: group.location, end: NSMaxRange(group)))
        }
      }
      let matches = links.isEmpty ? [] : marker.matches(in: text, range: span)
      for match in matches {
        guard !citations.contains(where: { $0.start <= match.range.location && $0.end > match.range.location }),
              raisedLink(at: match.range.location) != nil else { continue }
        citations.append(Citation(start: match.range.location, end: NSMaxRange(match.range)))
      }
      let inline = links.isEmpty ? [] : inlineNote.matches(in: text, range: span)
      let mixed = mixedCaseNote.matches(in: text, range: span)
      for match in unlinked.matches(in: text, range: span) + beforeCapital.matches(in: text, range: span) + inline + mixed {
        let digits = match.range(at: 1)
        guard !citations.contains(where: { $0.start <= digits.location && $0.end > digits.location }),
              match.regularExpression !== inlineNote || linkedNote(digits),
              let styled, raised(digits, in: styled) else { continue }
        if match.regularExpression === mixedCaseNote {
          let label = (text as NSString).substring(with: digits)
          guard hasNote(label, below: line, among: result, text: text, height: crop.size.height) else { continue }
        }
        if match.regularExpression !== unlinked {
          // A space following the marker can still carry its raised font.
          let end = NSMaxRange(digits)
          let following = (text as NSString).rangeOfCharacter(from: .whitespacesAndNewlines.inverted,
            range: NSRange(location: end, length: line.end - end))
          guard let base = metrics(digits.location - 1, in: styled),
                following.location != NSNotFound, let next = metrics(following.location, in: styled),
                next.size >= base.size * 0.9, abs(next.baseline - base.baseline) < base.size * 0.1 else { continue }
        }
        citations.append(Citation(start: digits.location, end: NSMaxRange(digits)))
      }
      if !citations.isEmpty { result[i].citations = citations }
    }
    return (result, false, excluded)
  }

  // A superscript can be a separate PDFKit line with no baseline offset.
  // Require punctuation on the adjoining prose and a matching note below.
  private static func detachedMarker(_ marker: Line, among lines: [Line], text: String, height: CGFloat) -> Bool {
    let label = (text as NSString).substring(with: NSRange(location: marker.start, length: marker.end - marker.start))
    guard !label.hasPrefix("0"), let body = lines.first(where: { line in
      let adjacent = abs(line.end - marker.start) <= 2 || abs(marker.end - line.start) <= 2
      return adjacent && marker.height < line.height * 0.8 &&
        marker.y < line.y && marker.bounds.maxY > line.y &&
        abs(marker.x - line.bounds.maxX) < line.height * 0.15 &&
        sentenceEnd.firstMatch(in: text, range: NSRange(location: line.start, length: line.end - line.start)) != nil
    }) else { return false }
    return hasNote(label, below: body, among: lines, text: text, height: height, minimum: marker.height)
  }

  private static func hasNote(_ label: String, below body: Line, among lines: [Line],
                              text: String, height: CGFloat, minimum: CGFloat = 0) -> Bool {
    lines.contains { note in
      guard note.y > max(height * 0.78, body.bounds.maxY), note.height < body.height * 0.95,
            note.height >= minimum else { return false }
      let prefix = (text as NSString).substring(with: NSRange(location: note.start, length: min(5, note.end - note.start)))
      return prefix == label + "." || prefix.hasPrefix(label + ". ")
    }
  }

  // An embedded figure can paint an entire earlier page through a small
  // clip. PDFKit still selects text outside the clip. Match a text origin
  // in the original PDFKit line (before a wide gutter splits its cells).
  // A competing visible origin or any overlap with the clip keeps it.
  private static func clipped(_ group: ArraySlice<Line>, by origins: [PdfSpacing.Origin],
                              crop: Crop, styled: NSAttributedString) -> Bool {
    let inverse = crop.transform.inverted()
    let bounds = group.reduce(CGRect.null) { $0.union($1.bounds) }.applying(inverse)
    var confirmed = false
    for line in group {
      guard let font = metrics(line.start, in: styled) else { return false }
      let box = line.bounds.applying(inverse)
      for origin in origins where origin.point.y >= box.minY && origin.point.y <= box.maxY {
        // At a crop edge PDFKit can return just the last few glyphs, or
        // a sliver of a line whose baseline is itself outside the page.
        let point = origin.point.applying(crop.transform)
        let outside = (line.x < 0 && point.x < line.x && line.x - point.x < 2 * font.size) ||
          (point.y < 0 && line.bounds.maxY < line.height * 0.3) ||
          (point.y > crop.size.height && line.y > crop.size.height - line.height * 0.3)
        guard outside || abs(origin.point.x - box.minX) < 0.03 else { continue }
        guard let clip = origin.clip, !clip.intersects(bounds) else { return false }
        if abs(origin.size - font.size) < 0.01 { confirmed = true }
      }
    }
    return confirmed
  }

  // A clipped form can start inside the last word of a visible line.
  // Require a separate run of smaller type and the entire literal suffix
  // at the position where the form starts. Keep the original offsets.
  private static func visiblePrefix(_ line: Line, on page: PDFPage, crop: Crop, styled: NSAttributedString,
                                    origins: [PdfSpacing.Origin]) -> Line? {
    guard line.end - line.start > 8, let first = metrics(line.start, in: styled),
          let last = metrics(line.end - 1, in: styled), last.size < first.size * 0.9 else { return nil }
    let box = line.bounds.applying(crop.transform.inverted())
    let runs = origins.filter { origin in
      guard let clip = origin.clip else { return false }
      return origin.literal != nil && !clip.intersects(box) && box.contains(origin.point) &&
        abs(origin.size - last.size) < 0.01
    }
    guard let start = runs.first, runs.count <= 32,
          runs.allSatisfy({ $0.clip == start.clip && abs($0.point.y - start.point.y) < 0.03 }) else { return nil }
    let suffix = runs.compactMap(\.literal).joined().trimmingCharacters(in: .whitespaces)
    let split = line.end - suffix.utf16.count
    guard suffix.utf16.count >= 8, split > line.start,
          (styled.string as NSString).substring(with: NSRange(location: split, length: suffix.utf16.count)) == suffix,
          let previous = metrics(split - 1, in: styled), previous.size > last.size / 0.9,
          let glyph = page.selection(for: NSRange(location: split, length: 1))?.bounds(for: page),
          glyph.insetBy(dx: -last.size * 0.4, dy: 0).contains(start.point),
          !origins.contains(where: { origin in
            origin.clip == nil && abs(origin.size - last.size) < 0.01 && glyph.contains(origin.point)
          }) else { return nil }
    for index in split..<line.end {
      guard let type = metrics(index, in: styled), abs(type.size - last.size) < 0.01 else { return nil }
    }
    let range = NSRange(location: line.start, length: split - line.start)
    guard let visible = page.selection(for: range)?.bounds(for: page), !visible.isEmpty, !visible.isInfinite
    else { return nil }
    return Line(line.start, split, visible.applying(crop.transform))
  }

  // A PDF tab can jump from the right margin back to the left column.
  // PDFKit stretches the separator and the glyphs on either side beyond
  // the page. The first digit and the rest of the column still locate
  // the two runs. Require a separate baseline and nearby left margin.
  private static func separateTab(_ line: Line, among lines: [Line], on page: PDFPage,
                                  crop: Crop, styled: NSAttributedString) -> [Line]? {
    let width = crop.size.width
    guard line.width > width, line.x < 0, line.bounds.maxX > width * 0.85 else { return nil }
    let range = NSRange(location: line.start, length: line.end - line.start)
    let parts = words.matches(in: styled.string, range: range)
    guard parts.count >= 4 else { return nil }
    let tab = parts[0].range, body = parts[1].range.location
    let gap = NSRange(location: NSMaxRange(tab), length: body - NSMaxRange(tab))
    let tail = NSRange(location: parts[2].range.location, length: line.end - parts[2].range.location)
    func box(_ range: NSRange) -> CGRect? {
      page.selection(for: range)?.bounds(for: page).applying(crop.transform)
    }
    guard (2...5).contains(tab.length),
          (styled.string as NSString).substring(with: tab).allSatisfy(\.isNumber),
          let separator = box(gap), separator.width > width,
          let first = box(NSRange(location: tab.location, length: 1)), first.minX > width * 0.85,
          first.width > 0, first.width < width * 0.02,
          let rest = box(tail), rest.minX > 0, rest.minX < width * 0.35, rest.maxX < width * 0.7,
          let label = metrics(tab.location, in: styled), let main = metrics(body, in: styled),
          main.size > 0, label.size > main.size, label.baseline < main.baseline else { return nil }
    let nearby = lines.filter {
      $0.y > line.y && $0.y < line.y + main.size * 12 && $0.x >= 0 &&
        abs($0.x - rest.minX) < main.size * 4 && $0.bounds.maxX < width * 0.7 &&
        $0.height < line.height && $0.height > main.size * 0.7
    }
    guard nearby.count >= 2, let margin = nearby.map(\.x).min() else { return nil }
    // If only indented continuations follow, measure the short leading
    // word independently of its distorted PDFSelection.
    let prefix = CTLineCreateWithAttributedString(styled.attributedSubstring(from: parts[1].range))
    let estimated = rest.minX - CGFloat(CTLineGetTypographicBounds(prefix, nil, nil, nil))
    let left = margin < rest.minX ? margin : estimated
    guard left >= 0, left < rest.minX, abs(estimated - margin) < main.size * 3 else { return nil }
    let height = nearby.map(\.height).sorted()[nearby.count / 2]
    let tabHeight = min(line.height, height * label.size / main.size)
    let right = CGRect(x: first.minX, y: line.bounds.maxY - tabHeight,
                       width: first.width * CGFloat(tab.length), height: tabHeight)
    let column = CGRect(x: left, y: line.y, width: rest.maxX - left, height: height)
    return [Line(tab.location, NSMaxRange(tab), right), Line(body, line.end, column)]
  }

  // A large number printed to the right of a title can precede it in the
  // page string. PDFKit then stretches the second digit and first letters
  // across each other. Require independent origins for both type sizes.
  private static func separateTitle(_ line: Line, on page: PDFPage, crop: Crop,
                                    styled: NSAttributedString) -> [Line]? {
    guard line.height > crop.size.height * 0.08, page.rotation == 0, (6...131).contains(line.end - line.start),
          let label = number.firstMatch(in: styled.string, options: .anchored,
            range: NSRange(location: line.start, length: 4))?.range, label.length <= 3 else { return nil }
    let title = NSMaxRange(label)
    guard (5...128).contains(line.end - title),
          let large = metrics(line.start, in: styled), let small = metrics(title, in: styled),
          large.size > small.size * 2, small.size > 0,
          (line.start..<title).allSatisfy({ metrics($0, in: styled)?.size == large.size }),
          (title..<line.end).allSatisfy({ metrics($0, in: styled)?.size == small.size }),
          let first = page.selection(for: NSRange(location: line.start, length: 1))?.bounds(for: page),
          let last = page.selection(for: NSRange(location: line.end - 1, length: 1))?.bounds(for: page),
          first.width > 0 else { return nil }
    // PDFKit stretches the last digit back over the title. With only one
    // digit its right edge is the original text origin, not the glyph end.
    let labelX = label.length == 1 ? first.maxX : first.minX
    guard labelX + 1 >= last.maxX, labelX - last.maxX < small.size,
          let origins = PdfSpacing.analyze(page, text: styled.string, titleOrigins: true)?.origins else { return nil }
    let labels = origins.filter { abs($0.size - large.size) < 0.01 && abs($0.point.x - labelX) < 0.1 &&
      first.contains(CGPoint(x: first.midX, y: $0.point.y)) }
    guard labels.count == 1 else { return nil }
    let titles = origins.filter { abs($0.size - small.size) < 0.01 &&
      abs($0.point.y - labels[0].point.y) < small.size * 0.1 && $0.point.x < last.minX }
    guard titles.count == 1, let origin = titles.first?.point,
          origin.applying(crop.transform).x > line.x + small.size * (label.length == 1 ? 0.75 : 1),
          origin.x < last.minX - small.size else { return nil }
    // The fused height can extend over the label above the number. Use
    // each text object's own baseline and type size for the two em boxes.
    let width: CGFloat
    if label.length == 1 {
      let ct = CTLineCreateWithAttributedString(styled.attributedSubstring(from: label))
      width = CGFloat(CTLineGetTypographicBounds(ct, nil, nil, nil))
      guard width > 0, width.isFinite else { return nil }
    } else {
      width = first.width * CGFloat(label.length)
    }
    let digits = CGRect(x: labelX, y: labels[0].point.y - large.size * 0.25,
                        width: width, height: large.size)
    let body = CGRect(x: origin.x, y: origin.y - small.size * 0.25, width: last.maxX - origin.x, height: small.size)
    return [Line(line.start, title, digits.applying(crop.transform)), Line(title, line.end, body.applying(crop.transform))]
  }

  // PDFKit sometimes includes a distant trailing glyph in every selection's
  // height. The horizontal advances can still locate the printed line. Ask
  // PDFKit which edge hits that same source range, never treating character
  // indices (which can drift) as UTF-16 offsets.
  private static func horizontalBounds(_ box: CGRect, range: NSRange, on page: PDFPage,
                                       crop: Crop, text: String) -> CGRect {
    guard box.height > crop.size.height * 0.15, box.width > crop.size.width * 0.05,
          (2...128).contains(range.length) else { return box }
    var glyphs: [CGRect] = []
    (text as NSString).enumerateSubstrings(in: range, options: .byComposedCharacterSequences) { part, span, _, _ in
      guard let part, !part.allSatisfy(\.isWhitespace),
            let rect = page.selection(for: span)?.bounds(for: page).applying(crop.transform),
            !rect.isEmpty, rect.width < box.height / 5 else { return }
      glyphs.append(rect)
    }
    guard !glyphs.isEmpty else { return box }
    let advance = glyphs.map(\.width).sorted()[(glyphs.count - 1) / 2]
    let height = advance * 1.7
    let run = glyphs.filter { $0.width <= advance * 3 }.reduce(CGRect.null) { $0.union($1) }
    // A two-character label can lose its entire second advance.
    let pair = range.length == 2 && glyphs.count == 1
    guard height > 0, box.height > height * 5, pair || run.width >= advance * 2 else { return box }

    let inverse = crop.transform.inverted()
    func hits(_ y: CGFloat) -> Int {
      var count = 0
      for fraction in [0.15, 0.35, 0.55, 0.75, 0.9] {
        let point = CGPoint(x: run.minX + run.width * fraction, y: y).applying(inverse)
        guard let line = page.selectionForLine(at: point) else { continue }
        if (0..<line.numberOfTextRanges(on: page)).contains(where: {
          NSIntersectionRange(line.range(at: $0, on: page), range) == range
        }) { count += 1 }
      }
      return count
    }
    let top = hits(box.minY + height / 2), bottom = hits(box.maxY - height / 2)
    guard max(top, bottom) >= 3, abs(top - bottom) >= 2 else { return box }
    let x = run.minX
    let right = pair ? run.maxX + advance : min(box.maxX, run.maxX + advance)
    return CGRect(x: x, y: top > bottom ? box.minY : box.maxY - height, width: right - x, height: height)
  }

  private static let words = try! NSRegularExpression(pattern: #"\S+"#)

  private static func lines(on page: PDFPage, crop: Crop, text: String, range: NSRange,
                            recovered: ((Line) -> Void)? = nil, omit: ((ArraySlice<Line>) -> Bool)? = nil) -> [Line] {
    guard range.length > 0, let selection = page.selection(for: range) else { return [] }
    var result: [Line] = []
    for line in selection.selectionsByLine() {
      for i in 0..<line.numberOfTextRanges(on: page) {
        let part = NSIntersectionRange(range, line.range(at: i, on: page))
        guard part.length > 0 else { continue }
        let startIndex = result.count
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
        if !bounds.isNull {
          let span = NSRange(location: start, length: end - start)
          let rect = horizontalBounds(bounds, range: span, on: page, crop: crop, text: text)
          let measured = Line(start, end, rect)
          if rect != bounds { recovered?(measured) }
          result.append(measured)
        }
        if result.count > startIndex, omit?(result[startIndex...]) == true {
          result.removeSubrange(startIndex...)
        }
      }
    }
    return result
  }

  // A clipped form leaves the hidden words in PDFPage.string. Keep the
  // extractor's actual visible intervals, including running margins that
  // do not appear in the ordered passage. An empty result is meaningful.
  static func visibleLines(on page: PDFPage, text: String, origins: [PdfSpacing.Origin])
    -> [(range: NSRange, bounds: CGRect)]? {
    guard !origins.isEmpty else { return nil }
    let crop = Crop(page)
    let range = NSRange(location: 0, length: text.utf16.count)
    let retained = readingLines(on: page, crop: crop, text: text, range: range, origins: origins)
    guard retained.allTextClipped || !retained.lines.isEmpty else { return nil }
    return retained.lines.map { (NSRange(location: $0.start, length: $0.end - $0.start),
                                 $0.bounds.applying(crop.transform.inverted())) }
  }

  // PDFKit still returns the fused line when painting a subrange, and
  // selectionForWord can return the separator over the entire left column.
  // Keep the correction with this PDFPage. Export opens its own document.
  struct SplitLine {
    let range: NSRange
    let bounds: CGRect
    let edges: [CGFloat]
    let transform: CGAffineTransform

    func rect(_ span: NSRange) -> CGRect? {
      let part = NSIntersectionRange(span, range)
      guard part.length > 0 else { return nil }
      let left = edges[part.location - range.location]
      let right = edges[NSMaxRange(part) - range.location]
      return CGRect(x: left, y: bounds.minY, width: right - left, height: bounds.height)
    }

    func offset(at point: CGPoint) -> Int? {
      let local = point.applying(transform)
      guard bounds.contains(local), let end = edges.firstIndex(where: { $0 > local.x }), end > 0 else { return nil }
      return range.location + end - 1
    }
  }

  // An oversized suffix can occur again as a second native line in the
  // same selection. Resolve a wholly corrected range before asking PDFKit
  // to split it, even for a single character too short to recover alone.
  static func correctedRect(_ span: NSRange, in lines: [SplitLine], pageSpace: Bool = false) -> CGRect? {
    guard let line = lines.first(where: { NSIntersectionRange(span, $0.range) == span }),
          let rect = line.rect(span) else { return nil }
    return pageSpace ? rect.applying(line.transform.inverted()) : rect
  }

  private static var splitKey: UInt8 = 0
  static func splitLines(on page: PDFPage) -> [SplitLine] {
    if let saved = objc_getAssociatedObject(page, &splitKey) as? [SplitLine] { return saved }
    let crop = Crop(page)
    var result: [SplitLine] = []
    defer { objc_setAssociatedObject(page, &splitKey, result, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
    let range = NSRange(location: 0, length: page.numberOfCharacters)
    guard range.length > 0, let full = page.selection(for: range),
          full.selectionsByLine().contains(where: {
            let box = $0.bounds(for: page).applying(crop.transform)
            return box.width > crop.size.width || box.height > crop.size.height * 0.08
          }),
          let text = page.string, text.utf16.count == range.length
    else { return [] }
    let all = lines(on: page, crop: crop, text: text, range: range, recovered: { line in
      // The vertical bounds are damaged but the horizontal advances
      // survived (#635). Stop at the printed edge before any null padding.
      let span = NSRange(location: line.start, length: line.end - line.start)
      let raw = text as NSString
      let last = raw.rangeOfCharacter(from: CharacterSet.controlCharacters.inverted, options: .backwards, range: span)
      guard last.location != NSNotFound else { return }
      var edges = [line.x]
      for index in (line.start + 1)..<NSMaxRange(last) {
        let glyph = raw.rangeOfComposedCharacterSequence(at: index)
        guard let box = page.selection(for: glyph)?.bounds(for: page).applying(crop.transform),
              !box.isEmpty, box.minX >= edges.last!, box.minX < line.bounds.maxX else { return }
        edges.append(box.minX)
      }
      edges += Array(repeating: line.bounds.maxX, count: span.length + 1 - edges.count)
      result.append(SplitLine(range: span, bounds: line.bounds, edges: edges, transform: crop.transform))
    })
    guard let styled = page.attributedString, styled.string.utf16.elementsEqual(text.utf16) else { return result }
    for raw in all where raw.width > crop.size.width || raw.height > crop.size.height * 0.08 {
      guard let pair = separateTab(raw, among: all, on: page, crop: crop, styled: styled) ??
        separateTitle(raw, on: page, crop: crop, styled: styled) else { continue }
      for line in pair {
        let span = NSRange(location: line.start, length: line.end - line.start)
        let ct = CTLineCreateWithAttributedString(styled.attributedSubstring(from: span))
        // The corruption decays across the first few characters. Preserve
        // native advances from the intact end and fit the damaged prefix
        // between its recovered left edge and the first reliable advance.
        var edges = [CGFloat](repeating: line.bounds.maxX, count: span.length + 1)
        var prefix = span.length
        while prefix > 1 {
          let character = NSRange(location: line.start + prefix - 1, length: 1)
          guard let rect = page.selection(for: character)?.bounds(for: page).applying(crop.transform),
                !rect.isEmpty, rect.minX > line.x, rect.minX < edges[prefix],
                rect.width < line.height, abs(rect.maxX - edges[prefix]) < 1 else { break }
          prefix -= 1
          edges[prefix] = rect.minX
        }
        let width = CTLineGetOffsetForStringIndex(ct, prefix, nil)
        for i in 0..<prefix {
          let fraction = width > 0 ? CTLineGetOffsetForStringIndex(ct, i, nil) / width : CGFloat(i) / CGFloat(prefix)
          edges[i] = line.x + (edges[prefix] - line.x) * fraction
        }
        result.append(SplitLine(range: span, bounds: line.bounds, edges: edges, transform: crop.transform))
      }
    }
    return result
  }

  // A page rotation can turn the text sideways, or make already turned
  // text upright. The grips and PDF quadrilaterals need the same baseline.
  enum Axis: Int {
    case right, down, left, up

    func edge(_ rect: CGRect, start: Bool) -> (top: CGPoint, bottom: CGPoint) {
      let corners = [CGPoint(x: rect.minX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.minY),
                     CGPoint(x: rect.maxX, y: rect.maxY), CGPoint(x: rect.minX, y: rect.maxY)]
      return (corners[(rawValue + (start ? 0 : 1)) % 4], corners[(rawValue + (start ? 3 : 2)) % 4])
    }

    func anchor(_ rect: CGRect, start: Bool) -> CGPoint {
      let side = edge(rect.insetBy(dx: min(0.1, rect.width / 4), dy: min(0.1, rect.height / 4)), start: start)
      return CGPoint(x: (side.top.x + side.bottom.x) / 2, y: (side.top.y + side.bottom.y) / 2)
    }
  }

  static func axis(on page: PDFPage, start: Int, end: Int) -> Axis {
    guard let text = page.string as NSString?, start >= 0, end > start, end <= text.length else { return .right }
    if splitLines(on: page).contains(where: { NSLocationInRange(start, $0.range) }) { return .right }
    let crop = Crop(page)
    var first = text.rangeOfComposedCharacterSequence(at: start)
    var last = text.rangeOfComposedCharacterSequence(at: end - 1)
    if first == last {
      // A one-letter word has no second centre to measure. Borrow only the
      // direction of its own line, keeping the selected rectangle intact.
      guard let box = page.selection(for: first)?.bounds(for: page), !box.isEmpty,
            let line = page.selectionForLine(at: CGPoint(x: box.midX, y: box.midY)),
            line.numberOfTextRanges(on: page) == 1 else { return .right }
      let span = line.range(at: 0, on: page)
      guard NSIntersectionRange(span, first) == first, NSMaxRange(span) <= text.length else { return .right }
      let ink = CharacterSet.whitespacesAndNewlines.inverted
      let left = text.rangeOfCharacter(from: ink, options: [], range: span)
      let right = text.rangeOfCharacter(from: ink, options: .backwards, range: span)
      guard left.location != NSNotFound, right.location != NSNotFound else { return .right }
      first = text.rangeOfComposedCharacterSequence(at: left.location)
      last = text.rangeOfComposedCharacterSequence(at: right.location)
    }
    guard first != last,
          let a = page.selection(for: first)?.bounds(for: page).applying(crop.transform),
          let b = page.selection(for: last)?.bounds(for: page).applying(crop.transform),
          !a.isEmpty, !b.isEmpty, a.minX >= 0, b.minX >= 0 else { return .right }
    let dx = b.midX - a.midX, dy = b.midY - a.midY
    if abs(dx) >= abs(dy) { return dx < 0 ? .left : .right }
    return dy < 0 ? .up : .down
  }

  private struct Mark: Decodable {
    struct Span: Decodable {
      let page, start, end: Int
    }
    let ranges: [Span]
    let colour, text: String
    let note: String?
  }

  static func export(_ uri: String, _ destination: String, _ marks: String) throws {
    let document = try open(uri)
    guard let source = document.documentURL, let target = URL(string: destination), target.isFileURL else {
      throw Failure.write
    }
    let manager = FileManager.default
    let exists = manager.fileExists(atPath: target.path)
    if exists {
      // Check identity as well as the path to catch aliases of the Library file.
      guard let original = try? source.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier,
            let output = try? target.resourceValues(forKeys: [.fileResourceIdentifierKey, .isRegularFileKey]),
            output.isRegularFile == true, let file = output.fileResourceIdentifier, !original.isEqual(file)
      else { throw Failure.write }
    }
    guard let highlights = try? JSONDecoder().decode([Mark].self, from: Data(marks.utf8)) else { throw Failure.mark }
    guard highlights.isEmpty || document.allowsCommenting else { throw Failure.commenting }
    for mark in highlights {
      try autoreleasepool { try add(mark, to: document) }
    }

    // Publish only a complete copy, including when the caller created an empty destination.
    let temporary = target.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".pdf")
    defer { try? manager.removeItem(at: temporary) }
    do {
      if highlights.isEmpty {
        try manager.copyItem(at: source, to: temporary)
      } else if !document.write(to: temporary, withOptions: [.saveTextFromOCROption: false]) {
        throw Failure.write
      }
      if exists {
        _ = try manager.replaceItemAt(target, withItemAt: temporary)
      } else {
        try manager.moveItem(at: temporary, to: target)
      }
    } catch {
      throw Failure.write
    }
  }

  private static func add(_ mark: Mark, to document: PDFDocument) throws {
    guard let first = mark.ranges.first, mark.colour.utf8.count == 7, mark.colour.first == "#",
          mark.colour.dropFirst().allSatisfy(\.isHexDigit),
          let rgb = UInt32(mark.colour.dropFirst(), radix: 16) else { throw Failure.mark }
    var excerpt = ""
    var byPage: [Int: [Line]] = [:]
    for span in mark.ranges {
      guard (0..<document.pageCount).contains(span.page), let page = document.page(at: span.page),
            let text = page.string, span.start >= 0, span.end > span.start, span.end <= text.utf16.count
      else { throw Failure.mark }
      let range = NSRange(location: span.start, length: span.end - span.start)
      guard let indices = Range(range, in: text) else { throw Failure.mark }
      excerpt += text[indices]
      let split = splitLines(on: page)
      if let rect = correctedRect(range, in: split), !rect.isEmpty {
        byPage[span.page, default: []].append(Line(span.start, span.end, rect))
        continue
      }
      // A corrected ligature at either edge would otherwise be trimmed
      // from the quad as whitespace. Validate against the raw slice above.
      let slice = text[indices]
      let measured = slice.first?.isWhitespace == true || slice.last?.isWhitespace == true
        ? PdfSpacing.analyze(page, text: text)?.alignedText ?? text : text
      let parts = lines(on: page, crop: Crop(page), text: measured, range: range).flatMap { line -> [Line] in
        let span = NSRange(location: line.start, length: line.end - line.start)
        let corrected = split.compactMap { $0.rect(span) }
        return corrected.isEmpty ? [line] : corrected.map { Line(line.start, line.end, $0) }
      }
      guard !parts.isEmpty else { throw Failure.mark }
      byPage[span.page, default: []].append(contentsOf: parts)
    }
    // The selection can insert spaces or line breaks between source ranges.
    guard excerpt.filter({ !$0.isWhitespace }) == mark.text.filter({ !$0.isWhitespace }) else {
      throw Failure.mark
    }
    for (index, parts) in byPage {
      guard let page = document.page(at: index) else { throw Failure.mark }
      let toPage = Crop(page).transform.inverted()
      let bounds = parts.reduce(CGRect.null) { $0.union($1.bounds) }.applying(toPage)
      let highlight = PDFAnnotation(bounds: bounds, forType: .highlight, withProperties: nil)
      highlight.userName = "OpenReader"
      highlight.color = .init(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                              blue: CGFloat(rgb & 255) / 255, alpha: 1)
      if index == first.page { highlight.contents = mark.note }

      // One quad per visible run, in reading orientation and relative to the
      // annotation. A passage crossing columns must leave the gutter unmarked.
      let relative = toPage.concatenating(CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY))
      highlight.quadrilateralPoints = parts.flatMap { part in
        let direction = axis(on: page, start: part.start, end: part.end)
        let first = direction.edge(part.bounds, start: true)
        let last = direction.edge(part.bounds, start: false)
        return [first.top, last.top, first.bottom, last.bottom].map { point in
#if os(macOS)
          NSValue(point: point.applying(relative))
#else
          NSValue(cgPoint: point.applying(relative))
#endif
        }
      }
      page.addAnnotation(highlight)
    }
  }
}

// Local links and outline entries can encode the same explicit fit destination.
// PDFKit resolves its page but may omit the point. Keep the page authoritative.
enum ReaderPdfDestination {
  private static func number(_ array: CGPDFArrayRef, _ index: Int) -> CGFloat? {
    var value: CGFloat = 0
    return CGPDFArrayGetNumber(array, index, &value) && value.isFinite ? value : nil
  }

  static func rectangle(_ array: CGPDFArrayRef, _ start: Int) -> CGRect? {
    guard let x = number(array, start), let y = number(array, start + 1),
          let right = number(array, start + 2), let top = number(array, start + 3),
          right > x, top > y else { return nil }
    return CGRect(x: x, y: y, width: right - x, height: top - y)
  }

  static func fitPoint(_ match: CGPDFDictionaryRef, target targetPage: CGPDFDictionaryRef,
                       transform: CGAffineTransform) -> CGPoint? {
    let origin = CGPoint.zero.applying(transform.inverted())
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
