import AppKit
import SwiftUI

/// Draws the app's screens into PNG files without showing them.
/// Usage: Snapshot <output folder> [--screen]. With --screen it photographs live windows instead. The profile folder comes from STITCHGRAM_PROFILES.
@main
enum Snapshot {
  @MainActor static func main() {
    let app = NSApplication.shared
    let live = CommandLine.arguments.contains("--screen")
    app.setActivationPolicy(live ? .accessory : .prohibited)
    let output = URL(filePath: CommandLine.arguments[1])
    Task { @MainActor in
      do { try await draw(to: output, live: live) } catch {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        exit(1)
      }
      exit(0)
    }
    app.run()
  }

  @MainActor private static func draw(to output: URL, live: Bool) async throws {
    let store = ServiceStore()
    store.start()
    for _ in 0..<100 where store.overview == nil { try await Task.sleep(for: .milliseconds(50)) }
    guard store.overview != nil else { throw ServiceProblem.unreachable }
    if live { return try await Screen.draw(store, to: output) }
    for (name, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
      NSApp.appearance = NSAppearance(named: appearance)
      let state = PanelState()
      state.isOpen = true
      let panel = NSHostingView(rootView: PanelView(store: store, state: state, open: { _, _ in })
        .background(Color(nsColor: .windowBackgroundColor)))
      let host = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
      host.backgroundColor = .clear
      host.contentView = panel
      host.setContentSize(panel.fittingSize)
      try await save(panel, output.appending(path: "panel-\(name).png"))

      let main = MainWindow(store: store)
      let window = main.prepare()
      window.setContentSize(NSSize(width: 1160, height: 700))
      main.follow()
      try await Task.sleep(for: .milliseconds(700))
      let entry = store.recent.first { $0.outcome == .refused && $0.grant != nil } ?? store.recent.first
      main.reveal(entry?.id)
      guard let frame = window.contentView?.superview else { continue }
      try await save(frame, output.appending(path: "activity-\(name).png"))
      // The whole page, and the smallest window that the user can make.
      for (size, suffix) in [(NSSize(width: 1160, height: 1240), ""), (NSSize(width: 640, height: 620), "-narrow")] {
        window.setContentSize(size)
        for section in [Section.access, .service] {
          main.select(section)
          try await Task.sleep(for: .milliseconds(500))
          try await save(frame, output.appending(path: "\(section.rawValue)\(suffix)-\(name).png"))
        }
      }
      window.setContentSize(NSSize(width: 1160, height: 700))
      main.narrow(to: .caller(entry?.caller ?? ""))
      try await Task.sleep(for: .milliseconds(500))
      try await save(frame, output.appending(path: "scope-\(name).png"))
      window.close()
      try await sheets(store, name, output)
      try await signIn(name, output)
    }
    let name = "StitchGram-Snapshots-Cleared"
    if let settings = UserDefaults(suiteName: name) {
      defer { settings.removePersistentDomain(forName: name) }
      let seen = ServiceStore(settings: settings)
      seen.start()
      for _ in 0..<100 where seen.overview == nil { try await Task.sleep(for: .milliseconds(50)) }
      seen.clearNews()
      let panel = NSHostingView(rootView: PanelView(store: seen, state: PanelState(), open: { _, _ in }))
      panel.setFrameSize(panel.fittingSize)
      try await save(panel, output.appending(path: "panel-cleared.png"))
    }
    let offline = ServiceStore()
    offline.lose(.unreachable)
    let panel = NSHostingView(rootView: PanelView(store: offline, state: PanelState(), open: { _, _ in })
      .background(Color(nsColor: .windowBackgroundColor)))
    panel.setFrameSize(panel.fittingSize)
    try await save(panel, output.appending(path: "panel-offline.png"))
  }

