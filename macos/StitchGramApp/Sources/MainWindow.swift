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
final class Navigation {
  var section = Section.activity
  /// The waiting write that somebody asked for. It is marked in Access until another page is opened.
  var request: String?
}

/// The sections, the toolbar and the journal of the window. Closing it releases the history and the views.
@MainActor
final class MainWindow {
  let store: ServiceStore
  let history: History
  let navigation = Navigation()
  private(set) lazy var frame = StitchWindow(
    .init(name: "StitchGram.Window", size: CGSize(width: 1240, height: 700), minSize: CGSize(width: 640, height: 400))
  ) { [unowned self] in makeContent() }
  private(set) var split: StitchSplit?
  private(set) var activity: ActivityTable?
  private var pages: StitchPages?
  let choice = StitchSplit.Choice()

  init(store: ServiceStore) {
    self.store = store
    self.history = History(store: store)
    frame.didOpen = { [unowned self] _ in
      select(navigation.section)
      if history.list.records.isEmpty { history.list.reload() } else { history.list.follow() }
    }
    frame.didRelease = { [unowned self] in release() }
  }

  func show(_ section: Section? = nil, entry: Int64? = nil, as arrival: StitchArrival = .person) {
    frame.prepare()
    if let section { select(section) }
    if let entry { reveal(entry) }
    frame.show(as: arrival)
  }

  func show(_ scope: JournalScope) {
    narrow(to: scope)
    show()
  }
  func narrow(to scope: JournalScope) {
    history.list.selection = nil
    history.show(scope)
    select(.activity)
    split?.setDetails(open: false)
  }

  func reveal(_ entry: Int64?) {
    history.reveal(entry)
    if let entry { activity?.list.reveal(entry) }
    frame.window?.stitchToolbar?.sync()
    choice.detailsStayClosed = false
    split?.setDetails(open: entry != nil)
  }

  func follow() {
    guard frame.isOpen else { return }
    if history.list.records.isEmpty && !history.list.isLoading { history.list.reload() } else { history.list.follow() }
    if navigation.section == .access { Task { await store.loadAccess() } }
  }

  private func makeContent() -> NSViewController {
    let pages = StitchPages()
    let split = StitchSplit(
      name: "StitchGram.Split",
      sidebar: .init(controller: .stitchHosted(
        SidebarView(store: store, navigation: navigation, select: { [weak self] in self?.select($0) })), width: 170...260),
      main: pages, minWidth: 420,
      details: .init(controller: .stitchHosted(Inspector(
        photos: store.photos, history: history, store: store, showActivity: { [weak self] in self?.show($0) })), width: 260...380), choice: choice)
    activity = ActivityTable(store: store, history: history, onSelect: { [weak split] in split?.offerDetails() },
                             showActivity: { [weak self] in self?.show($0) })
    (self.pages, self.split) = (pages, split)
    return split
  }

  private func page(_ section: Section) -> NSViewController? {
    switch section {
    case .activity: activity
    case .access: .stitchHosted(AccessView(store: store, navigation: navigation, showActivity: { [weak self] in self?.show($0) }))
    case .service: .stitchHosted(ServiceView(store: store, openAccess: { [weak self] in
      self?.store.choose($0)
      self?.select(.access)
    }))
    }
  }

  func select(_ section: Section) {
    navigation.section = section
    navigation.request = nil
    pages?.show(page(section))
    frame.window?.title = section.title
    let name = "StitchGram.\(section.rawValue)"
    // A new toolbar has no place for the cursor yet, so a section that is open keeps its own.
    if frame.window?.toolbar?.identifier == name {
      frame.window?.stitchToolbar?.sync()
    } else {
      frame.window?.toolbar = StitchToolbar(name, section == .activity ? tools : [])
    }
    if section != .activity { split?.setDetails(open: false) } else if history.list.selection != nil { split?.offerDetails() }
    if section == .access { Task { await store.loadAccess() } }
  }

  private var tools: [StitchToolbar.Part] {
    [
      .choice("Show", HistoryFilter.allCases.map(\.title), chosen: { [history] in history.filter.rawValue },
              choose: { [history] in history.filter = HistoryFilter(rawValue: $0) ?? .all }),
      .search("Search", prompt: "Caller, chat, project", text: { [history] in history.search }, type: { [history] in history.search = $0 }),
      .button("Details", symbol: "sidebar.trailing", tip: "Show or hide details") { [weak self] in self?.split?.toggleDetails() },
    ]
  }

  /// Lets go of the views and of what only they needed.
  private func release() {
    history.clear()
    split = nil
    pages = nil
    activity = nil
  }

  // MARK: Menu

  func menus(quitItems: [NSMenuItem]) -> [StitchMenu] {
    let sections = Section.allCases.enumerated().map { index, section in
      NSMenuItem.stitch(section.title, key: "\(index + 1)", isOn: { [unowned self] in navigation.section == section },
                        run: { [unowned self] in show(section) })
    }
    let details = NSMenuItem.stitch(
      "Show or Hide Details", key: "i", [.command, .option],
      isEnabled: { [unowned self] in frame.isOpen && navigation.section == .activity }, run: { [unowned self] in split?.toggleDetails() })
    return [
      .app(quitItems: quitItems),
      .edit([.stitch("Find…", key: "f") { [unowned self] in
        show(.activity)
        frame.window?.stitchToolbar?.find()
      }]),
      StitchMenu("View", StitchMenu.separated([sections, [details]])),
      .window([.stitch(AppIdentity.name, key: "0") { [unowned self] in show() }]),
    ]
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
