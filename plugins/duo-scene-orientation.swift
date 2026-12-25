// App-owned extension of Expo's generated scene, not a second scene lifecycle.
class SceneDelegate: ExpoAppSceneDelegate, ReaderWindowScene {
  private weak var focusedReader: (any ReaderWindowObserver)?
  private var pendingPortraitReturn: UUID?
  // A nullable hinge update is not a hardware classification. Keep positive
  // evidence for this scene session even during a transient hierarchy change.
  private var hingeSession: String?
#if canImport(UIKit, _version: 9127.0.85)
  private weak var observedWindow: UIWindow?
  private var hingeObservation: (any UIInteraction)?
#endif

  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    guard let windowScene = scene as? UIWindowScene, phonePolicy(for: windowScene) != nil else { return }
    installPhoneRoot(in: windowScene)
#if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) { observeHinge(in: windowScene) }
#endif
  }

  override func sceneDidBecomeActive(_ scene: UIScene) {
    super.sceneDidBecomeActive(scene)
    guard let windowScene = scene as? UIWindowScene, phonePolicy(for: windowScene) != nil else { return }
    installPhoneRoot(in: windowScene)
#if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) { observeHinge(in: windowScene) }
#endif
    refreshOrientations(in: windowScene)
    focusedReader?.publishWindowTraits()
  }

  override func sceneDidDisconnect(_ scene: UIScene) {
    focusedReader = nil
    pendingPortraitReturn = nil
#if canImport(UIKit, _version: 9127.0.85)
    if let observation = hingeObservation { observedWindow?.removeInteraction(observation) }
    hingeObservation = nil
    observedWindow = nil
#endif
    super.sceneDidDisconnect(scene)
  }

#if canImport(UIKit, _version: 9127.0.85)
  @available(iOS 27.1, *)
  private func observeHinge(in scene: UIWindowScene) {
    guard scene.traitCollection.userInterfaceIdiom == .phone,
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
      self.refreshOrientations(in: scene)
      self.focusedReader?.publishWindowTraits()
    }
    hingeObservation = observation
    window.addInteraction(observation)
  }
