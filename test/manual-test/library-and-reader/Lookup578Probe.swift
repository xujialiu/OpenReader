import XCTest

/// Issue #578: real long-press selection, drawer show/dismiss transitions and
/// the Player's survival through them, on the already-running Debug app.
///
/// Attach-only: never launches or terminates the target. The caller opens the
/// `Word Boundaries for Lookup` fixture first and keeps the Player expanded and
/// paused. The long-press points are computed from the page's own word frames
/// (`hx.cjs` + the word-frame probe) and passed as
/// TEST_RUNNER_LOOKUP578_POINTS = JSON [[x,y],…], app points. Each press waits
/// for the drawer's segmented header, then the selection actions, then swipes
/// the drawer down and waits for the Player to return. The second press repeats
/// the same word, the third uses the next point, and while that drawer is open
/// the first word is pressed again to change the word in place. The app stays
/// paused throughout and no pronunciation is played.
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

  func playerIsMounted() -> Bool {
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

  func answerLookupConsent() {
    let allow = app.alerts.matching(NSPredicate(format: "label BEGINSWITH 'Send selected text to'")).firstMatch.buttons["Allow"]
    if allow.waitForExistence(timeout: 4) { allow.tap() }
  }

  func dismissDrawer() -> TimeInterval {
    let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.52))
    let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))
    top.press(forDuration: 0.15, thenDragTo: bottom)
    return waitFor({ !self.drawerOpen() && self.playerIsMounted() }, timeout: 6, name: "drawer closed with Player back")
  }

  func pressAndShow(_ point: CGPoint, word: String) {
    XCTAssertTrue(app.state == .runningForeground, "The app is not foreground")
    XCTAssertTrue(playerIsMounted(), "The Player must be mounted before the press")
    XCTAssertFalse(drawerOpen(), "A drawer is already open")
    let coordinate = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: point.x, dy: point.y))
    let started = Date()
    coordinate.press(forDuration: 1.2)
    print("LOOKUP578 press \(word) at \(point.x),\(point.y) down+\(Date().timeIntervalSince(started))s")
    let shown = waitFor({ self.drawerOpen() }, timeout: 6, name: "drawer header shown")
    print("LOOKUP578 drawer shown \(word) after \(shown)s")
    answerLookupConsent()
    let actions = waitFor({ self.app.buttons["Copy"].exists || self.app.buttons["Copy selected"].exists }, timeout: 6, name: "selection actions shown")
    print("LOOKUP578 actions shown \(word) after \(actions)s")
    XCTAssertTrue(app.buttons["Dictionary"].exists, "Dictionary segment missing")
    XCTAssertTrue(app.buttons["Translate"].exists, "Translate segment missing")
    capture("lookup578-open-\(word)")
    tree("lookup578-open-\(word)-tree")
  }

  func testRepeatedWordThenNewWordThenChangeWhileOpen() throws {
    let raw = try XCTUnwrap(ProcessInfo.processInfo.environment["LOOKUP578_POINTS"], "Supply LOOKUP578_POINTS as JSON [[x,y],…]")
    let data = try XCTUnwrap(raw.data(using: .utf8))
    let numbers = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [[Double]])
    XCTAssertTrue(numbers.count >= 3, "Need at least three points: same word, same word, new word")
    let points = try numbers.map { pair -> CGPoint in
      XCTAssertEqual(pair.count, 2, "Each point is [x,y]")
      return CGPoint(x: pair[0], y: pair[1])
    }
    app.activate()
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 15), "Reader chrome missing")
    XCTAssertTrue(playerIsMounted(), "Player missing at start")

    pressAndShow(points[0], word: "hope")
    let dismiss1 = dismissDrawer()
    print("LOOKUP578 dismissed first after \(dismiss1)s")
    capture("lookup578-closed-first")
    XCTAssertTrue(playerIsMounted(), "Player unmounted after first dismissal")
    XCTAssertFalse(drawerOpen(), "Drawer still open after first dismissal")
    XCTAssertTrue(app.buttons["Play"].exists || app.buttons["Pause"].exists, "Transport missing after first dismissal")

    pressAndShow(points[1], word: "hope")
    let dismiss2 = dismissDrawer()
    print("LOOKUP578 dismissed repeat after \(dismiss2)s")
    XCTAssertTrue(playerIsMounted(), "Player unmounted after repeated dismissal")

    pressAndShow(points[2], word: "study")
    // While this drawer is open, press the first point again: the same sheet
    // must switch to the new word without leaving the Player unmounted.
    let before = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: points[0].x, dy: points[0].y))
    before.press(forDuration: 1.2)
    answerLookupConsent()
    let changed = waitFor({ self.app.buttons["Dictionary"].exists || self.app.buttons["Translate"].exists }, timeout: 6, name: "drawer after word change")
    print("LOOKUP578 drawer after change after \(changed)s")
    capture("lookup578-open-after-change")
    XCTAssertTrue(playerIsMounted(), "Player unmounted while drawer open")
    let dismiss3 = dismissDrawer()
    print("LOOKUP578 dismissed after change after \(dismiss3)s")
    XCTAssertTrue(playerIsMounted(), "Player unmounted after final dismissal")
    XCTAssertFalse(drawerOpen(), "Drawer still open after final dismissal")
    XCTAssertTrue(app.buttons["Play"].exists, "Reading did not stay paused after the final dismissal")
    capture("lookup578-closed-final")
    tree("lookup578-closed-final-tree")
  }
}
