import XCTest

/// Attach to the paused Word Boundaries for Lookup fixture. Install the local
/// response fixture first. The recipe checks the app's own event order too.
final class Lookup578Probe: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")

  override func setUpWithError() throws {
    continueAfterFailure = false
    XCTAssertEqual(app.state, .runningForeground)
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 10))
    assertReader()
  }

  private func capture(_ name: String) {
    for attachment in [XCTAttachment(screenshot: XCUIScreen.main.screenshot()), XCTAttachment(string: app.debugDescription)] {
      attachment.name = name
      attachment.lifetime = .keepAlways
      add(attachment)
    }
  }

  private func assertReader() {
    XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 6))
    XCTAssertTrue(app.buttons["Choose a Voice"].exists)
    XCTAssertTrue(app.buttons["Collapse the player"].exists)
    XCTAssertFalse(app.buttons["Dictionary"].exists)
    XCTAssertFalse(app.buttons["Sheet Grabber"].exists)
    XCTAssertFalse(app.buttons["Appearance"].exists)
  }

  private func press(_ name: String, whileOpen: Bool = false) throws {
    let raw = try XCTUnwrap(ProcessInfo.processInfo.environment["LOOKUP578_POINTS"])
    let points = try JSONDecoder().decode([String: [Double]].self, from: Data(raw.utf8))
    let pair = try XCTUnwrap(points[name])
    XCTAssertEqual(pair.count, 2)
    let point = CGPoint(x: pair[0], y: pair[1])
    XCTAssertTrue(app.frame.contains(point))
    if whileOpen {
      XCTAssertTrue(app.buttons["Dictionary"].exists)
      XCTAssertTrue(app.buttons["Translate"].exists)
      let grabber = app.buttons["Sheet Grabber"]
      XCTAssertTrue(grabber.exists)
      XCTAssertLessThan(point.y, grabber.frame.minY)
    }
    print("LOOKUP578 press=\(name) whileOpen=\(whileOpen) point=\(point)")
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y)).press(forDuration: 1.2)
  }

  private func expectResult(_ word: String) {
    let label = NSPredicate(format: "label ENDSWITH %@", "Fixture meaning " + word)
    XCTAssertTrue(app.staticTexts.matching(label).firstMatch.waitForExistence(timeout: 7), "Missing local result for \(word)")
    XCTAssertTrue(app.buttons["Dictionary"].exists && app.buttons["Translate"].exists)
    XCTAssertTrue(app.buttons["Copy selected"].exists)
    XCTAssertFalse(app.buttons["Collapse the player"].exists)
    print("LOOKUP578 result=\(word)")
  }

  private func dismiss() {
    let grabber = app.buttons["Sheet Grabber"]
    XCTAssertTrue(grabber.exists)
    let destination = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))
    grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .press(forDuration: 0.15, thenDragTo: destination)
    XCTAssertTrue(grabber.waitForNonExistence(timeout: 7))
    assertReader()
    print("LOOKUP578 dismissed, Player available")
  }

  func testChangeWordWithoutDismissing() throws {
    try press("Examples")
    expectResult("Examples")
    capture("examples")
    try press("Even", whileOpen: true)
    expectResult("Even")
    capture("changed-to-even")
    dismiss()
    try press("Even")
    expectResult("Even")
    dismiss()
    app.buttons["More actions"].tap()
    XCTAssertTrue(app.buttons["Appearance"].waitForExistence(timeout: 7))
    XCTAssertTrue(app.buttons["Highlights"].exists)
    capture("actions")
    dismiss()
    capture("paused-after-actions")
  }

  /// The one-shot simulator fault withholds the first native presentation.
  /// The driver must also observe the first selection and its local response.
  func testReselectAfterMissingPresentation() throws {
    try press("Examples")
    assertReader()
    capture("withheld")
    try press("Even")
    expectResult("Even")
    capture("recovered")
    dismiss()
    capture("paused-after-recovery")
  }
}
