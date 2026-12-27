import SwiftUI

/// Who can use the account, and whom the account can write to.
struct AccessView: View {
  private enum Sheet: Identifiable {
    case newKey, newChatKey, newPerson, note(Person), grant(Grant), chatKey(ChatKey)
    var id: String {
      switch self {
      case .newKey: "key"
      case .newChatKey: "chat-key"
      case .newPerson: "person"
      case .note(let person): person.id
      case .grant(let grant): grant.id
      case .chatKey(let key): key.id
      }
    }
  }
  let store: ServiceStore
  let navigation: Navigation
  let showActivity: (JournalScope) -> Void
  @State private var sheet: Sheet?
  @State private var revoking: Grant?
  @State private var revokingKey: ChatKey?
  @State private var removing: Person?

  var body: some View {
    Group {
      if let access = store.access {
        ScrollViewReader { page in
          TimelineView(.periodic(from: .now, by: 30)) { form(access, now: $0.date) }
            .onChange(of: marked, initial: true) { if let marked { page.scrollTo(marked, anchor: .center) } }
        }
      } else if let problem = store.accessProblem ?? store.problem {
        ContentUnavailableView(problem.title, systemImage: "key.slash", description: Text(problem.advice))
      } else {
        ProgressView()
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .sheet(item: $sheet) { sheet in
      switch sheet {
      // An open sheet keeps its account, whatever happens to the page behind it.
      case .newKey: NewKeySheet(store: store, account: store.account)
      case .newPerson: NewPersonSheet(store: store, account: store.account)
      case .note(let person): NoteSheet(store: store, person: person, account: store.account)
      case .grant(let grant): GrantSheet(store: store, grant: grant)
      case .newChatKey: ChatKeySheet(store: store, account: store.account)
      case .chatKey(let key): ChatKeySheet(store: store, account: store.name(of: key.account) ?? ServiceStore.mainAccount, key: key)
      }
    }
    .confirmationDialog("Revoke access to \(revoking?.botName ?? "")?", isPresented: present($revoking), presenting: revoking) { grant in
      Button("Revoke Access", role: .destructive) { Task { await store.report { try await store.revoke(grant) } } }
    } message: { grant in
      Text("\(grant.subject) loses access at once. A new grant needs a new key.")
    }
    .confirmationDialog("Revoke “\(revokingKey?.name ?? "")”?", isPresented: present($revokingKey), presenting: revokingKey) { key in
      Button("Revoke Key", role: .destructive) { Task { await store.report { try await store.revoke(key) } } }
    } message: { _ in
      Text("Its holder loses access at once. Writes that wait for you are dropped.")
    }
    .confirmationDialog("Stop direct messages to \(removing?.name ?? "")?", isPresented: present($removing), presenting: removing) { person in
      Button("Stop Messages", role: .destructive) { Task { await store.report { try await store.remove(person, from: store.account) } } }
    } message: { _ in
      Text("The service refuses the next direct message to this person. The chat stays in Telegram.")
    }
  }

  private func present<Value: Sendable>(_ value: Binding<Value?>) -> Binding<Bool> {
    Binding(get: { value.wrappedValue != nil }, set: { if !$0 { value.wrappedValue = nil } })
  }

  /// The write that somebody asked for, as long as it waits.
  private var marked: String? { store.requests.first { $0.id == navigation.request }?.id }

  private func form(_ access: Access, now: Date) -> some View {
    let grants = access.grants.filter { store.shows($0.account, in: store.account) }
    let keys = access.keys.filter { store.shows($0.account, in: store.account) }
    let active = grants.filter { $0.isActive(at: now) }.sorted { ($0.lastUsedAt ?? 0) > ($1.lastUsedAt ?? 0) }
    let past = grants.filter { !$0.isActive(at: now) }
    let pastKeys = keys.filter { !$0.isActive(at: now) }
    let photos = store.photos.of(store.account)
    return Form {
      if let problem = store.accessProblem { Label(problem.advice, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
      if let problem = store.changeProblem {
        HStack {
          Label(problem.advice, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
          Spacer()
          Button("Close", systemImage: "xmark", action: store.closeChangeProblem).labelStyle(.iconOnly).buttonStyle(.borderless)
        }
      }
      if !store.requests.isEmpty {
        SwiftUI.Section("Waiting for you") {
          ForEach(store.requests, id: \.id) { request in
            requestRow(request, access: access, now: now)
          }
        }
      }
      accounts
      chatKeys(keys.filter { $0.isActive(at: now) }, now: now)
      SwiftUI.Section {
        if active.isEmpty { Text("No active keys").foregroundStyle(.secondary) }
        ForEach(active, id: \.id) { grant in
          GrantRow(grant: grant, now: now, photos: photos, stray: store.name(of: grant.account) == nil) {
            Button("Configure…") { sheet = .grant(grant) }
            RowMenu {
              ChatItems(store: store, chat: grant.botUsername ?? grant.peer, name: grant.botName, showActivity: showActivity)
              Divider()
              Button("Revoke Access…", role: .destructive) { revoking = grant }
            }
          }
        }
      } header: {
        SectionHeader("Bot access", add: "New key for a bot") { sheet = .newKey }
      } footer: {
        Text("Each key opens one bot chat with its own limits. It does not open the account.")
      }
      people(access)
      callers(access)
      if !past.isEmpty || !pastKeys.isEmpty {
        SwiftUI.Section {
          DisclosureGroup("\(past.count + pastKeys.count) past keys") {
            ForEach(pastKeys, id: \.id) { key in
              ChatKeyRow(key: key, now: now, photos: photos, stray: store.name(of: key.account) == nil) { Button("Details…") { sheet = .chatKey(key) } }
            }
            ForEach(past, id: \.id) { grant in
              GrantRow(grant: grant, now: now, photos: photos, stray: store.name(of: grant.account) == nil) { Button("Details…") { sheet = .grant(grant) } }
            }
          }
        }
      }
    }
    .formStyle(.grouped)
  }

  private func requestRow(_ request: Approval, access: Access, now: Date) -> some View {
    let accountId = request.account ?? access.keys.first { $0.id == request.key.id }?.account
    let accountName = accountId.flatMap { store.name(of: $0) }
    let accountProfile = accountId.flatMap { id in store.overview?.accounts.first { $0.profile?.id == id }?.profile }
    let accountLabel = accountProfile.map { profile in
      profile.username.map { "\(profile.name) (@\($0))" } ?? profile.name
    } ?? accountName
    return RequestRow(store: store, request: request, account: accountName, accountLabel: accountLabel, now: now, isMarked: request.id == marked)
  }

  /// The keys and the people below belong to one account.
  @ViewBuilder private var accounts: some View {
    if store.hasSeveralAccounts, let accounts = store.overview?.accounts {
      SwiftUI.Section {
        Picker("Account", selection: Binding(get: { store.account }, set: { store.choose($0) })) {
          ForEach(accounts.filter { $0.state == .ready }, id: \.account) { account in
            Text(account.profile.map { "\($0.name) · \(account.account)" } ?? account.account).tag(account.account)
          }
        }
      }
    }
  }

  private func chatKeys(_ keys: [ChatKey], now: Date) -> some View {
    SwiftUI.Section {
      if keys.isEmpty { Text("No active keys").foregroundStyle(.secondary) }
      ForEach(keys, id: \.id) { key in
        ChatKeyRow(key: key, now: now, photos: store.photos.of(store.account), stray: store.name(of: key.account) == nil) {
          Button("Configure…") { sheet = .chatKey(key) }
          RowMenu {
            Button("Show Activity") { showActivity(.caller(key.name)) }
            Divider()
            Button("Revoke Key…", role: .destructive) { revokingKey = key }
          }
        }
      }
    } header: {
      SectionHeader("Access to chats", add: "New key for chats") { sheet = .newChatKey }
    } footer: {
      Text("Each key opens only its chats. It can ask you before it writes.")
    }
  }

  private func people(_ access: Access) -> some View {
    SwiftUI.Section {
      if !access.replyGuard {
        Label("Any person can receive a direct message", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
      } else if access.recipients.isEmpty {
        Text("Nobody is on the list").foregroundStyle(.secondary)
      }
      ForEach(access.recipients, id: \.id) { person in
        HStack(spacing: 12) {
          Avatar(photos: store.photos.of(store.account), peer: person.id, name: person.name, size: 28)
          VStack(alignment: .leading, spacing: 2) {
            Text(person.name).lineLimit(1).help(person.name)
            if !person.facts.isEmpty {
              Text(person.facts).font(.caption).foregroundStyle(.secondary).monospacedDigit().textSelection(.enabled)
            }
            if !person.note.isEmpty { NoteChip(text: person.note) }
          }
          Spacer(minLength: 8)
          RowMenu {
            ChatItems(store: store, chat: person.id, name: person.name, showActivity: showActivity)
            if store.managesPeople {
              Divider()
              Button(person.note.isEmpty ? "Add Note…" : "Edit Note…") { sheet = .note(person) }
              Button("Stop Messages…", role: .destructive) { removing = person }
            }
          }
        }
      }
    } header: {
      SectionHeader("People who can receive direct messages", add: store.managesPeople ? "Allow another person" : nil) { sheet = .newPerson }
    } footer: {
      Text((access.replyGuard ? "The service refuses direct messages to everyone else." : "Recipient protection is off.")
        + (store.managesPeople ? "" : " This list can be changed only on the service’s own Mac."))
    }
  }

  private func callers(_ access: Access) -> some View {
    SwiftUI.Section {
      if access.callers.isEmpty { Text("No calls yet").foregroundStyle(.secondary) }
      ForEach(access.callers, id: \.name) { caller in
        HStack(spacing: 12) {
          CallerIcon(agent: caller.agent, size: 18).frame(width: 28)
          VStack(alignment: .leading, spacing: 2) {
            Text(caller.name)
            Text("\(Words.count(caller.calls, "call")), \(Words.count(caller.changes, "change"))").font(.caption).foregroundStyle(.secondary)
          }
          Spacer(minLength: 8)
          Text(Clock.stamp(Date(timeIntervalSince1970: Double(caller.lastAt) / 1000))).foregroundStyle(.secondary).monospacedDigit()
          RowMenu { Button("Show Activity") { showActivity(.caller(caller.name)) } }
        }
      }
    } header: { Text("Callers in the last 30 days") }
  }
}

/// The owner's own words. The shape sets them apart from what Telegram says.
private struct NoteChip: View {
  let text: String
  var body: some View {
    Text(text).font(.caption.italic()).foregroundStyle(.secondary).lineLimit(1)
      .padding(.horizontal, 7).padding(.vertical, 2.5)
      .background(.quaternary.opacity(0.6), in: .rect(cornerRadius: 6, style: .continuous))
      .padding(.top, 2)
      .help(text).accessibilityLabel("Note: \(text)")
  }
}

private struct SectionHeader: View {
  let title: String
  let hint: String?
  let action: () -> Void
  init(_ title: String, add hint: String?, action: @escaping () -> Void) {
    self.title = title
    self.hint = hint
    self.action = action
  }
  var body: some View {
    HStack {
      Text(title)
      Spacer()
      if let hint {
        Button(action: action) { Image(systemName: "plus").frame(width: 20, height: 16).contentShape(.rect) }
          .buttonStyle(.borderless).help(hint).accessibilityLabel(hint)
      }
    }
  }
}

private struct RowMenu<Items: View>: View {
  @ViewBuilder let items: () -> Items
  var body: some View {
    Menu(content: items) { Image(systemName: "ellipsis") }
      .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("More")
  }
}

/// The two ways from a chat: to its messages and to its records.
private struct ChatItems: View {
  let store: ServiceStore
  let chat: String
  let name: String
  let showActivity: (JournalScope) -> Void
  var body: some View {
    Button("Show Activity") { showActivity(.chat(chat, name)) }
    if TelegramLink.opens(chat) { Button("Open in Telegram") { store.openChat(chat, account: store.account) } }
  }
}

/// One line for the name and one for what matters now. The rest is in the key's sheet.
private struct GrantRow<Actions: View>: View {
  let grant: Grant
  let now: Date
  let photos: Album
  /// Its account is not connected here.
  let stray: Bool
  @ViewBuilder let actions: () -> Actions

  var body: some View {
    HStack(spacing: 12) {
      Avatar(photos: photos, peer: grant.peer, name: grant.botName, size: 32)
      VStack(alignment: .leading, spacing: 2) {
        Text(grant.botName).fontWeight(.medium)
        // A narrow window drops the project first. The use and the end stay readable.
        ViewThatFits(in: .horizontal) {
          facts(project: true)
          facts(project: false)
        }
        .font(.caption).foregroundStyle(.secondary)
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      actions()
    }
    .padding(.vertical, 1)
    .help("\(grant.subject)\n\(grant.project)\n\(grant.task)")
  }

  private func facts(project: Bool) -> some View {
    HStack(spacing: 4) {
      if stray {
        Text("account not connected").foregroundStyle(.orange)
        Text("·")
      }
      if project {
        Text(grant.shortProject)
        Text("·")
      }
      Text(grant.lastUse(now: now)).foregroundStyle(grant.isForgotten(at: now) ? .orange : .secondary)
      Text("·")
      Text(grant.end(now: now))
    }
  }
}
