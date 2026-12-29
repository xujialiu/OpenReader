import ExpoModulesCore
import PDFKit
import UIKit

private struct PdfViewCommand: Decodable {
  enum Kind: String, Decodable { case go, paint, marks, select, insets, lock, order, place, hold }
  let kind: Kind
  let page: Int?
  let request: Int?
  let ranges: [ReaderPdfRange]?
  let margins: [ReaderPdfRange]?
  let sentence, word: [ReaderPdfRange]?
  let line: ReaderPdfRange?
  let sentenceColour, wordColour: String?
  let follow: Bool?
  let linePosition: CGFloat?
  let marks: [ReaderPdfMark]?
  let top, bottom, openBottom: CGFloat?
  let locked, linksAsText: Bool?
}

// All viewport calculations use scroll content coordinates after zoom.
struct ReaderPdfViewport {
  let size: CGSize
  let content: CGSize
  let top: CGFloat
  let bottom: CGFloat

  var height: CGFloat { max(1, size.height - top - bottom) }

  func visible(from offset: CGPoint) -> CGRect {
    CGRect(x: offset.x, y: offset.y + top, width: size.width, height: height)
  }

  func showsBeginning(_ first: CGRect, from offset: CGPoint) -> Bool {
    visible(from: offset).contains(CGPoint(x: first.minX, y: first.midY))
  }

  func clamped(_ point: CGPoint) -> CGPoint {
    CGPoint(x: max(0, min(point.x, content.width - size.width)),
            y: max(-top, min(point.y, content.height - size.height + bottom)))
  }

  func pageOrigin(_ page: CGRect) -> CGPoint {
    clamped(CGPoint(x: 0, y: page.minY - top))
  }

  func reveal(_ first: CGRect, position: CGFloat, passage: CGRect, from offset: CGPoint,
              openBottom: CGFloat? = nil, progress: CGFloat = 0) -> CGPoint {
    // The continuation may be above the first line, in the next column.
    // Fit the whole passage on each axis where possible, otherwise prefer
    // the beginning. Aim at the first line within those limits.
    let reference = max(1, size.height - top - (openBottom ?? bottom))
    let target = top + min(1, max(0, position)) * reference - first.height * progress
    let vertical = passage.height <= height ? passage : first
    let y = min(vertical.minY - top, max(first.midY - target, vertical.maxY - top - height))
    let horizontal = passage.width <= size.width ? passage : first
    var x = offset.x
    if horizontal.minX < x || horizontal.maxX > x + size.width {
      x = min(horizontal.minX, horizontal.midX - size.width / 2)
    }
    return clamped(CGPoint(x: x, y: y))
  }
}

// Canvas coordinates survive a new fit width, a pinch and new Player insets.
struct ReaderPdfTarget {
  let first: CGRect
  let passage: CGRect
  let position: CGFloat
  let progress: CGFloat

  init?(_ boxes: [CGRect], position: CGFloat, progress: CGFloat = 0) {
    guard let first = boxes.first else { return nil }
    self.first = first
    self.passage = boxes.dropFirst().reduce(first) { $0.union($1) }
    self.position = position
    self.progress = progress
  }

  // Source order, independent of which edge a line is read from (#199).
  // Reject ambiguous selections or a prefix measured on a different line.
  static func progress(word: CGRect, line: [CGRect], prefix: [CGRect]) -> CGFloat {
    guard line.count == 1, prefix.count == 1, let full = line.first, let before = prefix.first,
          full.intersects(word), full.intersects(before), full.width > 0,
          before.width < full.width else { return 0 }
    return before.width / full.width
  }
}

extension UIScrollView {
  var readerPdfViewport: ReaderPdfViewport {
    ReaderPdfViewport(size: bounds.size, content: contentSize, top: contentInset.top, bottom: contentInset.bottom)
  }
}

final class ReaderPdfView: ExpoView, UIScrollViewDelegate {
  let onPdfEvent = EventDispatcher()
  var initialPage = 0
  var measureOpeningTiles = false
  private var openingDragY: CGFloat?

