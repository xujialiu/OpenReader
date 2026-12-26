import ExpoModulesCore
import UIKit
import SwiftUI
import ExpoUI

public final class OpenReaderWindowModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenReaderWindow")
    OnCreate {
      ViewModifierRegistry.register("openReaderLandscapeDrawer") { _, _, _ in LandscapeDrawer() }
    }
    OnDestroy {
      ViewModifierRegistry.unregister("openReaderLandscapeDrawer")
    }
    Constant("isIOSAppOnMac") { ProcessInfo.processInfo.isiOSAppOnMac }
    AsyncFunction("revealNoteCaret") { (tag: Int) in
      MainActor.assumeIsolated {
        if let host = self.appContext?.findView(withTag: tag, ofType: UIView.self) {
          revealNoteCaret(in: host)
        }
      }
    }.runOnQueue(.main)
    View(WindowTraitsView.self) {
      Events("onVerticalBarChange")
      Prop("watchPhoneEdge", false) { (view: WindowTraitsView, enabled: Bool) in
        view.watchesPhoneEdge = enabled
      }
    }
  }
}

// Keep the native detents and dismiss gesture in the short landscape window.
private struct LandscapeDrawer: ViewModifier {
  func body(content: Content) -> some View {
    content.presentationCompactAdaptation(horizontal: .automatic, vertical: .none)
  }
}

/// Observe the containing scene, independently for each mounted view.
final class WindowTraitsView: ExpoView {
  let onVerticalBarChange = EventDispatcher()
  var watchesPhoneEdge = false {
    didSet {
      guard oldValue != watchesPhoneEdge else { return }
      observeWindowGeometry()
      publishWindowTraits()
    }
  }
  private var eventsReady = false
  private var lastTraits: ReaderWindowTraits?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
#if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: WindowTraitsView, _: UITraitCollection) in view.publishWindowTraits()
      }
    }
#endif
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    eventsReady = false
    observeWindowGeometry()
    lastTraits = nil
    guard let window else { return }
    // Native event props have been attached by the time this queued delivery runs.
    DispatchQueue.main.async { [weak self, weak window] in
      guard let self, let window, self.window === window else { return }
      self.eventsReady = true
      self.publishWindowTraits()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    publishWindowTraits()
  }

  private func observeWindowGeometry() {
    let center = NotificationCenter.default
    center.removeObserver(self, name: .openReaderWindowTraitsDidChange, object: nil)
    guard watchesPhoneEdge, let scene = window?.windowScene else { return }
    center.addObserver(self, selector: #selector(windowTraitsDidChange(_:)),
                       name: .openReaderWindowTraitsDidChange, object: scene)
  }

  @objc private func windowTraitsDidChange(_ notification: Notification) {
    publishWindowTraits()
  }

  private func publishWindowTraits() {
    guard eventsReady, let scene = window?.windowScene else { return }
    let edge: String
#if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      switch traitCollection.verticalBarEdge {
      case .leading: edge = "leading"
      case .trailing: edge = "trailing"
      default: edge = "none"
      }
    } else {
      edge = "none"
    }
#else
    edge = "none"
#endif
    let host = scene.delegate as? any ReaderWindowScene
    let traits = ReaderWindowTraits(edge: edge, watchPhoneEdge: watchesPhoneEdge,
      idiom: scene.traitCollection.userInterfaceIdiom, isIOSAppOnMac: ProcessInfo.processInfo.isiOSAppOnMac,
      hasHinge: host?.hasHinge(in: scene), orientation: scene.effectiveGeometry.interfaceOrientation)
    guard traits != lastTraits else { return }
    lastTraits = traits
    onVerticalBarChange(traits.event)
  }
}