#endif

  func phonePolicy(for scene: UIWindowScene) -> ReaderPhonePolicy? {
    ReaderPhonePolicy(idiom: scene.traitCollection.userInterfaceIdiom,
      isIOSAppOnMac: ProcessInfo.processInfo.isiOSAppOnMac,
      hasHinge: hingeSession == scene.session.persistentIdentifier, readerFocused: focusedReader != nil || pendingPortraitReturn != nil)
  }

  func setReaderFocused(_ focused: Bool, observer: any ReaderWindowObserver) {
    guard let scene = window?.windowScene, let previous = phonePolicy(for: scene) else { return }
    if focused {
      focusedReader = observer
      pendingPortraitReturn = nil
    } else if focusedReader === observer {
      focusedReader = nil
      if previous == .reader && scene.effectiveGeometry.interfaceOrientation.isLandscape {
        let request = UUID()
        pendingPortraitReturn = request
        // Fabric detaches the Reader before native-stack finishes its pop.
        // Keep the old mask until UIKit has removed the outgoing snapshot.
        DispatchQueue.main.async { [weak self, weak scene] in
          guard let self, let scene, self.pendingPortraitReturn == request else { return }
          let finish = { [weak self, weak scene] in
            guard let self, let scene, self.pendingPortraitReturn == request else { return }
            self.pendingPortraitReturn = nil
            self.refreshOrientations(in: scene)
          }
          if let transition = self.navigationTransition(in: self.window?.rootViewController),
             transition.animate(alongsideTransition: nil, completion: { _ in
               DispatchQueue.main.async { finish() }
             }) { return }
          finish()
        }
      }
    }
    if previous != phonePolicy(for: scene) { refreshOrientations(in: scene) }
  }

  private func navigationTransition(in controller: UIViewController?) -> UIViewControllerTransitionCoordinator? {
    guard let controller else { return nil }
    if let navigation = controller as? UINavigationController,
       let transition = navigation.transitionCoordinator { return transition }
    for child in controller.children {
      if let transition = navigationTransition(in: child) { return transition }
    }
    return nil
  }

  // iOS 27 queries the scene. Earlier UIKit asks AppDelegate for this window.
  @available(iOS 27.0, *)
  @objc(supportedInterfaceOrientationsForWindowScene:)
  func supportedInterfaceOrientations(for windowScene: UIWindowScene) -> UIInterfaceOrientationMask {
    phonePolicy(for: windowScene)?.orientations ?? configuredOrientations()
  }

  // UIKit delivers a 180-degree rotation here even when view dimensions stay equal.
  func windowScene(_ windowScene: UIWindowScene, didUpdate previousCoordinateSpace: UICoordinateSpace,
                   interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation,
                   traitCollection previousTraitCollection: UITraitCollection) {
    focusedReader?.publishWindowTraits()
  }

  @available(iOS 26.0, *)
  func windowScene(_ windowScene: UIWindowScene, didUpdateEffectiveGeometry previousEffectiveGeometry: UIWindowScene.Geometry) {
    focusedReader?.publishWindowTraits()
  }

  private func installPhoneRoot(in scene: UIWindowScene) {
    guard let window, window.windowScene === scene, let content = window.rootViewController,
      !(content is DuoOrientationContainer) else { return }
    // react-native-screens queries the root mask too. Keep Expo's React view
    // and controller intact, under one policy container for the phone scene.
    window.rootViewController = DuoOrientationContainer(content: content) { [weak self, weak scene] in
      guard let self, let scene else { return .portrait }
      return self.phonePolicy(for: scene)?.orientations ?? self.configuredOrientations()
    }
  }

  private func refreshOrientations(in scene: UIWindowScene) {
    guard let policy = phonePolicy(for: scene), let root = window?.rootViewController else { return }
    root.setNeedsUpdateOfSupportedInterfaceOrientations()
    var top = root
    while let presented = top.presentedViewController { top = presented }
    if top !== root { top.setNeedsUpdateOfSupportedInterfaceOrientations() }
    guard scene.activationState == .foregroundActive else { return }
    // Reader admits both landscape sides and lets UIKit autorotate under the
    // system lock. Leaving a landscape Reader must also restore Library portrait.
    let returningToPortrait = policy == .portrait && scene.effectiveGeometry.interfaceOrientation.isLandscape
    guard policy == .duo || returningToPortrait else { return }
    scene.requestGeometryUpdate(.iOS(interfaceOrientations: policy.orientations)) { error in
#if DEBUG
      let failure = error as NSError
      NSLog("[OpenReader orientation] system declined geometry request: %@ %ld", failure.domain, failure.code)
#endif
    }
  }

  private func configuredOrientations() -> UIInterfaceOrientationMask {
    // Match Expo's existing device-idiom fallback, including the iPad-key
    // fallback to the base key. Do not invent a separate Mac policy.
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let info = Bundle.main.infoDictionary ?? [:]
    func parsed(_ key: String) -> UIInterfaceOrientationMask {
      var mask: UIInterfaceOrientationMask = []
      for name in info[key] as? [String] ?? [] {
        switch name {
        case "UIInterfaceOrientationPortrait": mask.insert(.portrait)
        case "UIInterfaceOrientationPortraitUpsideDown": mask.insert(.portraitUpsideDown)
        case "UIInterfaceOrientationLandscapeLeft": mask.insert(.landscapeLeft)
        case "UIInterfaceOrientationLandscapeRight": mask.insert(.landscapeRight)
        default: break
        }
      }
      return mask
    }
    if tablet {
      let ipad = parsed("UISupportedInterfaceOrientations~ipad")
      if !ipad.isEmpty { return ipad }
    }
    let base = parsed("UISupportedInterfaceOrientations")
    return base.isEmpty ? (tablet ? .all : .allButUpsideDown) : base
  }
}

private final class DuoOrientationContainer: UIViewController {
  private let content: UIViewController
  private let orientations: @MainActor () -> UIInterfaceOrientationMask

  init(content: UIViewController, orientations: @escaping @MainActor () -> UIInterfaceOrientationMask) {
    self.content = content
    self.orientations = orientations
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

  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { orientations() }
  @available(iOS 26.0, *)
  override var prefersInterfaceOrientationLocked: Bool { false }
  override var childForStatusBarStyle: UIViewController? { content }
  override var childForStatusBarHidden: UIViewController? { content }
  override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { content.preferredStatusBarUpdateAnimation }
  override var childForHomeIndicatorAutoHidden: UIViewController? { content }
  override var childForScreenEdgesDeferringSystemGestures: UIViewController? { content }
}
