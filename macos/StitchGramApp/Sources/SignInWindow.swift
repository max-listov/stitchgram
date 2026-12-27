import AppKit
import SwiftUI

/// The first window on a new Mac, and the window of a repeated sign-in. Closing it ends the questions.
@MainActor
final class SignInWindow: NSObject, NSWindowDelegate {
  private let onClose: () -> Void
  private let openAccess: (String) -> Void
  private var window: NSWindow?
  private var signIn: SignIn?

  /// `onClose` runs after the window is gone, whatever the person did in it.
  init(onClose: @escaping () -> Void, openAccess: @escaping (String) -> Void) {
    self.onClose = onClose
    self.openAccess = openAccess
  }
  var isOpen: Bool { window != nil }
  func close() { window?.close() }

  func show(_ purpose: SignIn.Purpose) {
    if window == nil {
      let signIn = SignIn(purpose)
      self.signIn = signIn
      window = Self.make(signIn, close: { [weak self] in self?.window?.close() }, openAccess: { [weak self] in
        self?.window?.close()
        self?.openAccess(signIn.account ?? ServiceStore.mainAccount)
      })
      window?.delegate = self
      window?.center()
      signIn.start()
    }
    StitchApp.showInDock()
    window?.makeKeyAndOrderFront(nil)
  }

  static func make(_ signIn: SignIn, close: @escaping () -> Void, openAccess: @escaping () -> Void) -> NSWindow {
    let window = NSWindow(contentRect: CGRect(origin: .zero, size: SignInView.size),
                          styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.title = "Sign in to Telegram"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isMovableByWindowBackground = true
    window.tabbingMode = .disallowed
    let content = NSHostingView(rootView: SignInView(signIn: signIn, close: close, openAccess: openAccess))
    // The content also fills the space under the transparent title bar, so that height must not count twice.
    content.safeAreaRegions = []
    window.contentView = content
    window.setContentSize(SignInView.size)
    return window
  }

  func windowWillClose(_ notification: Notification) {
    signIn?.stop()
    signIn = nil
    if let window { StitchApp.hideInDock(afterClosing: window) }
    window = nil
    onClose()
  }
}
