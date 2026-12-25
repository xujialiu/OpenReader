import UIKit
import XCTest

// Attach to Library or Settings in portrait. Require the app frame itself to
// rotate and return, even when there is no open Document.
final class PhoneOrientationProbe: XCTestCase {
  private var app: XCUIApplication {
    XCUIApplication(bundleIdentifier: "top.xujialiu.openreader")
  }

  private func shoot(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  func testWindowFollowsDeviceOutsideReader() throws {
    let before = app.frame
    print("PROBE-POLICY before frame=\(before) getter=\(XCUIDevice.shared.orientation.rawValue)")
    XCTAssertTrue(before.width < before.height, "precondition: app already landscape?")
    shoot("policy-before")

    XCUIDevice.shared.orientation = .landscapeLeft
    sleep(4)
    let during = app.frame
    let getterDuring = XCUIDevice.shared.orientation.rawValue
    print("PROBE-POLICY landscape-attempt frame=\(during) getter=\(getterDuring)")
    shoot("policy-landscape-attempt")
    XCTAssertGreaterThan(during.width, during.height, "The foreground screen did not rotate with the phone")

    XCUIDevice.shared.orientation = .portrait
    sleep(3)
    let restored = app.frame
    print("PROBE-POLICY restored frame=\(restored) getter=\(XCUIDevice.shared.orientation.rawValue)")
    XCTAssertEqual(restored, before, "the app frame did not survive the round trip")
    shoot("policy-restored")
  }
}