  @MainActor private static func signIn(_ name: String, _ output: URL) async throws {
    let token = String(repeating: "Zm9v", count: 11)
    let steps: [(String, [String])] = [
      ("keys", [#"{"ask":"keys","refused":false}"#]),
      ("keys-refused", [#"{"ask":"keys","refused":true}"#]),
      ("qr", [#"{"show":"qr","url":"tg://login?token=\#(token)"}"#]),
      ("phone", [#"{"ask":"phone"}"#]),
      ("code", [#"{"show":"mistake","about":"code"}"#, #"{"ask":"code","inApp":true}"#]),
      ("password", [#"{"ask":"password","hint":"the usual one"}"#]),
      ("working", [#"{"show":"starting"}"#]),
      ("done", [#"{"show":"signed-in","name":"Emma Miller (@emmamiller_demo)"}"#, #"{"show":"running"}"#]),
      ("failed", [#"{"show":"failed","message":"A service still uses this account.","hint":"Stop it in its terminal, then run this command again."}"#]),
    ]
    for (file, purpose) in [("name", SignIn.Purpose.add(taken: ["main"])), ("add-qr", .add(taken: ["main"])), ("add-done", .add(taken: ["main"]))] {
      let signIn = SignIn(purpose, at: nil)
      signIn.start()
      if file != "name" { signIn.answer(name: "work") }
      if file == "add-qr" { signIn.receive(steps[2].1[0]) }
      if file == "add-done" { steps[7].1.forEach(signIn.receive) }
      guard let frame = SignInWindow.make(signIn, close: {}, openAccess: {}).contentView?.superview else { continue }
      try await Task.sleep(for: .milliseconds(100))
      try await save(frame, output.appending(path: "sign-in-\(file)-\(name).png"))
    }
    for (file, lines) in steps {
      let signIn = SignIn(.setup)
      lines.forEach(signIn.receive)
      let window = SignInWindow.make(signIn, close: {}, openAccess: {})
      guard let frame = window.contentView?.superview else { continue }
      try await Task.sleep(for: .milliseconds(100))
      try await save(frame, output.appending(path: "sign-in-\(file)-\(name).png"))
    }
  }

  @MainActor private static func sheets(_ store: ServiceStore, _ name: String, _ output: URL) async throws {
    let bot = try await store.peers("booking", kinds: [.bot], of: "main").first
    let person = try await store.peers("leo", kinds: [.person], of: "main").first
    guard let grant = store.access?.grants.first(where: { $0.isActive(at: .now) }) else { throw ServiceProblem.unreachable }
    let views: [(String, AnyView)] = [
      ("sheet-grant", AnyView(GrantSheet(store: store, grant: grant))),
      ("sheet-key-bot", AnyView(NewKeySheet(store: store, account: "main"))),
      ("sheet-key-limits", AnyView(NewKeySheet(store: store, account: "main", bot: bot))),
      ("sheet-key-ready", AnyView(NewKeySheet(store: store, account: "main", bot: bot, key: "tgt_example_example_example_example_example"))),
      ("sheet-chat-key", AnyView(ChatKeySheet(store: store, account: "main", key: store.access?.keys.first))),
      ("sheet-chat-key-new", AnyView(ChatKeySheet(store: store, account: "main", chats: store.access?.keys.first?.chats ?? []))),
      ("sheet-person-find", AnyView(NewPersonSheet(store: store, account: "main"))),
      ("sheet-note", AnyView(store.access?.recipients.first.map { NoteSheet(store: store, person: $0, account: "main") })),
      ("sheet-person", AnyView(NewPersonSheet(store: store, account: "main", person: person))),
      ("sheet-connection", AnyView(ConnectionSheet(store: store, name: "server", address: "http://192.0.2.4:3033"))),
      ("sheet-port", AnyView(PortSheet(store: store) { _, _ in })),
      ("sheet-uninstall", AnyView(UninstallSheet(store: store))),
    ]
    for (file, view) in views {
      let host = NSHostingView(rootView: view.background(Color(nsColor: .windowBackgroundColor)))
      let window = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
      window.contentView = host
      window.setContentSize(host.fittingSize)
      try await Task.sleep(for: .milliseconds(300))
      window.setContentSize(host.fittingSize)
      try await save(host, output.appending(path: "\(file)-\(name).png"))
    }
  }

  @MainActor private static func save(_ view: NSView, _ url: URL) async throws {
    view.layoutSubtreeIfNeeded()
    try await Task.sleep(for: .milliseconds(300))
    guard let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0) else { throw CocoaError(.fileWriteUnknown) }
    bitmap.size = view.bounds.size
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try bitmap.representation(using: .png, properties: [:])?.write(to: url)
  }
}
