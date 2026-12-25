import XCTest

/// Attach to an expanded, paused Reader. Leave the last landscape pose for inspection.
final class PhoneReaderSwapProbe: XCTestCase {
  @MainActor
  func testRightToLeftSwap() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    XCTAssertEqual(app.state, .runningForeground)
    let more = app.buttons["More actions"]
    XCTAssertTrue(more.isHittable)
    for side in [UIDeviceOrientation.landscapeRight, .landscapeLeft] {
      XCUIDevice.shared.orientation = side
      let left = side == .landscapeLeft
      let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
        let frame = app.frame
        return frame.width > frame.height && more.isHittable &&
          more.frame.midX > frame.midX && more.frame.midY < frame.midY &&
          app.buttons["Back"].firstMatch.frame.midX < frame.midX
      }, object: nil)
      XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 10), .completed)
      XCTAssertTrue(app.buttons["Back"].isHittable)
      XCTAssertTrue(app.buttons["Play"].exists)
      print("PROBE-SWAP left=\(left) frame=\(app.frame) More=\(more.frame)")
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = left ? "swap-left" : "swap-right"
      shot.lifetime = .keepAlways
      add(shot)
    }
  }
}

/// Stage Library with the desired Document row visible. Pass its title as --mode.
extension PhoneReaderSwapProbe {
  @MainActor
  func testLibraryRoundTrip() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    let title = try XCTUnwrap(Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String)
    XCTAssertFalse(title.isEmpty)
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
    XCTAssertTrue(row.isHittable)
    row.tap()
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 10))
    XCUIDevice.shared.orientation = .landscapeLeft
    defer { XCUIDevice.shared.orientation = .portrait }
    let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      app.frame.width > app.frame.height && app.buttons["Back"].isHittable
    }, object: nil)
    XCTAssertEqual(XCTWaiter.wait(for: [landscape], timeout: 10), .completed)
    app.buttons["Back"].tap()
    let library = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      app.frame.width > app.frame.height && row.isHittable
    }, object: nil)
    let result = XCTWaiter.wait(for: [library], timeout: 10)
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "library-after-back"
    shot.lifetime = .keepAlways
    add(shot)
    print("PROBE-RETURN frame=\(app.frame) row=\(row.exists)")
    XCTAssertEqual(result, .completed, "Expected a hittable Library row after Back")
    row.tap()
    XCTAssertTrue(app.buttons["Collapse the player"].waitForExistence(timeout: 10), "Library row failed to reopen the Reader")
  }
}
