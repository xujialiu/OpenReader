import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Run the production layout, commands, scroll limits and delegate callbacks.
// UIKit supplies the fit-scaled canvas transform and gesture state on device.
it.runIf(process.platform === 'darwin')('keeps the PDF destination visible across resizes until the next gesture (#754)', () => {
  const source = readFileSync('modules/open-reader-pdf/ios/ReaderPdfView.swift', 'utf8');
  function part(start: string, end?: string) {
    const from = source.indexOf(start);
    return source.slice(from, end ? source.indexOf(end, from) : undefined);
  }
  const result = execFileSync('swift', ['-'], { encoding: 'utf8', input: `
import Foundation
import CoreGraphics
struct UIEdgeInsets: Equatable {
  var top: CGFloat = 0, left: CGFloat = 0, bottom: CGFloat = 0, right: CGFloat = 0
}
struct UIAccessibility { static let isReduceMotionEnabled = true }
struct ReaderPdfRange: Decodable {
  let page: Int
  var start = 0, end = 1
}
struct ReaderPdfMark: Decodable {}
class UIView {
  var bounds = CGRect.zero
  func layoutSubviews() {}
}
class UIScrollView: UIView {
  var frame = CGRect.zero { didSet { bounds.size = frame.size } }
  var contentSize = CGSize.zero
  var contentOffset = CGPoint.zero
  var contentInset = UIEdgeInsets(), verticalScrollIndicatorInsets = UIEdgeInsets()
  var isDragging = false, isDecelerating = false, isZooming = false
  var zoomScale: CGFloat = 1 {
    didSet {
      contentSize = canvas!.bounds.size.applying(CGAffineTransform(scaleX: zoomScale, y: zoomScale))
    }
  }
  var minimumZoomScale: CGFloat = 1, maximumZoomScale: CGFloat = 8
  var canvas: ReaderPdfCanvas?
  var panGestureRecognizer = (numberOfTouches: 1, state: 0)
  func addSubview(_ canvas: ReaderPdfCanvas) {
    self.canvas = canvas
    canvas.scroll = self
  }
  func setContentOffset(_ offset: CGPoint, animated: Bool) { contentOffset = offset }
}
class Handles {
  var canvas: ReaderPdfCanvas?, frame = CGRect.zero, isAdjusting = false
  var boxes: [CGRect] = []
  func select(_ ranges: [ReaderPdfRange]) { boxes = ranges.isEmpty ? [] : canvas!.boxes(ranges) }
  func setNeedsDisplay() {}
}
struct Book { let geometryMs = 1 }
class ReaderPdfCanvas: UIView {
  let book: Book, frames: [CGRect]
  var measureOpeningTiles = false
  weak var scroll: UIScrollView!
  init(book: Book, width: CGFloat) {
    self.book = book
    self.frames = (0..<4).map {
      CGRect(x: 0, y: CGFloat($0) * (width * 1.5 + 8), width: width, height: width * 1.5)
    }
    super.init()
    bounds.size = CGSize(width: width, height: frames.last!.maxY)
  }
  var scale: CGAffineTransform { CGAffineTransform(scaleX: scroll.zoomScale, y: scroll.zoomScale) }
  func convert(_ p: CGPoint, from: ReaderPdfView) -> CGPoint {
    CGPoint(x: p.x + scroll.contentOffset.x, y: p.y + scroll.contentOffset.y).applying(
      scale.inverted())
  }
  func convert(_ p: CGPoint, to: UIScrollView) -> CGPoint { p.applying(scale) }
  func convert(_ r: CGRect, to: UIScrollView) -> CGRect { r.applying(scale) }
  func convert(_ r: CGRect, from: ReaderPdfView) -> CGRect {
    CGRect(origin: convert(r.origin, from: from), size: r.size.applying(scale.inverted()))
  }
  func page(at y: CGFloat) -> Int { frames.firstIndex(where: { $0.maxY > y }) ?? frames.count - 1 }
  func display(_ r: CGRect, scale: CGFloat, zooming: Bool) {}
  var dest: CGRect {
    CGRect(x: bounds.width * 0.3, y: frames[1].minY + bounds.width * 1.2, width: 75, height: 12)
  }
  func boxes(_ ranges: [ReaderPdfRange]) -> [CGRect] { [dest] }
}
${part('private struct PdfViewCommand','final class ReaderPdfView')}
class ReaderPdfView: UIView {
  var initialPage = 0, measureOpeningTiles = false, opening: Book? = Book()
  var scroll = UIScrollView(), handles = Handles(), canvas: ReaderPdfCanvas?
  private var waiting: [PdfViewCommand] = []
  var traitCollection = (displayScale: CGFloat(2), active: true)
  func onPdfEvent(_ event: [String: Any]) {}
  func reportOpeningTiles() {}
  ${part('private var current','required init')}
  ${part('override func layoutSubviews()', 'func command(')}
  ${part('private func apply(', 'case .lock:')}
  ${part('case .go:', 'case .paint:')}
    ${part('case .select:', '\n    }')}
    default: break
    }
  }
  ${part('func scrollViewWillBeginDragging','func scrollViewDidScroll')}
  ${part('func scrollViewWillBeginZooming')}
extension ReaderPdfView {

  func go(_ mode: String) {
    if mode == "heading" {
      let command = #"{"kind":"go","page":1,"ranges":[{"page":1,"start":0,"end":1}]}"#
      apply(try! JSONDecoder().decode(PdfViewCommand.self, from: Data(command.utf8)))
    }
    if mode == "selection" {
      scrollViewWillBeginDragging(scroll)
      scroll.contentOffset.y = canvas!.convert(canvas!.dest, to: scroll).minY - scroll.contentInset.top - 175
      refresh()
      let command = #"{"kind":"select","ranges":[{"page":1,"start":0,"end":1}]}"#
      apply(try! JSONDecoder().decode(PdfViewCommand.self, from: Data(command.utf8)))
    }
    if mode == "link" {
      goToDestination(1, box: CGRect(origin: canvas!.dest.origin, size: CGSize(width: 1, height: 1)), position: 0)
    }
    if mode == "following" {
      following = ReaderPdfTarget([canvas!.dest], position: 0.5)
      follow(animate: false)
    }
    if mode == "page" { goToPage(1) }
  }

  func check(_ mode: String, _ zoom: CGFloat) {
    if scroll.bounds.width != bounds.width || handles.frame.width != bounds.width ||
       abs(scroll.contentSize.width - bounds.width * zoom) > 0.001 ||
       abs(canvas!.convert(canvas!.frames[1], to: scroll).width - bounds.width * zoom) > 0.001 {
      print("width", bounds.width, scroll.contentSize.width, zoom)
    }
    let target = canvas!.convert(canvas!.dest, to: scroll)
    let visible = scroll.readerPdfViewport.visible(from: scroll.contentOffset)
    if mode == "page" {
      let top = canvas!.convert(canvas!.frames[1], to: scroll).minY
      if abs(top - visible.minY) > 1 { print("page", top, visible.minY) }
    } else if !visible.contains(target) {
      print(mode, bounds.width, target.minY - visible.minY, "outside", visible.height)
    }
    if abs(scroll.zoomScale / scroll.minimumZoomScale - zoom) > 0.001 { print("zoom") }
  }
}

let portrait = CGSize(width: 402, height: 874), landscape = CGSize(width: 812, height: 402)
for mode in ["heading", "following", "page", "link", "selection"] {
  for start in [portrait, landscape] {
    for early in [true, false] {
      for zoom: CGFloat in [1, 2] {
        let view = ReaderPdfView()
        func resize(_ size: CGSize) {
          func measure() {
            view.setInsets(top: size == portrait ? 98 : 0, bottom: size == portrait ? 175 : 108, openBottom: nil)
          }
          if early { measure() }
          view.bounds.size = size
          view.layoutSubviews()
          if !early { measure() }
        }
        resize(start)
        let original = view.canvas!
        view.scroll.zoomScale = zoom
        view.go(mode)
        view.check(mode, zoom)
        let other = start == portrait ? landscape : portrait
        resize(other)
        view.check(mode, zoom)
        resize(start)
        view.check(mode, zoom)
        if original !== view.canvas { print("remounted") }
        if mode == "heading" || mode == "selection" {
          if early { view.scrollViewWillBeginDragging(view.scroll) }
          else { view.scrollViewWillBeginZooming(view.scroll, with: nil) }
          view.scroll.contentOffset = CGPoint(x: 0, y: -view.scroll.contentInset.top)
          resize(other)
          if abs(view.scroll.contentOffset.y + view.scroll.contentInset.top) > 1 { print("stale heading") }
        }
      }
    }
  }
}
` });
  expect(result.trim()).toBe('');
}, 30_000);
