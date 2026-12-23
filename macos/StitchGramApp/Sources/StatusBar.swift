import AppKit
import Observation

@MainActor @Observable
final class PanelState { var isOpen = false }

/// The menu bar item: a plane that dims while the service or Telegram is away.
@MainActor
final class StatusBar: NSObject {
  private let store: ServiceStore
  private let open: (Section?, Int64?) -> Void
  private let quitItems: () -> [NSMenuItem]
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let state = PanelState()
  private var session: MenuPanelSession?

  init(store: ServiceStore, open: @escaping (Section?, Int64?) -> Void, quitItems: @escaping () -> [NSMenuItem]) {
    self.store = store
    self.open = open
    self.quitItems = quitItems
    super.init()
    item.button?.image = AppIdentity.planeIcon()
    item.button?.setAccessibilityLabel(AppIdentity.name)
    if AppIdentity.isDevelopment {
      item.button?.font = .systemFont(ofSize: 9, weight: .bold)
    } else {
      item.button?.font = .monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    }
    item.button?.imagePosition = .imageLeading
    let view = PanelView(store: store, state: state, open: { [weak self] section, entry in
      self?.session?.dismiss()
      self?.open(section, entry)
    })
    session = MenuPanelSession(
      item: item, panel: MenuPanelController(rootView: view),
      visibility: { [state] in state.isOpen = $0 },
      contextMenu: { [weak self] in self?.menu() })
    update()
  }

  func update() {
    let alpha: CGFloat = store.telegramConnected ? 1 : 0.45
    if item.button?.alphaValue != alpha { item.button?.alphaValue = alpha }
    let waiting = store.connected ? store.overview?.waitingApprovals ?? 0 : 0
    let title = [AppIdentity.isDevelopment ? "DEV" : nil, waiting > 0 ? "\(waiting)" : nil].compactMap { $0 }.joined(separator: " ")
    if item.button?.title != title { item.button?.title = title }
    let detail = waiting > 0 ? "\(Words.count(waiting, "write")) to review" : store.problem?.title ?? (store.telegramConnected ? "Connected to Telegram" : "Connecting…")
    let tip = "\(AppIdentity.name) — \(detail)"
    if session?.toolTip != tip { session?.toolTip = tip }
  }

  private func menu() -> NSMenu {
    let menu = NSMenu()
    menu.addItem(withTitle: "Open \(AppIdentity.name)", action: #selector(openWindow), keyEquivalent: "").target = self
    menu.addItem(.separator())
    quitItems().forEach(menu.addItem)
    return menu
  }
  @objc private func openWindow() { open(nil, nil) }
}
