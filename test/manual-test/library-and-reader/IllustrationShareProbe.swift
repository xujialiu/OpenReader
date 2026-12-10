import XCTest

/// Start on a full-screen illustration in a regular-width iPad window.
final class IllustrationShareProbe: XCTestCase {
  func testShareAndCancel() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.activate()
    let share = app.buttons["Share illustration"]
    XCTAssertTrue(share.waitForExistence(timeout: 10))
    XCTAssertTrue(share.isHittable)
    let originalFrame = share.frame
    share.tap()
    let sheetCopy = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@", "Copy")).firstMatch
    let visible = sheetCopy.waitForExistence(timeout: 10)
    // The system publishes activities to accessibility during its presentation animation.
    Thread.sleep(forTimeInterval: 1)
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = "iPad illustration share popover"
    picture.lifetime = .keepAlways
    add(picture)
    print("Illustration share button \(originalFrame), Copy activity \(sheetCopy.frame)")
    XCTAssertTrue(visible)
    guard visible else { return }
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.25)).tap()
    XCTAssertTrue(sheetCopy.waitForNonExistence(timeout: 8))
    XCTAssertTrue(share.isHittable)
    XCTAssertEqual(share.frame, originalFrame)
  }
}