  private let scroll = UIScrollView()
  private let handles = ReaderPdfSelection()
  private var uri: String?
  private var loading: Task<Void, Never>?
  private var opening: ReaderPdfBook?
  private var canvas: ReaderPdfCanvas?
  private var waiting: [PdfViewCommand] = []
  private var current = 0
  // A page-number jump aligns its top. A passage or link has its own
  // destination on that page, expressed before fit scaling and zoom (#754).
  private var requestedPage: (index: Int, destination: ReaderPdfTarget?)?
  private var arranging = false
  private var glidingTo: CGPoint?
  private var following: ReaderPdfTarget?
  private var openBottom: CGFloat?
  private var linksAsText = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.automaticallyAdjustsScrollIndicatorInsets = false
    scroll.delegate = self
    addSubview(scroll)
    addSubview(handles)
    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
    let press = UILongPressGestureRecognizer(target: handles, action: #selector(ReaderPdfSelection.pressed))
    tap.require(toFail: press)
    scroll.addGestureRecognizer(press)
    scroll.addGestureRecognizer(tap)
    handles.changed = { [weak self] ranges, box, adjusted in
      self?.onPdfEvent(["kind": "selection", "ranges": ranges.map(\.event),
                        "top": box.minY, "bottom": box.maxY, "adjusted": adjusted])
    }
  }

  func open(_ uri: String) {
    guard self.uri != uri else { return }
    self.uri = uri
    openingDragY = nil
    opening = nil
    waiting.removeAll()
    handles.order = ReaderPdfOrder()
    handles.canvas = nil
    canvas?.removeFromSuperview()
    canvas = nil
    current = 0
    following = nil
    linksAsText = false
    scroll.isScrollEnabled = true
    requestedPage = (index: 0, destination: nil)
    stopGlide()
    loading?.cancel()
    loading = Task { [weak self] in
      let book = await ReaderPdfBook.load(uri)
      guard let self, !Task.isCancelled else { return }
      guard let book else {
        self.uri = nil
        waiting.removeAll()
        onPdfEvent(["kind": "error", "detail": "Could not open this PDF."])
        return
      }
      opening = book
      setNeedsLayout()
    }
  }

