import AppKit
import Observation
import SwiftUI

enum Section: String, CaseIterable {
  case activity, access, service
  var title: String { rawValue.capitalized }
  var symbol: String {
    switch self {
    case .activity: "list.bullet.rectangle"
    case .access: "key"
    case .service: "server.rack"
    }
  }
}

@MainActor @Observable
final class Navigation { var section = Section.activity }

/// The window exists only while it is open. Closing it releases the history and the views.
@MainActor
final class MainWindow: NSObject, NSWindowDelegate, NSToolbarDelegate, NSSearchFieldDelegate, NSMenuItemValidation {
  private let store: ServiceStore
  private let history: History
  private let navigation = Navigation()
  private(set) var window: NSWindow?
  private var split: NSSplitViewController?
  private var content: ContentController?
  private var search: NSSearchToolbarItem?
  private var filter: NSSegmentedControl?
  private var detailsClosed = false

  init(store: ServiceStore) {
    self.store = store
    self.history = History(store: store)
    super.init()
  }

  func show(_ section: Section? = nil, entry: Int64? = nil) {
    let window = prepare()
    if let section { select(section) }
    if let entry { reveal(entry) }
    DockPresence.show()
    window.makeKeyAndOrderFront(nil)
  }

  func show(_ scope: JournalScope) {
    narrow(to: scope)
    show()
  }
  func narrow(to scope: JournalScope) {
    history.selection = nil
    history.show(scope)
    select(.activity)
    inspector?.isCollapsed = true
  }

  func reveal(_ entry: Int64?) {
    history.reveal(entry)
    syncToolbar()
    detailsClosed = false
    inspector?.isCollapsed = entry == nil
  }

  /// Selecting a record opens its details until the user closes them.
  private func showDetails() {
    guard !detailsClosed, let inspector, inspector.isCollapsed else { return }
    inspector.animator().isCollapsed = false
  }

  func follow() {
    guard window != nil else { return }
    if history.entries.isEmpty && !history.loading { history.reload() } else { history.follow() }
    if navigation.section == .access { Task { await store.loadAccess() } }
  }

