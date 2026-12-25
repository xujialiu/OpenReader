import XCTest

/// Stage a paused, expanded Document before running. No speech or Provider call.
final class PhoneLandscapeReaderProbe: XCTestCase {
  private let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
  private var more: XCUIElement { app.buttons["More actions"] }
  private var collapse: XCUIElement { app.buttons["Collapse the player"] }

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  private func wait(_ message: String, until condition: @escaping () -> Bool) {
    let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
    XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed, message)
  }

  private func capture(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.lifetime = .keepAlways
    attachment.name = name
    add(attachment)
  }

  @MainActor
  func testLandscapeReader() throws {
    XCTAssertEqual(app.state, .runningForeground, "Stage an expanded, paused Reader first")
    defer { XCUIDevice.shared.orientation = .portrait }
    XCUIDevice.shared.orientation = .portrait
    XCTAssertTrue(collapse.waitForExistence(timeout: 8))
    XCTAssertTrue(app.buttons["Choose a Voice"].exists)
    capture("portrait-reader")
    // In device landscapeLeft the original top edge is on the reader's left.
    for side in [UIDeviceOrientation.landscapeLeft, .landscapeRight] {
      XCUIDevice.shared.orientation = side
      let left = side == .landscapeLeft
      wait("Expected the title controls on the original top edge") {
        let frame = self.app.frame
        return frame.width > frame.height && self.more.isHittable &&
          (left ? self.more.frame.midX < frame.midX : self.more.frame.midX > frame.midX)
      }
      let back = app.buttons["Back"]
      XCTAssertTrue(back.isHittable)
      XCTAssertEqual(more.frame.midX, back.frame.midX, accuracy: 2)
      XCTAssertEqual(more.frame.midY < back.frame.midY, left)
      XCTAssertFalse(app.buttons["Choose a Voice"].exists)
      let play = app.buttons["Play"]
      let next = app.buttons["Next sentence"]
      let previous = app.buttons["Previous sentence"]
      let contents = app.buttons["Contents"]
      let centers = [play, next, previous, contents, collapse].map { $0.frame.midY }
      print("LANDSCAPE frame=\(app.frame) More=\(more.frame) Back=\(back.frame) Player centers=\(centers)")
      XCTAssertEqual(next.frame.midY, previous.frame.midY, accuracy: 2)
      XCTAssertTrue(centers.allSatisfy { $0 > app.frame.midY })
      let rows = Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String
      if rows == "two-rows" {
        XCTAssertGreaterThan(centers.max()! - centers.min()!, 20)
      } else {
        XCTAssertEqual(centers.max()!, centers.min()!, accuracy: 3)
      }
      capture(left ? "landscape-left-reader" : "landscape-right-reader")
    }

    more.tap()
    let voice = app.buttons.matching(NSPredicate(format: "label == 'Voice'")).firstMatch
    XCTAssertTrue(voice.waitForExistence(timeout: 8))
    capture("landscape-more-actions")
    voice.tap()
    let heading = app.staticTexts["Voice"].firstMatch
    let grabber = app.buttons["Sheet Grabber"]
    wait("Voice drawer should replace More actions") {
      heading.exists && grabber.exists && !self.app.buttons["Share"].exists
    }
    capture("landscape-voice")
    let start = grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98))
    start.press(forDuration: 0.12, thenDragTo: bottom)
    wait("Voice should close directly to the Document") {
      !grabber.exists && !self.app.buttons["Share"].exists && self.collapse.isHittable
    }
    collapse.tap()
    let show = app.buttons["Show the player"]
    XCTAssertTrue(show.waitForExistence(timeout: 8))
    XCTAssertFalse(more.exists)
    capture("landscape-collapsed")
    XCUIDevice.shared.orientation = .portrait
    wait("Expected collapsed Reader in portrait") { self.app.frame.width < self.app.frame.height && show.isHittable }
    XCTAssertFalse(more.exists)
    XCUIDevice.shared.orientation = .landscapeLeft
    wait("Expected collapsed Reader in landscape") { self.app.frame.width > self.app.frame.height && show.isHittable }
    XCTAssertFalse(more.exists)
    show.tap()
    XCTAssertTrue(more.waitForExistence(timeout: 8))
    app.buttons["Back"].tap()
    wait("Leaving a landscape Reader should restore portrait") {
      self.app.frame.width < self.app.frame.height && !self.collapse.exists
    }
  }
}
