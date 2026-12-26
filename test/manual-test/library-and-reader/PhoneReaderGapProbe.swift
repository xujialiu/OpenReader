import XCTest

/// Stage a paused Document with several screens of text and no forced notice.
/// Compare the retained page landmarks before and after the gap drag.
final class PhoneReaderGapProbe: XCTestCase {
  @MainActor
  func testScrollBetweenButtons() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    let back = app.buttons["Back"].firstMatch
    let more = app.buttons["More actions"].firstMatch
    let show = app.buttons["Show the player"].firstMatch
    func capture(_ name: String) {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
      print("GAP \(name) app=\(app.frame)")
    }
    func landscape(collapsed: Bool) {
      let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
        app.frame.width > app.frame.height &&
          (collapsed ? show.isHittable && !more.exists : back.isHittable && more.isHittable)
      }, object: nil)
      XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
    }
    XCTAssertEqual(app.state, .runningForeground)
    XCUIDevice.shared.orientation = .landscapeRight
    landscape(collapsed: false)
    app.buttons["Collapse the player"].tap()
    landscape(collapsed: true)
    capture("hidden-right")
    XCUIDevice.shared.orientation = .landscapeLeft
    landscape(collapsed: true)
    capture("hidden-left")
    show.tap()
    landscape(collapsed: false)
    let frame = app.frame
    let x = frame.midX
    let y = (back.frame.midY + more.frame.midY) / 2
    let start = CGPoint(x: x, y: y)
    XCTAssertFalse(back.frame.contains(start))
    XCTAssertFalse(more.frame.contains(start))
    XCTAssertLessThan(back.frame.maxX, x)
    XCTAssertGreaterThan(more.frame.minX, x)
    let origin = app.coordinate(withNormalizedOffset: .zero)
    func drag(_ from: CGFloat, _ to: CGFloat) {
      print("GAP drag x=\(x) y=\(from)->\(to) Back=\(back.frame) More=\(more.frame)")
      origin.withOffset(CGVector(dx: x, dy: from)).press(forDuration: 0.05,
        thenDragTo: origin.withOffset(CGVector(dx: x, dy: to)),
        withVelocity: .slow, thenHoldForDuration: 0.45)
      landscape(collapsed: false)
    }
    capture("expanded")
    drag(frame.height * 0.66, frame.height * 0.17)
    capture("before-gap")
    drag(y, frame.height * 0.42)
    capture("after-gap")
  }
}
