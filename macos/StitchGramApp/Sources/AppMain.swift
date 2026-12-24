import AppKit

/// Joins the windows, the menu bar item and the service. StitchApp owns the start, the Dock icon and the ways out.
@MainActor
final class GramApp {
  private let app: StitchApp
  private let store = ServiceStore()
  private let login = StitchLoginItem()
  private lazy var window = MainWindow(store: store)
  private lazy var signIn = SignInWindow(
    onClose: { [weak self] in self?.store.connect() }, openAccess: { [weak self] in
      self?.store.choose($0)
      self?.window.show(.access)
    })
  private var status: StatusBar?
  /// The first window waits for the first answer of the service, because a new Mac needs the sign-in instead.
  private var answered = false
  private var opensWindow = false

  init(_ app: StitchApp) {
    self.app = app
    login.startQuietly()
    app.leave = { [weak self] in
      self?.window.close()
      self?.signIn.close()
    }
    app.open = { [weak self] in self?.openByUser() }
    NSApp.mainMenu = window.menu(quitItems: app.quitItems(windowIsOpen: true))
    status = StatusBar(store: store, open: { [weak self] section, entry in
      self?.open(section, entry: entry)
    }, quitItems: { [weak self] in
      guard let self else { return [] }
      return app.quitItems(windowIsOpen: window.window != nil || signIn.isOpen)
    })
    store.onChange = { [weak self] in self?.follow() }
    store.notifier.start(open: { [weak self] section, entry in self?.open(section, entry: entry) })
    store.openSignIn = { [weak self] in self?.signIn.show($0) }
    store.start()
  }

  private func follow() {
    status?.update()
    window.follow()
    store.notifier.follow(store)
    answered = true
    guard opensWindow else { return }
    opensWindow = false
    open()
  }

  /// The start and a click on the app in the Dock or the Finder.
  private func openByUser() {
    if answered { open() } else { opensWindow = true }
  }

  private func open(_ section: Section? = nil, entry: Int64? = nil) {
    if signIn.isOpen || store.needsSetup { signIn.show(.setup) } else { window.show(section, entry: entry) }
  }
}

#if !CHECKS
@main
enum AppMain {
  @MainActor static func main() {
    var gram: GramApp?
    StitchApp.run { gram = GramApp($0) }
    withExtendedLifetime(gram) {}
  }
}
#endif
