import XCTest

/// Start at Library. Leave Library sideways so a separate launch can test startup.
final class PhoneSidewaysNavigationProbe: XCTestCase {
  @MainActor
  func testSettingsRoundTrip() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    XCTAssertEqual(app.state, .runningForeground)
    let settings = app.buttons["Settings"].firstMatch
    let general = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'General'")).firstMatch
    let back = app.buttons["Back"].firstMatch
    func check(_ name: String, _ ready: @escaping () -> Bool) {
      let condition = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
        app.frame.width > app.frame.height && ready()
      }, object: nil)
      let result = XCTWaiter.wait(for: [condition], timeout: 10)
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
      print("SIDEWAYS \(name) frame=\(app.frame) General=\(general.exists)")
      XCTAssertEqual(result, .completed)
    }
    XCUIDevice.shared.orientation = .landscapeRight
    check("library-start") { settings.isHittable && !general.exists }
    settings.tap()
    check("settings-open") { general.exists && back.isHittable }
    back.tap()
    check("library-return") { settings.isHittable && !general.exists }
  }
}
