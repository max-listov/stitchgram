import AppKit
import Observation
import SwiftUI

/// The journal as a native table: thousands of rows with reused cells.
@MainActor
final class ActivityTable: NSViewController, NSTableViewDelegate, NSMenuDelegate {
  private enum Column: String, CaseIterable {
    case time = "Time", action = "Action", target = "Chat", caller = "Who", source = "From", result = "Result"
    var width: CGFloat {
      switch self {
      case .time: 120
      case .action: 176
      case .target: 156
      case .caller: 140
      case .source: 132
      case .result: 108
      }
    }
  }
  private let store: ServiceStore
  private let history: History
  private let onSelect: () -> Void
  private let showActivity: (JournalScope) -> Void
  private var underBar: NSLayoutConstraint?
  private var bar: NSView?
  private let table = NSTableView()
  private let summary = NSTextField(labelWithString: "")
  private var rows: [Int64: Entry] = [:]
  private var source: NSTableViewDiffableDataSource<Int, Int64>?
  private var empty: NSHostingView<EmptyHistory>?
  private var fitted = false

  init(store: ServiceStore, history: History, onSelect: @escaping () -> Void, showActivity: @escaping (JournalScope) -> Void) {
    self.store = store
    self.history = history
    self.onSelect = onSelect
    self.showActivity = showActivity
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }

  override func loadView() {
    for column in Column.allCases {
      let value = NSTableColumn(identifier: .init(column.rawValue))
      value.title = column.rawValue
      value.width = column.width
      value.minWidth = 60
      // Times and results have a known length. The names share the rest of the width.
      if column == .time || column == .result { value.resizingMask = .userResizingMask }
      table.addTableColumn(value)
    }
    table.style = .inset
    table.rowHeight = 30
    table.usesAlternatingRowBackgroundColors = false
    table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
    table.autosaveName = "StitchGram.Activity"
    table.autosaveTableColumns = true
    table.delegate = self
    table.setAccessibilityLabel("Activity")
    table.menu = NSMenu()
    table.menu?.delegate = self
    source = NSTableViewDiffableDataSource(tableView: table) { [weak self] table, column, _, id in
      self?.cell(table, column, id) ?? NSView()
    }
    let scroll = NSScrollView()
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = true
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(scrolled),
      name: NSView.boundsDidChangeNotification, object: scroll.contentView)

