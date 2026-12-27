import SwiftUI

struct Inspector: View {
  let photos: Photos
  let history: History
  let store: ServiceStore
  let showActivity: (JournalScope) -> Void
  var body: some View {
    if let entry = history.list.selected {
      EntryDetails(entry: entry, photos: photos, store: store, showActivity: showActivity)
    } else {
      ContentUnavailableView("No Selection", systemImage: "sidebar.trailing", description: Text("Select a record to see its details."))
    }
  }
}

struct EntryDetails: View {
  let entry: Entry
  let photos: Photos
  let store: ServiceStore
  let showActivity: (JournalScope) -> Void

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        HStack(alignment: .top, spacing: 14) {
          EntryAvatar(photos: photos, entry: entry, size: 44)
          VStack(alignment: .leading, spacing: 2) {
            Text(entry.title).font(.headline)
            if let place = entry.place { Text(place).foregroundStyle(.secondary) }
            if let purpose = entry.purpose { Text(purpose).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 5) {
              Image(systemName: entry.statusSymbol).font(.caption.weight(.bold))
              Text(entry.status)
              if let duration = entry.durationMs { Text("· \(Clock.duration(duration))").foregroundStyle(.secondary) }
            }
            .font(.callout).foregroundStyle(entry.outcome == .succeeded ? .secondary : entry.statusColor)
          }
        }
        if entry.outcome.isProblem {
          VStack(alignment: .leading, spacing: 4) {
            if let problem = entry.problem { Text(problem).fixedSize(horizontal: false, vertical: true) }
            if let code = entry.code { Text(code).font(.caption.monospaced()).foregroundStyle(.secondary) }
          }
          .font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(11)
          .background(entry.statusColor.opacity(0.1), in: .rect(cornerRadius: 10, style: .continuous))
        }
        VStack(alignment: .leading, spacing: 6) {
          if let chat = entry.target {
            if TelegramLink.opens(chat) { link("Open in Telegram", "arrow.up.forward.app") { store.openChat(chat, account: entry.account) } }
            link("All activity in this chat", "bubble.left.and.bubble.right") { showActivity(.chat(chat, entry.place)) }
          }
          link("All activity of \(entry.caller)", "person.text.rectangle") { showActivity(.caller(entry.caller)) }
        }
        Facts("Who", [
          ("Caller", entry.caller), ("Program", entry.client?.app), ("Agent", entry.agent),
          ("Session", entry.client?.session), ("Conversation", conversation), ("User", entry.client?.user),
        ], note: whoNote, agent: entry.agent)
        Facts("From", [
          ("Computer", entry.client?.host), ("Folder", entry.client?.cwd ?? entry.process?.cwd),
          ("Process", entry.process.map { "\($0.command) (\($0.pid))" }),
          ("Address", entry.address), ("Interface", entry.transport == .mcp ? "MCP" : interface),
        ])
        if let grant = entry.grant {
          Facts("Grant", [("Holder", grant.subject), ("Project", grant.project), ("Task", grant.task), ("Bot", grant.botName)])
        }
        if let key = entry.key { Facts("Key", [("Name", key.name)]) }
        Facts("Operation", [
          ("Time", Clock.exact(entry.date)), ("Name", entry.action.map { "\(entry.operation) · \($0)" } ?? entry.operation),
          ("Account", store.hasSeveralAccounts ? entry.account : nil),
          ("Chat", entry.target), ("Items", entry.items.map { String($0) }), ("Record", "#\(entry.id)"),
        ])
      }
      .padding(16).frame(maxWidth: .infinity, alignment: .leading)
    }
    .textSelection(.enabled)
  }

  private func link(_ title: String, _ symbol: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) { Label(title, systemImage: symbol).lineLimit(1).truncationMode(.middle) }
      .buttonStyle(.link).font(.callout)
  }
  /// Without a name of its own, a session is the conversation.
  private var conversation: String? {
    entry.client?.conversation == entry.client?.session ? nil : entry.client?.conversation
  }
  private var interface: String {
    switch entry.client?.via {
    case .cli: "Command line"
    case .sdk: "SDK"
    case .app: "StitchGram app"
    default: "HTTP"
    }
  }
  /// The reader must see whether a name is proven or only declared.
  private var whoNote: String {
    if entry.grant != nil { return "Confirmed by the grant key." }
    if entry.key != nil { return "Confirmed by the key for chosen chats." }
    if entry.principal == .none_ { return "The key was not accepted." }
    if entry.client != nil { return "Reported by the caller, which used the owner key." }
    if entry.process != nil { return "Found from the network connection. The caller used the owner key." }
    return "The caller used the owner key and did not name itself."
  }
}

private struct Facts: View {
  let title: String
  let rows: [(String, String)]
  let note: String?
  let agent: String?

  init(_ title: String, _ rows: [(String, String?)], note: String? = nil, agent: String? = nil) {
    self.title = title
    self.rows = rows.compactMap { name, value in value.map { (name, $0) } }
    self.note = note
    self.agent = agent
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
      Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 5) {
        ForEach(rows, id: \.0) { name, value in
          GridRow {
            Text(name).foregroundStyle(.secondary)
            HStack(alignment: .center, spacing: 5) {
              if name == "Agent", let agent { AgentIcon(agent: agent, size: 14) }
              Text(value).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
      .font(.callout)
      if let note { Text(note).font(.caption).foregroundStyle(.tertiary).fixedSize(horizontal: false, vertical: true) }
    }
  }
}
