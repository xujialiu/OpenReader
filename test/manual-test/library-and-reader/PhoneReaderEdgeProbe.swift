import XCTest

final class PhoneReaderEdgeProbe: XCTestCase {
  private let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  @MainActor
  private func row() throws -> XCUIElement {
    let title = try XCTUnwrap(Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String)
    return app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
  }

  @MainActor
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  func testStageRow() throws {
    let item = try row()
    for _ in 0..<12 {
      if item.exists && item.isHittable && item.frame.minY > 110 && item.frame.maxY < app.frame.maxY - 30 {
        capture("staged-row")
        return
      }
      let up = !item.exists || item.frame.midY > app.frame.midY
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: up ? 0.78 : 0.3))
      let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: up ? 0.3 : 0.78))
      start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.25)
    }
    XCTFail("Row did not settle in view")
  }

  @MainActor
  func testInteractiveBack() throws {
    let item = try row()
    XCTAssertTrue(item.isHittable)
    item.tap()
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 10))
    XCUIDevice.shared.orientation = .landscapeRight
    defer { XCUIDevice.shared.orientation = .portrait }
    let wide = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      self.app.frame.width > self.app.frame.height && self.app.buttons["Back"].isHittable
    }, object: nil)
    XCTAssertEqual(XCTWaiter.wait(for: [wide], timeout: 10), .completed)
    capture("edge-start")
    for distance in [0.19, 0.83] {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
      let end = app.coordinate(withNormalizedOffset: CGVector(dx: distance, dy: 0.5))
      start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 1.2)
      let cancel = distance < 0.5
      let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
        let frame = self.app.frame
        return cancel ? frame.width > frame.height && self.app.buttons["Back"].isHittable
          : frame.width < frame.height && item.exists && item.isHittable
      }, object: nil)
      let result = XCTWaiter.wait(for: [settled], timeout: 10)
      capture(cancel ? "edge-cancelled" : "edge-completed")
      print("PROBE-EDGE distance=\(distance) frame=\(app.frame) row=\(item.exists)")
      XCTAssertEqual(result, .completed)
    }
    item.tap()
    XCTAssertTrue(app.buttons["Collapse the player"].waitForExistence(timeout: 10))
  }
}