    summary.font = .systemFont(ofSize: 11)
    summary.textColor = .secondaryLabelColor
    summary.alignment = .center
    let empty = NSHostingView(rootView: EmptyHistory(store: store, history: history))
    self.empty = empty
    let bar = NSHostingView(rootView: ScopeBar(history: history))
    // Without a filter the bar is empty. Its zero width must not become the width of the window.
    bar.sizingOptions = .intrinsicContentSize
    bar.setContentHuggingPriority(.init(1), for: .horizontal)
    bar.setContentCompressionResistancePriority(.init(1), for: .horizontal)
    self.bar = bar
    let root = NSView()
    for item in [scroll, summary, empty, bar] {
      item.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(item)
    }
    let top = scroll.topAnchor.constraint(equalTo: root.topAnchor)
    top.priority = .defaultHigh
    underBar = scroll.topAnchor.constraint(equalTo: bar.bottomAnchor)
    NSLayoutConstraint.activate([
      top,
      bar.topAnchor.constraint(equalTo: root.safeAreaLayoutGuide.topAnchor),
      bar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: summary.topAnchor, constant: -6),
      summary.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12),
      summary.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),
      summary.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -7),
      empty.centerXAnchor.constraint(equalTo: root.centerXAnchor),
      empty.centerYAnchor.constraint(equalTo: root.centerYAnchor),
      empty.widthAnchor.constraint(lessThanOrEqualTo: root.widthAnchor, constant: -40),
    ])
    view = root
    observe()
    observePhotos()
  }

  /// A photo arrives after its row is drawn. Only the visible chats are drawn again.
  private func observePhotos() {
    withObservationTracking { _ = store.photos.images.count } onChange: { [weak self] in
      Task { @MainActor in
        guard let self else { return }
        let shown = self.table.rows(in: self.table.visibleRect)
        let column = self.table.column(withIdentifier: .init(Column.target.rawValue))
        if column >= 0, let rows = Range(shown) {
          self.table.reloadData(forRowIndexes: IndexSet(integersIn: rows), columnIndexes: [column])
        }
        self.observePhotos()
      }
    }
  }

  /// The columns fill the width from the start, so the result is visible without scrolling.
  override func viewDidLayout() {
    super.viewDidLayout()
    guard !fitted, view.bounds.width > 0 else { return }
    fitted = true
    table.sizeToFit()
  }

  private func observe() {
    withObservationTracking { render() } onChange: { [weak self] in
      Task { @MainActor in self?.observe() }
    }
  }

  private func render() {
    let entries = history.entries
    bar?.isHidden = history.scope == nil
    underBar?.isActive = history.scope != nil
    let next = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
    let changed = entries.compactMap { entry in
      rows[entry.id].flatMap { Self.differs($0, entry) ? entry.id : nil }
    }
    rows = next
    var snapshot = NSDiffableDataSourceSnapshot<Int, Int64>()
    snapshot.appendSections([0])
    snapshot.appendItems(entries.map(\.id))
    snapshot.reloadItems(changed)
    source?.apply(snapshot, animatingDifferences: false)
    empty?.isHidden = !entries.isEmpty
    summary.stringValue = entries.isEmpty ? ""
      : Int64(entries.count) < history.total
        ? "\(entries.count.formatted()) of \(history.total.formatted()) records"
        : "\(history.total.formatted()) records"
    let selected = history.selection.flatMap { source?.row(forItemIdentifier: $0) } ?? -1
    if selected != table.selectedRow {
      if selected >= 0 {
        table.selectRowIndexes([selected], byExtendingSelection: false)
        table.scrollRowToVisible(selected)
      } else {
        table.deselectAll(nil)
      }
    }
  }

  /// Only the outcome and the traced process change after an entry is written.
  private static func differs(_ old: Entry, _ new: Entry) -> Bool {
    old.outcome != new.outcome || old.caller != new.caller || old.origin != new.origin
  }

  func tableViewSelectionDidChange(_ notification: Notification) {
    let id = table.selectedRow < 0 ? nil : source?.itemIdentifier(forRow: table.selectedRow)
    guard history.selection != id else { return }
    history.selection = id
    if id != nil { onSelect() }
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    guard table.clickedRow >= 0, let entry = source?.itemIdentifier(forRow: table.clickedRow).flatMap({ rows[$0] }) else { return }
    func add(_ title: String, _ action: @escaping () -> Void) { menu.addItem(ClosureItem(title, action)) }
    if let chat = entry.target {
      if TelegramLink.opens(chat) { add("Open in Telegram") { [store] in store.openChat(chat, account: entry.account) } }
      add("Show Activity in \(entry.place ?? chat)") { [showActivity] in showActivity(.chat(chat, entry.place)) }
    }
    add("Show Activity of \(entry.caller)") { [showActivity] in showActivity(.caller(entry.caller)) }
  }

  @objc private func scrolled() {
    guard let last = rows.isEmpty ? nil : table.rows(in: table.visibleRect).upperBound,
          last > rows.count - 20 else { return }
    history.loadMore()
  }

  private func cell(_ table: NSTableView, _ column: NSTableColumn, _ id: Int64) -> NSView {
    guard let entry = rows[id], let kind = Column(rawValue: column.identifier.rawValue) else { return NSView() }
    let cell = table.makeView(withIdentifier: column.identifier, owner: nil) as? EntryCell
      ?? EntryCell(column.identifier, icon: kind != .time && kind != .source)
    var color = NSColor.labelColor
    var symbol: String?
    var photo: NSImage?
    let text: String
    switch kind {
    case .time:
      text = Clock.stamp(entry.date)
      color = .secondaryLabelColor
    case .action:
      text = entry.title + (entry.items.map { $0 > 1 ? " (\($0))" : "" } ?? "")
      symbol = entry.verb.symbol
    case .target:
      text = entry.place ?? "—"
      if let peer = entry.target {
        let photos = store.photos.of(entry.account)
        if entry.pictured != nil { photos.want(peer) }
        photo = entry.pictured.flatMap(photos.image)?.circle(20) ?? Monogram(peer: peer, name: text).image(20)
      } else if entry.place == nil { color = .tertiaryLabelColor }
    case .caller:
      text = entry.caller
      photo = entry.agent.flatMap { AgentIcon.image($0, size: 15) }
      if photo == nil { symbol = CallerIcon.program }
    case .source:
      text = entry.source
      color = .secondaryLabelColor
    case .result:
      text = entry.outcome == .succeeded ? entry.durationMs.map(Clock.duration) ?? "Done" : entry.status
      color = entry.outcome == .succeeded ? .secondaryLabelColor : NSColor(entry.statusColor)
      symbol = entry.outcome == .succeeded ? nil : entry.statusSymbol
    }
    let tint = kind == .result ? color : kind == .caller ? (photo == nil ? .tertiaryLabelColor : .labelColor) : entry.changes ? AppIdentity.blue : .secondaryLabelColor
    cell.show(text, color: color, symbol: symbol, photo: photo, tint: tint, numeric: kind == .time || kind == .result)
    cell.toolTip = kind == .time ? Clock.exact(entry.date) : kind == .source ? entry.origin : text
    return cell
  }
}

