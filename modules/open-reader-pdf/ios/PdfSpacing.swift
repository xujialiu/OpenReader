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
/// both spaces and a repeated glyph in those runs. Check the printed
/// boundaries against the page text before adding any characters.
final class PdfSpacing {
  private var spacing: CGFloat = 0
  private var size: CGFloat = 0
  private var font: String?
  private var encodings: [String: [UInt8: String]] = [:]
  private var matrix: (x: CGFloat, y: CGFloat, scale: CGFloat)?
  private var previous: (word: String, end: CGFloat, y: CGFloat, em: CGFloat)?
  private var corrections: [Int: String] = [:]
  private let text: NSString
  private let page: PDFPage
  private let stream: CGPDFContentStreamRef
  private let table: CGPDFOperatorTableRef
  private var visited: Set<CGPDFStreamRef> = []
  private var depth = 0

  private init(_ page: PDFPage, _ text: NSString, _ stream: CGPDFContentStreamRef, _ table: CGPDFOperatorTableRef) {
    self.page = page
    self.text = text
    self.stream = stream
    self.table = table
  }

  static func insertions(on page: PDFPage, text: String) -> [PdfInsertion]? {
    guard !text.isEmpty, let ref = page.pageRef, let table = CGPDFOperatorTableCreate() else { return nil }
    defer { CGPDFOperatorTableRelease(table) }
    let stream = CGPDFContentStreamCreateWithPage(ref)
    defer { CGPDFContentStreamRelease(stream) }
    let state = PdfSpacing(page, text as NSString, stream, table)
    CGPDFOperatorTableSetCallback(table, "Do") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var name: UnsafePointer<CChar>?
      guard CGPDFScannerPopName(scanner, &name), let name else { return }
      state.inspectForm(name)
    }
    CGPDFOperatorTableSetCallback(table, "Tf") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.size)
      var name: UnsafePointer<CChar>?
      state.font = CGPDFScannerPopName(scanner, &name) ? name.map { String(cString: $0) } : nil
    }
    CGPDFOperatorTableSetCallback(table, "Tc") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.spacing)
    }
    for op in ["BT", "ET", "Td", "TD", "T*", "'", "\"", "cm", "Tz", "q", "Q"] {
      CGPDFOperatorTableSetCallback(table, op) { _, info in
        guard let info else { return }
        let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
        state.matrix = nil
        state.previous = nil
      }
    }
    CGPDFOperatorTableSetCallback(table, "Tm") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var x: CGPDFReal = 0, y: CGPDFReal = 0
      var a: CGPDFReal = 0, b: CGPDFReal = 0, c: CGPDFReal = 0, d: CGPDFReal = 0
      state.matrix = nil
      guard CGPDFScannerPopNumber(scanner, &y), CGPDFScannerPopNumber(scanner, &x),
            CGPDFScannerPopNumber(scanner, &d), CGPDFScannerPopNumber(scanner, &c),
            CGPDFScannerPopNumber(scanner, &b), CGPDFScannerPopNumber(scanner, &a),
            a > 0, b == 0, c == 0, d == a else { state.previous = nil; return }
      state.matrix = (x, y, a)
    }
    CGPDFOperatorTableSetCallback(table, "Tj") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var value: CGPDFStringRef?
      guard CGPDFScannerPopString(scanner, &value), let value,
            let data = CGPDFStringGetBytePtr(value), CGPDFStringGetLength(value) <= 256 else {
        state.previous = nil; state.matrix = nil; return
      }
      state.positioned(Array(UnsafeBufferPointer(start: data, count: CGPDFStringGetLength(value))),
                       adjustment: 0, firstBreak: nil)
    }
    CGPDFOperatorTableSetCallback(table, "TJ") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var array: CGPDFArrayRef?
      guard state.size > 0,
            CGPDFScannerPopArray(scanner, &array), let array else { return }
      state.inspect(array)
    }
    guard state.scan() else { return nil }
    state.punctuationSpaces()
    return state.corrections.isEmpty ? nil : state.corrections.sorted { $0.key < $1.key }
      .map { PdfInsertion(at: $0.key, text: $0.value) }
  }

  private func scan() -> Bool {
    let scanner = CGPDFScannerCreate(stream, table, Unmanaged.passUnretained(self).toOpaque())
    defer { CGPDFScannerRelease(scanner) }
    return CGPDFScannerScan(scanner)
  }

  // A whole page can be painted by a single form. Its font names and
  // text matrices are local. Never follow image data or cycles of forms.
  private func inspectForm(_ name: UnsafePointer<CChar>) {
    var form: CGPDFStreamRef?
    var kind: UnsafePointer<CChar>?
    var resources: CGPDFDictionaryRef?
    guard depth < 8, visited.count < 64,
          let object = CGPDFContentStreamGetResource(stream, "XObject", name),
          CGPDFObjectGetValue(object, .stream, &form), let form,
          let dict = CGPDFStreamGetDictionary(form),
          CGPDFDictionaryGetName(dict, "Subtype", &kind), let kind, String(cString: kind) == "Form",
          CGPDFDictionaryGetDictionary(dict, "Resources", &resources), let resources,
          visited.insert(form).inserted else { return }
    let content = CGPDFContentStreamCreateWithStream(form, resources, stream)
    defer { CGPDFContentStreamRelease(content) }
    let child = PdfSpacing(page, text, content, table)
    child.depth = depth + 1
    child.visited = visited
    if child.scan() { corrections.merge(child.corrections) { old, _ in old } }
    visited = child.visited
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

  private var face: CGPDFDictionaryRef? {
    var value: CGPDFDictionaryRef?
    guard let font, let object = CGPDFContentStreamGetResource(stream, "Font", font),
          CGPDFObjectGetValue(object, .dictionary, &value) else { return nil }
    return value
  }

  // A simple font can move even ASCII letters and digits to other byte
  // codes. These names are only for matching, never replacement text.
  private static let glyphs = [
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
    "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
    "period": ".", "colon": ":", "semicolon": ";", "comma": ",", "slash": "/",
    "parenleft": "(", "parenright": ")", "quoteright": "’", "quoteleft": "‘",
    "hyphen": "-", "endash": "–", "emdash": "—", "minus": "−", "percent": "%",
    "fi": "fi", "fl": "fl", "ff": "ff", "ffi": "ffi", "ffl": "ffl",
    "uniFB00": "ff", "uniFB01": "fi", "uniFB02": "fl", "uniFB03": "ffi", "uniFB04": "ffl",
  ]
  private static let ligatures = ["ff": "ﬀ", "fi": "ﬁ", "fl": "ﬂ", "ffi": "ﬃ", "ffl": "ﬄ"]

  private var differences: [UInt8: String] {
    guard let font else { return [:] }
    if let known = encodings[font] { return known }
    var result: [UInt8: String] = [:]
    defer { encodings[font] = result }
    var encoding: CGPDFDictionaryRef?
    var codes: CGPDFArrayRef?
    guard let face, CGPDFDictionaryGetDictionary(face, "Encoding", &encoding), let encoding,
          CGPDFDictionaryGetArray(encoding, "Differences", &codes), let codes,
          CGPDFArrayGetCount(codes) <= 512 else { return [:] }
    var code = -1
    for i in 0..<CGPDFArrayGetCount(codes) {
      if CGPDFArrayGetInteger(codes, i, &code) { continue }
      var name: UnsafePointer<CChar>?
      guard let byte = UInt8(exactly: code), CGPDFArrayGetName(codes, i, &name), let name else { break }
      let glyph = String(String(cString: name).prefix { $0 != "." })
      let parts = glyph.split(separator: "_")
      if (1...3).contains(parts.count), parts.allSatisfy({ $0.count == 1 && $0.first!.isASCII && $0.first!.isLetter }) {
        result[byte] = parts.joined()
      } else {
        result[byte] = Self.glyphs[glyph]
      }
      code += 1
    }
    return result
  }

  // Negative TJ adjustments are ordinary word gaps. A line can already
  // contain some spaces, or a font code expanded by PDFKit into a ligature.
  // Match the surrounding literal text once. Keep PDFKit's decoding of
  // those codes and only add whitespace at the measured boundaries.
  private func ordinaryGaps(_ bytes: [UInt8], _ breaks: Set<Int>) {
    guard breaks.count >= 2, bytes.count >= 10, breaks.count < 48, breaks.count < bytes.count - 1 else { return }
    var pattern = ""
    var unknown = 0
    let codes = differences
    for (i, byte) in bytes.enumerated() {
      if breaks.contains(i) { pattern += "( ?)" }
      if let mapped = codes[byte] {
        if let ligature = Self.ligatures[mapped] {
          pattern += "(?:" + mapped + "|" + ligature + ")"
        } else {
          pattern += NSRegularExpression.escapedPattern(for: mapped)
        }
      } else if (33...126).contains(byte) {
        pattern += NSRegularExpression.escapedPattern(for: String(UnicodeScalar(byte)))
      } else {
        unknown += 1
        if unknown > 2 || byte == 32 { return }
        pattern += #"(?:ffi|ffl|fi|fl|ff|[^\s])"#
      }
    }
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
    let matches = regex.matches(in: text as String, range: NSRange(location: 0, length: text.length))
    // The same words can occur inside a long line and again as a
    // separate line. Require full-line context or one still-joined prefix.
    let joined = matches.filter { $0.range.length == bytes.count }
    let candidates = matches.count <= 1 ? matches : joined.filter {
      let line = text.lineRange(for: $0.range)
      return line.location == $0.range.location &&
        (joined.count == 1 || text.substring(with: line).trimmingCharacters(in: .newlines).utf16.count == $0.range.length)
    }
    guard candidates.count == 1, let match = candidates.first else { return }
    for i in 1..<match.numberOfRanges where match.range(at: i).length == 0 {
      corrections[match.range(at: i).location] = " "
    }
  }

  // At a change of typeface the publisher can position each word separately.
  // Only join evidence from consecutive horizontal text matrices on the same
  // baseline. For a simple font its Widths array gives the nominal advance.
  private func positioned(_ bytes: [UInt8], adjustment: CGFloat, firstBreak: Int?) {
    defer { matrix = nil }
    let prior = previous
    previous = nil
    guard let matrix, size > 0, abs(spacing) < 0.05 * size else { return }
    let prefix = bytes.prefix(firstBreak ?? bytes.count).prefix {
      (65...90).contains($0) || (97...122).contains($0)
    }
    guard prefix.count >= 2 else { return }
    let word = String(decoding: prefix, as: UTF8.self)
    let em = matrix.scale * size
    if let prior, abs(matrix.y - prior.y) < em * 0.05, abs(em - prior.em) < em * 0.05,
       (0.15...0.65).contains((matrix.x - prior.end) / em), prior.word.count + word.count >= 8 {
      let joined = prior.word + word
      let range = text.range(of: joined, options: .literal)
      if range.location != NSNotFound && range == text.range(of: joined, options: [.backwards, .literal]) {
        corrections[range.location + prior.word.count] = " "
      }
    }
    guard prefix.count == bytes.count, bytes.count <= 48, let face else { return }
    var first: CGPDFInteger = 0
    var widths: CGPDFArrayRef?
    guard CGPDFDictionaryGetInteger(face, "FirstChar", &first), (0...255).contains(first),
          CGPDFDictionaryGetArray(face, "Widths", &widths), let widths else { return }
    var advance = -adjustment
    for byte in bytes {
      var width: CGPDFReal = 0
      let i = Int(byte) - first
      guard i >= 0, i < CGPDFArrayGetCount(widths), CGPDFArrayGetNumber(widths, i, &width),
            width > 0 else { return }
      advance += width / 1000 + spacing / size
    }
    previous = (word, matrix.x + advance * em, matrix.y, em)
  }

  private func inspect(_ array: CGPDFArrayRef) {
    let count = CGPDFArrayGetCount(array)
    var complete = false
    defer { if !complete { previous = nil; matrix = nil } }
    guard (1...512).contains(count) else { return }
    var totalAdjustment: CGFloat = 0
    var bytes: [UInt8] = []
    var breaks = Set<Int>()
    var adjustment: CGFloat = 0
    var compensated = 0
    for i in 0..<count {
      var value: CGPDFStringRef?
      var number: CGPDFReal = 0
      if CGPDFArrayGetNumber(array, i, &number) {
        if bytes.isEmpty { previous = nil }
        adjustment += number / 1000
        totalAdjustment += number / 1000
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
    positioned(bytes, adjustment: totalAdjustment, firstBreak: breaks.min())
    complete = true
    // A single unadjusted string can use uniform letter spacing for
    // emphasis. Its internal gaps provide no word-boundary evidence.
    guard count >= 3 else { return }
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
