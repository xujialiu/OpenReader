// Expo owns the scene and its root. Only a confirmed Duo needs a different root mask.
class SceneDelegate: ExpoAppSceneDelegate, ReaderWindowScene {
  private var hingeSession: String?

  func hasHinge(in scene: UIWindowScene) -> Bool {
    hingeSession == scene.session.persistentIdentifier
  }

  // A direct 180-degree turn changes orientation even when view dimensions stay equal.
  func windowScene(_ windowScene: UIWindowScene, didUpdate previousCoordinateSpace: UICoordinateSpace,
                   interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation,
                   traitCollection previousTraitCollection: UITraitCollection) {
    NotificationCenter.default.post(name: .openReaderWindowTraitsDidChange, object: windowScene)
  }

  @available(iOS 26.0, *)
  func windowScene(_ windowScene: UIWindowScene, didUpdateEffectiveGeometry previousEffectiveGeometry: UIWindowScene.Geometry) {
    NotificationCenter.default.post(name: .openReaderWindowTraitsDidChange, object: windowScene)
  }

#if canImport(UIKit, _version: 9127.0.85)
  private weak var observedWindow: UIWindow?
  private var hingeObservation: (any UIInteraction)?

  override func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
                      options connectionOptions: UIScene.ConnectionOptions) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    if #available(iOS 27.1, *), let scene = scene as? UIWindowScene { observeHinge(in: scene) }
  }

  override func sceneDidBecomeActive(_ scene: UIScene) {
    super.sceneDidBecomeActive(scene)
    if #available(iOS 27.1, *), let scene = scene as? UIWindowScene {
      observeHinge(in: scene)
      if hasHinge(in: scene) { refreshDuoOrientations(in: scene) }
    }
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    if let observation = hingeObservation { observedWindow?.removeInteraction(observation) }
    hingeObservation = nil
    observedWindow = nil
    super.sceneDidDisconnect(scene)
  }

  @available(iOS 27.1, *)
  private func observeHinge(in scene: UIWindowScene) {
    guard scene.traitCollection.userInterfaceIdiom == .phone, !ProcessInfo.processInfo.isiOSAppOnMac,
      let window = window, window.windowScene === scene,
      observedWindow !== window else { return }
    if let observation = hingeObservation { observedWindow?.removeInteraction(observation) }
    observedWindow = window
    let observation = UIHingeInteraction { [weak self, weak scene] _, update in
      guard let self, let scene, update.hinge != nil,
        self.observedWindow?.windowScene === scene,
        self.window === self.observedWindow,
        self.hingeSession != scene.session.persistentIdentifier else { return }
      self.hingeSession = scene.session.persistentIdentifier
#if DEBUG
      NSLog("[OpenReader orientation] positive hinge evidence for the phone scene")
#endif
      self.refreshDuoOrientations(in: scene)
      NotificationCenter.default.post(name: .openReaderWindowTraitsDidChange, object: scene)
    }
    hingeObservation = observation
    window.addInteraction(observation)
  }

  @available(iOS 27.0, *)
  func supportedInterfaceOrientations(for windowScene: UIWindowScene) -> UIInterfaceOrientationMask {
    if hasHinge(in: windowScene) { return .all }
    // Use Expo's per-idiom plist and subscriber policy, also used before iOS 27.
    return ExpoAppDelegateSubscriberManager.application(.shared, supportedInterfaceOrientationsFor: window)
  }

  @available(iOS 27.1, *)
  private func refreshDuoOrientations(in scene: UIWindowScene) {
    guard hasHinge(in: scene), let window, window.windowScene === scene,
      let content = window.rootViewController else { return }
    if !(content is DuoOrientationContainer) {
      window.rootViewController = DuoOrientationContainer(content: content)
    }
    window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
    guard scene.activationState == .foregroundActive else { return }
    scene.requestGeometryUpdate(.iOS(interfaceOrientations: .all)) { error in
#if DEBUG
      let failure = error as NSError
      NSLog("[OpenReader orientation] system declined geometry request: %@ %ld", failure.domain, failure.code)
#endif
    }
  }
#endif
}

#if canImport(UIKit, _version: 9127.0.85)
@available(iOS 27.1, *)
private final class DuoOrientationContainer: UIViewController {
  private let content: UIViewController

  init(content: UIViewController) {
    self.content = content
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { return nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    addChild(content)
    let hosted = content.view!
    hosted.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(hosted)
    NSLayoutConstraint.activate([
      hosted.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      hosted.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      hosted.topAnchor.constraint(equalTo: view.topAnchor),
      hosted.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    content.didMove(toParent: self)
  }

  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .all }
  override var prefersInterfaceOrientationLocked: Bool { false }
  override var childForStatusBarStyle: UIViewController? { content }
  override var childForStatusBarHidden: UIViewController? { content }
  override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { content.preferredStatusBarUpdateAnimation }
  override var childForHomeIndicatorAutoHidden: UIViewController? { content }
  override var childForScreenEdgesDeferringSystemGestures: UIViewController? { content }
}
#endif
