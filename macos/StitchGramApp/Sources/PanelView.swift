import SwiftUI

/// What happened lately, in one glance from the menu bar.
struct PanelView: View {
  static let width: CGFloat = 372
  private static let rows = 8

  let store: ServiceStore
  let state: PanelState
  let open: (Section?, Int64?) -> Void
  @AppStorage("panel.changesOnly") private var changesOnly = false

  private var groups: [EntryGroup] {
    Array(EntryGroup.collapse(changesOnly ? store.news.filter(\.changes) : store.news).prefix(Self.rows))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
      if let problem = store.problem {
        ProblemView(problem: problem, store: store).padding(.horizontal, 16).padding(.bottom, 14)
      }
      if let overview = store.overview {
        if store.problem == nil { DaySummary(day: overview.day, alert: store.hasNewProblem).padding(.horizontal, 12).padding(.bottom, 10) }
        if overview.waitingApprovals > 0 {
          WaitingButton(count: overview.waitingApprovals) { open(.access, nil) }.padding(.horizontal, 12).padding(.bottom, 10)
        }
        activity
      }
      footer
    }
    .frame(width: Self.width)
    .modifier(PanelChrome())
  }

  private var header: some View {
    HStack(spacing: 10) {
      if let account = store.overview?.account {
        Avatar(photos: store.photos, peer: account.id, name: account.name, size: 34)
      } else {
        Image(nsImage: AppIdentity.planeIcon(26)).renderingMode(.template)
          .foregroundStyle(Color(nsColor: AppIdentity.blue)).accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 1) {
        Text(store.overview?.account.name ?? AppIdentity.name).font(.system(size: 14, weight: .semibold)).lineLimit(1)
        if let account = store.overview?.account {
          HStack(spacing: 4) {
            if let username = account.username {
              CopyText(text: "@\(username)")
              Text("·").foregroundStyle(.tertiary)
            }
            CopyText(text: account.id)
          }
          .font(.system(size: 11)).foregroundStyle(.secondary)
        }
      }
      Spacer(minLength: 8)
      Button { open(.service, nil) } label: {
        VStack(alignment: .trailing, spacing: 1) {
          StateLine(store: store, showsHost: false)
          if store.problem == nil, let host = store.overview?.host {
            Text(host).font(.system(size: 11)).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.middle)
          }
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain).help("Open Service")
    }
  }

  private var activity: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack {
        Text("Recent").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
        Spacer()
        if store.news.contains(where: { $0.outcome != .running }) {
          Button("Clear") { store.clearNews() }
            .buttonStyle(.plain).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
            .padding(.horizontal, 6).padding(.vertical, 3).contentShape(.rect)
            .help("Empty this list. Activity keeps every record.")
        }
        Picker("Show", selection: $changesOnly) {
          Text("All").tag(false)
          Text("Changes").tag(true)
        }
        .pickerStyle(.segmented).labelsHidden().controlSize(.small).fixedSize()
      }
      .padding(.horizontal, 16).padding(.bottom, 4)
      if groups.isEmpty {
        Text(changesOnly ? "No new changes" : store.cleared == nil ? "Nothing yet. New calls appear here at once." : "Nothing new. Activity has every record.")
          .font(.callout).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, minHeight: 64)
      } else if state.isOpen {
        TimelineView(.periodic(from: .now, by: 30)) { context in
          rows(now: context.date)
        }
      } else {
        rows(now: .now)
      }
    }
    .padding(.bottom, 8)
  }

  private func rows(now: Date) -> some View {
    VStack(spacing: 0) {
      ForEach(groups) { group in
        PanelRow(group: group, now: now, photos: store.photos) { open(.activity, group.entry.id) }
      }
    }
    .padding(.horizontal, 6)
  }

  private var footer: some View {
    HStack(spacing: 4) {
      FooterButton(title: "Activity", symbol: "list.bullet.rectangle") { open(.activity, nil) }
      FooterButton(title: "Access", symbol: "key") { open(.access, nil) }
      FooterButton(title: "Service", symbol: "server.rack") { open(.service, nil) }
    }
    .padding(8)
    .background(.quaternary.opacity(0.35))
  }
}

struct StateLine: View {
  let store: ServiceStore
  var showsHost = true
  var body: some View {
    HStack(spacing: 5) {
      Circle().fill(color).frame(width: 6, height: 6)
      Text(text).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
    }
    .accessibilityElement(children: .combine)
  }
  private var color: Color {
    if store.problem != nil { return .red }
    return store.telegramConnected ? .green : .orange
  }
  private var text: String {
    if let problem = store.problem { return problem.title }
    guard let overview = store.overview else { return "Connecting…" }
    let telegram = switch overview.connection.state {
    case .connected: "Connected"
    case .connecting: "Connecting to Telegram"
    case .reconnecting: "Reconnecting to Telegram"
    default: "Disconnected from Telegram"
    }
    return showsHost ? "\(telegram) · \(overview.host)" : telegram
  }
}

