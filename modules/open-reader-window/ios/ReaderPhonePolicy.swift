import UIKit

/// Scene delegate and Reader view share the policy for their own window.
@MainActor public protocol ReaderWindowScene: AnyObject {
  func setReaderFocused(_ focused: Bool, observer: any ReaderWindowObserver)
  func phonePolicy(for scene: UIWindowScene) -> ReaderPhonePolicy?
}

@MainActor public protocol ReaderWindowObserver: AnyObject {
  func publishWindowTraits()
}

public enum ReaderPhonePolicy {
  case portrait, reader, duo

  public init?(idiom: UIUserInterfaceIdiom, isIOSAppOnMac: Bool, hasHinge: Bool, readerFocused: Bool) {
    guard idiom == .phone, !isIOSAppOnMac else { return nil }
    if hasHinge {
      self = .duo
    } else {
      self = readerFocused ? .reader : .portrait
    }
  }

  public var orientations: UIInterfaceOrientationMask {
    switch self {
    case .portrait: return .portrait
    case .reader: return .allButUpsideDown
    case .duo: return .all
    }
  }

  func originalTopEdge(in orientation: UIInterfaceOrientation) -> String? {
    guard self == .reader else { return nil }
    // UIInterfaceOrientation names the Home-button side, opposite the camera.
    switch orientation {
    case .landscapeLeft: return "right"
    case .landscapeRight: return "left"
    default: return nil
    }
  }
}

/// Both edges participate in change detection, including same-size landscape swaps.
struct ReaderWindowTraits: Equatable {
  let edge: String
  let phoneLandscapeEdge: String?

  var event: [String: Any] {
    ["edge": edge, "phoneLandscapeEdge": phoneLandscapeEdge as Any? ?? NSNull()]
  }
}
