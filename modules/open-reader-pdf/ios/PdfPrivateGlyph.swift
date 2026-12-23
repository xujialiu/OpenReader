import CoreText
import CryptoKit
import Foundation

/// Verified spellings of isolated glyphs in small Identity-H subsets.
/// Only the original single UTF-16 code unit is used for PDFKit ranges.
struct PdfPrivateGlyph {
  let unit: UInt16
  let letters: String?
  let width: CGFloat

  // One explicit bfchar map or bounded consecutive CID ranges.
  static func unicodePairs(_ face: CGPDFDictionaryRef, wide: Bool) -> [UInt16: UInt16] {
    var mapping: CGPDFStreamRef?
    var inherited: CGPDFObjectRef?
    var length: CGPDFInteger = 0
    var format = CGPDFDataFormat.raw
    guard CGPDFDictionaryGetStream(face, "ToUnicode", &mapping), let mapping,
          let dict = CGPDFStreamGetDictionary(mapping),
          CGPDFDictionaryGetInteger(dict, "Length", &length), (1...8192).contains(length),
          !CGPDFDictionaryGetObject(dict, "UseCMap", &inherited),
          let data = CGPDFStreamCopyData(mapping, &format) as Data?, format == .raw, data.count <= 8192,
          let map = String(data: data, encoding: .ascii),
          !map.contains("usecmap") else { return [:] }
    let tokens = map.replacingOccurrences(of: "><", with: "> <").split(whereSeparator: \.isNewline)
      .flatMap { $0.prefix { $0 != "%" }.split(whereSeparator: \.isWhitespace) }
    func code(_ token: Substring) -> UInt16? {
      guard token.count == (wide ? 6 : 4), token.first == "<", token.last == ">" else { return nil }
      return UInt16(token.dropFirst().dropLast(), radix: 16)
    }
    let ranges = tokens.contains("beginbfrange")
    if ranges && (!wide || tokens.contains("beginbfchar")) { return [:] }
    let op = ranges ? "bfrange" : "bfchar"
    let stride = ranges ? 3 : 2
    guard let space = tokens.firstIndex(of: "begincodespacerange"), space > 0,
          tokens[space - 1] == "1", tokens.firstIndex(of: "endcodespacerange") == space + 3,
          let low = code(tokens[space + 1]), let high = code(tokens[space + 2]), low <= high,
          let begin = tokens.firstIndex(of: Substring("begin" + op)), begin > space + 3,
          begin == tokens.lastIndex(of: Substring("begin" + op)), let count = Int(tokens[begin - 1]),
          (1...64).contains(count), tokens.firstIndex(of: Substring("end" + op)) == begin + count * stride + 1
    else { return [:] }
    var result: [UInt16: UInt16] = [:]
    for i in 0..<count {
      let at = begin + 1 + stride * i, value = tokens[at + stride - 1]
      guard let first = code(tokens[at]), let last = code(tokens[at + stride - 2]),
            first >= low, last <= high, first <= last, last - first < 64,
            value.count == 6, value.first == "<", value.last == ">",
            let unit = UInt16(value.dropFirst().dropLast(), radix: 16),
            unit <= UInt16.max - (last - first) else { return [:] }
      for entry in first...last {
        guard result.count < 64, result[entry] == nil else { return [:] }
        result[entry] = unit + (entry - first)
      }
    }
    return result
  }

  static func read(_ face: CGPDFDictionaryRef) -> [UInt16: PdfPrivateGlyph] {
    var name: UnsafePointer<CChar>?
    var descendants, widths, values: CGPDFArrayRef?
    var cid, descriptor: CGPDFDictionaryRef?
    var file: CGPDFStreamRef?
    var start: CGPDFInteger = 0, length: CGPDFInteger = 0
    guard CGPDFDictionaryGetName(face, "Encoding", &name), name.map({ String(cString: $0) }) == "Identity-H",
          CGPDFDictionaryGetArray(face, "DescendantFonts", &descendants), let descendants,
          CGPDFArrayGetCount(descendants) == 1, CGPDFArrayGetDictionary(descendants, 0, &cid), let cid,
          CGPDFDictionaryGetName(cid, "Subtype", &name), name.map({ String(cString: $0) }) == "CIDFontType0",
          CGPDFDictionaryGetArray(cid, "W", &widths), let widths, (2...3).contains(CGPDFArrayGetCount(widths)),
          CGPDFArrayGetInteger(widths, 0, &start), (0...255).contains(start),
          CGPDFDictionaryGetDictionary(cid, "FontDescriptor", &descriptor), let descriptor,
          CGPDFDictionaryGetStream(descriptor, "FontFile3", &file), let file,
          let dict = CGPDFStreamGetDictionary(file),
          CGPDFDictionaryGetName(dict, "Subtype", &name), name.map({ String(cString: $0) }) == "CIDFontType0C",
          CGPDFDictionaryGetInteger(dict, "Length", &length), (1...65536).contains(length) else { return [:] }
    let pairs = unicodePairs(face, wide: true)
    var format = CGPDFDataFormat.raw
    guard !pairs.isEmpty, let data = CGPDFStreamCopyData(file, &format) as Data?, format == .raw,
          data.count <= 65536, let provider = CGDataProvider(data: data as CFData),
          let font = CGFont(provider), font.numberOfGlyphs <= 128 else { return [:] }
    let ct = CTFontCreateWithGraphicsFont(font, 1000, nil, nil)
    var result: [UInt16: PdfPrivateGlyph] = [:]
    for (code, unit) in pairs where code > 0 && Int(code) >= start {
      var width: CGFloat = 0
      var end: CGPDFInteger = 0
      if CGPDFArrayGetCount(widths) == 2, CGPDFArrayGetArray(widths, 1, &values), let values {
        let index = Int(code) - start
        guard index < CGPDFArrayGetCount(values), CGPDFArrayGetNumber(values, index, &width) else { continue }
      } else {
        guard CGPDFArrayGetCount(widths) == 3, CGPDFArrayGetInteger(widths, 1, &end),
              Int(code) <= end, CGPDFArrayGetNumber(widths, 2, &width) else { continue }
      }
      var glyph = CTFontGetGlyphWithName(ct, String(format: "cid%05d", Int(code)) as CFString)
      guard glyph != 0, width > 0,
            abs(CTFontGetAdvancesForGlyphs(ct, .horizontal, &glyph, nil, 1) - width) < 0.5 else { continue }
      // A symbol or thin space can still establish the following pen.
      var letters: String?
      if (0xe000...0xf8ff).contains(unit) {
        if let path = CTFontCreatePathForGlyph(ct, glyph, nil) {
          letters = spelling(path)
        } else if (180...340).contains(width) &&
                    CTFontGetBoundingRectsForGlyphs(ct, .horizontal, &glyph, nil, 1).isEmpty {
          letters = " "
        }
      }
      result[code] = PdfPrivateGlyph(unit: unit, letters: letters, width: width / 1000)
    }
    return result
  }