private struct DaySummary: View {
  let day: API.ActivityOverviewDay
  /// Orange asks for attention, so it goes away with Clear. The number stays.
  let alert: Bool
  var body: some View {
    HStack(spacing: 6) {
      tile(day.calls, "calls", .primary)
      tile(day.changes, "changes", .primary)
      tile(day.problems, "problems", alert && day.problems > 0 ? .orange : .primary)
    }
    .help("Last 24 hours")
  }
  private func tile(_ value: Int64, _ label: String, _ color: Color) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(value, format: .number).font(.system(size: 17, weight: .semibold, design: .rounded))
        .monospacedDigit().foregroundStyle(color)
      Text(label).font(.system(size: 10.5)).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10).padding(.vertical, 7)
    .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// The panel only leads to the requests: the owner reads the whole text before deciding.
struct WaitingButton: View {
  let count: Int64
  /// The sidebar of the window can be narrow.
  var short = false
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Image(systemName: "hand.raised.fill").font(.system(size: 13)).foregroundStyle(.blue)
        Text(short ? "\(count) to review" : count == 1 ? "1 write waits for you" : "\(count) writes wait for you")
          .font(.system(size: 12.5, weight: .medium)).lineLimit(1)
        Spacer(minLength: 0)
        if !short { Text("Review").font(.system(size: 12, weight: .medium)).foregroundStyle(.blue) }
        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(.blue)
      }
      .padding(.horizontal, 11).padding(.vertical, 9)
      .background(.blue.opacity(0.12), in: .rect(cornerRadius: 10, style: .continuous))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// A click copies the text and confirms it for a moment.
private struct CopyText: View {
  let text: String
  @State private var copied = false
  var body: some View {
    Button {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
      copied = true
    } label: {
      // The hidden text keeps the width, so the line does not jump.
      Text(text).monospacedDigit().lineLimit(1).opacity(copied ? 0 : 1)
        .overlay(alignment: .leading) { if copied { Text("Copied").fixedSize() } }
        .contentShape(.rect)
    }
    .buttonStyle(.plain).help("Copy \(text)")
    .task(id: copied) {
      guard copied else { return }
      try? await Task.sleep(for: .seconds(1.2))
      copied = false
    }
  }
}

private struct PanelRow: View {
  let group: EntryGroup
  let now: Date
  let photos: Photos
  let open: () -> Void
  @State private var hovering = false

  var body: some View {
    let entry = group.entry
    Button(action: open) {
      HStack(spacing: 10) {
        EntryAvatar(photos: photos, entry: entry, size: 28)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 4) {
            Text(entry.title).fontWeight(.medium)
            if let place = entry.place { Text(place).foregroundStyle(.secondary) }
            if group.count > 1 { Text("×\(group.count)").foregroundStyle(.secondary).monospacedDigit() }
          }
          .font(.system(size: 12.5)).lineLimit(1)
          HStack(spacing: 4) {
            if entry.outcome != .succeeded { Text(entry.status).foregroundStyle(entry.statusColor) ; Text("·") }
            if let agent = entry.agent { AgentIcon(agent: agent, size: 11) }
            Text(entry.caller).layoutPriority(1)
            Text("·")
            Text(entry.source).truncationMode(.middle)
          }
          .font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
        }
        Spacer(minLength: 4)
        Text(Clock.ago(entry.date, now: now)).font(.system(size: 11)).monospacedDigit().foregroundStyle(.tertiary)
      }
      .padding(.horizontal, 10).padding(.vertical, 5)
      .contentShape(.rect)
      .background(hovering ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 9, style: .continuous))
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .help(Clock.exact(entry.date))
  }
}

private struct FooterButton: View {
  let title: String
  let symbol: String
  let action: () -> Void
  @State private var hovering = false
  var body: some View {
    Button(action: action) {
      Label(title, systemImage: symbol).font(.system(size: 12, weight: .medium))
        .frame(maxWidth: .infinity).padding(.vertical, 7).contentShape(.rect)
        .background(hovering ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain).onHover { hovering = $0 }
  }
}

/// The panel window is clear, so the system popover material is drawn behind the content.
private struct PanelChrome: ViewModifier {
  @Environment(\.accessibilityReduceTransparency) private var opaque
  private static let radius: CGFloat = 20

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: Self.radius, style: .continuous)
    content
      .background { if opaque { Color(nsColor: .windowBackgroundColor) } else { Material() } }
      .clipShape(shape)
      .overlay(shape.strokeBorder(.separator.opacity(0.6), lineWidth: 0.5).allowsHitTesting(false))
  }

  private struct Material: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
      let view = NSVisualEffectView()
      view.material = .popover
      view.state = .active
      view.blendingMode = .behindWindow
      view.wantsLayer = true
      view.layer?.cornerCurve = .continuous
      view.layer?.cornerRadius = PanelChrome.radius
      view.layer?.masksToBounds = true
      return view
    }
    func updateNSView(_ view: NSVisualEffectView, context: Context) {}
  }
}
