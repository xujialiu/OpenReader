import UIKit

@MainActor public protocol ReaderWindowScene: AnyObject {
  func hasHinge(in scene: UIWindowScene) -> Bool
}

public extension Notification.Name {
  static let openReaderWindowTraitsDidChange = Notification.Name("OpenReaderWindow.traitsDidChange")
}

struct ReaderWindowTraits: Equatable {
  let edge: String
  let phoneLandscapeEdge: String?

  init(edge: String, watchPhoneEdge: Bool, idiom: UIUserInterfaceIdiom, isIOSAppOnMac: Bool,
       hasHinge: Bool?, orientation: UIInterfaceOrientation) {
    self.edge = edge
    guard watchPhoneEdge, idiom == .phone, !isIOSAppOnMac, hasHinge == false, edge == "none" else {
      phoneLandscapeEdge = nil
      return
    }
    // UIInterfaceOrientation names the Home-button side, opposite the camera.
    switch orientation {
    case .landscapeLeft: phoneLandscapeEdge = "right"
    case .landscapeRight: phoneLandscapeEdge = "left"
    default: phoneLandscapeEdge = nil
    }
  }

  var event: [String: Any] {
    ["edge": edge, "phoneLandscapeEdge": phoneLandscapeEdge as Any? ?? NSNull()]
  }
}
