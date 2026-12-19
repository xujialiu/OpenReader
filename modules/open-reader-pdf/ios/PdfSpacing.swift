import Foundation
import PDFKit

/// Additional printed characters between two PDFKit offsets. The page string
/// itself remains the coordinate system for taps, selections and saved marks.
struct PdfInsertion: Encodable {
  let at: Int
  let text: String
}

/// Some typesetters set large character spacing (Tc) and cancel it with a
/// positive TJ adjustment between letters of the same word. PDFKit can lose
/// both spaces and a repeated glyph in those runs. Only use the unencoded
/// ASCII subset when the content stream also matches the page text.
final class PdfSpacing {
  private var spacing: CGFloat = 0
  private var size: CGFloat = 0
  private var corrections: [Int: String] = [:]
  private let text: NSString
  private let page: PDFPage

  private init(_ page: PDFPage, _ text: NSString) {
    self.page = page
    self.text = text
  }

  static func insertions(on page: PDFPage, text: String) -> [PdfInsertion]? {
    guard !text.isEmpty, let ref = page.pageRef, let table = CGPDFOperatorTableCreate() else { return nil }
    defer { CGPDFOperatorTableRelease(table) }
    let stream = CGPDFContentStreamCreateWithPage(ref)
    defer { CGPDFContentStreamRelease(stream) }
    let state = PdfSpacing(page, text as NSString)
    CGPDFOperatorTableSetCallback(table, "Tf") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.size)
    }
    CGPDFOperatorTableSetCallback(table, "Tc") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.spacing)
    }
    CGPDFOperatorTableSetCallback(table, "TJ") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var array: CGPDFArrayRef?
      guard state.size > 0,
            CGPDFScannerPopArray(scanner, &array), let array else { return }
      state.inspect(array)
    }
    let scanner = CGPDFScannerCreate(stream, table, Unmanaged.passUnretained(state).toOpaque())
    defer { CGPDFScannerRelease(scanner) }
    guard CGPDFScannerScan(scanner) else { return nil }
    state.punctuationSpaces()
    return state.corrections.isEmpty ? nil : state.corrections.sorted { $0.key < $1.key }
      .map { PdfInsertion(at: $0.key, text: $0.value) }
  }

  // At a change of font PDFKit can give a wide punctuation advance to
  // the preceding token instead of returning a space. Only split where
  // the measured advance and surrounding characters support a boundary.
  private static let punctuation = try! NSRegularExpression(
    pattern: #"(?<=\d),(?=\d+–\d)|\.(?=[A-Z][a-z])|(?<=[a-z ])([a-z])(?=“)"#
  )

  private func punctuationSpaces() {
    let span = NSRange(location: 0, length: text.length)
    for match in Self.punctuation.matches(in: text as String, range: span) {
      guard let box = page.selection(for: match.range)?.bounds(for: page),
            box.width > box.height * (match.range(at: 1).location == NSNotFound ? 0.30 : 0.42)
      else { continue }
      corrections[NSMaxRange(match.range)] = " "
    }
  }

  // Negative TJ adjustments are ordinary word gaps. A line can already
  // contain some spaces, or a font code expanded by PDFKit into a ligature.
  // Match the surrounding literal text once. Keep PDFKit's decoding of
  // those codes and only add whitespace at the measured boundaries.
  private func ordinaryGaps(_ bytes: [UInt8], _ breaks: Set<Int>) {
    guard breaks.count >= 2, bytes.count >= 10, breaks.count < 48 else { return }
    var pattern = ""
    var unknown = 0
    for (i, byte) in bytes.enumerated() {
      if breaks.contains(i) { pattern += "( ?)" }
      if (33...126).contains(byte) {
        pattern += NSRegularExpression.escapedPattern(for: String(UnicodeScalar(byte)))
      } else {
        unknown += 1
        if unknown > 2 || byte == 32 { return }
        pattern += #"(?:fi|fl|ff|[^\s])"#
      }
    }
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
    let matches = regex.matches(in: text as String, range: NSRange(location: 0, length: text.length))
    guard matches.count == 1, let match = matches.first else { return }
    for i in 1..<match.numberOfRanges where match.range(at: i).length == 0 {
      corrections[match.range(at: i).location] = " "
    }
  }

  private func inspect(_ array: CGPDFArrayRef) {
    let count = CGPDFArrayGetCount(array)
    guard (3...512).contains(count) else { return }
    var bytes: [UInt8] = []
    var breaks = Set<Int>()
    var adjustment: CGFloat = 0
    var compensated = 0
    for i in 0..<count {
      var value: CGPDFStringRef?
      var number: CGPDFReal = 0
      if CGPDFArrayGetNumber(array, i, &number) {
        adjustment += number / 1000
        continue
      }
      guard CGPDFArrayGetString(array, i, &value), let value,
            let data = CGPDFStringGetBytePtr(value), CGPDFStringGetLength(value) <= 256 else { return }
      for j in 0..<CGPDFStringGetLength(value) {
        guard bytes.count < 256 else { return }
        if !bytes.isEmpty {
          let gap = spacing / size - adjustment
          if gap > 0.15 { breaks.insert(bytes.count) }
          else if abs(gap) < 0.06 { compensated += 1 }
        }
        bytes.append(data[j])
        adjustment = 0
      }
    }
    if spacing <= size * 0.2 {
      ordinaryGaps(bytes, breaks)
      return
    }
    guard !breaks.isEmpty, compensated >= 2, compensated >= breaks.count,
          bytes.allSatisfy({ (33...126).contains($0) }) else { return }
    let compact = String(decoding: bytes, as: UTF8.self)
    var range = text.range(of: compact, options: .literal)
    var missing: Int?
    // PDFKit coalesces adjacent copies of one glyph in tightly kerned runs.
    if range.location == NSNotFound && bytes.count >= 12 {
      for i in 1..<bytes.count where bytes[i] == bytes[i-1] {
        var shorter = bytes
        shorter.remove(at: i)
        range = text.range(of: String(decoding: shorter, as: UTF8.self), options: .literal)
        if range.location != NSNotFound { missing = i; break }
      }
    }
    guard range.location != NSNotFound else { return }
    let end = NSMaxRange(range)
    let rest = NSRange(location: end, length: text.length - end)
    guard text.range(of: text.substring(with: range), options: .literal, range: rest).location == NSNotFound else { return }
    if let missing { corrections[range.location + missing] = String(UnicodeScalar(bytes[missing])) }
    for split in breaks {
      let offset = split - (missing.map { $0 < split ? 1 : 0 } ?? 0)
      corrections[range.location + offset, default: ""] += " "
    }
    // A following ligature can use its own font and text operator. Check
    // the last selection for the wide advance before adding a trailing gap.
    if spacing > size * 0.5, breaks.count >= 2, end < text.length,
       (97...122).contains(text.character(at: end)),
       let box = page.selection(for: NSRange(location: end - 1, length: 1))?.bounds(for: page),
       box.width > box.height * 0.75 {
      corrections[end] = " "
    }
  }
}
