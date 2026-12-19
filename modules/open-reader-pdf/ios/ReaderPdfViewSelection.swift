import PDFKit
import UIKit

// PDFKit supplies the word and multi-page selections. The two grips live
// outside the zooming canvas, so a saved passage can have draggable ends
// without installing a second selection menu over the Drawer.
final class ReaderPdfSelection: UIView {
  var order = ReaderPdfOrder()
  weak var canvas: ReaderPdfCanvas? { didSet { select([]) } }
  var changed: (([ReaderPdfRange], CGRect) -> Void)?
  private var ranges: [ReaderPdfRange] = []
  private var boxes: [CGRect] = []
  private var fixed: (page: PDFPage, point: CGPoint)?
  private var dragOrigin: CGPoint = .zero
  private var finger: CGPoint = .zero
  private var pressing = false
  var isAdjusting: Bool { pressing || fixed != nil }
  private var edgeTimer: Timer?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged)))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func select(_ ranges: [ReaderPdfRange]) {
    endDrag()
    update(ranges)
  }

  private func update(_ ranges: [ReaderPdfRange]) {
    let boxes = canvas?.boxes(ranges) ?? []
    self.ranges = boxes.isEmpty ? [] : ranges
    self.boxes = boxes
    canvas?.select(boxes)
    setNeedsDisplay()
  }

  func clear() -> Bool {
    guard !ranges.isEmpty else { return false }
    select([])
    publish()
    return true
  }

  private func publish() {
    let box = boxes.reduce(CGRect.null) { $0.union($1) }
    changed?(ranges, box.isNull ? .zero : convert(box, from: canvas))
  }

  private struct Grip {
    let first: Bool
    let line: CGRect
    var x: CGFloat { first ? line.minX : line.maxX }
    var centre: CGPoint { CGPoint(x: x, y: first ? line.minY - 5 : line.maxY + 5) }
    func distance(to point: CGPoint) -> CGFloat { hypot(point.x - centre.x, point.y - centre.y) }
  }

  private var grips: [Grip] {
    guard let canvas, let start = boxes.first, let end = boxes.last else { return [] }
    return [Grip(first: true, line: convert(start, from: canvas)),
            Grip(first: false, line: convert(end, from: canvas))]
  }

  override func draw(_ rect: CGRect) {
    tintColor.setFill()
    for grip in grips {
      UIRectFill(CGRect(x: grip.x - 1, y: grip.line.minY, width: 2, height: grip.line.height))
      UIBezierPath(ovalIn: CGRect(x: grip.x - 5, y: grip.centre.y - 5, width: 10, height: 10)).fill()
    }
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    grips.contains { $0.distance(to: point) <= 22 }
  }

  @objc func pressed(_ gesture: UILongPressGestureRecognizer) {
    guard let canvas else { return }
    let point = gesture.location(in: self)
    switch gesture.state {
    case .began:
      let local = gesture.location(in: canvas)
      let index = canvas.page(at: local.y)
      guard canvas.frames[index].contains(local), let page = canvas.book.document.page(at: index),
            let hit = ReaderPdfRange.hit(on: page, at: local.applying(canvas.transform(index).inverted())) else { return }
      select([hit.word])
      pressing = true
      dragOrigin = point
    case .changed:
      guard pressing else { return }
      if fixed == nil {
        guard hypot(point.x - dragOrigin.x, point.y - dragOrigin.y) > 8 else { return }
        anchor(start: point.y > dragOrigin.y + 6 || (point.y >= dragOrigin.y - 6 && point.x > dragOrigin.x))
      }
      move(to: point)
    case .ended, .cancelled, .failed:
      guard pressing else { return }
      endDrag()
      if !ranges.isEmpty { publish() }
    default: break
    }
  }

  @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
    let delta = gesture.translation(in: self)
    switch gesture.state {
    case .began:
      let point = gesture.location(in: self)
      let initial = CGPoint(x: point.x - delta.x, y: point.y - delta.y)
      guard let grip = grips.min(by: { $0.distance(to: initial) < $1.distance(to: initial) }) else { return }
      anchor(start: !grip.first)
      dragOrigin = CGPoint(x: grip.x, y: grip.line.midY)
      fallthrough
    case .changed:
      move(to: CGPoint(x: dragOrigin.x + delta.x, y: dragOrigin.y + delta.y))
    case .ended, .cancelled, .failed:
      guard fixed != nil else { return }
      endDrag()
      publish()
    default: break
    }
  }

  private func anchor(start: Bool) {
    guard let canvas, let range = start ? ranges.first : ranges.last,
          let box = start ? boxes.first : boxes.last,
          let page = canvas.book.document.page(at: range.page) else { return }
    let x = start ? box.minX + 0.1 : box.maxX - 0.1
    fixed = (page, CGPoint(x: x, y: box.midY).applying(canvas.transform(range.page).inverted()))
  }

  private func move(to point: CGPoint) {
    guard fixed != nil else { return }
    finger = point
    extend()
    if edgeTimer == nil {
      let timer = Timer(timeInterval: 1 / 30, repeats: true) { [weak self] timer in
        MainActor.assumeIsolated {
          guard let self else { timer.invalidate(); return }
          self.scrollAtEdge()
        }
      }
      edgeTimer = timer
      RunLoop.main.add(timer, forMode: .common)
    }
  }

  private func extend() {
    guard let canvas, let fixed else { return }
    let local = convert(finger, to: canvas)
    let index = canvas.page(at: local.y)
    let document = canvas.book.document
    guard let page = document.page(at: index) else { return }
    let point = local.applying(canvas.transform(index).inverted())
    guard let native = document.selection(from: fixed.page, at: fixed.point, to: page, at: point) else { return }
    let next = order.selection(ReaderPdfRange.ranges(of: native), in: document)
    if !next.isEmpty, next != ranges { update(next) }
  }

  private func scrollAtEdge() {
    guard let scroll = canvas?.superview as? UIScrollView, scroll.isScrollEnabled else { return }
    let inset = scroll.contentInset
    func step(_ value: CGFloat, _ extent: CGFloat) -> CGFloat {
      if value < 24 { return -8 }
      if value > extent - 24 { return 8 }
      return 0
    }
    let old = scroll.contentOffset
    let x = old.x + step(finger.x, bounds.width)
    let y = old.y + step(finger.y - inset.top, bounds.height - inset.top - inset.bottom)
    let next = scroll.readerPdfViewport.clamped(CGPoint(x: x, y: y))
    if next != old {
      scroll.contentOffset = next
      extend()
    }
  }

  private func endDrag() {
    pressing = false
    fixed = nil
    edgeTimer?.invalidate()
    edgeTimer = nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { endDrag() }
  }
}