  // Each path element contributes its kind and control points in tenths
  // of a 1/1000 em. Ignore the subset name, glyph number and private code.
  static func spelling(_ path: CGPath) -> String? {
    var values: [Int32] = []
    var valid = true
    path.applyWithBlock { pointer in
      let element = pointer.pointee
      let kind = Int(element.type.rawValue)
      guard valid, values.count < 2048, (0...4).contains(kind) else { valid = false; return }
      values.append(Int32(kind))
      for i in 0..<[1, 1, 2, 3, 0][kind] {
        let point = element.points[i]
        for value in [point.x, point.y] {
          guard abs(value) < 10000 else { valid = false; return }
          values.append(Int32((value * 10).rounded()).littleEndian)
        }
      }
    }
    guard valid, !values.isEmpty else { return nil }
    let digest = SHA256.hash(data: values.withUnsafeBytes { Data($0) })
    return reviewed[digest.prefix(12).map { String(format: "%02x", $0) }.joined()]
  }

  // Rendered and checked individually (#737, ADR 0103). A new or
  // slightly different outline has no default spelling.
  private static let reviewed = [
    "e2ed91ed66227c6b7f948a17": "-",
    "402ebecf10378136323dc013": "-",
    "697e0eaa42429f7e9bf45c01": "fi",
    "2325621bbe77a4ae2b609469": "fi",
    "0b4eab5308631910899a839a": "fi",
    "bbcc6e13408937f2d7147f58": "fi",
    "4adcbfdc594094b572793fd5": "fi",
    "24c24096ed34a2b87a21cafe": "fi",
    "b5584dcc4ddd572ae34d0cb6": "fi",
    "519f0b8afbfde18acaee5779": "fi",
    "8773e03a9cb4b58ed4c18ec0": "fi",
    "d1d29c0027bdcbf573459620": "fi",
    "a359944c0a5330bb9f5599ac": "fl",
    "3b8c8304becd5ce0ff2b2eef": "fl",
    "3c6dda56b6dd5a7c2ae4460d": "fl",
    "4a556a02b78d1f860709cce6": "fl",
    "68e6f264513654fa914cc658": "fl",
    "5a3045673ef0a37282837372": "fl",
    "cb90952fd1e0d891bc5c1248": "fl",
    "251efed0ea5f521888582983": "fl",
    "68c5ce41cdb54896e74e0318": "fl",
    "c0506a731eca4a534cf0438a": "fl",
    "7defcc4733b7a576ccce7cfd": "ff",
    "ec9a097c70d6c1d1e8b1801b": "ff",
    "10de334e329af4687b83d6b0": "ff",
    "325fe4530fc3a84f04e00975": "ff",
    "da36a4a6f834969e9e3a2384": "ff",
    "198b22996c6322fb0099376f": "ff",
    "1b37ca652a1c198b433afb81": "ff",
    "e0899ad91b1855bd0fdf0476": "ff",
    "116c10a5e8d95b325b24a121": "ff",
    "b0bb6313855da584aab26c60": "ff",
    "905eddfdefbe8b05c6f66ecc": "Th",
    "155e7c288f8b93ce7362dd49": "Th",
    "a64c3a57fa79e0126c8f4db4": "ft",
    "1f305b168d715f9401956b6f": "ft",
    "e5ae9d7781a67b5f022845ec": "ffi",
    "73546236764d89c8006dae7b": "ffi",
    "52a1eca598dce4e76f56acb6": "ffi",
    "d70a168edd927f561b545e99": "ffi",
    "5a1d7ba68757919bfb9d3a02": "ffi",
    "14682e489b1c68ecd9d6e089": "ffl",
  ]
}
