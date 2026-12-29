import Foundation

enum PdfLookup {
  // Apple's Unicode word boundaries use the same dictionary breaks as
  // JavaScriptCore for selections such as 学习语言, 你好 and 日本語 (#1011).
  // Ignore segments without word characters, including surrounding quotes.
  private static let words = try! NSRegularExpression(
    pattern: #"\b[\p{Pc}\p{M}\p{Cf}]*[\p{L}\p{Nd}].*?\b"#, options: .useUnicodeWordBoundaries
  )

  static func multipleWords(_ text: String) -> Bool {
    let source = text as NSString
    var previousEnd: Int?
    var multiple = false
    words.enumerateMatches(in: text, range: NSRange(location: 0, length: source.length)) { match, _, stop in
      guard let range = match?.range else { return }
      // The EPUB selection joins word parts across one apostrophe or hyphen.
      if let end = previousEnd,
         range.location != end + 1 || !"-'’‐‑".contains(source.substring(with: NSRange(location: end, length: 1))) {
        multiple = true
        stop.pointee = true
      }
      previousEnd = NSMaxRange(range)
    }
    return multiple
  }
}
