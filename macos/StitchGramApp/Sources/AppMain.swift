import AppKit
import Carbon

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  private let store = ServiceStore()
  private lazy var window = MainWindow(store: store)
  private lazy var quitting = Quitting(leave: { [weak self] in self?.window.close() })
  private lazy var signIn = SignInWindow(
    onClose: { [weak self] in self?.store.connect() }, openAccess: { [weak self] in
      self?.store.choose($0)
      self?.window.show(.access)
    })
  private var status: StatusBar?
  /// The first window waits for the first answer of the service, because a new Mac needs the sign-in instead.
  private var opensWindow = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = window.menu(quitOptions: quitting.options())
    status = StatusBar(store: store, open: { [weak self] section, entry in
      self?.open(section, entry: entry)
    }, quitItems: { [weak self] in self?.quitItems() ?? [] })
    store.onChange = { [weak self] in
      guard let self else { return }
      status?.update()
      window.follow()
      store.notifier.follow(store)
      if opensWindow {
        opensWindow = false
        open()
      }
    }
    store.notifier.start(open: { [weak self] section, entry in self?.open(section, entry: entry) })
    store.openSignIn = { [weak self] in self?.signIn.show($0) }
    opensWindow = !Self.startedAtLogin && !CommandLine.arguments.contains("--menu-only")
    store.start()
  }

  private func open(_ section: Section? = nil, entry: Int64? = nil) {
    if signIn.isOpen || store.needsSetup { signIn.show(.setup) } else { window.show(section, entry: entry) }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    open()
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    quitting.reply(to: .current)
  }

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    let menu = NSMenu()
    menu.addItem(quitting.options())
    return menu
  }

  /// Without a window there is nothing for the plain Quit to close.
  private func quitItems() -> [NSMenuItem] {
    let quit = NSMenuItem(title: "Quit \(AppIdentity.name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    return (window.window == nil ? [] : [quit]) + [quitting.options()]
  }

  func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

  private static var startedAtLogin: Bool {
    NSAppleEventManager.shared().currentAppleEvent?
      .paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == keyAELaunchedAsLogInItem
  }
}

#if !CHECKS
@main
enum AppMain {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = AppDelegate()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
}
#endif
