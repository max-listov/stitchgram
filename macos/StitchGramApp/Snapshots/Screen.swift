import AppKit
import SwiftUI

/// Photographs live windows for the documents: over a deep backdrop, with the real glass, shadows and accent colors.
/// Each scene covers a part of the main screen for about two seconds. macOS draws active colors only in the active
/// program, so a scene waits until nobody types and then gives the keyboard back to the program that had it.
@MainActor enum Screen {
  static func draw(_ store: ServiceStore, to folder: URL) async throws {
    NSApp.appearance = NSAppearance(named: .darkAqua)
    let previous = NSWorkspace.shared.frontmostApplication
    defer { previous?.activate() }
    try await opened(store, folder.appending(path: "app-opened.png"))
    try await approval(store, folder.appending(path: "app-approval.png"))
    try await activity(store, folder.appending(path: "app-activity.png"))
    try await signIn(folder.appending(path: "app-sign-in.png"))
  }

  /// The menu bar item opens the panel, and the panel opens the activity.
  private static func opened(_ store: ServiceStore, _ file: URL) async throws {
    let stage = try await Stage(NSSize(width: 1280, height: 750))
    let bar = MenuBar(waiting: store.overview?.waitingApprovals ?? 0)
    stage.place(bar, x: 0, y: 0, width: 1280, height: MenuBar.height)
    let main = MainWindow(store: store)
    let window = main.prepare()
    main.follow()
    collapse(window, sidebar: true)
    stage.place(window, x: 32, y: 136, width: 764, height: 500)
    fit(window)
    let panel = stage.panel(store, x: 872, y: MenuBar.height + 5)
    let tray = stage.note("One click", step: 1, at: CGPoint(x: 600, y: 58))
    stage.arrow(from: CGPoint(x: tray.maxX, y: tray.midY - 14), to: CGPoint(x: 966, y: 17), bend: CGPoint(x: 850, y: 16))
    stage.place(AppTile(.stitchGram), x: 60, y: 612, width: 116, height: 116)
    stage.note("Track every call to your Telegram", step: 2, at: CGPoint(x: 180, y: 652))
    stage.arrow(from: CGPoint(x: panel.minX + 76, y: panel.maxY - 14), to: CGPoint(x: 804, y: 580), bend: CGPoint(x: 880, y: 730))
    try await stage.photograph(file)
    main.close()
  }

  /// From the account to the key, and from the key to the write that its holder asks for.
  private static func approval(_ store: ServiceStore, _ file: URL) async throws {
    let stage = try await Stage(NSSize(width: 1240, height: 890))
    let main = MainWindow(store: store)
    let window = main.prepare()
    collapse(window, sidebar: true)
    main.select(.access)
    stage.place(window, x: 564, y: 236, width: 640, height: 494)
    // The sheet covers its owner, which macOS darkens.
    stage.place(SheetOwner(store: store), x: 76, y: 236, width: 380, height: 400)
    stage.place(AppTile(.stitchGram), x: 40, y: 34, width: 116, height: 116)
    stage.note("Connect your Telegram", step: 1, at: CGPoint(x: 172, y: 62))
    stage.arrow(from: CGPoint(x: 98, y: 156), to: CGPoint(x: 98, y: 228), bend: CGPoint(x: 84, y: 192))
    let chats = stage.note("Press +, choose the chats", step: 2, at: CGPoint(x: 112, y: 158))
    stage.arrow(from: CGPoint(x: chats.maxX + 8, y: chats.midY), to: CGPoint(x: 592, y: 156), bend: CGPoint(x: 580, y: 206))
    stage.place(AppTile(.claude), x: 568, y: 34, width: 116, height: 116)
    stage.note("Claude asks only where you want", step: 3, at: CGPoint(x: 688, y: 56))
    stage.arrow(from: CGPoint(x: 646, y: 156), to: CGPoint(x: 646, y: 228), bend: CGPoint(x: 660, y: 192))
    try await stage.photograph(file)
    main.close()
  }

