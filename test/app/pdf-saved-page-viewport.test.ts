import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Run the native page jump and inset commands together. The scroll double
// supplies already scaled frames and counts writes, including redundant ones.
it.runIf(process.platform === 'darwin')('aligns the chosen PDF page through late measurements until a newer choice (#728)', () => {
  const source = readFileSync('modules/open-reader-pdf/ios/ReaderPdfView.swift', 'utf8');
  const module = readFileSync('modules/open-reader-pdf/ios/OpenReaderPdfModule.swift', 'utf8');
  const setters = module.slice(module.indexOf('Prop("uri"'), module.indexOf('AsyncFunction("command"'));
  function part(start: string, end: string) {
    const from = source.indexOf(start);
    return source.slice(from, source.indexOf(end, from));
  }
  const result = execFileSync('swift', ['-'], { encoding: 'utf8', input: `
import CoreGraphics
struct UIEdgeInsets: Equatable {
  var top: CGFloat = 0, left: CGFloat = 0, bottom: CGFloat = 0, right: CGFloat = 0
}
class UIScrollView {
  var bounds = CGRect(x: 0, y: 0, width: 375, height: 800)
  var contentSize = CGSize(width: 750, height: 3500)
  var contentInset = UIEdgeInsets(), verticalScrollIndicatorInsets = UIEdgeInsets()
  var isDragging = false, isZooming = false, isDecelerating = false
  var panGestureRecognizer = (numberOfTouches: 1, state: 0)
  var writes = 0
  var contentOffset = CGPoint.zero { didSet { writes += 1 } }
}
struct Range { let page: Int }
class UIView {}
struct Canvas {
  let frames = [0, 1250, 3000].map { CGRect(x: 0, y: $0, width: 750, height: 500) }
  func convert(_ frame: CGRect, to: UIScrollView) -> CGRect { frame }
  func boxes(_ ranges: [Range]) -> [CGRect] { [frames[ranges[0].page]] }
}
struct PdfViewCommand {
  enum Kind { case insets, go }
  let kind: Kind
  var top: CGFloat?, bottom: CGFloat?, openBottom: CGFloat?, page: Int?, ranges: [Range]?
}
${part('struct ReaderPdfViewport', 'final class ReaderPdfView')}
class ReaderPdfView {
  var initialPage = 0, uri: String?
  func open(_ uri: String) { self.uri = uri }
  let scroll = UIScrollView(), canvas: Canvas? = Canvas()
  var handles = (isAdjusting: false, boxes: [CGRect]())
  ${part('private var current', 'required init')}
  func refresh() {}
  func reportOpeningTiles() {}
  func stopGlide() {}
  func follow(animate: Bool) {}
  func onPdfEvent(_ event: [String: Any]) {}
  // Even a passage that happens to land at the page origin is a passage jump.
  func reveal(_ box: CGRect, position: CGFloat, animate: Bool, passage: CGRect? = nil) {
    scroll.contentOffset.y = box.minY - scroll.contentInset.top
  }
  ${part('private func apply(', 'case .lock:')}
  ${part('case .go:', 'case .paint:')}
    }
  }
  ${part('func scrollViewWillBeginDragging', 'func scrollViewDidScroll')}
  ${part('func scrollViewWillBeginZooming', 'private func refresh')}
  ${part('private func goToPage(', 'private func follow(')}
  func inset(_ top: CGFloat, _ bottom: CGFloat = 130) {
    apply(PdfViewCommand(kind: .insets, top: top, bottom: bottom))
  }
  func range(_ page: Int) { apply(PdfViewCommand(kind: .go, page: page, ranges: [Range(page: page)])) }
  func open(_ page: Int) { goToPage(page) }
}
func check(_ ok: Bool, _ label: String) { if !ok { print(label) } }
// Bind the Expo props in either order. No imperative command reaches this view.
struct ReaderPdfInsets { let top, bottom: CGFloat; let openBottom: CGFloat? }
var source: (ReaderPdfView, String) -> Void = { _,_ in }
var initial: (ReaderPdfView, Int) -> Void = { _,_ in }
var measurements: (ReaderPdfView, ReaderPdfInsets) -> Void = { _,_ in }
func Prop(_ key: String, _ set: @escaping (ReaderPdfView, String) -> Void) { source = set }
func Prop(_ key: String, _ fallback: Int, _ set: @escaping (ReaderPdfView, Int) -> Void) { initial = set }
func Prop(_ key: String, _ set: @escaping (ReaderPdfView, ReaderPdfInsets) -> Void) {
  if key == "initialInsets" { measurements = set }
}
${setters}
for sourceFirst in [true, false] {
  for page in 1...2 {
    let view = ReaderPdfView()
    if sourceFirst { source(view, "book") }
    initial(view, page)
    measurements(view, ReaderPdfInsets(top: 48, bottom: 176, openBottom: 128.5))
    if !sourceFirst { source(view, "book") }
    check(view.uri == "book", "source bound")
    view.open(view.initialPage)
    check(view.scroll.contentOffset.y == (page == 1 ? 1202 : 2876), "first frame page \\(page)")
  }
}
for page in 0...2 {
  for top: CGFloat in [29.5, 66, 93] {
    let early = ReaderPdfView(), late = ReaderPdfView()
    early.inset(top)
    early.open(page)
    late.open(page)
    late.inset(top)
    let expected = min(CGFloat([0, 1250, 3000][page]) - top, 2830)
    check(early.scroll.contentOffset.y == expected, "early page \\(page)")
    check(late.scroll.contentOffset.y == expected, "late page \\(page)")
    let writes = late.scroll.writes
    late.inset(top)
    check(late.scroll.writes == writes, "duplicate inset page \\(page)")
  }
}
let view = ReaderPdfView()
view.open(1)
view.scroll.contentOffset.x = 170
view.inset(45)
view.inset(61, 240)
check(view.scroll.contentOffset == CGPoint(x: 170, y: 1189), "horizontal or vertical alignment")
view.open(2)
view.inset(61, 110)
check(view.scroll.contentOffset.y == 2810, "last page clamp")
view.range(1)
view.inset(75)
check(view.scroll.contentOffset.y == 1189, "explicit passage")
view.open(1)
view.scroll.isDragging = true
view.scrollViewWillBeginDragging(view.scroll)
view.inset(55)
check(view.scroll.contentOffset.y == 1175, "drag began")
view.scroll.contentOffset.y = 1348
view.scroll.isDragging = false
view.inset(85)
check(view.scroll.contentOffset.y == 1348, "drag ended")
view.open(1)
view.scroll.contentOffset.y += 12
view.inset(62)
check(view.scroll.contentOffset.y == 1177, "moved away from page top")
view.open(1)
view.scrollViewWillBeginZooming(view.scroll, with: nil)
view.inset(90)
check(view.scroll.contentOffset.y == 1188, "zoom overrides the opening page")
` });
  expect(result.trim()).toBe('');
}, 30_000);
