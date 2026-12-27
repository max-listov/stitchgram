import AppKit
import SwiftUI

/// The journal in the window: its columns, its cells and what stands around the list.
@MainActor
final class ActivityTable: NSViewController {
  struct Line: Identifiable, Equatable {
    let entry: Entry
    /// It arrives after its row is drawn, so a row with a photo is another row.
    let photo: NSImage?
    var id: Int64 { entry.id }
  }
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
  private var watches: [AnyObject] = []
  private(set) lazy var list = StitchTable<Line>(
    name: "StitchGram.Activity",
    // Times and results have a known length. The names share the rest of the width.
    columns: Column.allCases.map { .init(title: $0.rawValue, width: $0.width, isFixed: $0 == .time || $0 == .result) }
  ) { [unowned self] line, column, table in Column(rawValue: column).map { cell(line, $0, table) } }

  init(store: ServiceStore, history: History, onSelect: @escaping () -> Void, showActivity: @escaping (JournalScope) -> Void) {
    self.store = store
    self.history = history
    self.onSelect = onSelect
    self.showActivity = showActivity
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }

  override func loadView() {
    list.table.style = .inset
    list.table.rowHeight = 30
    list.table.setAccessibilityLabel("Activity")
    list.onChoose = { [history, onSelect] id in
      history.list.selection = id
      if id != nil { onSelect() }
    }
    list.onEnd = { [history] in history.list.loadMore() }
    list.menu = { [unowned self] in menu(of: $0.entry) }
    list.empty = { [store, history] in NSHostingView(rootView: EmptyHistory(store: store, history: history)) }

    let summary = NSTextField(labelWithString: "")
    summary.font = .systemFont(ofSize: 11)
    summary.textColor = .secondaryLabelColor
    summary.alignment = .center
    let bar = NSHostingView(rootView: ScopeBar(history: history))
    // Without a filter the bar is empty. Its zero width must not become the width of the window.
    bar.sizingOptions = .intrinsicContentSize
    bar.setContentHuggingPriority(.init(1), for: .horizontal)
    bar.setContentCompressionResistancePriority(.init(1), for: .horizontal)
    let root = NSView(), scroll = list.scroll
    for item in [scroll, summary, bar] {
      item.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(item)
    }
    let top = scroll.topAnchor.constraint(equalTo: root.topAnchor)
    top.priority = .defaultHigh
    let underBar = scroll.topAnchor.constraint(equalTo: bar.bottomAnchor)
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
    ])
    view = root
    watches = [
      StitchWatch({ [store, history] in
        history.list.records.map { entry in
          Line(entry: entry, photo: entry.pictured.flatMap(store.photos.of(entry.account).image))
        }
      }) { [list] in list.show($0) },
      StitchWatch({ [history] in history.list.selection }) { [list] in list.choose($0) },
      StitchWatch({ [history] in history.scope != nil }) {
        bar.isHidden = !$0
        underBar.isActive = $0
      },
      StitchWatch({ [history] in Self.summary(history.list.records.count, of: history.list.total) }) { summary.stringValue = $0 },
    ]
  }

  private static func summary(_ count: Int, of total: Int64) -> String {
    count == 0 ? "" : Int64(count) < total ? "\(count.formatted()) of \(total.formatted()) records" : "\(total.formatted()) records"
  }

  private func menu(of entry: Entry) -> [NSMenuItem] {
    var items: [NSMenuItem] = []
    if let chat = entry.target {
      if TelegramLink.opens(chat) { items.append(.stitch("Open in Telegram") { [store] in store.openChat(chat, account: entry.account) }) }
      items.append(.stitch("Show Activity in \(entry.place ?? chat)") { [showActivity] in showActivity(.chat(chat, entry.place)) })
    }
    items.append(.stitch("Show Activity of \(entry.caller)") { [showActivity] in showActivity(.caller(entry.caller)) })
    return items
  }

  private func cell(_ line: Line, _ kind: Column, _ table: NSTableView) -> NSView {
    let entry = line.entry, name = NSUserInterfaceItemIdentifier(kind.rawValue)
    let cell = table.makeView(withIdentifier: name, owner: nil) as? EntryCell
      ?? EntryCell(name, icon: kind != .time && kind != .source)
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
        photo = line.photo?.circle(20) ?? Monogram(peer: peer, name: text).image(20)
      } else if entry.place == nil { color = .tertiaryLabelColor }
    case .caller:
      text = entry.caller
      photo = entry.agent.flatMap { StitchMarks.agents.image($0, size: 15) }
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
    } else if history.list.isLoading || store.overview == nil {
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
