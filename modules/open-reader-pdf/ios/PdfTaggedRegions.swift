import CoreGraphics

/// Printed layout boxes in PDF user space. Only transfer value types across
/// the independent PDFDocument instances used for batched extraction.
struct PdfTaggedRegion: Sendable {
  let bounds: CGRect
  let figure: Bool

  func displayed(in crop: CGRect, transform: CGAffineTransform) -> CGRect? {
    let box = bounds.applying(transform).intersection(crop)
    guard !box.isEmpty else { return nil }
    // A page-sized background image can sit underneath a selectable OCR layer.
    if figure && box.width * box.height >= 0.9 * crop.width * crop.height { return nil }
    return box
  }
}

enum PdfTaggedRegions {
  static func read(_ document: CGPDFDocument?) -> [Int: [PdfTaggedRegion]] {
    guard let document, let catalog = document.catalog,
          let root = dictionary(catalog, "StructTreeRoot") else { return [:] }
    let roles = dictionary(root, "RoleMap")
    let classes = dictionary(root, "ClassMap")
    var boxes: [CGPDFDictionaryRef: [PdfTaggedRegion]] = [:]
    var visited = Set<CGPDFDictionaryRef>()
    var remaining = 500_000

    // A Table may name pages only on its descendants. Never apply a shared
    // BBox to each page of a multi-page element. An unresolved leaf makes
    // the owning element ambiguous too.
    typealias Pages = Set<CGPDFDictionaryRef?>
    func walk(_ object: CGPDFObjectRef, page: CGPDFDictionaryRef?, depth: Int) throws -> Pages {
      remaining -= 1
      guard remaining >= 0, depth < 128 else { throw Invalid.tree }
      var array: CGPDFArrayRef?
      if CGPDFObjectGetValue(object, .array, &array), let array {
        var pages = Pages()
        for index in 0..<CGPDFArrayGetCount(array) {
          var child: CGPDFObjectRef?
          guard CGPDFArrayGetObject(array, index, &child), let child else { throw Invalid.tree }
          pages.formUnion(try walk(child, page: page, depth: depth + 1))
        }
        return pages
      }
      var node: CGPDFDictionaryRef?
      guard CGPDFObjectGetValue(object, .dictionary, &node), let node else { return [page] }
      guard visited.insert(node).inserted else { throw Invalid.tree }
      let ownPage = dictionary(node, "Pg")
      let current = ownPage ?? page
      var child: CGPDFObjectRef?
      // An empty structural cell has no marked content and no page to add.
      // An MCR or OBJR leaf, in contrast, needs its page resolved.
      let role = name(node, "S")
      var pages: Pages = current == nil && role != nil ? [] : [current]
      if CGPDFDictionaryGetObject(node, "K", &child), let child {
        pages = try walk(child, page: current, depth: depth + 1)
        if let ownPage { pages.insert(ownPage) }
      }
      if pages.count == 1, let owner = pages.first ?? nil, let role {
        var standard = role
        var mapped = Set<String>()
        while standard != "Figure" && standard != "Table", let roles,
              mapped.count < 16, mapped.insert(standard).inserted, let next = name(roles, standard) {
          standard = next
        }
        if (standard == "Figure" || standard == "Table"), let rect = layoutBounds(node, classes: classes) {
          boxes[owner, default: []].append(PdfTaggedRegion(bounds: rect, figure: standard == "Figure"))
        }
      }
      return pages
    }

    var kids: CGPDFObjectRef?
    guard CGPDFDictionaryGetObject(root, "K", &kids), let kids,
          (try? walk(kids, page: nil, depth: 0)) != nil, !boxes.isEmpty else { return [:] }
    var result: [Int: [PdfTaggedRegion]] = [:]
    for index in 0..<document.numberOfPages {
      if let key = document.page(at: index + 1)?.dictionary, let regions = boxes[key] {
        result[index] = regions
      }
    }
    return result
  }

  private enum Invalid: Error { case tree }

  private static func dictionary(_ object: CGPDFDictionaryRef, _ key: String) -> CGPDFDictionaryRef? {
    var value: CGPDFDictionaryRef?
    return CGPDFDictionaryGetDictionary(object, key, &value) ? value : nil
  }

  private static func name(_ object: CGPDFDictionaryRef, _ key: String) -> String? {
    var value: UnsafePointer<CChar>?
    return CGPDFDictionaryGetName(object, key, &value) ? value.map { String(cString: $0) } : nil
  }

  private static func layoutBounds(_ element: CGPDFDictionaryRef, classes: CGPDFDictionaryRef?) -> CGRect? {
    func bounds(_ attributes: CGPDFDictionaryRef) -> CGRect? {
      var box: CGPDFArrayRef?
      var x: CGFloat = 0, y: CGFloat = 0, right: CGFloat = 0, top: CGFloat = 0
      guard name(attributes, "O") == "Layout", CGPDFDictionaryGetArray(attributes, "BBox", &box),
            let box, CGPDFArrayGetCount(box) == 4, CGPDFArrayGetNumber(box, 0, &x),
            CGPDFArrayGetNumber(box, 1, &y), CGPDFArrayGetNumber(box, 2, &right),
            CGPDFArrayGetNumber(box, 3, &top), x.isFinite, y.isFinite, right.isFinite, top.isFinite,
            right > x, top > y else { return nil }
      return CGRect(x: x, y: y, width: right - x, height: top - y)
    }
    func attributeBox(_ object: CGPDFDictionaryRef, _ key: String) -> CGRect? {
      if let attributes = dictionary(object, key) { return bounds(attributes) }
      var array: CGPDFArrayRef?
      guard CGPDFDictionaryGetArray(object, key, &array), let array, CGPDFArrayGetCount(array) <= 128 else { return nil }
      // Entries may be interleaved with revision numbers.
      for i in (0..<CGPDFArrayGetCount(array)).reversed() {
        var attributes: CGPDFDictionaryRef?
        if CGPDFArrayGetDictionary(array, i, &attributes), let attributes, let rect = bounds(attributes) { return rect }
      }
      return nil
    }
    if let rect = attributeBox(element, "A") { return rect }
    guard let classes else { return nil }
    if let key = name(element, "C") { return attributeBox(classes, key) }
    var names: CGPDFArrayRef?
    if CGPDFDictionaryGetArray(element, "C", &names), let names, CGPDFArrayGetCount(names) <= 128 {
      for i in (0..<CGPDFArrayGetCount(names)).reversed() {
        var key: UnsafePointer<CChar>?
        if CGPDFArrayGetName(names, i, &key), let key, let rect = attributeBox(classes, String(cString: key)) {
          return rect
        }
      }
    }
    return nil
  }
}
