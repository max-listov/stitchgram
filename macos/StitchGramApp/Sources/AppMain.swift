import AppKit

/// Joins the windows, the menu bar item and the service. StitchApp owns the start, the Dock icon and the ways out.
@MainActor
final class GramApp {
  let store: ServiceStore
  private let login = StitchLoginItem()
  private(set) lazy var window = MainWindow(store: store)
  private(set) lazy var signIn = SignInWindow(
    onClose: { [weak self] in self?.store.feed.start() }, openAccess: { [weak self] in
      self?.store.choose($0)
      self?.window.show(.access)
    })
  var status: StatusBar?
  /// What programs outside want of the person. Both end with this build of the app.
  private var places: StitchFeed?
  private var ownerAsks: OwnerAsks?
  /// The first window waits for the first answer of the service, because a new Mac needs the sign-in instead.
  private var answered = false
  private var waits: StitchArrival?

  init(store: ServiceStore = ServiceStore()) { self.store = store }

  func start(_ app: StitchApp) {
    login.startQuietly()
    connect(app)
    store.feed.start()
  }

  /// `item` is the place in the menu bar that another build of the app in this process gave away.
  func connect(_ app: StitchApp, item: NSStatusItem? = nil) {
    StitchWork.words = ServiceProblem.words
    answered = item != nil
    app.leave = { [weak self] in
      self?.window.frame.close()
      self?.signIn.close()
    }
    app.open = { [weak self] in self?.open(as: $0) }
    StitchMenu.install(window.menus(quitItems: app.quitItems(windowIsOpen: true)))
    status = StatusBar(store: store, in: item, open: { [weak self] section, entry in
      self?.open(section, entry: entry)
    }, quitItems: { [weak self] in
      guard let self else { return [] }
      return app.quitItems(windowIsOpen: window.frame.isOpen || signIn.isOpen)
    })
    store.onChange = { [weak self] in self?.follow() }
    store.notifier.notifications.start { [weak self] place in
      self?.open(place["section"].flatMap(Section.init(rawValue:)) ?? .activity, entry: place["entry"].flatMap { Int64($0) })
    }
    places = window.answers()
    places?.start()
    // Another profile is another service.
    store.onProfile = { [weak self] in self?.places?.start() }
    ownerAsks = OwnerAsks(store: store)
    ownerAsks?.start()
    store.openSignIn = { [weak self] in self?.signIn.show($0) }
  }

  /// Another build of the app takes over.
  func disconnect() {
    places?.stop()
    places = nil
    ownerAsks?.stop()
    ownerAsks = nil
    status = nil
    store.stop()
  }

  private func follow() {
    status?.update()
    window.follow()
    store.notifier.follow(store)
    answered = true
    guard let arrival = waits else { return }
    waits = nil
    open(as: arrival)
  }

  /// The start and a click on the app in the Dock or the Finder.
  private func open(as arrival: StitchArrival) {
    if answered { open(nil, as: arrival) } else { waits = arrival }
  }

  private func open(_ section: Section? = nil, entry: Int64? = nil, as arrival: StitchArrival = .person) {
    if signIn.isOpen || store.needsSetup { signIn.show(.setup) } else { window.show(section, entry: entry, as: arrival) }
  }
}

// In a live build the program is a host, and the app is a library in it.
#if !CHECKS && !STITCH_LIVE_APP
@main
enum AppMain {
  @MainActor static func main() {
    let gram = GramApp()
    StitchApp.run { gram.start($0) }
    withExtendedLifetime(gram) {}
  }
}
#endif
