import XCTest

/// Device acceptance for #452: a Note opened by tapping a marked passage keeps
/// its unsaved edit while OpenReader is backgrounded, and saves only on Done.
final class NoteLifecycleProbe: XCTestCase {
  private let savedBefore = "Saved before the background trip."
  private let draft = "DRAFT: the highlighted word stays attached after foreground."

  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  private func noteField(_ app: XCUIApplication) -> XCUIElement {
    app.textViews.matching(NSPredicate(format: "label CONTAINS[c] %@", "Note text")).firstMatch
  }

  private func value(_ field: XCUIElement) -> String {
    field.value as? String ?? ""
  }

  private func tapMarkedWord(_ app: XCUIApplication) {
    // The fixture's first section puts the marked word "on" at this point in
    // the 402x874-point iPhone 17 Pro window; it was selected by the companion
    // ReaderTouchProbe at the same point.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: 170, dy: 394)).tap()
    print("NOTE_LIFECYCLE real tap on marked word at (170, 394)")
  }

  private func capture(_ name: String, _ app: XCUIApplication) {
    let tree = XCTAttachment(string: app.debugDescription)
    tree.name = name + "-tree"
    tree.lifetime = .keepAlways
    add(tree)

    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name
    image.lifetime = .keepAlways
    add(image)
  }

  func testDirectNoteDraftSurvivesBackgroundAndSave() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    if app.state == .notRunning {
      app.launch() // the installed Release bundle is embedded; no Metro is used
    } else {
      app.activate()
    }
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 20), "The fixture Reader is not open")
    XCTAssertTrue(app.buttons["Play"].exists, "Start this check with playback paused")
    XCTAssertFalse(app.buttons["Done"].exists, "Start from the Reader, not an already-open Note editor")

    tapMarkedWord(app)
    let editing = noteField(app)
    XCTAssertTrue(editing.waitForExistence(timeout: 10), "Tapping the marked passage did not open its Note")
    XCTAssertEqual(value(editing), savedBefore, "The existing Saved Highlight Note did not open directly")
    print("NOTE_LIFECYCLE direct tap opened the existing Saved Highlight Note")
    capture("note-opened-from-mark", app)

    // Put the caret after the short saved line and replace it with a distinct
    // unsaved draft. The field readback is the input assertion.
    editing.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.02)).tap()
    editing.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 48))
    let cleared = value(editing)
    XCTAssertTrue(cleared.isEmpty || cleared == "Add a note...", "The saved Note did not clear for editing: \(cleared)")
    editing.typeText(draft)
    XCTAssertEqual(value(editing), draft, "The edited Note did not reach the editor")
    print("NOTE_LIFECYCLE exact unsaved draft entered")
    capture("note-draft-before-background", app)

    let preferences = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
    preferences.launch()
    XCTAssertTrue(preferences.wait(for: .runningForeground, timeout: 10), "Preferences did not foreground")
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "OpenReader did not enter the background")
    print("NOTE_LIFECYCLE OpenReader state=runningBackground")

    app.activate()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "OpenReader did not foreground again")
    let resumed = noteField(app)
    XCTAssertTrue(resumed.waitForExistence(timeout: 10), "The same Note editor did not survive the app switch")
    XCTAssertEqual(value(resumed), draft, "The unsaved direct Note draft changed across background/foreground")
    print("NOTE_LIFECYCLE foreground retained the exact unsaved draft")
    capture("note-draft-after-foreground", app)

    app.buttons["Done"].tap()
    XCTAssertTrue(app.buttons["More actions"].waitForExistence(timeout: 10), "Done did not return to the Reader")
    XCTAssertTrue(app.buttons["Play"].exists, "Saving the Note started playback")
    print("NOTE_LIFECYCLE Done returned to the paused Reader")

    tapMarkedWord(app)
    let reopened = noteField(app)
    XCTAssertTrue(reopened.waitForExistence(timeout: 10), "Tapping the marked passage did not reopen its Note")
    XCTAssertEqual(value(reopened), draft, "The explicit Done save did not persist the draft")
    print("NOTE_LIFECYCLE tapping the mark reopened the exact saved draft")
    capture("note-saved-and-reopened-from-mark", app)
  }
}
