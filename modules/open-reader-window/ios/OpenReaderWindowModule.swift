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
    View(WindowTraitsView.self) {
      Events("onVerticalBarChange")
      Prop("readerFocused", false) { (view: WindowTraitsView, focused: Bool) in
        view.readerFocused = focused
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

/** A noninteractive observer inside the actual reader window. No global window lookup. */
final class WindowTraitsView: ExpoView, ReaderWindowObserver {
  let onVerticalBarChange = EventDispatcher()
  var readerFocused = false {
    didSet {
      guard oldValue != readerFocused else { return }
      updateFocus()
      publishWindowTraits()
    }
  }
  private weak var host: (any ReaderWindowScene)?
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
    updateFocus()
    lastTraits = nil
    guard let window else { return }
    // Native event props have been attached by the time this queued delivery runs.
    DispatchQueue.main.async { [weak self, weak window] in
      guard let self, let window, self.window === window else { return }
      self.eventsReady = true
      self.publishWindowTraits()
    }
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    // An unmount can remove the observer after its parent has left the window.
    if superview == nil { updateFocus() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    publishWindowTraits()
  }

  private func updateFocus() {
    // A full-screen Reader illustration temporarily detaches its presenting
    // hierarchy. Navigation focus or actual removal ends the Reader policy.
    if window == nil && superview != nil && readerFocused { return }
    let next = window?.windowScene?.delegate as? any ReaderWindowScene
    if host !== next {
      host?.setReaderFocused(false, observer: self)
      host = next
    }
    host?.setReaderFocused(readerFocused, observer: self)
  }

  func publishWindowTraits() {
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
    let phoneEdge = readerFocused
      ? host?.phonePolicy(for: scene)?.originalTopEdge(in: scene.effectiveGeometry.interfaceOrientation)
      : nil
    let traits = ReaderWindowTraits(edge: edge, phoneLandscapeEdge: phoneEdge)
    guard traits != lastTraits else { return }
    lastTraits = traits
    onVerticalBarChange(traits.event)
  }
}
