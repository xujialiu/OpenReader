import XCTest

/// Attach to portrait Library. Record continuously to score intermediate frames.
/// ManualMode is "left|PDF title|EPUB title" or "right|PDF title|EPUB title".
final class PhoneLibraryReturnProbe: XCTestCase {
  private let app = XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")

  @MainActor
  private func row(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
  }

  @MainActor
  private func wait(_ message: String, until condition: @escaping () -> Bool) {
    let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
    XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed, message)
  }

  @MainActor
  private func capture(_ name: String) {
    print("LIBRARY-RETURN \(name) frame=\(app.frame) time=\(Date().timeIntervalSince1970)")
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  @MainActor
  private func open(_ title: String, name: String) {
    let item = row(title)
    XCTAssertTrue(item.isHittable)
    print("LIBRARY-RETURN tap \(item.label) frame=\(item.frame)")
    item.tap()
    let play = app.buttons["Play"]
    let loading = app.descendants(matching: .any).matching(NSPredicate(
      format: "label == %@ OR label == %@ OR label CONTAINS 'Laying the document out'",
      "Opening \(title)…", "Reading \(title)…"
    )).firstMatch
    wait("Expected a paused Reader after layout") {
      play.exists && play.isEnabled && play.isHittable && !loading.exists
    }
    // The WebView can still show the loading screen after the Player is enabled.
    // Leave time for first paint and verify the body in the attachment.
    if name == "portrait-epub" { sleep(3) }
    XCTAssertTrue(app.buttons["Back"].firstMatch.isHittable)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture(name)
  }

  @MainActor
  func testReturnToLibrary() throws {
    continueAfterFailure = false
    let mode = try XCTUnwrap(Bundle(for: Self.self).object(forInfoDictionaryKey: "ManualMode") as? String)
    let fields = mode.components(separatedBy: "|")
    XCTAssertEqual(fields.count, 3)
    XCTAssertTrue(["left", "right"].contains(fields[0]))
    XCTAssertFalse(fields[1].isEmpty || fields[2].isEmpty || fields[1] == fields[2])
    let pdf = row(fields[1])
    let epub = row(fields[2])
    XCTAssertEqual(app.state, .runningForeground)
    let portrait = app.frame
    XCTAssertLessThan(portrait.width, portrait.height)
    XCTAssertTrue(epub.isHittable)
    XCTAssertTrue(pdf.label.contains("%"), "Stage a PDF with verified Reading Progress")
    capture("portrait-library")

    open(fields[1], name: "portrait-pdf")
    XCUIDevice.shared.orientation = fields[0] == "left" ? .landscapeLeft : .landscapeRight
    let back = app.buttons["Back"].firstMatch
    wait("Expected landscape Reader") {
      self.app.frame.width > self.app.frame.height && back.isHittable
    }
    capture("landscape-pdf")
    back.tap()
    wait("Expected landscape Library after Back") {
      self.app.frame.width > self.app.frame.height && pdf.exists && pdf.isHittable
    }
    capture("landscape-library")
    XCUIDevice.shared.orientation = .portrait
    wait("Expected portrait Library with progress restored") {
      self.app.frame == portrait && pdf.isHittable && pdf.label.contains("%") && epub.isHittable
    }
    capture("upright-library")

    open(fields[2], name: "portrait-epub")
    back.tap()
    wait("Expected portrait Library after EPUB Back") {
      self.app.frame == portrait && pdf.exists && pdf.isHittable && pdf.label.contains("%") && epub.isHittable
    }
    capture("returned-library")
  }
}
