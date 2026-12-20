import XCTest

/// One contact on an invented PDF, already open and paused with lookup requests blocked.
/// bash test/manual-test/kit/run-probe.sh PdfGripProbe UDID NEW_OUTPUT_DIR \
///   --mode '{"title":"Sample","size":[402,874],"action":"end","from":[130,210],"to":[230,210],"expect":"word and"}' \
///   -only-testing:PdfGripProbe/testSelection
/// Use word or blank for a single long press, span for one continuous press and drag,
/// start or end for a separate handle drag. Supply expect for every selection.
/// Use measured app points. For a grip start at the dot and move by the displacement
/// from the bar's midpoint to the target glyph. Keep the Drawer open between runs.
/// Verify the exact excerpt and PDF ranges separately, including the unmoved end.
final class PdfGripProbe: XCTestCase {
  private struct Contact: Decodable {
    enum Action: String, Decodable { case word, blank, span, start, end }
    let title: String
    let size: CGSize
    let action: Action
    let from: CGPoint
    let to: CGPoint?
    let expect: String?
  }

  func testSelection() throws {
    continueAfterFailure = false
    let bundle = Bundle(for: Self.self)
    let mode = try XCTUnwrap(bundle.object(forInfoDictionaryKey: "ManualMode") as? String)
    let contact = try JSONDecoder().decode(Contact.self, from: Data(mode.utf8))
    let blank = contact.action == .blank
    if blank { XCTAssertNil(contact.expect) }
    else { XCTAssertFalse(try XCTUnwrap(contact.expect).isEmpty) }
    let target = try XCTUnwrap(bundle.object(forInfoDictionaryKey: "ManualTargetBundleIdentifier") as? String)
    XCTAssertEqual(target, "top.xujialiu.openreader")
    let app = XCUIApplication(bundleIdentifier: target)
    XCTAssertEqual(app.state, .runningForeground)
    XCTAssertEqual(app.frame.size, contact.size)
    XCTAssertFalse(contact.title.isEmpty)
    XCTAssertTrue(app.descendants(matching: .any)[contact.title].exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCTAssertFalse(app.buttons["Pause"].exists)
    let copy = app.buttons["Copy selected"]
    let grabber = app.buttons["Sheet Grabber"]
    let grip = contact.action == .start || contact.action == .end
    XCTAssertEqual(copy.exists, grip)
    XCTAssertEqual(grabber.exists, grip)
    if !grip {
      XCTAssertTrue(app.buttons["Play"].exists)
      XCTAssertTrue(app.buttons["Collapse the player"].exists)
    }
    let limit = grip ? grabber.frame.minY : app.buttons["Collapse the player"].frame.minY
    let origin = app.coordinate(withNormalizedOffset: .zero)
    func point(_ p: CGPoint) -> XCUICoordinate {
      XCTAssertTrue(app.frame.contains(p))
      XCTAssertLessThan(p.y, limit)
      return origin.withOffset(CGVector(dx: p.x, dy: p.y))
    }
    func capture(_ stage: String) {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = "pdf-\(contact.action.rawValue)-\(stage)"
      shot.lifetime = .keepAlways
      add(shot)
    }

    let from = point(contact.from)
    capture("before")
    print("PDF contact \(mode)")
    switch contact.action {
    case .start, .end:
      let to = point(try XCTUnwrap(contact.to))
      from.press(forDuration: 0.15, thenDragTo: to,
                 withVelocity: XCUIGestureVelocity(120), thenHoldForDuration: 0.2)
    case .span:
      // Match PdfRangeProbe. Holding near the Player scrolls the endpoint.
      from.press(forDuration: 0.8, thenDragTo: point(try XCTUnwrap(contact.to)))
    case .word, .blank:
      XCTAssertNil(contact.to)
      from.press(forDuration: 0.8)
    }
    let opened = copy.waitForExistence(timeout: blank ? 2 : 5)
    // Lookup truncates long passages. With Long-press lookup off, the
    // Highlight palette omits the text. Check every full range separately.
    var observed = false
    if blank {
      observed = app.buttons["Play"].exists
    } else if app.buttons["Dictionary"].exists {
      let text = try XCTUnwrap(contact.expect)
      let label = text.contains("\n") ? NSPredicate(format: "label BEGINSWITH %@", String(text.prefix(12)))
        : NSPredicate(format: "label == %@", text)
      observed = app.staticTexts.matching(label).firstMatch.waitForExistence(timeout: 3)
    } else {
      observed = app.buttons["Add note"].exists
    }
    capture("after")
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCTAssertEqual(opened, !blank)
    XCTAssertEqual(grabber.exists, !blank)
    XCTAssertTrue(observed, "Expected the paused Reader, Lookup excerpt or Highlight palette for this contact")
  }
}