private final class ClosureItem: NSMenuItem {
  private let run: () -> Void
  init(_ title: String, _ run: @escaping () -> Void) {
    self.run = run
    super.init(title: title, action: #selector(perform as () -> Void), keyEquivalent: "")
    target = self
  }
  required init(coder: NSCoder) { fatalError("Not in a nib") }
  @objc private func perform() { run() }
}

/// Says that the list is not the whole journal.
private struct ScopeBar: View {
  let history: History
  var body: some View {
    if let scope = history.scope {
      HStack(spacing: 6) {
        Image(systemName: scope.caller == nil ? "bubble.left.and.bubble.right" : "person.text.rectangle").foregroundStyle(.secondary)
        Text(scope.caller == nil ? "Chat" : "Caller").foregroundStyle(.secondary)
        Text(scope.title).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
        Spacer(minLength: 8)
        Button("Show All") { history.show(nil) }.controlSize(.small)
      }
      .font(.callout).padding(.horizontal, 16).padding(.vertical, 7)
      .overlay(alignment: .bottom) { Divider() }
    }
  }
}

private final class EntryCell: NSTableCellView {
  private let label = NSTextField(labelWithString: "")
  private let icon: NSImageView?

  init(_ identifier: NSUserInterfaceItemIdentifier, icon hasIcon: Bool) {
    icon = hasIcon ? NSImageView() : nil
    super.init(frame: .zero)
    self.identifier = identifier
    label.lineBreakMode = .byTruncatingTail
    label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    textField = label
    let stack = NSStackView(views: [icon, label].compactMap { $0 })
    stack.spacing = 6
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    icon?.widthAnchor.constraint(equalToConstant: 20).isActive = true
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 2),
      stack.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -2),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { nil }

  func show(_ text: String, color: NSColor, symbol: String?, photo: NSImage?, tint: NSColor, numeric: Bool) {
    label.stringValue = text
    label.textColor = color
    label.font = numeric ? .monospacedDigitSystemFont(ofSize: 12, weight: .regular) : .systemFont(ofSize: 12.5)
    icon?.isHidden = symbol == nil && photo == nil
    icon?.image = photo ?? symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
    icon?.contentTintColor = tint
    icon?.symbolConfiguration = .init(pointSize: 12, weight: .medium)
  }
}

private struct EmptyHistory: View {
  let store: ServiceStore
  let history: History
  var body: some View {
    if let problem = store.problem ?? history.problem {
      ContentUnavailableView {
        Label(problem.title, systemImage: "bolt.horizontal.circle")
      } description: {
        Text(problem.advice)
      } actions: {
        ProblemActions(problem: problem, store: store)
      }
    } else if history.loading || store.overview == nil {
      ProgressView()
    } else if !history.search.isEmpty {
      ContentUnavailableView.search(text: history.search)
    } else {
      ContentUnavailableView(
        history.filter == .problems ? "No problems" : history.filter == .changes ? "No changes yet" : "Nothing yet",
        systemImage: history.filter == .problems ? "checkmark.circle" : "list.bullet.rectangle",
        description: Text("New calls appear here at once."))
    }
  }
}