  /// The whole window with the details of a refused call.
  private static func activity(_ store: ServiceStore, _ file: URL) async throws {
    let stage = try await Stage(NSSize(width: 1240, height: 790))
    let main = MainWindow(store: store)
    let window = main.prepare()
    collapse(window, sidebar: false)
    main.follow()
    stage.place(window, x: 30, y: 116, width: 1180, height: 620)
    try await Task.sleep(for: .milliseconds(300))
    main.reveal(store.recent.first { $0.code == "KEY_CHAT_CLOSED" }?.id)
    let split = (window.contentViewController as? NSSplitViewController)?.splitView
    split?.setPosition(170, ofDividerAt: 0)
    split?.setPosition(920, ofDividerAt: 1)
    fit(window)
    let refusal = stage.note("Family is closed, so nothing was read", step: 4, at: CGPoint(x: 300, y: 36))
    stage.arrow(from: CGPoint(x: refusal.maxX + 8, y: refusal.midY), to: CGPoint(x: 1086, y: 178), bend: CGPoint(x: 1084, y: 62))
    try await stage.photograph(file)
    main.close()
  }

  /// The code on the first screen, and the end of the same window.
  private static func signIn(_ file: URL) async throws {
    let stage = try await Stage(NSSize(width: 1240, height: 810))
    let token = String(repeating: "Zm9v", count: 11)
    let done = [#"{"show":"signed-in","name":"Emma Miller (@emmamiller_demo)"}"#, #"{"show":"running"}"#]
    for (lines, x) in [(done, 690.0), ([#"{"show":"qr","url":"tg://login?token=\#(token)"}"#], 110.0)] {
      let signIn = SignIn(.setup)
      lines.forEach(signIn.receive)
      stage.place(SignInWindow.make(signIn, close: {}, openAccess: {}), x: x, y: 150, width: SignInView.size.width, height: SignInView.size.height)
    }
    let code = stage.note("Point your phone at the code", at: CGPoint(x: 120, y: 48))
    stage.arrow(from: CGPoint(x: code.maxX + 8, y: code.midY), to: CGPoint(x: 800, y: 142), bend: CGPoint(x: 780, y: 62))
    stage.note("Connected", at: CGPoint(x: 850, y: 62))
    try await stage.photograph(file)
  }

  private static func collapse(_ window: NSWindow, sidebar: Bool) {
    let items = (window.contentViewController as? NSSplitViewController)?.splitViewItems
    items?.first?.isCollapsed = sidebar
    items?.last?.isCollapsed = true
  }

  /// Short times leave their space to the names.
  private static func fit(_ window: NSWindow) {
    func table(in view: NSView) -> NSTableView? { view as? NSTableView ?? view.subviews.lazy.compactMap(table).first }
    guard let content = window.contentView, let table = table(in: content) else { return }
    window.layoutIfNeeded()
    let widths: [CGFloat] = [62, 134, 114, 134, 100, 92]
    for (column, width) in zip(table.tableColumns, widths) { column.width = width }
  }

  private struct SheetOwner: View {
    let store: ServiceStore
    @State private var open = false
    var body: some View {
      Color.clear.onAppear { open = true }.sheet(isPresented: $open) {
        ChatKeySheet(store: store, account: "main", name: "Work assistant", chats: store.access?.keys.first { $0.writing == .allow }?.chats ?? [], writing: .allow)
      }
    }
  }
}

/// A part of the screen with a backdrop. Its coordinates start at the top left corner.
@MainActor private final class Stage {
  private static let level = NSWindow.Level.screenSaver.rawValue - 40
  private let screen: NSScreen
  private let area: NSRect
  private var windows: [NSWindow] = []
  private var key: NSWindow?

  init(_ size: NSSize) async throws {
    guard let screen = NSScreen.screens.first else { throw CocoaError(.featureUnsupported) }
    self.screen = screen
    let visible = screen.visibleFrame
    area = NSRect(origin: NSPoint(x: (visible.midX - size.width / 2).rounded(), y: (visible.midY - size.height / 2).rounded()), size: size)
    while CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown) < 4 { try await Task.sleep(for: .milliseconds(200)) }
    while isCovered { try await Task.sleep(for: .milliseconds(200)) }
    NSApp.activate(ignoringOtherApps: true)
    place(Backdrop(), x: 0, y: 0, width: size.width, height: size.height)
  }

  @discardableResult
  func place(_ view: some View, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) -> NSWindow {
    let window = KeyPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = false
    window.hidesOnDeactivate = false
    window.contentView = NSHostingView(rootView: view)
    place(window, x: x, y: y, width: width, height: height)
    return window
  }

  func place(_ window: NSWindow, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
    // Each window has its own level, because an activated window comes to the front of its level.
    window.level = NSWindow.Level(Self.level + windows.count)
    window.setFrame(NSRect(x: area.minX + x, y: area.maxY - y - height, width: width, height: height), display: true)
    window.orderFrontRegardless()
    if window.styleMask.contains(.titled) {
      window.makeKeyAndOrderFront(nil)
      key = window
    }
    windows.append(window)
  }

  /// The panel keeps the keyboard while the main window stays the main one, as in the app.
  func panel(_ store: ServiceStore, x: CGFloat, y: CGFloat) -> CGRect {
    let state = PanelState()
    state.isOpen = true
    let content = PanelView(store: store, state: state, open: { _, _ in })
    let size = NSHostingView(rootView: content).fittingSize
    let window = place(content, x: x, y: y, width: size.width, height: size.height)
    window.hasShadow = true
    key = window
    return CGRect(x: x, y: y, width: size.width, height: size.height)
  }

  func arrow(from start: CGPoint, to end: CGPoint, bend: CGPoint) {
    place(Arrow(start: start, end: end, bend: bend), x: 0, y: 0, width: area.width, height: area.height)
  }

  @discardableResult
  func note(_ text: String, step: Int? = nil, at point: CGPoint) -> CGRect {
    let note = Note(text: text, step: step)
    let frame = CGRect(origin: point, size: NSHostingView(rootView: note).fittingSize)
    place(note, x: frame.minX, y: frame.minY, width: frame.width, height: frame.height)
    return frame
  }

  func photograph(_ file: URL) async throws {
    defer { for window in windows { window.orderOut(nil) } }
    try await Task.sleep(for: .milliseconds(1_200))
    for window in windows { window.attachedSheet?.makeFirstResponder(nil) }
    for _ in 0..<10 {
      NSApp.activate(ignoringOtherApps: true)
      key?.makeKey()
      try await Task.sleep(for: .milliseconds(400))
      if NSApp.isActive { break }
    }
    let capture = Process()
    capture.executableURL = URL(filePath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-t", "png", "-R\(Int(scene.minX)),\(Int(scene.minY)),\(Int(scene.width)),\(Int(scene.height))", file.path]
    try capture.run()
    capture.waitUntilExit()
    guard capture.terminationStatus == 0 else { throw CocoaError(.fileWriteUnknown) }
    guard NSApp.isActive, !isCovered else {
      try? FileManager.default.removeItem(at: file)
      throw Disturbed()
    }
  }

  private struct Disturbed: Error, CustomStringConvertible {
    let description = "Another program covered the scene or took the focus. Run the command again."
  }

  /// The scene in the coordinates of the window server, which start at the top.
  private var scene: CGRect {
    CGRect(x: area.minX, y: screen.frame.maxY - area.maxY, width: area.width, height: area.height)
  }

  /// Another program can keep a small window over everything, for example while the user records something.
  /// A window as large as the screen is a transparent layer. Only a capture of the whole screen keeps the glass,
  /// so such a window cannot be left out of the picture.
  private var isCovered: Bool {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    return windows.contains { window in
      guard let layer = window[kCGWindowLayer as String] as? Int, layer >= Self.level,
        window[kCGWindowOwnerPID as String] as? Int32 != getpid(), window[kCGWindowOwnerName as String] as? String != "Window Server",
        window[kCGWindowAlpha as String] as? Double ?? 1 > 0, let bounds = window[kCGWindowBounds as String] as? NSDictionary,
        let frame = CGRect(dictionaryRepresentation: bounds)
      else { return false }
      return frame.intersects(scene) && frame.width < screen.frame.width
    }
  }

  private final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
  }
}
