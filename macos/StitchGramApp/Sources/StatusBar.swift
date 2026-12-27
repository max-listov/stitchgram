import AppKit

/// The menu bar item: a plane that dims while the service or Telegram is away.
@MainActor
final class StatusBar: NSObject {
  private let store: ServiceStore
  private let open: (Section?, Int64?) -> Void
  private let quitItems: () -> [NSMenuItem]
  private(set) var item: StitchMenuBarItem?

  init(store: ServiceStore, in given: NSStatusItem? = nil, open: @escaping (Section?, Int64?) -> Void, quitItems: @escaping () -> [NSMenuItem]) {
    self.store = store
    self.open = open
    self.quitItems = quitItems
    super.init()
    item = StitchMenuBarItem(name: AppIdentity.name, panel: .init(width: PanelView.width, fadeIn: 0.12), in: given) { [weak self] in
      PanelView(store: store, open: { section, entry in
        self?.item?.dismiss()
        self?.open(section, entry)
      })
    } menu: { [weak self] in
      self?.menu() ?? []
    }
    item?.button?.image = AppIdentity.planeIcon()
    item?.button?.imagePosition = .imageLeading
    item?.button?.font = AppIdentity.isDevelopment
      ? .systemFont(ofSize: 9, weight: .bold) : .monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    update()
  }

  /// Gives the place in the menu bar away. This object does nothing any more.
  func leave() -> NSStatusItem? {
    defer { item = nil }
    return item?.leave()
  }

  func update() {
    let alpha: CGFloat = store.telegramConnected ? 1 : 0.45
    if item?.button?.alphaValue != alpha { item?.button?.alphaValue = alpha }
    let waiting = store.connected ? store.overview?.waitingApprovals ?? 0 : 0
    let title = [AppIdentity.isDevelopment ? "DEV" : nil, waiting > 0 ? "\(waiting)" : nil].compactMap { $0 }.joined(separator: " ")
    if item?.button?.title != title { item?.button?.title = title }
    let detail = waiting > 0 ? "\(Words.count(waiting, "write")) to review" : store.problem?.title ?? (store.telegramConnected ? "Connected to Telegram" : "Connecting…")
    item?.toolTip = "\(AppIdentity.name) — \(detail)"
  }

  private func menu() -> [NSMenuItem] {
    let show = NSMenuItem(title: "Open \(AppIdentity.name)", action: #selector(openWindow), keyEquivalent: "")
    show.target = self
    return [show, .separator()] + quitItems()
  }
  @objc private func openWindow() { open(nil, nil) }
}
