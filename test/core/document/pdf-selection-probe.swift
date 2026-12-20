import PDFKit

// Exercise the same source offsets against three separate PDFDocuments:
// extraction, the displayed page and the reopened outgoing copy.
@main
enum SelectionProbe {
  struct Request: Decodable {
    let points: [[Double]]
    let order: [ReaderPdfRange]
    let drags: [[Int]]
    let marks: [Mark]
    struct Mark: Decodable { let ranges: [ReaderPdfRange] }
  }

  static func box(_ rect: CGRect) -> [CGFloat] {
    [rect.minX, rect.minY, rect.width, rect.height]
  }

  static func main() throws {
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    let input = FileHandle.standardInput.readDataToEndOfFile()
    if input == Data("null".utf8) {
      print(try ReaderPdfSource.extract(url.absoluteString))
      return
    }
    let request = try JSONDecoder().decode(Request.self, from: input)
    let document = PDFDocument(url: url)!
    let order = ReaderPdfOrder(request.order)
    let points = request.points.map { (document.page(at: Int($0[0]))!, CGPoint(x: $0[1], y: $0[2])) }
    let hits = points.map { ReaderPdfRange.hit(on: $0.0, at: $0.1) }
    let selections = request.drags.map { indices -> [[String: Int]] in
      guard let fixed = hits[indices[0]]?.word, let rect = fixed.lines(in: document).first else { return [] }
      let anchor = CGPoint(x: rect.minX + 0.1, y: rect.midY)
      let (target, point) = points[indices[1]]
      return order.drag(from: fixed, start: true, at: anchor, to: target, at: point, in: document).map(\.event)
    }
    let boxes = request.marks.map { $0.ranges.flatMap { $0.lines(in: document).map(box) } }
    let marks = (try JSONSerialization.jsonObject(with: input) as! [String: Any])["marks"]!
    let copy = url.deletingLastPathComponent().appendingPathComponent("output.pdf")
    try ReaderPdfSource.export(url.absoluteString, copy.absoluteString,
                               String(decoding: try JSONSerialization.data(withJSONObject: marks), as: UTF8.self))
    let shared = PDFDocument(url: copy)!
    var annotations: [[String: Any]] = []
    for i in 0..<shared.pageCount {
      for mark in shared.page(at: i)!.annotations where mark.userName == "OpenReader" {
        let points = mark.quadrilateralPoints!.map(\.pointValue)
        let quads = stride(from: 0, to: points.count, by: 4).map { offset in
          let bounds = points[offset..<(offset + 4)].reduce(CGRect.null) { $0.union(CGRect(origin: $1, size: .zero)) }
          return box(bounds.offsetBy(dx: mark.bounds.minX, dy: mark.bounds.minY))
        }
        annotations.append(["page": i, "note": mark.contents as Any, "bounds": box(mark.bounds), "quads": quads])
      }
    }
    let result: [String: Any] = ["words": hits.map { $0.map { [$0.word.event] } ?? [] },
                                 "offsets": hits.map { $0?.offset ?? -1 }, "boxes": boxes,
                                 "selections": selections, "annotations": annotations]
    print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
  }
}
