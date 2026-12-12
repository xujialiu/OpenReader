import UIKit
import XCTest

/// Reproduces issues #10/#11/#12's General rebuild, the Theme menu (#33), the
/// bracket interlock, Manage-downloads delete-all action, and the Fonts page —
/// including whether a font selection actually changes the reading page.
/// Never presses Play; only pauses if a reading was already active.
final class GeneralFontsProbe: XCTestCase {
  let shortTitle = "A Short Test of Reading Aloud"
  let previewFaces = ["Georgia", "Times New Roman", "Palatino", "Avenir Next", "Helvetica"]

  func capture(_ name: String, _ app: XCUIApplication) {
    let tree = XCTAttachment(string: app.debugDescription)
    tree.name = name + "-tree"; tree.lifetime = .keepAlways; add(tree)
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name; image.lifetime = .keepAlways; add(image)
  }

  func isOn(_ element: XCUIElement) -> Bool { (element.value as? String) == "1" }

  func clearAndType(_ field: XCUIElement, _ text: String) {
    field.tap()
    field.typeText(String(repeating: "\u{8}", count: 40))
    field.typeText(text)
  }


  /// #563. Run against the foreground app at Library, Settings, or the top
  /// of General on a portrait iPhone. The measured controls are never edited.
  func testMenuRowsAfterScroll() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    let bar = app.navigationBars["General"]
    func row(_ label: String) -> XCUIElement {
      app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label + ",")).firstMatch
    }
    if !bar.exists {
      if app.buttons["Settings"].exists && app.buttons["Settings"].isHittable { app.buttons["Settings"].tap() }
      let general = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'General'")).firstMatch
      XCTAssertTrue(general.waitForExistence(timeout: 5))
      general.tap()
    }
    let theme = row("Theme")
    let height = row("Drawer height")
    let control = row("Pause between sentences")
    XCTAssertTrue(bar.waitForExistence(timeout: 5))
    XCTAssertTrue(theme.waitForExistence(timeout: 5))
    XCTAssertTrue(height.exists && control.exists)
    let labels = [theme.label, height.label]
    func trace(_ name: String) {
      let first = theme.exists ? theme.frame : .null
      print("SCROLL563 \(name) bar=\(bar.frame) theme=\(first) height=\(height.frame) control=\(control.frame)")
      capture("general-scroll-" + name, app)
    }
    func drag(_ dy: CGFloat) {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.56))
      start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)),
                  withVelocity: XCUIGestureVelocity(200), thenHoldForDuration: 0.35)
      Thread.sleep(forTimeInterval: 0.65)
    }
    func verifyMenu(_ element: XCUIElement, _ option: String, _ name: String) {
      element.tap()
      let item = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", option)).firstMatch
      XCTAssertTrue(item.waitForExistence(timeout: 3), "Wrong menu for " + name)
      capture("general-scroll-menu-" + name, app)
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.88)).tap()
      XCTAssertTrue(item.waitForNonExistence(timeout: 3))
    }
    Thread.sleep(forTimeInterval: 0.5)
    trace("initial")
    let initialTheme = theme.frame
    let initialHeight = height.frame
    let start = control.frame.midY
    let distance = initialTheme.maxY - bar.frame.maxY
    XCTAssertGreaterThan(distance, 40, "Start at the top of General")
    for pass in 1...2 {
      // UIKit starts scrolling after its pan threshold. Aim for the last
      // few points of Theme still visible above the Drawer height row.
      drag(-distance)
      let moved = start - control.frame.midY
      trace("up-\(pass)")
      XCTAssertGreaterThan(moved, initialTheme.midY - bar.frame.maxY, "Theme did not cross the navigation edge")
      Thread.sleep(forTimeInterval: 0.5)
      XCTAssertEqual(control.frame.midY, start - moved, accuracy: 1)
      XCTAssertEqual(height.frame.midY, initialHeight.midY - moved, accuracy: 2)
      if theme.exists && !theme.frame.isEmpty {
        XCTAssertLessThanOrEqual(theme.frame.maxY, height.frame.minY + 1, "Settled menu regions overlap")
      }
      if pass == 1 { verifyMenu(height, "80%", "height") }
      drag(distance + 55)
      trace("returned-\(pass)")
      XCTAssertEqual(theme.frame.midY, initialTheme.midY, accuracy: 1)
      XCTAssertEqual(height.frame.midY, initialHeight.midY, accuracy: 1)
      XCTAssertEqual([theme.label, height.label], labels)
    }
    verifyMenu(theme, "Dark", "theme")
    XCTAssertEqual([theme.label, height.label], labels)
  }
  /// Whether UIKit resolves a `fontFamily` the way React Native does: as an
  /// exact PostScript name, or as a family with at least one member. Neither
  /// resolving is the silent-fallback failure mode `READING_FONTS.preview`
  /// warns about — the row would then render identically to the system font.
  func systemKnows(_ name: String) -> Bool {
    !UIFont.fontNames(forFamilyName: name).isEmpty || UIFont(name: name, size: 12) != nil
  }

  /// Every named preview in the Fonts list must resolve through UIKit.
  func testFontFamiliesAvailableOnSystem() {
    for name in previewFaces {
      XCTAssertTrue(systemKnows(name), "Missing font preview: \(name)")
    }
  }

  /// #11: General as two grouped cards in both themes, the Theme row's menu
  /// (#33) with its three system symbols and moving check, and #10's bracket
  /// interlock and inline refusal (never a modal alert).
  func testGeneralThemeAndBrackets() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.terminate(); app.launch()

    app.buttons["Settings"].tap()
    let general = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'General'")).firstMatch
    XCTAssertTrue(general.waitForExistence(timeout: 5))
    general.tap()

    let themeRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Theme,'")).firstMatch
    XCTAssertTrue(themeRow.waitForExistence(timeout: 5), "General did not load")
    let stripSwitch = app.switches["Remove enclosing brackets when reading"]
    XCTAssertTrue(stripSwitch.exists, "Reading aloud group with the bracket switch must be present")
    capture("general-theme-1-initial", app)

    // Theme menu (#33): three items in order, each the system symbol it names
    // as its identifier, a check on the one in force.
    themeRow.tap()
    XCTAssertTrue(app.buttons["Light"].waitForExistence(timeout: 3), "Theme menu did not open")
    XCTAssertTrue(app.buttons["Dark"].exists)
    XCTAssertTrue(app.buttons["Match Device"].exists)
    XCTAssertEqual(app.buttons["Light"].identifier, "sun.max")
    XCTAssertEqual(app.buttons["Dark"].identifier, "moon")
    XCTAssertEqual(app.buttons["Match Device"].identifier, "circle.lefthalf.filled")
    XCTAssertLessThan(app.buttons["Light"].frame.minY, app.buttons["Dark"].frame.minY, "Light is not above Dark")
    XCTAssertLessThan(app.buttons["Dark"].frame.minY, app.buttons["Match Device"].frame.minY, "Dark is not above Match Device")
    capture("general-theme-2-menu-initial", app)
    let initial = ["Light", "Dark", "Match Device"].first { app.buttons[$0].isSelected } ?? "Match Device"
    print("THEME initial selection: \(initial)")

    app.buttons["Light"].tap()
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
      predicate: NSPredicate(format: "exists == false"), object: app.buttons["Light"])], timeout: 3), .completed, "Theme menu did not close after picking Light")
    Thread.sleep(forTimeInterval: 0.4)
    XCTAssertTrue(app.buttons["Theme, Light"].exists, "The row does not say Light")
    capture("general-theme-3-light", app)

    themeRow.tap()
    XCTAssertTrue(app.buttons["Light"].waitForExistence(timeout: 3))
    XCTAssertTrue(app.buttons["Light"].isSelected, "Check did not move to Light")
    XCTAssertFalse(app.buttons["Dark"].isSelected)
    capture("general-theme-4-menu-light", app)

    // Restore the theme this device had before the run, Match Device included.
    app.buttons[initial].tap()
    Thread.sleep(forTimeInterval: 0.4)
    capture("general-theme-5-restored", app)

    // --- Bracket interlock (#10) ---
    let field = app.textFields["Bracket pairs"]
    XCTAssertTrue(field.exists)
    XCTAssertEqual(field.value as? String, "<> []", "Default bracket pairs must be '<> []'")
    XCTAssertTrue(isOn(stripSwitch), "Removing brackets must be on by default")

    // Locked: a tap must not raise a keyboard.
    field.tap()
    Thread.sleep(forTimeInterval: 0.6)
    XCTAssertEqual(app.keyboards.count, 0, "The field must not become editable while the switch is on")

    // Off unlocks it.
    stripSwitch.tap()
    XCTAssertFalse(isOn(stripSwitch))
    field.tap()
    XCTAssertTrue(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
      predicate: NSPredicate(format: "count > 0"), object: app.keyboards)], timeout: 3) == .completed, "The field must become editable once the switch is off")
    capture("bracket-1-unlocked", app)

    // Invalid entry: refused, stays off, named inline, no modal alert.
    clearAndType(field, "abc")
    XCTAssertEqual(field.value as? String, "abc")
    stripSwitch.tap()
    XCTAssertFalse(isOn(stripSwitch), "An invalid list must not switch removal on")
    XCTAssertEqual(app.alerts.count, 0, "A bad bracket list must never raise a modal alert")
    let entryNote = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'is not a pair'")).firstMatch
    XCTAssertTrue(entryNote.waitForExistence(timeout: 3), "Refusal must name the offending entry inline")
    XCTAssertTrue(app.buttons["Use <> [] instead"].exists)
    capture("bracket-2-invalid-entry", app)
    app.buttons["Use <> [] instead"].tap()
    XCTAssertTrue(isOn(stripSwitch), "The recovery link must switch removal back on")
    XCTAssertEqual(field.value as? String, "<> []")
    XCTAssertFalse(entryNote.exists)

    // Duplicate entry.
    stripSwitch.tap()
    clearAndType(field, "() ()")
    XCTAssertEqual(field.value as? String, "() ()")
    stripSwitch.tap()
    XCTAssertFalse(isOn(stripSwitch), "A duplicated pair must not switch removal on")
    XCTAssertEqual(app.alerts.count, 0)
    let dupNote = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'entered twice'")).firstMatch
    XCTAssertTrue(dupNote.waitForExistence(timeout: 3), "Refusal must name the duplicated entry inline")
    capture("bracket-3-duplicate-entry", app)
    app.buttons["Use <> [] instead"].tap()
    XCTAssertTrue(isOn(stripSwitch))

    // Valid, non-default list: accepted silently, no note, no alert.
    stripSwitch.tap()
    clearAndType(field, "{} ()")
    stripSwitch.tap()
    XCTAssertTrue(isOn(stripSwitch), "A valid list must switch removal on")
    XCTAssertEqual(app.alerts.count, 0)
    XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'is not a pair' OR label CONTAINS 'entered twice'")).firstMatch.exists,
                    "A valid list must be accepted without an inline note")
    capture("bracket-4-valid-silent-accept", app)

    // Restore the default list for a clean handoff.
    stripSwitch.tap()
    clearAndType(field, "<> []")
    stripSwitch.tap()
    XCTAssertTrue(isOn(stripSwitch))
    XCTAssertEqual(field.value as? String, "<> []")
    capture("bracket-5-restored-default", app)
  }

  /// #10: Manage downloads gains a red delete-all action next to "Back to
  /// downloads" when the document has saved audio. Cancelled, never confirmed
  /// — the fixture's downloads are not reproducible without provider quota.
  func testManageDownloadsDeleteAll() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.terminate(); app.launch()

    let ellipsis = app.buttons["Actions for " + shortTitle]
    XCTAssertTrue(ellipsis.waitForExistence(timeout: 10))
    ellipsis.tap()
    XCTAssertTrue(app.buttons["Download"].waitForExistence(timeout: 3))
    app.buttons["Download"].tap()

    let countLine = app.staticTexts.matching(NSPredicate(format: "label MATCHES '[0-9]+ chapters? downloaded'")).firstMatch
    XCTAssertTrue(countLine.waitForExistence(timeout: 10), "Download did not open")
    XCTAssertTrue(app.buttons["Manage downloads"].waitForExistence(timeout: 5))
    app.buttons["Manage downloads"].tap()

    let savedLine = app.staticTexts.matching(NSPredicate(format: "label LIKE '* saved'")).firstMatch
    XCTAssertTrue(savedLine.waitForExistence(timeout: 5), "Manage downloads did not show a saved-size line")
    let deleteAll = app.buttons["Delete all audio"]
    XCTAssertTrue(deleteAll.waitForExistence(timeout: 3), "Delete all audio must appear when the document has saved audio")
    XCTAssertTrue(app.buttons["Back from Manage"].exists, "Delete all audio must sit next to Back from Manage (#117 batch 2: the sheet has no Close button, and Manage's back button reads Back from Manage)")
    print("MANAGE-DOWNLOADS saved line: \(savedLine.label)")
    capture("manage-downloads-1-delete-all-button", app)

    deleteAll.tap()
    let alert = app.alerts["Delete all audio?"]
    XCTAssertTrue(alert.waitForExistence(timeout: 3), "Must raise a confirmation titled 'Delete all audio?'")
    XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'freeing'")).firstMatch.exists, "Confirmation must name a size")
    print("MANAGE-DOWNLOADS confirm text: \(alert.label)")
    capture("manage-downloads-2-confirm", app)
    alert.buttons["Cancel"].tap()
    XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
      predicate: NSPredicate(format: "exists == false"), object: alert)], timeout: 3), .completed)

    // The drawer is the phone's sheet (#117): back out of Manage by its button,
    // then put the sheet away with a swipe down from its header, as
    // DownloadRingProbe.closeSheet does — `Close Download` no longer exists.
    app.buttons["Back from Manage"].tap()
    let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.52))
    let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))
    top.press(forDuration: 0.15, thenDragTo: bottom)
  }

  /// Attach to the staged English reading page, or open the short fixture from the Library.
  private func fontReader() throws -> XCUIApplication {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.activate()
    let more = app.buttons["More actions"]
    if !more.exists {
      let book = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", shortTitle + ",")).firstMatch
      try require(book)
      book.tap()
    }
    try require(more)
    return app
  }

  private func require(_ element: XCUIElement) throws {
    _ = try XCTUnwrap(element.waitForExistence(timeout: 8) ? element : nil, "Missing \(element)")
  }

  private func openFonts(_ app: XCUIApplication) throws {
    app.buttons["More actions"].tap()
    let appearance = app.buttons["Appearance"]
    try require(appearance)
    appearance.tap()
    let fontRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Font, '")).firstMatch
    try require(fontRow)
    fontRow.tap()
    try require(app.buttons["Back from Fonts"])
  }

  private func dismissAppearance(_ app: XCUIApplication) throws {
    let back = app.buttons["Back from Appearance"]
    try require(back)
    back.tap()
    try require(app.buttons["Appearance"])
    let grabber = app.buttons["Sheet Grabber"]
    try require(grabber)
    let start = grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    start.press(forDuration: 0.15, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 340)))
    XCTAssertTrue(grabber.waitForNonExistence(timeout: 5), "Document actions still cover the reading page")
  }

  func testFontsPageListAndBackButton() throws {
    let app = try fontReader()
    try openFonts(app)
    let list = app.scrollViews.containing(.button, identifier: "Original Book Font").firstMatch
    try require(list)
    let rows = list.buttons.allElementsBoundByIndex
    XCTAssertEqual(rows.map(\.label), ["Original Book Font", "System"] + previewFaces)
    XCTAssertEqual(rows.filter(\.isSelected).count, 1)
    capture("fonts-page", app)
    app.buttons["Back from Fonts"].tap()
    try require(app.buttons["Increase font size"])
    XCTAssertFalse(app.buttons["Back from Fonts"].exists)
    capture("fonts-back-at-appearance", app)
    try dismissAppearance(app)
  }

  private func photographFonts(_ names: [String]) throws {
    let app = try fontReader()
    try openFonts(app)
    let current = app.buttons.matching(NSPredicate(format: "selected == true AND label IN %@",
      ["Original Book Font", "System"] + previewFaces)).firstMatch
    try require(current)
    let original = current.label
    for (index, name) in (names + [original]).enumerated() {
      if index > 0 { try openFonts(app) }
      let row = app.buttons[name]
      try require(row)
      row.tap()
      let selected = NSPredicate(format: "selected == true")
      XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: selected, object: row)], timeout: 3), .completed)
      app.buttons["Back from Fonts"].tap()
      try require(app.buttons["Font, " + name])
      try dismissAppearance(app)
      capture("reading-\(index)-\(name)", app)
    }
  }

  func testFontSelectionChangesReadingPage() throws {
    try photographFonts(["Georgia", "Helvetica"])
  }

  func testLatinFontChangesEnglishReadingPage() throws {
    try photographFonts(["Times New Roman", "Georgia"])
  }

  /// ADR/#12 migration: a settings.json written by an older version with
  /// `"font": "serif"` must resolve to Georgia rather than falling back to
  /// Original Book Font. The rewrite to "serif" happens on the host, with the
  /// app already terminated, immediately before this method is invoked alone.
  func testMigratedFontShowsGeorgia() throws {
    let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
    app.terminate(); app.launch()

    let book = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", shortTitle + ",")).firstMatch
    XCTAssertTrue(book.waitForExistence(timeout: 10))
    book.tap()
    XCTAssertTrue(app.buttons["Choose a Voice"].waitForExistence(timeout: 15))
    if app.buttons["Pause"].exists { app.buttons["Pause"].tap() }

    app.buttons["More actions"].tap()
    XCTAssertTrue(app.buttons["Appearance"].waitForExistence(timeout: 3))
    app.buttons["Appearance"].tap()
    XCTAssertTrue(app.buttons["Font, Georgia"].waitForExistence(timeout: 5), "A migrated 'serif' id must read as Georgia, not fall back to Original Book Font")
    capture("migrated-font-shows-georgia", app)
    app.buttons["Close Appearance"].tap()
  }
}
