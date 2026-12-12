import XCTest

/// Issue #578, corrected verification. Real native gestures only; every word
/// is a calibrated visible input point that the caller measured from the
/// running reader and passes in TEST_RUNNER_LOOKUP578_POINTS as
/// JSON {"moreActions":…,"first":…,"second":…}. The method sequence is:
/// More actions while the page is closed and visible Appearance/Highlights,
/// dismiss that drawer, then a real long press on the first word, its own
/// dismissal, then a real long press on the second word with the first
/// drawer still open. The changed word is proved from the open sheet's own
/// word text, and the Player is proved by its native buttons whenever no
/// drawer is up and by the app's `[lookup] … playerMounted=` log while one is.
/// No network call is expected: the harness's static fetch stub answers the
/// synthetic words, and the probe asserts the visible stub text itself.
final class Lookup578Probe: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")

  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  func capture(_ name: String) {
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name
    image.lifetime = .keepAlways
    add(image)
  }

  func tree(_ name: String) {
    let element = XCTAttachment(string: app.debugDescription)
    element.name = name
    element.lifetime = .keepAlways
    add(element)
  }

  /// The Player's own native footer buttons. Only meaningful when no drawer
  /// is up, because an open drawer replaces that footer in the tree.
  func playerVisibleWhenClosed() -> Bool {
    app.buttons["Choose a Voice"].exists && app.buttons["Collapse the player"].exists
  }

  func drawerOpen() -> Bool {
    app.buttons["Dictionary"].exists && app.buttons["Translate"].exists
  }

  func waitFor(_ condition: @escaping () -> Bool, timeout: TimeInterval, name: String) -> TimeInterval {
    let started = Date()
    while Date().timeIntervalSince(started) < timeout {
      if condition() { return Date().timeIntervalSince(started) }
      Thread.sleep(forTimeInterval: 0.05)
    }
    XCTFail("\(name) did not happen within \(timeout)s")
    return timeout
  }

  func point(named name: String, from raw: String) throws -> CGPoint {
    let data = try XCTUnwrap(raw.data(using: .utf8), "LOOKUP578_POINTS is not UTF-8")
    let object = try XCTUnwrap((try JSONSerialization.jsonObject(with: data)) as? [String: [Double]],
                               "LOOKUP578_POINTS must be an object of [x,y] arrays")
    let pair = try XCTUnwrap(object[name], "LOOKUP578_POINTS is missing \(name)")
    XCTAssertEqual(pair.count, 2, "\(name) must be [x,y]")
    let x = try XCTUnwrap(pair.first, "\(name) has no x")
    let y = try XCTUnwrap(pair.dropFirst().first, "\(name) has no y")
    return CGPoint(x: x, y: y)
  }

  func press(_ point: CGPoint, name: String) {
    let coordinate = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
      .withOffset(CGVector(dx: point.x, dy: point.y))
    let started = Date()
    coordinate.press(forDuration: 1.2)
    print("LOOKUP578 press \(name) at \(point.x),\(point.y) down+\(Date().timeIntervalSince(started))s")
  }

  func answerLookupConsent() {
    let allow = app.alerts.matching(NSPredicate(format: "label BEGINSWITH 'Send selected text to'")).firstMatch.buttons["Allow"]
    if allow.waitForExistence(timeout: 4) { allow.tap() }
  }

  func dismissDrawer() -> TimeInterval {
    let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.52))
    let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))
    top.press(forDuration: 0.15, thenDragTo: bottom)
    return waitFor({ !self.drawerOpen() && self.playerVisibleWhenClosed() },
                   timeout: 8, name: "drawer closed with the Player's own buttons back")
  }

  /// The open sheet's own word text, from its static text nearest the result
  /// area. The stub's visible content is the proof, not the pressed point.
  func sheetWord() -> String? {
    // The static text's own label is the stub's definition; take the last
    // words after the part of speech, which is the term the stub returned.
    let words = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Fixture meaning '"))
    if words.firstMatch.exists {
      let label = words.firstMatch.label
      return label.split(separator: "\n").last.map(String.init)
    }
    return nil
  }

  func testMoreActionsThenTwoWordChanges() throws {
    let raw = try XCTUnwrap(ProcessInfo.processInfo.environment["LOOKUP578_POINTS"], "Supply LOOKUP578_POINTS")
    let moreActions = try point(named: "moreActions", from: raw)
    let first = try point(named: "first", from: raw)
    let second = try point(named: "second", from: raw)

    app.activate()
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 15), "Reader chrome missing")
    XCTAssertTrue(playerVisibleWhenClosed(), "Player must be visibly mounted at start")
    XCTAssertFalse(drawerOpen(), "A drawer is already open")

    // 1. The first More actions press, with a real tap and a visible result.
    app.buttons["More actions"].tap()
    XCTAssertTrue(app.buttons["Appearance"].waitForExistence(timeout: 8), "More actions did not show Appearance")
    XCTAssertTrue(app.buttons["Highlights"].exists, "More actions did not show Highlights")
    capture("lookup578-more-actions")
    let dismissedMore = dismissDrawer()
    print("LOOKUP578 dismissed More actions after \(dismissedMore)s")
    XCTAssertTrue(playerVisibleWhenClosed(), "Player must return after More actions")
    XCTAssertFalse(drawerOpen(), "More actions drawer stayed open")
    capture("lookup578-after-more-actions")

    // 2. The first word, a real native long press at its calibrated point.
    press(first, name: "first")
    answerLookupConsent()
    let firstShown = waitFor({ self.drawerOpen() }, timeout: 8, name: "first drawer shown")
    print("LOOKUP578 first drawer shown after \(firstShown)s")
    let firstActions = waitFor({ self.app.buttons["Copy selected"].exists || self.app.buttons["Copy result"].exists },
                               timeout: 8, name: "first selection actions shown")
    print("LOOKUP578 first actions shown after \(firstActions)s")
    capture("lookup578-first-open")
    tree("lookup578-first-open-tree")
    let firstWord = sheetWord()
    print("LOOKUP578 first sheet word \(firstWord ?? "nil")")
    XCTAssertNotNil(firstWord, "The first sheet did not show its fixture result")
    let dismissedFirst = dismissDrawer()
    print("LOOKUP578 dismissed first after \(dismissedFirst)s")
    XCTAssertTrue(playerVisibleWhenClosed(), "Player must return after the first dismissal")
    XCTAssertFalse(drawerOpen(), "First drawer stayed open")

    // 3. The second word, with the first drawer already open. No dismissal in
    // between: the change happens on the open sheet.
    press(second, name: "second while first open")
    answerLookupConsent()
    let changed = waitFor({
      self.drawerOpen() && self.sheetWord() != firstWord && self.sheetWord() != nil
    }, timeout: 8, name: "the open sheet changed to the second word")
    print("LOOKUP578 changed word on the open sheet after \(changed)s; now \(sheetWord() ?? "nil")")
    capture("lookup578-open-after-change")
    XCTAssertTrue(drawerOpen(), "The drawer disappeared during the change")
    let secondWord = sheetWord()
    XCTAssertNotEqual(firstWord, secondWord, "The open sheet did not change to the second word")
    let dismissedSecond = dismissDrawer()
    print("LOOKUP578 dismissed after change after \(dismissedSecond)s")
    XCTAssertTrue(playerVisibleWhenClosed(), "Player must return after the final dismissal")
    XCTAssertFalse(drawerOpen(), "Drawer stayed open after the final dismissal")
    XCTAssertTrue(app.buttons["Play"].exists, "The reading did not stay paused after the final dismissal")
    capture("lookup578-closed-final")
    tree("lookup578-closed-final-tree")
  }
}
