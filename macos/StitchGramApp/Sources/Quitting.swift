import AppKit

/// Two ways out. Quit, from the Dock or the menu, closes the window and removes the Dock icon,
/// and the app stays in the menu bar. Quit Completely ends the app.
@MainActor
final class Quitting: NSObject {
  private let leave: () -> Void
  private var completely = false

  init(leave: @escaping () -> Void) { self.leave = leave }

  /// Who asked macOS to end the app. Only the user's own Quit keeps the menu bar item.
  /// Logout, restart, an update and AppleScript end the app.
  enum Request: Equatable {
    case menu, event(sender: String?)
    var isUser: Bool { self == .menu || self == .event(sender: "com.apple.dock") }

    @MainActor static var current: Request {
      guard let event = NSAppleEventManager.shared().currentAppleEvent else { return .menu }
      let pid = event.attributeDescriptor(forKeyword: AEKeyword(keySenderPIDAttr))?.int32Value
      return .event(sender: pid.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier })
    }
  }

  func reply(to request: Request) -> NSApplication.TerminateReply {
    if completely || !request.isUser { return .terminateNow }
    leave()
    return .terminateCancel
  }

  @objc func quitCompletely() {
    completely = true
    NSApp.terminate(nil)
  }

  /// The app menu, the Dock menu and the menu bar item share this item.
  func options() -> NSMenuItem {
    let menu = NSMenu(title: "Quit Options")
    let item = menu.addItem(withTitle: "Quit Completely", action: #selector(quitCompletely), keyEquivalent: "q")
    item.keyEquivalentModifierMask = [.command, .option]
    item.target = self
    let options = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
    options.submenu = menu
    return options
  }
}