  deinit { loading?.cancel() }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !bounds.isEmpty else { return }
    let previous = scroll.bounds.size
    let selection = previous != bounds.size ? visibleSelection : nil
    var anchor = canvas?.convert(CGPoint(x: previous.width / 2, y: scroll.contentInset.top), from: self)
    if previous != bounds.size, let page = alignedPage { anchor?.y = page.minY }
    arranging = true
    handles.frame = bounds
    scroll.frame = bounds
    let first = opening != nil
    if let book = opening {
      opening = nil
      let view = ReaderPdfCanvas(book: book, width: bounds.width)
      view.measureOpeningTiles = measureOpeningTiles
      canvas = view
      handles.canvas = view
      scroll.addSubview(view)
      scroll.contentSize = view.bounds.size
    }
    if let canvas, first || previous != bounds.size {
      let fit = bounds.width / canvas.bounds.width
      let magnification = first ? 1 : scroll.zoomScale / scroll.minimumZoomScale
      scroll.maximumZoomScale = max(scroll.maximumZoomScale, fit * 8)
      scroll.minimumZoomScale = fit
      scroll.maximumZoomScale = fit * 8
      scroll.zoomScale = fit * magnification
      let origin = CGPoint(x: 0, y: -scroll.contentInset.top)
      if !first, let anchor {
        let point = canvas.convert(anchor, to: scroll)
        scroll.contentOffset = scroll.readerPdfViewport.clamped(CGPoint(x: point.x - bounds.midX, y: point.y + origin.y))
      } else if first && initialPage > 0 && canvas.frames.indices.contains(initialPage) {
        // Consume both props only after opening. Set the initial page before
        // refresh so ready reports it without a spurious Browsing event.
        current = initialPage
        goToPage(initialPage)
      } else {
        scroll.contentOffset = origin
      }
    }
    arranging = false
    if !first && previous != bounds.size {
      if let selection {
        keepVisible(selection)
      } else if let target = requestedPage?.destination, following == nil, canFollow {
        reveal(target.first, position: target.position, animate: false)
      } else {
        follow(animate: false)
      }
    }
    refresh()
    if first {
      onPdfEvent(["kind": "ready", "page": current, "geometryMs": canvas?.book.geometryMs ?? 0,
                  "nativeReadyUptimeMs": ProcessInfo.processInfo.systemUptime * 1000,
                  "nativeReadyAtMs": Date().timeIntervalSince1970 * 1000])
      for command in waiting { apply(command) }
      waiting.removeAll()
    }
  }

  func command(_ json: String) {
    guard let command = try? JSONDecoder().decode(PdfViewCommand.self, from: Data(json.utf8)) else { return }
    if canvas != nil || command.kind == .insets || command.kind == .lock {
      apply(command)
    } else if uri != nil {
      waiting.append(command)
    }
  }

  private func apply(_ command: PdfViewCommand) {
    switch command.kind {
    case .insets:
      guard let top = command.top, let bottom = command.bottom else { return }
      setInsets(top: top, bottom: bottom, openBottom: command.openBottom)
    case .lock:
      if let locked = command.locked { scroll.isScrollEnabled = !locked }
      linksAsText = command.linksAsText == true
    case .hold:
      stopGlide()
    case .place:
      guard let canvas, let request = command.request else { return }
      var event: [String: Any] = ["kind": "place", "request": request, "page": current]
      let visible = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
      let frame = canvas.frames[current]
      let part = canvas.convert(visible, from: scroll).intersection(frame)
      if !part.isEmpty {
        // Crop-relative, top down, after page rotation, as in PdfSource.
        let scale = canvas.book.pages[current].size.width / frame.width
        event["bounds"] = ["x": (part.minX - frame.minX) * scale, "y": (part.minY - frame.minY) * scale,
                           "width": part.width * scale, "height": part.height * scale]
      }
      onPdfEvent(event)
    case .go:
      guard let canvas, let page = command.page, canvas.frames.indices.contains(page) else { return }
      following = nil
      if let first = command.ranges?.first, let box = canvas.boxes([first]).first {
        goToDestination(first.page, box: box, position: 0.5)
      } else {
        goToPage(page)
      }
    case .paint:
      guard let canvas, let sentence = command.sentence, let word = command.word,
            let sentenceColour = command.sentenceColour, let wordColour = command.wordColour else { return }
      let lines = canvas.boxes(sentence)
      let words = canvas.boxes(word)
      canvas.paint(sentence: lines, word: words, sentenceColour: sentenceColour, wordColour: wordColour)
      var progress: CGFloat = 0
      if let line = command.line, let range = word.first, let first = words.first,
         range.page == line.page, line.start < range.start, range.start < line.end {
        let prefix = ReaderPdfRange(page: line.page, start: line.start, end: range.start)
        progress = ReaderPdfTarget.progress(word: first, line: canvas.boxes([line]), prefix: canvas.boxes([prefix]))
      }
      following = command.follow == true ?
        ReaderPdfTarget(words.isEmpty ? lines : words, position: command.linePosition ?? 0.5, progress: progress) : nil
      if following == nil { stopGlide() }
      else { follow(animate: true) }
      if let request = command.request, let first = lines.first, canFollow,
         scroll.readerPdfViewport.showsBeginning(canvas.convert(first, to: scroll), from: scroll.contentOffset) {
        onPdfEvent(["kind": "recover", "request": request])
      }
    case .marks:
      if let marks = command.marks { canvas?.setMarks(marks) }
    case .order:
      if let lines = command.ranges { handles.order = ReaderPdfOrder(lines, margins: command.margins ?? []) }
    case .select:
      if let ranges = command.ranges { handles.select(ranges) }
    }
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    // PDFKit lookup and a busy JS thread can delay delivery independently.
    let tappedAtMs = ProcessInfo.processInfo.systemUptime * 1000
    if handles.clear() { return }
    guard let canvas else { return }
    let location = tap.location(in: canvas)
    let index = canvas.page(at: location.y)
    func report(_ offset: Int) {
      let position = tap.location(in: self)
      onPdfEvent(["kind": "tap", "page": index, "offset": offset, "x": position.x, "y": position.y,
                  "tappedAtMs": tappedAtMs])
    }
    // A miss interrupts two otherwise consecutive taps. No text or Saved
    // Highlight can have a negative source offset.
    guard canvas.frames[index].contains(location), let page = canvas.book.document.page(at: index) else {
      report(-1)
      return
    }
    let point = location.applying(canvas.transform(index).inverted())
    let hit = handles.order.hit(on: page, at: point)
    if hit.map({ linksAsText || canvas.marked(index, $0.offset) }) != true,
       let destination = ReaderPdfPage.localLink(on: page, at: point) {
      let number = destination.page
      following = nil
      onPdfEvent(["kind": "browse"])
      let anchor = destination.point.applying(canvas.transform(number))
      // A coordinate can fall in the cropped margin while the other
      // still locates the passage. Keep the target inside the page.
      let frame = canvas.frames[number]
      if anchor.x.isFinite && anchor.y.isFinite {
        let size = CGSize(width: min(1, frame.width), height: min(1, frame.height))
        let origin = CGPoint(x: max(frame.minX, min(anchor.x, frame.maxX - size.width)),
                             y: max(frame.minY, min(anchor.y, frame.maxY - size.height)))
        let box = CGRect(origin: origin, size: size)
        goToDestination(number, box: box, position: 0)
      } else {
        goToPage(number)
      }
      return
    }
    report(hit?.offset ?? -1)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    glidingTo = nil
    requestedPage = nil
    guard !scrollView.isZooming, scrollView.panGestureRecognizer.numberOfTouches < 2 else { return }
    reportOpeningTiles()
    following = nil
    onPdfEvent(["kind": "browse"])
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if let start = openingDragY, scrollView.isDragging, abs(scrollView.contentOffset.y - start) > 1 {
      openingDragY = nil
      onPdfEvent(["kind": "openingMovement", "deltaY": scrollView.contentOffset.y - start,
                  "movedAtMs": Date().timeIntervalSince1970 * 1000])
    }
    refresh()
  }

  private func reportOpeningTiles() {
    guard let canvas, canvas.measureOpeningTiles else { return }
    canvas.measureOpeningTiles = false
    openingDragY = scroll.contentOffset.y
    let viewport = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
    var sample = canvas.openingTiles(in: canvas.convert(viewport, from: scroll))
    sample["dragAtMs"] = Date().timeIntervalSince1970 * 1000
    sample["page"] = current
    onPdfEvent(sample)
  }
  func scrollViewDidZoom(_ scrollView: UIScrollView) { refresh() }
  func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
    follow(animate: false)
    refresh()
  }
  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    openingDragY = nil
    if !decelerate { follow(animate: false) }
  }
  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { follow(animate: false) }
  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { glidingTo = nil }

  func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
    guard !arranging else { return }
    glidingTo = nil
    requestedPage = nil
  }

  private func refresh() {
    guard !arranging, let canvas else { return }
    canvas.display(canvas.convert(bounds, from: self), scale: traitCollection.displayScale * scroll.zoomScale,
                   zooming: scroll.isZooming)
    handles.setNeedsDisplay()
    let viewport = scroll.readerPdfViewport
    let y = canvas.convert(CGPoint(x: 0, y: viewport.top + viewport.height / 2), from: self).y
    // A short landscape page can lie entirely above the midpoint after a
    // page jump. Keep the explicitly chosen page until the next gesture.
    let page = requestedPage?.index ?? canvas.page(at: y)
    if current != page {
      current = page
      onPdfEvent(["kind": "page", "page": page])
    }
  }

  private func stopGlide() {
    if glidingTo != nil {
      scroll.setContentOffset(scroll.contentOffset, animated: false)
      glidingTo = nil
    }
  }

  private func goToPage(_ number: Int) {
    guard let canvas else { return }
    stopGlide()
    requestedPage = (index: number, destination: nil)
    let page = canvas.convert(canvas.frames[number], to: scroll)
    scroll.contentOffset = scroll.readerPdfViewport.pageOrigin(page)
    refresh()
  }

  private func goToDestination(_ page: Int, box: CGRect, position: CGFloat) {
    requestedPage = (page, ReaderPdfTarget([box], position: position))
    reveal(box, position: position, animate: false)
  }

  // The opening prop can arrive before or after the URI. Keep its geometry
  // on the scroll view so the first layout and live updates use one origin.
  func setInsets(top: CGFloat, bottom: CGFloat, openBottom: CGFloat?) {
    let inset = UIEdgeInsets(top: max(0, top), left: 0, bottom: max(0, bottom), right: 0)
    guard inset != scroll.contentInset || self.openBottom != openBottom else { return }
    self.openBottom = openBottom
    let selection = visibleSelection
    let page = alignedPage
    let atStart = canFollow && scroll.contentOffset.y <= -scroll.contentInset.top
    scroll.contentInset = inset
    scroll.verticalScrollIndicatorInsets = inset
    if let selection {
      keepVisible(selection)
      return
    }
    if let page, let canvas {
      let y = scroll.readerPdfViewport.pageOrigin(canvas.convert(page, to: scroll)).y
      if scroll.contentOffset.y != y { scroll.contentOffset.y = y }
    } else if let target = requestedPage?.destination, let canvas, following == nil, canFollow {
      // A late portrait bar can cover a link that landed at the top edge.
      let box = canvas.convert(target.first, to: scroll)
      let visible = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
      if box.midY < visible.minY || box.midY >= visible.maxY {
        reveal(target.first, position: target.position, animate: false)
      }
    } else if atStart {
      scroll.contentOffset.y = -inset.top
    }
    follow(animate: false)
  }

  // Only retain selected lines the reader was looking at. Browsing away
  // from an active lookup must not snap back on the next turn (#757).
  private var visibleSelection: ReaderPdfTarget? {
    guard canFollow, !handles.boxes.isEmpty, let canvas else { return nil }
    let visible = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
    return ReaderPdfTarget(handles.boxes.filter { visible.intersects(canvas.convert($0, to: scroll)) },
                           position: 0.5)
  }

  private func keepVisible(_ selection: ReaderPdfTarget) {
    guard let canvas, canFollow else { return }
    let visible = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
    guard !visible.contains(canvas.convert(selection.passage, to: scroll)) else { return }
    reveal(selection.first, position: selection.position, animate: false, passage: selection.passage)
  }

  // The bar and Player can be measured after the first page jump. A short
  // last page can still be at its requested origin even when clamped. Check
  // against the old geometry before resizing or applying the new insets.
  private var alignedPage: CGRect? {
    guard canFollow, following == nil, let requestedPage, requestedPage.destination == nil, let canvas else { return nil }
    let frame = canvas.frames[requestedPage.index]
    let origin = scroll.readerPdfViewport.pageOrigin(canvas.convert(frame, to: scroll))
    // Allow pixel rounding, but leave selection edge scrolling alone.
    return abs(scroll.contentOffset.y - origin.y) < 1 ? frame : nil
  }

  private var canFollow: Bool {
    !arranging && !handles.isAdjusting && !scroll.isDragging && !scroll.isZooming && !scroll.isDecelerating
  }

  private func follow(animate: Bool) {
    guard let following, canFollow else { return }
    requestedPage = nil
    reveal(following.first, position: following.position, animate: animate,
           passage: following.passage, progress: following.progress)
  }

  private func reveal(_ box: CGRect, position: CGFloat, animate: Bool, passage: CGRect? = nil, progress: CGFloat = 0) {
    guard let canvas else { return }
    let rect = canvas.convert(box, to: scroll)
    let extent = passage.map { canvas.convert($0, to: scroll) } ?? rect
    let viewport = scroll.readerPdfViewport
    let from = scroll.contentOffset
    let offset = viewport.reveal(rect, position: position, passage: extent, from: from,
                                 openBottom: openBottom, progress: progress)
    let aim = glidingTo ?? from
    if animate && abs(aim.x - offset.x) < 1 && abs(aim.y - offset.y) < 1 { return }
    let glide = animate && !UIAccessibility.isReduceMotionEnabled
      && abs(from.y - offset.y) < viewport.height && abs(from.x - offset.x) < viewport.size.width
    glidingTo = glide ? offset : nil
    scroll.setContentOffset(offset, animated: glide)
    if !glide { refresh() }
  }
}