  func prepare() -> NSWindow {
    if let window { return window }
    let split = NSSplitViewController()
    let sidebar = NSSplitViewItem(sidebarWithViewController: ContentController.hosted(
      SidebarView(store: store, navigation: navigation, select: { [weak self] in self?.select($0) })))
    sidebar.minimumThickness = 170
    sidebar.maximumThickness = 260
    let content = ContentController(
      store: store, history: history, onSelect: { [weak self] in self?.showDetails() }, showActivity: { [weak self] in self?.show($0) },
      showAccess: { [weak self] in
        self?.store.choose($0)
        self?.select(.access)
      })
    let main = NSSplitViewItem(viewController: content)
    main.minimumThickness = 420
    let inspector = NSSplitViewItem(inspectorWithViewController: ContentController.hosted(Inspector(
      photos: store.photos, history: history, store: store, showActivity: { [weak self] in self?.show($0) })))
    inspector.minimumThickness = 260
    inspector.maximumThickness = 380
    inspector.isCollapsed = true
    split.splitViewItems = [sidebar, main, inspector]
    split.splitView.autosaveName = "StitchGram.Split"

    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 700),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentViewController = split
    window.setContentSize(NSSize(width: 1240, height: 700))
    window.contentMinSize = NSSize(width: 640, height: 400)
    window.toolbarStyle = .unified
    window.tabbingMode = .disallowed
    window.delegate = self
    window.center()
    window.setFrameAutosaveName("StitchGram.Window")
    self.window = window
    self.split = split
    self.content = content
    select(navigation.section)
    history.reload()
    return window
  }

  private var inspector: NSSplitViewItem? { split?.splitViewItems.last }

  func select(_ section: Section) {
    navigation.section = section
    content?.show(section)
    window?.title = section.title
    let toolbar = NSToolbar(identifier: "StitchGram.\(section.rawValue)")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    window?.toolbar = toolbar
    if section != .activity { inspector?.isCollapsed = true } else if history.selection != nil { showDetails() }
    if section == .access { Task { await store.loadAccess() } }
  }

  /// An open sheet goes with the window.
  func close() {
    guard let window else { return }
    window.sheets.forEach { window.endSheet($0) }
    window.close()
  }

  func windowWillClose(_ notification: Notification) {
    history.clear()
    window?.toolbar = nil
    window?.contentViewController = nil
    window = nil
    split = nil
    content = nil
    search = nil
    filter = nil
    DockPresence.hide()
  }

  // MARK: Toolbar

  private static let filterItem = NSToolbarItem.Identifier("filter")
  private static let searchItem = NSToolbarItem.Identifier("search")
  private static let inspectorItem = NSToolbarItem.Identifier("inspector")

  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    let start: [NSToolbarItem.Identifier] = [.toggleSidebar, .sidebarTrackingSeparator, .flexibleSpace]
    return navigation.section == .activity
      ? start + [Self.filterItem, Self.searchItem, Self.inspectorItem] : start
  }
  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar)
  }

  func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
               willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
    switch identifier {
    case Self.filterItem:
      let control = NSSegmentedControl(labels: HistoryFilter.allCases.map(\.title), trackingMode: .selectOne,
                                       target: self, action: #selector(changeFilter))
      control.selectedSegment = history.filter.rawValue
      filter = control
      let item = NSToolbarItem(itemIdentifier: identifier)
      item.view = control
      item.label = "Show"
      return item
    case Self.searchItem:
      let item = NSSearchToolbarItem(itemIdentifier: identifier)
      item.searchField.delegate = self
      item.searchField.placeholderString = "Caller, chat, project"
      item.searchField.stringValue = history.search
      item.preferredWidthForSearchField = 220
      search = item
      return item
    case Self.inspectorItem:
      let item = NSToolbarItem(itemIdentifier: identifier)
      item.image = NSImage(systemSymbolName: "sidebar.trailing", accessibilityDescription: "Details")
      item.label = "Details"
      item.toolTip = "Show or hide details"
      item.target = self
      item.action = #selector(toggleDetails)
      return item
    default: return nil
    }
  }

  private func syncToolbar() {
    filter?.selectedSegment = history.filter.rawValue
    if let field = search?.searchField, field.stringValue != history.search { field.stringValue = history.search }
  }
  func controlTextDidChange(_ notification: Notification) {
    history.search = search?.searchField.stringValue ?? ""
  }
  @objc private func changeFilter() {
    history.filter = HistoryFilter(rawValue: filter?.selectedSegment ?? 0) ?? .all
  }
  @objc private func toggleDetails() {
    guard let inspector else { return }
    detailsClosed = !inspector.isCollapsed
    inspector.animator().isCollapsed.toggle()
  }
  @objc private func find() {
    show(.activity)
    search?.beginSearchInteraction()
  }
  @objc private func showWindow() { show() }
  @objc private func showSection(_ sender: NSMenuItem) {
    show((sender.representedObject as? String).flatMap(Section.init(rawValue:)))
  }
  func validateMenuItem(_ item: NSMenuItem) -> Bool {
    if let raw = item.representedObject as? String { item.state = raw == navigation.section.rawValue ? .on : .off }
    if item.action == #selector(toggleDetails) { return window != nil && navigation.section == .activity }
    return true
  }

  // MARK: Menu

  func menu(quitOptions: NSMenuItem) -> NSMenu {
    let bar = NSMenu()
    func group(_ title: String) -> NSMenu {
      let menu = NSMenu(title: title)
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
      return menu
    }
    let app = group(AppIdentity.name)
    app.addItem(withTitle: "About \(AppIdentity.name)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    app.addItem(.separator())
    app.addItem(withTitle: "Hide \(AppIdentity.name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(withTitle: "Quit \(AppIdentity.name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    app.addItem(quitOptions)
    let edit = group("Edit")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    edit.addItem(.separator())
    edit.addItem(withTitle: "Find…", action: #selector(find), keyEquivalent: "f").target = self
    let view = group("View")
    for (index, section) in Section.allCases.enumerated() {
      let item = view.addItem(withTitle: section.title, action: #selector(showSection(_:)), keyEquivalent: "\(index + 1)")
      item.target = self
      item.representedObject = section.rawValue
    }
    view.addItem(.separator())
    let details = view.addItem(withTitle: "Show or Hide Details", action: #selector(toggleDetails), keyEquivalent: "i")
    details.keyEquivalentModifierMask = [.command, .option]
    details.target = self
    let windows = group("Window")
    windows.addItem(withTitle: AppIdentity.name, action: #selector(showWindow), keyEquivalent: "0").target = self
    windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    NSApp.windowsMenu = windows
    return bar
  }
}

/// Holds the current section and keeps the table when the user looks at another one.
@MainActor
final class ContentController: NSViewController {
  private let store: ServiceStore
  private lazy var activity = ActivityTable(store: store, history: history, onSelect: onSelect, showActivity: showActivity)
  private let history: History
  private let onSelect: () -> Void
  private let showActivity: (JournalScope) -> Void
  private let showAccess: (String) -> Void
  private var current: NSViewController?

  init(store: ServiceStore, history: History, onSelect: @escaping () -> Void, showActivity: @escaping (JournalScope) -> Void,
       showAccess: @escaping (String) -> Void) {
    self.showAccess = showAccess
    self.onSelect = onSelect
    self.showActivity = showActivity
    self.store = store
    self.history = history
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }
  override func loadView() { view = NSView() }

  func show(_ section: Section) {
    let next: NSViewController = switch section {
    case .activity: activity
    case .access: Self.hosted(AccessView(store: store, showActivity: showActivity))
    case .service: Self.hosted(ServiceView(store: store, openAccess: showAccess))
    }
    guard next !== current else { return }
    current?.view.removeFromSuperview()
    current?.removeFromParent()
    addChild(next)
    next.view.frame = view.bounds
    next.view.autoresizingMask = [.width, .height]
    view.addSubview(next.view)
    current = next
  }

  /// The split view sets the size. The hosted content must not resize the window.
  static func hosted(_ root: some View) -> NSViewController {
    let controller = NSHostingController(rootView: root)
    controller.sizingOptions = []
    return controller
  }
}

struct SidebarView: View {
  let store: ServiceStore
  let navigation: Navigation
  let select: (Section) -> Void

  var body: some View {
    List(selection: Binding(get: { navigation.section }, set: { if let section = $0 { select(section) } })) {
      ForEach(Section.allCases, id: \.self) { section in
        Label(section.title, systemImage: section.symbol).tag(section)
          .badge(section == .access ? Int(store.overview?.waitingApprovals ?? 0) : 0)
      }
    }
    .listStyle(.sidebar)
    .safeAreaInset(edge: .bottom) {
      VStack(spacing: 12) {
        if let waiting = store.overview?.waitingApprovals, waiting > 0, navigation.section != .access {
          WaitingButton(count: waiting, short: true) { select(.access) }
        }
        HStack(spacing: 9) {
          if let account = store.overview?.account {
            Avatar(photos: store.photos.of(ServiceStore.mainAccount), peer: account.id, name: account.name, size: 30)
          }
          VStack(alignment: .leading, spacing: 2) {
            if let account = store.overview?.account { Text(account.name).font(.callout.weight(.medium)).lineLimit(1) }
            StateLine(store: store, showsHost: false)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(14)
    }
  }
}
