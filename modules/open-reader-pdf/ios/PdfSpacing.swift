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
  struct Origin {
    let point: CGPoint
    let size: CGFloat
    let clip: CGRect?
    var literal: String?
  }

  struct Analysis {
    let insertions: [PdfInsertion]?
    let origins: [Origin]
    /// One-for-one spelling corrections in the original UTF-16 coordinates.
    let alignedText: String?
    let expansions: [PdfInsertion]?
  }

  private struct TextState {
    var spacing: CGFloat = 0
    var size: CGFloat = 0
    var font: String?
    var horizontalScale: CGFloat = 100
    var wordSpacing: CGFloat = 0
    var leading: CGFloat = 0
    var transform: CGAffineTransform? = .identity
    var glyphTransform: CGAffineTransform? = .identity
  }

  private var style = TextState()
  private var saved: [TextState] = []
  private var excessSaves = 0
  private var encodings: [String: [UInt8: String]] = [:]
  private var greekLetters: [String: [UInt8: String]] = [:]
  private var ligatureMaps: [String: [UInt8: String]] = [:]
  private var replacements: [Int: String] = [:]
  private var privateFonts: [String: [UInt16: PdfPrivateGlyph]] = [:]
  private var expansions: [Int: String] = [:]
  private var conflicts = Set<Int>()
  private lazy var hasPrivateText = (text as String).utf16.contains { (0xe000...0xf8ff).contains($0) }
  private typealias Matrix = (x: CGFloat, y: CGFloat, scale: CGFloat, vertical: CGFloat)
  private var glyphPen: Matrix?
  private var lineMatrix: Matrix?
  private var matrix: Matrix?
  private struct PositionedWord {
    let pattern: String
    let length: Int
    let x: CGFloat
    let end: CGFloat?
    let y: CGFloat
    let em: CGFloat
    let narrow: Bool
  }
  private var positionedWords: [PositionedWord] = []
  private var spaceOrigin: CGFloat?
  // A separately drawn space supplies an origin directly. An inferred
  // gap also has to match a known word advance in the preceding array.
  private typealias ProseGap = (expected: CGFloat?, end: CGFloat, y: CGFloat, em: CGFloat, pattern: String)
  private var proseGap: ProseGap?
  private var trailingSpace: ProseGap?
  private struct CompressedRun {
    let literal: String
    let breaks: [Int]
    let gap: CGFloat
    let origin: Matrix
    let style: TextState
    let confirmed: Bool
  }
  private var previousCompressed: CompressedRun?
  private var corrections: [Int: String] = [:]
  private var clip: CGRect?
  private var origins: [Origin] = []
  private var titleOrigins = false
  private let text: NSString
  private let page: PDFPage
  private lazy var sameOffsets = page.string?.utf16.elementsEqual((text as String).utf16) == true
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
    analyze(page, text: text)?.insertions
  }

  static func analyze(_ page: PDFPage, text: String, titleOrigins: Bool = false) -> Analysis? {
    guard !text.isEmpty, let ref = page.pageRef, let table = CGPDFOperatorTableCreate() else { return nil }
    defer { CGPDFOperatorTableRelease(table) }
    let stream = CGPDFContentStreamCreateWithPage(ref)
    defer { CGPDFContentStreamRelease(stream) }
    let state = PdfSpacing(page, text as NSString, stream, table)
    state.titleOrigins = titleOrigins
    CGPDFOperatorTableSetCallback(table, "Do") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var name: UnsafePointer<CChar>?
      guard CGPDFScannerPopName(scanner, &name), let name else { return }
      state.trailingSpace = nil
      state.inspectForm(name)
    }
    CGPDFOperatorTableSetCallback(table, "Tf") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.style.size)
      var name: UnsafePointer<CChar>?
      state.style.font = CGPDFScannerPopName(scanner, &name) ? name.map { String(cString: $0) } : nil
    }
    CGPDFOperatorTableSetCallback(table, "Tc") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.style.spacing)
    }
    CGPDFOperatorTableSetCallback(table, "BT") { _, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      let space = state.trailingSpace
      state.resetPosition()
      state.proseGap = space
      state.lineMatrix = (0, 0, 1, 1)
      state.matrix = state.lineMatrix
    }
    CGPDFOperatorTableSetCallback(table, "Td") { scanner, info in
      guard let info else { return }
      Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue().move(scanner, setLeading: false)
    }
    CGPDFOperatorTableSetCallback(table, "TD") { scanner, info in
      guard let info else { return }
      Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue().move(scanner, setLeading: true)
    }
    CGPDFOperatorTableSetCallback(table, "TL") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.style.leading)
    }
    CGPDFOperatorTableSetCallback(table, "T*") { _, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      state.finishWords()
      state.moveLine(x: 0, y: -state.style.leading)
    }
    CGPDFOperatorTableSetCallback(table, "q") { _, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      state.resetPosition()
      if state.saved.count < 64 {
        state.saved.append(state.style)
      } else { state.excessSaves += 1 }
    }
    CGPDFOperatorTableSetCallback(table, "Q") { _, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      state.resetPosition()
      if state.excessSaves > 0 { state.excessSaves -= 1 }
      else if let saved = state.saved.popLast() { state.style = saved }
    }
    CGPDFOperatorTableSetCallback(table, "Tz") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      state.resetPosition()
      CGPDFScannerPopNumber(scanner, &state.style.horizontalScale)
    }
    CGPDFOperatorTableSetCallback(table, "Tw") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      CGPDFScannerPopNumber(scanner, &state.style.wordSpacing)
    }
    CGPDFOperatorTableSetCallback(table, "cm") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      state.resetPosition()
      guard let m = PdfSpacing.readMatrix(scanner, allowReflection: true) else {
        state.style.transform = nil
        state.style.glyphTransform = nil
        return
      }
      let change = CGAffineTransform(a: m.scale, b: 0, c: 0, d: m.vertical, tx: m.x, ty: m.y)
      // Two vertical reflections can cancel before the text object.
      // Keep the original spacing pass restricted to positive transforms.
      state.style.glyphTransform = state.style.glyphTransform.map { change.concatenating($0) }
      state.style.transform = m.vertical > 0 ? state.style.transform.map { change.concatenating($0) } : nil
    }
    CGPDFOperatorTableSetCallback(table, "ET") { _, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      // A tagged inline expression can start a new text object after
      // the space. Carry only its evidence, never the old text matrix.
      let space = state.drawnSpace
      state.resetPosition()
      state.trailingSpace = space
    }
    for op in ["'", "\""] {
      CGPDFOperatorTableSetCallback(table, op) { _, info in
        guard let info else { return }
        let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
        state.resetPosition()
      }
    }
    CGPDFOperatorTableSetCallback(table, "Tm") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      guard let m = PdfSpacing.readMatrix(scanner) else { state.resetPosition(); return }
      state.matrix = m
      state.lineMatrix = m
    }
    CGPDFOperatorTableSetCallback(table, "Tj") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var value: CGPDFStringRef?
      guard CGPDFScannerPopString(scanner, &value), let value,
            let data = CGPDFStringGetBytePtr(value), CGPDFStringGetLength(value) <= 256 else {
        state.resetPosition()
        return
      }
      state.positioned(Array(UnsafeBufferPointer(start: data, count: CGPDFStringGetLength(value))),
                       adjustment: 0, breaks: [])
    }
    CGPDFOperatorTableSetCallback(table, "TJ") { scanner, info in
      guard let info else { return }
      let state = Unmanaged<PdfSpacing>.fromOpaque(info).takeUnretainedValue()
      var array: CGPDFArrayRef?
      guard state.style.size > 0,
            CGPDFScannerPopArray(scanner, &array), let array else { return }
      state.inspect(array)
    }
    guard state.scan() else { return nil }
    state.punctuationSpaces()
    let insertions = state.corrections.sorted { $0.key < $1.key }
      .map { PdfInsertion(at: $0.key, text: $0.value) }
    let clipped = state.origins.contains { origin in
      guard let clip = origin.clip else { return false }
      // An off-page label can fall outside a page-sized form on every
      // page of a book. Its clip cannot hide text inside the crop box.
      return !clip.contains(origin.point) && !clip.contains(page.bounds(for: .cropBox))
    }
    let aligned = state.replacements.isEmpty ? nil : NSMutableString(string: text)
    for (offset, glyph) in state.replacements {
      aligned?.replaceCharacters(in: NSRange(location: offset, length: 1), with: glyph)
    }
    return Analysis(insertions: insertions.isEmpty ? nil : insertions,
                    origins: (clipped || titleOrigins) && state.origins.count < 8192 ? state.origins : [],
                    alignedText: aligned as String?,
                    expansions: state.expansions.isEmpty ? nil : state.expansions.sorted { $0.key < $1.key }
                      .map { PdfInsertion(at: $0.key, text: $0.value) })
  }

  private func scan() -> Bool {
    let scanner = CGPDFScannerCreate(stream, table, Unmanaged.passUnretained(self).toOpaque())
    defer { CGPDFScannerRelease(scanner) }
    guard CGPDFScannerScan(scanner) else { return false }
    finishWords()
    return true
  }

  private static func readMatrix(_ scanner: CGPDFScannerRef, allowReflection: Bool = false) -> Matrix? {
    var x: CGPDFReal = 0, y: CGPDFReal = 0
    var a: CGPDFReal = 0, b: CGPDFReal = 0, c: CGPDFReal = 0, d: CGPDFReal = 0
    guard CGPDFScannerPopNumber(scanner, &y), CGPDFScannerPopNumber(scanner, &x),
          CGPDFScannerPopNumber(scanner, &d), CGPDFScannerPopNumber(scanner, &c),
          CGPDFScannerPopNumber(scanner, &b), CGPDFScannerPopNumber(scanner, &a),
          a > 0, b == 0, c == 0, d > 0 || (allowReflection && d < 0) else { return nil }
    return (x, y, a, d)
  }

  private func move(_ scanner: CGPDFScannerRef, setLeading: Bool) {
    var x: CGPDFReal = 0, y: CGPDFReal = 0
    guard CGPDFScannerPopNumber(scanner, &y), CGPDFScannerPopNumber(scanner, &x) else {
      resetPosition()
      return
    }
    if setLeading { style.leading = -y }
    moveLine(x: x, y: y)
  }

  private func moveLine(x: CGFloat, y: CGFloat) {
    guard let base = lineMatrix else { resetPosition(); return }
    lineMatrix = (base.x + x * base.scale, base.y + y * base.vertical, base.scale, base.vertical)
    matrix = lineMatrix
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
    child.style.transform = style.transform
    var formMatrix: CGPDFArrayRef?
    if CGPDFDictionaryGetArray(dict, "Matrix", &formMatrix), let formMatrix {
      let identity: [CGFloat] = [1, 0, 0, 1, 0, 0]
      for (i, expected) in identity.enumerated() {
        var value: CGPDFReal = 0
        if !CGPDFArrayGetNumber(formMatrix, i, &value) || value != expected { child.style.transform = nil }
      }
    }
    var bbox: CGPDFArrayRef?
    var x: CGPDFReal = 0, y: CGPDFReal = 0, right: CGPDFReal = 0, top: CGPDFReal = 0
    if let transform = child.style.transform,
       CGPDFDictionaryGetArray(dict, "BBox", &bbox), let bbox,
       CGPDFArrayGetNumber(bbox, 0, &x), CGPDFArrayGetNumber(bbox, 1, &y),
       CGPDFArrayGetNumber(bbox, 2, &right), CGPDFArrayGetNumber(bbox, 3, &top),
       right > x, top > y {
      child.clip = CGRect(x: x, y: y, width: right - x, height: top - y).applying(transform)
    }
    child.depth = depth + 1
    child.visited = visited
    if child.scan() {
      corrections.merge(child.corrections) { old, _ in old }
      origins.append(contentsOf: child.origins.prefix(8192 - origins.count))
    }
    visited = child.visited
  }

  // At a change of font PDFKit can give a wide punctuation advance to
  // the preceding token instead of returning a space. Only split where
  // the measured advance and surrounding characters support a boundary.
  // Start every alternative at literal punctuation so ICU can skip ordinary
  // prose. At an opening quote the preceding letter owns the measured advance.
  private static let punctuation = try! NSRegularExpression(
    pattern: #",(?<=\d,)(?=\d+–\d)|\.(?=[A-Z][a-z])|“(?<=[a-z ]([a-z])“)"#
  )

  private func punctuationSpaces() {
    let span = NSRange(location: 0, length: text.length)
    for match in Self.punctuation.matches(in: text as String, range: span) {
      let letter = match.range(at: 1)
      let isLetter = letter.location != NSNotFound
      let range = isLetter ? letter : match.range
      guard let box = page.selection(for: range)?.bounds(for: page),
            box.width > box.height * (isLetter ? 0.42 : 0.30)
      else { continue }
      corrections[NSMaxRange(range)] = " "
    }
  }

  private var face: CGPDFDictionaryRef? {
    var value: CGPDFDictionaryRef?
    guard let font = style.font, let object = CGPDFContentStreamGetResource(stream, "Font", font),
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
    "quotedblleft": "“", "quotedblright": "”",
    "hyphen": "-", "endash": "–", "emdash": "—", "minus": "−", "percent": "%", "copyright": "©",
    "underscore": "_", "ampersand": "&", "bracketleft": "[", "bracketright": "]",
    "fi": "fi", "fl": "fl", "ff": "ff", "ffi": "ffi", "ffl": "ffl",
    "uniFB00": "ff", "uniFB01": "fi", "uniFB02": "fl", "uniFB03": "ffi", "uniFB04": "ffl",
  ]
  private static let ligatures = ["ff": "ﬀ", "fi": "ﬁ", "fl": "ﬂ", "ffi": "ﬃ", "ffl": "ﬄ"]
  private static let greek = [
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "zeta": "ζ",
    "eta": "η", "theta": "θ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ",
    "nu": "ν", "xi": "ξ", "omicron": "ο", "pi": "π", "rho": "ρ", "sigma": "σ",
    "tau": "τ", "upsilon": "υ", "phi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
  ]

  // Accept only a small, explicit one-byte bfchar map. Encoding alone
  // cannot disambiguate a glyph from a real space. Do not interpret
  // inherited maps, ranges or multi-unit replacements.
  private func unicodeLigatures(_ font: String) -> [UInt8: String] {
    if let cached = ligatureMaps[font] { return cached }
    ligatureMaps[font] = [:]
    guard let face else { return [:] }
    var result: [UInt8: String] = [:]
    for (code, unit) in PdfPrivateGlyph.unicodePairs(face, wide: false) {
      if unit == 0xfb01 { result[UInt8(code)] = "ﬁ" }
      if unit == 0xfb02 { result[UInt8(code)] = "ﬂ" }
    }
    ligatureMaps[font] = result
    return result
  }

  private static let innerSpace = try! NSRegularExpression(pattern: #"(?<=[A-Za-z]) (?=[A-Za-z])"#)

  private func inspectLigature(_ byte: UInt8, at matrix: Matrix, transform: CGAffineTransform) {
    guard let font = style.font, let name = differences[byte], let glyph = Self.ligatures[name],
          unicodeLigatures(font)[byte] == glyph, let width = advance([byte], adjustment: 0) else { return }
    let em = matrix.scale * style.size
    let point = CGPoint(x: matrix.x + width * em / 2, y: matrix.y + em / 4).applying(transform)
    guard let line = page.selectionForLine(at: point), line.numberOfTextRanges(on: page) == 1 else { return }
    let range = NSIntersectionRange(line.range(at: 0, on: page), NSRange(location: 0, length: text.length))
    guard range.length > 0, range.length <= 512 else { return }
    let matches = Self.innerSpace.matches(in: text as String, range: range).filter {
      located($0.range, left: matrix.x, right: matrix.x + width * em, baseline: matrix.y, em: em)
    }
    guard matches.count == 1, let offset = matches.first?.range.location else { return }
    replacements[offset] = glyph
  }

  private static func pattern(for glyph: String) -> String {
    if let ligature = ligatures[glyph] { return "(?:" + glyph + "|" + ligature + ")" }
    return NSRegularExpression.escapedPattern(for: glyph)
  }

  private var differences: [UInt8: String] {
    guard let font = style.font else { return [:] }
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
        if let letter = Self.greek[glyph] { greekLetters[font, default: [:]][byte] = letter }
      }
      code += 1
    }
    return result
  }

  // Negative TJ adjustments are ordinary word gaps. A line can already
  // contain some spaces, or a font code expanded by PDFKit into a ligature.
  // Match the surrounding literal text once. Keep PDFKit's decoding of
  // those codes and only add whitespace at the measured boundaries.
  private func ordinaryGaps(_ bytes: [UInt8], _ breaks: Set<Int>, _ origin: Matrix?, _ adjustment: CGFloat) {
    guard breaks.count >= 2, bytes.count >= 10, breaks.count < 48, breaks.count < bytes.count - 1 else { return }
    var pattern = ""
    var unknown = 0
    let codes = differences
    for (i, byte) in bytes.enumerated() {
      if breaks.contains(i) { pattern += "( ?)" }
      if let mapped = codes[byte] {
        pattern += Self.pattern(for: mapped)
      } else if (33...126).contains(byte) {
        pattern += NSRegularExpression.escapedPattern(for: String(UnicodeScalar(byte)))
      } else {
        unknown += 1
        if unknown > 2 || byte == 32 { return }
        pattern += #"(?:ffi|ffl|fi|fl|ff|[^\s])"#
      }
    }
    applyGaps(pattern, compactLength: bytes.count) { range in
      self.located(range, bytes, origin, adjustment)
    }
  }

  @discardableResult
  private func applyGaps(_ pattern: String, compactLength: Int, useLineContext: Bool = true,
                         locate: (NSRange) -> Bool) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
    var matches = regex.matches(in: text as String, range: NSRange(location: 0, length: text.length))
    if matches.count > 1 {
      guard matches.count <= 16 else { return false }
      let placed = matches.filter { locate($0.range) }
      if !placed.isEmpty || !useLineContext { matches = placed }
      if !useLineContext && matches.count != 1 { return false }
    }
    // The same words can occur inside a long line and again as a
    // separate line. Require full-line context or one still-joined prefix.
    let joined = matches.filter { $0.range.length == compactLength }
    let candidates = matches.count <= 1 ? matches : joined.filter {
      let line = text.lineRange(for: $0.range)
      return line.location == $0.range.location &&
        (joined.count == 1 || text.substring(with: line).trimmingCharacters(in: .newlines).utf16.count == $0.range.length)
    }
    guard candidates.count == 1, let match = candidates.first else { return false }
    for i in 1..<match.numberOfRanges where match.range(at: i).length == 0 {
      corrections[match.range(at: i).location] = " "
    }
    return true
  }

  private func resetPosition() {
    finishWords()
    previousCompressed = nil
    trailingSpace = nil
    lineMatrix = nil
    glyphPen = nil
    matrix = nil
  }

  // Short words often repeat. Require a unique match for the whole group,
  // and reject runs of individually tracked letters.
  private func finishWords() {
    defer {
      positionedWords.removeAll(keepingCapacity: true)
      spaceOrigin = nil
      proseGap = nil
    }
    guard positionedWords.count >= 2, !matchWords(positionedWords[...]) else { return }
    // A mismatch across a narrow space must not discard the evidence
    // for the independently positioned phrases on either side.
    var start = 0
    for i in positionedWords.indices where positionedWords[i].narrow {
      _ = matchWords(positionedWords[start..<i])
      start = i
    }
    if start > 0 { _ = matchWords(positionedWords[start...]) }
  }

  private func matchWords(_ words: ArraySlice<PositionedWord>) -> Bool {
    guard words.count >= 2, let first = words.first, let last = words.last else { return false }
    let length = words.reduce(0) { $0 + $1.length }
    guard length >= 8, words.filter({ $0.length >= 2 }).count >= 2 else { return false }
    let pattern = words.map(\.pattern).joined(separator: "( ?)")
    return applyGaps(pattern, compactLength: length, useLineContext: false) { range in
      guard let end = last.end else { return false }
      return located(range, left: first.x, right: end, baseline: last.y, em: last.em)
    }
  }

  private var drawnSpace: ProseGap? {
    guard let spaceOrigin, let last = positionedWords.last else { return nil }
    if positionedWords.allSatisfy({ $0.length == 1 }) {
      return (nil, spaceOrigin, last.y, last.em, last.pattern)
    }
    return (nil, spaceOrigin, last.y, last.em, positionedWords.map(\.pattern).joined(separator: "( ?)"))
  }

  // PDFKit divides a missing space between adjacent selections. Require
  // the exact text and a selection edge at the measured midpoint.
  private func confirmedGap(_ prior: ProseGap, before letter: String, bytes: [UInt8], at matrix: Matrix, em: CGFloat) -> Bool {
    guard abs(em - prior.em) < em * 0.01, abs(matrix.y - prior.y) < em * 0.01,
          let width = advance([bytes[0]], adjustment: 0), let transform = style.transform, sameOffsets
    else { return false }
    let gap = (matrix.x - prior.end) / em
    guard (0.125...0.55).contains(gap) else { return false }
    if let expected = prior.expected, abs(expected - gap) >= 0.01 { return false }
    let word = bytes.count >= 3 && letter.first?.isASCII == true &&
      bytes[1...2].allSatisfy { (97...122).contains($0) }
    let suffix = word ? "(?=" + String(decoding: bytes[1...2], as: UTF8.self) + ")" : ""
    guard let regex = try? NSRegularExpression(pattern: prior.pattern + letter + suffix) else { return false }
    let matches = regex.matches(in: text as String, range: NSRange(location: 0, length: text.length))
    guard matches.count <= 16 else { return false }
    let placed = matches.filter { match in
      let glyph = NSRange(location: NSMaxRange(match.range) - 1, length: 1)
      guard let box = page.selection(for: glyph)?.bounds(for: page).applying(transform.inverted()) else { return false }
      return box.minY <= matrix.y && matrix.y <= box.maxY &&
        abs(box.minX - (prior.end + matrix.x) / 2) < em * 0.025 &&
        abs(box.maxX - (matrix.x + em * (width - style.spacing / style.size))) < em * 0.25
    }
    guard placed.count == 1, let match = placed.first else { return false }
    let offset = NSMaxRange(match.range) - 1
    let prefix = text.substring(with: match.range).dropLast()
    guard let last = prefix.last, last.isLetter || last.isNumber || ".,)]".contains(last) else { return false }
    let lower = prefix.filter { $0.isASCII && $0.isLowercase }.count
    guard lower >= 4 || (prior.expected == nil && (word || lower >= 3)) else { return false }
    for i in 1..<match.numberOfRanges where match.range(at: i).length == 0 {
      corrections[match.range(at: i).location] = " "
    }
    corrections[offset] = " "
    return true
  }

  private func positionedPattern(_ bytes: [UInt8], _ breaks: Set<Int>) -> String? {
    let codes = differences
    var word = ""
    for (index, byte) in bytes.enumerated() {
      if breaks.contains(index) { word += "( ?)" }
      if let glyph = codes[byte] { word += Self.pattern(for: glyph) }
      else if (33...126).contains(byte) { word += Self.pattern(for: String(UnicodeScalar(byte))) }
      else { return nil }
    }
    return word
  }

  // A private code point has no document-wide meaning. Locate the
  // individual glyph on the original PDFKit line, including repeats.
  private func inspectPrivate(_ cid: UInt16, at matrix: Matrix, transform: CGAffineTransform) {
    guard let font = style.font, hasPrivateText, sameOffsets else { return }
    if privateFonts[font] == nil {
      guard privateFonts.count < 128, let face else { return }
      privateFonts[font] = PdfPrivateGlyph.read(face)
    }
    guard let glyph = privateFonts[font]?[cid] else { return }
    let em = matrix.scale * style.size
    let right = matrix.x + glyph.width * em
    // A later private glyph in this same text object can follow
    // directly after another run without a new positioning operator.
    glyphPen = (right + style.spacing * matrix.scale, matrix.y, matrix.scale, matrix.vertical)
    guard let letters = glyph.letters else { return }
    let point = CGPoint(x: (matrix.x + right) / 2, y: matrix.y + em / 4).applying(transform)
    guard let line = page.selectionForLine(at: point), line.numberOfTextRanges(on: page) == 1 else { return }
    let range = NSIntersectionRange(line.range(at: 0, on: page), NSRange(location: 0, length: text.length))
    guard range.length > 0, range.length <= 512 else { return }
    var found: Int?
    for offset in range.location..<NSMaxRange(range) where text.character(at: offset) == glyph.unit {
      let span = NSRange(location: offset, length: 1)
      guard let box = page.selection(for: span)?.bounds(for: page).applying(transform.inverted()),
            abs(box.minX - matrix.x) < em * 0.12, abs(box.maxX - right) < em * 0.12,
            box.minY <= matrix.y, matrix.y <= box.maxY else { continue }
      if found != nil { return }
      found = offset
    }
    guard let offset = found, !conflicts.contains(offset) else { return }
    if letters == " " {
      func letter(_ i: Int) -> Bool {
        guard i >= 0, i < text.length else { return false }
        let c = text.character(at: i)
        return (65...90).contains(c) || (97...122).contains(c)
      }
      guard letter(offset - 1), letter(offset + 1) else { return }
    }
    if let prior = expansions[offset], prior != letters {
      conflicts.insert(offset)
      expansions.removeValue(forKey: offset)
    } else { expansions[offset] = letters }
  }

  // Compare the next horizontal text origin with the end of the prior
  // word. Td moves relative to the line origin, not the last glyph.
  private func positioned(_ bytes: [UInt8], adjustment: CGFloat, breaks: Set<Int>, firstColumn: Int? = nil,
                          cidAdjustments: [Int: CGFloat] = [:]) {
    defer { matrix = nil }
    let size = style.size
    // A change to a CID font may follow a kerned run without another
    // positioning operator. Track that advance separately from Td.
    let pen = matrix ?? glyphPen
    glyphPen = nil
    if depth == 0, let pen, size > 0, style.horizontalScale == 100,
       let transform = style.glyphTransform, transform.d > 0, hasPrivateText {
      if !bytes.isEmpty, bytes.count.isMultiple(of: 2), bytes[0] == 0,
         abs(style.spacing) <= size * 0.05, breaks.isEmpty {
        glyphPen = pen
        for i in stride(from: 0, to: bytes.count, by: 2) {
          guard var origin = glyphPen else { break }
          glyphPen = nil
          origin.x -= (cidAdjustments[i] ?? 0) * origin.scale * size
          let cid = UInt16(bytes[i]) << 8 | UInt16(bytes[i + 1])
          inspectPrivate(cid, at: origin, transform: transform)
        }
        if let last = cidAdjustments[bytes.count] { glyphPen?.x -= last * pen.scale * size }
      } else if let dx = advance(bytes, adjustment: adjustment) {
        glyphPen = (pen.x + dx * size * pen.scale, pen.y, pen.scale, pen.vertical)
      }
    }
    if let matrix, let transform = titleOrigins ? style.glyphTransform : style.transform,
       transform.d > 0, size > 0, !bytes.isEmpty, origins.count < 8192 {
      let point = CGPoint(x: matrix.x, y: matrix.y).applying(transform)
      if depth == 0, bytes.count == 1, bytes[0] < 32, style.horizontalScale == 100,
         style.spacing == 0, adjustment == 0, matrix.scale == matrix.vertical {
        inspectLigature(bytes[0], at: matrix, transform: transform)
      }
      var origin = Origin(point: point, size: size * matrix.vertical * transform.d, clip: clip)
      if let clip, !clip.contains(point) {
        let run = bytes.prefix(firstColumn ?? bytes.count)
        if run.allSatisfy({ (32...126).contains($0) }) {
          origin.literal = String(decoding: run, as: UTF8.self)
        }
      }
      origins.append(origin)
    }
    // Check the first glyph across a tag even if tracking or a following
    // symbol prevents measuring the rest of this new text object.
    if let prior = proseGap, prior.expected == nil, let matrix, matrix.scale == matrix.vertical,
       style.horizontalScale == 100, size > 0, let font = style.font, let byte = bytes.first {
      let ascii = byte < 128 ? String(UnicodeScalar(byte)) : nil
      if let mapped = differences[byte] ?? greekLetters[font]?[byte] ?? ascii,
         mapped.count == 1, mapped.first?.isLetter == true {
        _ = confirmedGap(prior, before: mapped, bytes: bytes, at: matrix, em: matrix.scale * size)
      }
      proseGap = nil
    }
    // Negative Tc can kern a two-letter word. The last Tc advances
    // the pen after its final glyph, beyond the measured word width.
    let kernedPair = spaceOrigin != nil && bytes.count == 2 && adjustment == 0 &&
      style.spacing <= -0.05 * size && style.spacing >= -0.10 * size &&
      ((65...90).contains(bytes[0]) || (97...122).contains(bytes[0])) && (97...122).contains(bytes[1])
    guard let matrix, matrix.scale == matrix.vertical, size > 0,
          style.horizontalScale == 100, abs(style.spacing) < 0.05 * size || kernedPair,
          !bytes.isEmpty, bytes.count <= 48, breaks.count * 2 < bytes.count
    else { finishWords(); return }
    let codes = differences
    // A separately drawn space can overlap the following word. Its
    // origin, unlike its nominal width, marks the end of the last glyph
    // even when the final character advance includes tracking.
    if bytes == [32], codes[32] == nil {
      spaceOrigin = nil
      proseGap = nil
      var encoding: UnsafePointer<CChar>?
      var mapping: CGPDFObjectRef?
      if let prior = positionedWords.last, let end = prior.end, abs(matrix.y - prior.y) < prior.em * 0.01,
         abs(matrix.x - end) < prior.em * 0.03, adjustment == 0,
         let face, CGPDFDictionaryGetName(face, "Encoding", &encoding), let encoding,
         String(cString: encoding) == "WinAnsiEncoding",
         !CGPDFDictionaryGetObject(face, "ToUnicode", &mapping) {
        spaceOrigin = matrix.x
      }
      return
    }
    let em = matrix.scale * size
    var variable: String?
    if bytes.count == 1, adjustment == 0, style.spacing == 0, let font = style.font,
       let letter = greekLetters[font]?[bytes[0]], let prior = proseGap ?? drawnSpace,
       confirmedGap(prior, before: letter, bytes: bytes, at: matrix, em: em) {
      variable = letter
    }
    proseGap = nil
    defer { spaceOrigin = nil }
    // A positioned array can itself contain several words. Keep the
    // entire matching context on both sides of the matrix change.
    guard let word = variable ?? positionedPattern(bytes, breaks) else { finishWords(); return }
    var narrow = false
    if let prior = positionedWords.last, let end = prior.end {
      let gap = (matrix.x - end) / em
      narrow = gap < 0.15 && spaceOrigin.map { (matrix.x - $0) / em >= 0.125 } == true
      if abs(matrix.y - prior.y) >= em * 0.05 || abs(em - prior.em) >= em * 0.05 ||
          (!narrow && !(0.15...0.65).contains(gap)) || positionedWords.count >= 48 {
        finishWords()
        narrow = false
      }
    }
    let end = advance(bytes, adjustment: adjustment).map {
      matrix.x + ($0 - (kernedPair ? style.spacing / size : 0)) * em
    }
    positionedWords.append(PositionedWord(pattern: word, length: bytes.count, x: matrix.x, end: end,
                                           y: matrix.y, em: em, narrow: narrow))
    if end == nil { finishWords() }
  }

  private func advance(_ bytes: [UInt8], adjustment: CGFloat) -> CGFloat? {
    var first: CGPDFInteger = 0
    var widths: CGPDFArrayRef?
    guard let face,
          CGPDFDictionaryGetInteger(face, "FirstChar", &first), (0...255).contains(first),
          CGPDFDictionaryGetArray(face, "Widths", &widths), let widths else { return nil }
    var advance = -adjustment
    for byte in bytes {
      var width: CGPDFReal = 0
      let i = Int(byte) - first
      guard i >= 0, i < CGPDFArrayGetCount(widths), CGPDFArrayGetNumber(widths, i, &width),
            width > 0 else { return nil }
      advance += width / 1000 + style.spacing / style.size
      if byte == 32 { advance += style.wordSpacing / style.size }
    }
    return advance
  }

  // The text matrix identifies a particular occurrence only when the
  // baseline and both measured edges agree with its PDFKit selection.
  private func located(_ range: NSRange, _ bytes: [UInt8], _ origin: Matrix?, _ adjustment: CGFloat) -> Bool {
    guard let origin, style.horizontalScale == 100,
          let width = advance(bytes, adjustment: adjustment) else { return false }
    let em = origin.scale * style.size
    let right = origin.x + em * (width - style.spacing / style.size)
    return located(range, left: origin.x, right: right, baseline: origin.y, em: em)
  }

  private func located(_ range: NSRange, left: CGFloat, right: CGFloat, baseline: CGFloat, em: CGFloat) -> Bool {
    guard sameOffsets, let transform = style.transform,
          let box = page.selection(for: range)?.bounds(for: page).applying(transform.inverted()) else { return false }
    return abs(box.minX - left) < em * 0.12 && abs(box.maxX - right) < em * 0.12 &&
      box.minY <= baseline && baseline <= box.maxY
  }

  // A raised number or a change of tracking can interrupt a justified line.
  // A short fragment needs a longer neighbour with the same word adjustment
  // on both the printed baseline and the PDFKit line. Never chain short runs.
  private func checkCompressedNeighbour(_ bytes: [UInt8], _ gaps: [Int: CGFloat], gap: CGFloat, confirmed: Bool) {
    let codes = differences
    guard let origin = matrix, style.horizontalScale == 100, style.transform != nil, style.font != nil,
          bytes.allSatisfy({ (33...126).contains($0) && (codes[$0] == nil || codes[$0] == String(UnicodeScalar($0))) })
    else { return }
    let offsets = gaps.keys.sorted()
    if !confirmed {
      let ends = [0] + offsets + [bytes.count]
      guard gaps.count <= 2, zip(ends, ends.dropFirst()).allSatisfy({ $1 - $0 >= 2 }) else { return }
    }
    let run = CompressedRun(literal: String(decoding: bytes, as: UTF8.self), breaks: offsets,
                            gap: gap, origin: origin, style: style, confirmed: confirmed)
    defer { previousCompressed = run }
    guard let prior = previousCompressed, prior.confirmed != confirmed,
          prior.style.font == style.font, prior.style.size == style.size, prior.style.spacing == style.spacing,
          prior.style.transform == style.transform, prior.origin.scale == origin.scale,
          prior.origin.vertical == origin.vertical, prior.origin.x < origin.x,
          abs(prior.origin.y - origin.y) < origin.vertical * style.size * 0.01,
          abs(prior.gap - gap) < 0.001 else { return }
    func unique(_ literal: String) -> NSRange? {
      let match = text.range(of: literal, options: .literal)
      guard match.location != NSNotFound, match == text.range(of: literal, options: [.backwards, .literal])
      else { return nil }
      return match
    }
    guard let left = unique(prior.literal), let right = unique(run.literal), NSMaxRange(left) <= right.location,
          text.lineRange(for: left) == text.lineRange(for: right) else { return }
    let short = confirmed ? prior : run
    let start = confirmed ? left.location : right.location
    for offset in short.breaks where corrections[start + offset] == nil { corrections[start + offset] = " " }
  }

  private func inspect(_ array: CGPDFArrayRef) {
    let size = style.size, spacing = style.spacing
    let count = CGPDFArrayGetCount(array)
    var complete = false
    defer { if !complete { resetPosition() } }
    guard (1...512).contains(count) else { return }
    var totalAdjustment: CGFloat = 0
    var cidAdjustments: [Int: CGFloat] = [:]
    var bytes: [UInt8] = []
    var breaks = Set<Int>()
    var compressed: [Int: CGFloat] = [:]
    var tight: [Int: CGFloat] = [:]
    var squeezed: [Int: CGFloat] = [:]
    var firstColumn: Int?
    var wordGap: CGFloat = 0
    var smallestGap = CGFloat.infinity
    var largestGap: CGFloat = 0
    var adjustment: CGFloat = 0
    var compensated = 0
    for i in 0..<count {
      var value: CGPDFStringRef?
      var number: CGPDFReal = 0
      if CGPDFArrayGetNumber(array, i, &number) {
        if bytes.isEmpty { finishWords() }
        adjustment += number / 1000
        totalAdjustment += number / 1000
        if bytes.isEmpty || bytes.first == 0 { cidAdjustments[bytes.count, default: 0] += number / 1000 }
        continue
      }
      guard CGPDFArrayGetString(array, i, &value), let value,
            let data = CGPDFStringGetBytePtr(value), CGPDFStringGetLength(value) <= 256 else { return }
      for j in 0..<CGPDFStringGetLength(value) {
        guard bytes.count < 256 else { return }
        if !bytes.isEmpty {
          let gap = spacing / size - adjustment
          // One array can span several columns of a clipped form.
          // Record the next origin after a wide horizontal move too.
          if gap > 0.75 && firstColumn == nil { firstColumn = bytes.count }
          if gap > 0.75, clip != nil, let matrix, let transform = style.transform,
             style.horizontalScale == 100, origins.count < 8192,
             let dx = advance(bytes, adjustment: totalAdjustment) {
            let point = CGPoint(x: matrix.x + dx * size * matrix.scale, y: matrix.y).applying(transform)
            origins.append(Origin(point: point, size: size * matrix.vertical * transform.d, clip: clip))
          }
          if gap > 0.15 {
            wordGap = gap
            smallestGap = min(smallestGap, gap)
            largestGap = max(largestGap, gap)
            breaks.insert(bytes.count)
          }
          else if gap >= 0.105 && adjustment < -0.10 {
            if adjustment < -0.15 && gap >= 0.125 { compressed[bytes.count] = gap }
            tight[bytes.count] = gap
          }
          else if gap >= 0.08 && adjustment <= -0.11 && spacing < 0 && spacing >= -0.04 * size {
            squeezed[bytes.count] = gap
          }
          else if abs(gap) < 0.06 { compensated += 1 }
        }
        bytes.append(data[j])
        adjustment = 0
      }
    }
    // With negative tracking the same word adjustment can yield less
    // than 0.15 em. Require a repeated, consistent gap and substantially
    // more ordinary letter advances. Never promote isolated kerning.
    if breaks.isEmpty, compressed.count >= 3, compensated >= 2 * compressed.count,
       let low = compressed.values.min(), let high = compressed.values.max(), high - low < 0.005 {
      breaks.formUnion(compressed.keys)
    } else if bytes.count >= 24, tight.count >= 3, tight.count > breaks.count,
              compensated >= 2 * (tight.count + breaks.count), abs(spacing) <= size * 0.03,
              let low = tight.values.min(), let high = tight.values.max(), high - low < 0.008,
              bytes.filter({ (97...122).contains($0) }).count >= bytes.count / 2 {
      // Narrow prose can also contain wider spaces around symbols.
      // Require long, predominantly lowercase text for this weaker signal.
      breaks.formUnion(tight.keys)
    } else if breaks.isEmpty, tight.isEmpty, bytes.count >= 10,
              compensated >= 2 * squeezed.count,
              let low = squeezed.values.min(), let high = squeezed.values.max(), high - low < 0.001,
              bytes.filter({ (97...122).contains($0) }).count >= bytes.count / 2 {
      // Negative Tc can shrink a repeated 0.1194 em TJ advance to 0.0913 em.
      // Below 0.105 em require one consistent word gap, allowing only rounding.
      let confirmed = bytes.count >= 24 && squeezed.count >= 3
      if confirmed { breaks.formUnion(squeezed.keys) }
      checkCompressedNeighbour(bytes, squeezed, gap: low, confirmed: confirmed)
    }
    let origin = matrix
    positioned(bytes, adjustment: totalAdjustment, breaks: breaks, firstColumn: firstColumn, cidAdjustments: cidAdjustments)
    complete = true
    if let word = positionedWords.last, let end = word.end, bytes.count >= 6, (0.18...0.55).contains(wordGap),
       largestGap - smallestGap < 0.01, abs(spacing) < size * 0.01, adjustment == 0 {
      proseGap = (wordGap, end, word.y, word.em, word.pattern)
    } else if let origin, origin.scale == origin.vertical, style.horizontalScale == 100,
              (0.18...0.55).contains(spacing / size), (5...48).contains(bytes.count),
              compensated + breaks.count == bytes.count - 1, adjustment == 0,
              breaks.count <= 1, breaks.isEmpty || abs(wordGap - spacing / size) < 0.01,
              let pattern = positionedPattern(bytes, breaks),
              let width = advance(bytes, adjustment: totalAdjustment) {
      // The final Tc is the word gap when TJ cancels it inside the word.
      let em = origin.scale * size
      proseGap = (spacing / size, origin.x + (width - spacing / size) * em,
                  origin.y, em, pattern)
    }
    // A single unadjusted string can use uniform letter spacing for
    // emphasis. Its internal gaps provide no word-boundary evidence.
    guard count >= 3 else { return }
    // A short final line can have just two long words. Demand an exact,
    // unique whole-line match before trusting an isolated adjustment.
    if breaks.count == 1, let split = breaks.first, (0.20...0.55).contains(wordGap),
       abs(spacing) < size * 0.03, compensated >= bytes.count - 3,
       bytes.count >= 24, split >= 8, bytes.count - split >= 8,
       bytes.dropLast(bytes.last == 46 ? 1 : 0).allSatisfy({ (97...122).contains($0) }) {
      let compact = String(decoding: bytes, as: UTF8.self)
      let match = text.range(of: compact, options: .literal)
      if match.location != NSNotFound, match == text.range(of: compact, options: [.backwards, .literal]),
         text.substring(with: text.lineRange(for: match)).trimmingCharacters(in: .newlines) == compact {
        corrections[match.location + split] = " "
      }
      return
    }
    if spacing <= size * 0.2 {
      ordinaryGaps(bytes, breaks, origin, totalAdjustment - adjustment)
      return
    }
    guard !breaks.isEmpty, compensated >= 2, compensated >= breaks.count else { return }
    compensatedGaps(bytes, breaks, origin, totalAdjustment - adjustment)
  }

  // A compensated run can contain both surviving spaces and collapsed
  // pairs. Try one omission at a time and let captures locate the original
  // UTF-16 boundaries, even immediately before an existing space.
  private func compensatedGaps(_ bytes: [UInt8], _ breaks: Set<Int>, _ origin: Matrix?, _ adjustment: CGFloat) {
    let codes = differences
    var glyphs: [String] = []
    for byte in bytes {
      if let glyph = codes[byte] { glyphs.append(glyph) }
      else if (33...126).contains(byte) { glyphs.append(String(UnicodeScalar(byte))) }
      else { return }
    }
    let pairs = (1..<(bytes.count - 1)).filter {
      bytes[$0] == bytes[$0 - 1] && !breaks.contains($0) &&
        glyphs[$0].count == 1 && glyphs[$0].first!.isLetter
    }
    guard pairs.count <= 12 else { return }
    var candidates: [(match: NSTextCheckingResult, edits: [String], missing: Bool)] = []
    var intact = IndexSet()
    var variants = [[]] + pairs.map { [$0] }
    // Allow one extra attempt only when the two pairs are the only
    // possibilities in a long, strongly compensated run.
    if pairs.count == 2, pairs[1] > pairs[0] + 1, bytes.count >= 24,
       breaks.count >= 3, style.spacing > style.size * 0.5 {
      variants.append(pairs)
    }
    for missing in variants {
      if missing.count == 2 && (!intact.isEmpty || !candidates.isEmpty) { break }
      var pattern = ""
      var edits: [String] = []
      for (index, glyph) in glyphs.enumerated() {
        if breaks.contains(index) { pattern += "( ?)"; edits.append(" ") }
        if missing.contains(index) { pattern += "()"; edits.append(glyph) }
        else { pattern += Self.pattern(for: glyph) }
      }
      guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
      for match in regex.matches(in: text as String, range: NSRange(location: 0, length: text.length)) {
        // A shorter prefix of the intact run is not a second occurrence.
        let span = match.range.location..<NSMaxRange(match.range)
        if missing.isEmpty {
          intact.insert(integersIn: span)
          if (1..<match.numberOfRanges).allSatisfy({ match.range(at: $0).length > 0 }) { continue }
        } else if intact.contains(integersIn: span) { continue }
        guard candidates.count < 16 else { return }
        candidates.append((match, edits, !missing.isEmpty))
      }
    }
    // Keep the unique compact match even if other copies already have
    // spaces. A competing dropped-letter match still needs geometry.
    if !candidates.contains(where: { $0.missing }) {
      let compact = candidates.filter { $0.match.range.length == bytes.count }
      if compact.count == 1 { candidates = compact }
    }
    // A different occurrence may still have both letters. For short or
    // repeated candidates require both horizontal edges and the baseline.
    if candidates.count > 1 || (bytes.count < 12 && candidates.first?.missing == true) {
      candidates = candidates.filter { located($0.match.range, bytes, origin, adjustment) }
    }
    guard candidates.count == 1, let candidate = candidates.first else { return }
    var additions: [Int: String] = [:]
    for (index, edit) in candidate.edits.enumerated() {
      let range = candidate.match.range(at: index + 1)
      if range.length == 0 { additions[range.location, default: ""] += edit }
    }
    corrections.merge(additions) { old, new in old == " " ? new : old }
    let end = NSMaxRange(candidate.match.range)
    // A following ligature can use its own font and text operator. Check
    // the last selection for the wide advance before adding a trailing gap.
    if style.spacing > style.size * 0.5, breaks.count >= 2, end < text.length,
       (97...122).contains(text.character(at: end)),
       let box = page.selection(for: NSRange(location: end - 1, length: 1))?.bounds(for: page),
       box.width > box.height * 0.75 {
      corrections[end] = " "
    }
  }
}
