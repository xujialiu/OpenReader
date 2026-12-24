import XCTest

/// Reproduces Library opening without starting playback or modifying downloads.
final class LibraryOpenProbe: XCTestCase {
  /// Separate Play trial. Preserve the staged process/cache and use the real
  /// row touch. Its native touch timestamp is the start in the Debug Log.
  func testPdfPlayFromStagedLibrary() throws {
    let config = Bundle(for: Self.self)
    let title = try XCTUnwrap(config.object(forInfoDictionaryKey: "ManualMode") as? String)
    let bundle = try XCTUnwrap(config.object(forInfoDictionaryKey: "ManualTargetBundleIdentifier") as? String)
    let app = XCUIApplication(bundleIdentifier: bundle)
    guard app.state == .runningForeground else { return XCTFail("Stage the running Library") }
    let rows = app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", title, title + ","))
    guard rows.count == 1, rows.element.isHittable else { return XCTFail("Stage one visible PDF row with this title") }
    // A coordinate touch also carries the UITouch release timestamp through
    // Pressability. An accessibility activation can omit it.
    rows.element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    let play = app.buttons["Play"]
    let enabled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      play.exists && play.isEnabled && play.isHittable
    }, object: nil)
    guard XCTWaiter.wait(for: [enabled], timeout: 60) == .completed else { return XCTFail("Play did not become enabled and hittable") }
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = "enabled-play"; image.lifetime = .keepAlways; add(image)
  }

  func testOpenDocument() {
    let title = Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String ?? "仙逆"
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.terminate()
    app.launch()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 5), "Document must already be in Library")
    row.tap()
    XCTAssertTrue(app.buttons["Choose a Voice"].waitForExistence(timeout: 15), "Document did not reach the reader within 15 seconds")
    let tree = XCTAttachment(string: app.debugDescription)
    tree.name = "library-open-result-tree"; tree.lifetime = .keepAlways; add(tree)
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = "library-open-result"; image.lifetime = .keepAlways; add(image)
  }
}
