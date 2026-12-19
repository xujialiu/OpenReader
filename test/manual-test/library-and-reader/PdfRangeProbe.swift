import XCTest

/// Night Sky or Field Notes on iPhone 17 Pro at fit width, page 1 at the top.
/// Run with run-probe.sh PdfRangeProbe UDID OUTPUT --mode columns (or pages).
/// Check the drawer and persisted range separately. Never launches a closed app.
final class PdfRangeProbe: XCTestCase {
  func testDrag() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    guard app.state == .runningForeground, app.frame.width == 402,
          app.descendants(matching: .any)["Night Sky"].exists ||
            app.descendants(matching: .any)["Field Notes"].exists else {
      XCTFail("Stage Night Sky or Field Notes at full width on iPhone 17 Pro")
      return
    }
    let mode = Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String
    let origin = app.coordinate(withNormalizedOffset: .zero)
    func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
      origin.withOffset(CGVector(dx: x, dy: y))
    }
    let start: XCUICoordinate
    let end: XCUICoordinate
    switch mode {
    case "columns":
      start = point(26, 475)
      end = point(328, 289)
    case "pages":
      start = point(219, 475)
      end = point(157, 719)
    default:
      XCTFail("Specify columns or pages")
      return
    }
    print("PDF press \(start.screenPoint) for 0.8s and drag to \(end.screenPoint)")
    start.press(forDuration: 0.8, thenDragTo: end)
    print("Copy selected visible: \(app.descendants(matching: .any)["Copy selected"].waitForExistence(timeout: 5))")
    let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    capture.lifetime = .keepAlways
    add(capture)
  }
}
