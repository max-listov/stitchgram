import SwiftUI

/// Makes a key for chosen chats, or changes one while it works.
struct ChatKeySheet: View {
  let store: ServiceStore
  let account: String
  let current: ChatKey?
  @Environment(\.dismiss) private var dismiss
  @State private var name: String
  @State private var everywhere: Bool
  @State private var chats: [API.ChatKeyChat]
  @State private var writing: API.Writing
  @State private var term: Bound
  @State private var reads: Bound
  @State private var writes: Bound
  @State private var picking = false
  @State private var revoking = false
  @State private var token: String?
  @State private var action = StitchWork()

  init(store: ServiceStore, account: String, key: ChatKey? = nil, name: String = "", chats: [API.ChatKeyChat] = [], writing: API.Writing = .ask, token: String? = nil) {
    self.store = store
    self.account = account
    current = key
    _name = State(initialValue: key?.name ?? name)
    _everywhere = State(initialValue: key.map { $0.chats == nil } ?? false)
    _chats = State(initialValue: key?.chats ?? chats)
    _writing = State(initialValue: key?.writing ?? writing)
    _term = State(initialValue: key == nil ? .value(7 * 1_440) : .keep)
    _reads = State(initialValue: key == nil ? .value(1_000) : .keep)
    _writes = State(initialValue: key == nil ? .value(100) : .keep)
    _token = State(initialValue: token)
  }

  var body: some View {
    if let token {
      KeyReady(key: token) { title("The key is ready") }
    } else if picking {
      PeerPicker(store: store, account: account, title: "Add a Chat", prompt: "Name, @username or ID", kinds: [.person, .bot, .group, .channel],
                 taken: Set(chats.map(\.id)), takenNote: "Added", back: { picking = false }) { peer in
        chats.append(.init(id: peer.id, title: peer.title, username: peer.username))
        picking = false
      }
    } else if let current, !current.isActive(at: .now) {
      past(current)
    } else {
      editor
    }
  }

  private var cleanName: String { String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)) }
  private var changed: Bool {
    guard let current else { return true }
    return cleanName != current.name || writing != current.writing || newChats != nil || [term, reads, writes].contains { $0 != .keep }
  }
  /// Two levels: no change, and every chat.
  private var newChats: [API.Chat]?? {
    let ids = everywhere ? nil : chats.map(\.id)
    if let current, current.chats?.map(\.id) == ids { return nil }
    return .some(ids?.map { .string($0) })
  }

  private func title(_ detail: String) -> some View {
    HStack(spacing: 14) {
      Image(systemName: "key.fill").font(.system(size: 19, weight: .semibold)).foregroundStyle(.white)
        .frame(width: 48, height: 48).background(Color(nsColor: AppIdentity.blue).gradient, in: .circle).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(cleanName.isEmpty ? "New Key for Chats" : cleanName).font(.title3.weight(.semibold)).lineLimit(1)
        Text(detail).font(.callout).foregroundStyle(.secondary)
      }
    }
  }

  private var editor: some View {
    SheetFrame(action: action) {
      title(current.map { "\($0.lastUse(now: .now)) · \($0.end(now: .now))" } ?? (store.hasSeveralAccounts ? "Opens chats of “\(account)” only" : "For an agent or a program"))
    } content: {
      SwiftUI.Section { TextField("Name", text: $name, prompt: Text("Who uses it and for what")) }
      SwiftUI.Section {
        Picker("Opens", selection: $everywhere) {
          Text("Chosen chats").tag(false)
          Text("All chats").tag(true)
        }
        if !everywhere {
          ForEach(chats, id: \.id) { chat in
            HStack(spacing: 10) {
              Avatar(photos: store.photos.of(account), peer: chat.id, name: chat.title, size: 24)
              Text(chat.title).lineLimit(1)
              Spacer(minLength: 8)
              Button { chats.removeAll { $0.id == chat.id } } label: { Image(systemName: "minus.circle.fill").foregroundStyle(.secondary) }
                .buttonStyle(.borderless).help("Remove \(chat.title)").accessibilityLabel("Remove \(chat.title)")
            }
          }
          Button("Add Chat…") { picking = true }.disabled(chats.count >= 100)
        }
      } footer: {
        Text(everywhere ? "Telegram’s own chat with sign-in codes stays closed." : "Other chats do not exist for this key.")
      }
      SwiftUI.Section {
        Picker("Writing", selection: $writing) { ForEach(API.Writing.choices, id: \.0.rawValue) { Text($0.1).tag($0.0) } }
        BoundPicker(title: "Ends", choice: $term, options: Bound.terms, current: current.map { key in
          key.expiresAt.map { Clock.stamp(Date(timeIntervalSince1970: Double($0) / 1000)) } ?? "No end date"
        })
        BoundPicker(title: "Reads", choice: $reads, options: Bound.limits([100, 1_000, 10_000], more: current != nil),
                    current: current.map { Usage.text(Double($0.reads), of: $0.maxReads.map(Double.init)) })
        if writing != .deny {
          BoundPicker(title: "Writes", choice: $writes, options: Bound.limits([10, 100, 1_000], more: current != nil),
                      current: current.map { Usage.text(Double($0.writes), of: $0.maxWrites.map(Double.init)) })
        }
      } footer: {
        if writing != .deny { Text("The list of people who can receive direct messages applies to this key too.") }
      }
    } buttons: {
      if let current {
        Button("Revoke Key…", role: .destructive) { revoking = true }
          .confirmationDialog("Revoke “\(current.name)”?", isPresented: $revoking) {
            Button("Revoke Key", role: .destructive) { action.run({ try await store.revoke(current) }, then: { dismiss() }) }
          } message: { Text("Its holder loses access at once. Writes that wait for you are dropped.") }
      }
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button(current == nil ? "Create Key" : "Save", action: save)
        .keyboardShortcut(.defaultAction)
        .disabled(action.isRunning || cleanName.isEmpty || !changed || (!everywhere && chats.isEmpty))
    }
  }

  private func save() {
    if let current {
      let input = API.KeysUpdateInput(
        id: current.id, name: cleanName == current.name ? nil : cleanName, chats: newChats,
        writing: writing == current.writing ? nil : writing, durationMinutes: term.field(),
        maxReads: reads.field(adding: Double(current.reads)), maxWrites: writes.field(adding: Double(current.writes)))
      action.run({ try await store.update(input) }, then: { dismiss() })
    } else {
      let input = API.KeysIssueInput(
        name: cleanName, chats: everywhere ? nil : chats.map { .string($0.id) }, writing: writing,
        durationMinutes: term.field(), maxReads: reads.field(), maxWrites: writes.field())
      action.run { token = try await store.issue(input, for: account) }
    }
  }

  private func past(_ key: ChatKey) -> some View {
    SheetFrame(action: action) {
      title(key.end(now: .now))
    } content: {
      SwiftUI.Section {
        LabeledContent("Opened", value: key.chats?.map(\.title).joined(separator: ", ") ?? "All chats")
        LabeledContent("Writing", value: key.writing.facts)
        LabeledContent("Reads", value: Usage.text(Double(key.reads), of: key.maxReads.map(Double.init)))
        LabeledContent("Writes", value: Usage.text(Double(key.writes), of: key.maxWrites.map(Double.init)))
        LabeledContent("Created", value: Clock.exact(Date(timeIntervalSince1970: Double(key.createdAt) / 1000)))
      }
      .textSelection(.enabled)
    } buttons: {
      Spacer()
      Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
    }
  }
}

/// One write (or a 1..N batch of messages) in full. The owner must see everything that the service will send.
struct RequestRow: View {
  let store: ServiceStore
  let request: Approval
  /// `nil`: the account of the key or request is not connected.
  let account: String?
  /// Human-readable sender account label (profile name / @username).
  var accountLabel: String? = nil
  let now: Date
  /// Somebody asked for this write from outside, so the eye must find it.
  var isMarked = false
  @State private var working = false

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      if request.isBatch {
        Image(systemName: "paperplane.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
          .frame(width: 32, height: 32).background(Color(nsColor: AppIdentity.blue).gradient, in: .circle).accessibilityHidden(true)
      } else {
        Avatar(photos: store.photos.of(account), peer: request.chat.id, name: request.chat.title, size: 32)
      }
      VStack(alignment: .leading, spacing: 7) {
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(request.isBatch ? request.title : "\(request.title) · \(request.chat.title)").fontWeight(.medium)
            if !request.isBatch, let username = request.chat.username {
              Text("@\(username)").font(.caption).foregroundStyle(.secondary)
            }
            if !request.isBatch, request.hasNewContacts {
              newContactBadge
            }
          }
          Text(metaLine).font(.caption).foregroundStyle(.secondary)
          if let purpose = request.purposeText, !purpose.isEmpty {
            Text(purpose).font(.callout).foregroundStyle(.secondary)
          }
        }
        if !request.batchItems.isEmpty {
          batchContent
        } else {
          if let text = request.text { quote(text) }
          ForEach(request.messages, id: \.id) { message in
            quote(message.text.isEmpty ? "Message \(message.id) without text" : message.text)
          }
        }
        ForEach(request.details, id: \.name) { field in
          Text("\(Text(Approval.label(field.name)).foregroundStyle(.secondary))  \(Approval.value(field))").font(.callout)
        }
        if store.decides {
          HStack(spacing: 8) {
            Button("Allow") { decide(true) }.buttonStyle(.borderedProminent).disabled(store.asksOwner)
            Button("Deny") { decide(false) }
            if working { ProgressView().controlSize(.small) }
          }
          .disabled(working).padding(.top, 2)
        } else {
          Text("Decide in the app on the service’s own Mac.").font(.caption).foregroundStyle(.secondary)
        }
        if request.hasNewContacts {
          Text("One-time approval · does not add recipients to your allowlist.").font(.caption2).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.vertical, 3)
    // A grouped form draws its own rows and ignores a row background, so the mark is a part of the row.
    .background {
      if isMarked {
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.accentColor.opacity(0.18)).padding(.horizontal, -7).padding(.vertical, -4)
      }
    }
  }

  private var metaLine: String {
    let senderAccount = (store.hasSeveralAccounts || request.account != nil)
      ? "from \(accountLabel ?? account ?? "account not connected")"
      : nil
    return [request.callerSummary, senderAccount, left].compactMap { $0 }.joined(separator: " · ")
  }

  @ViewBuilder private var batchContent: some View {
    if let shared = request.sharedBatchText {
      quote(shared)
      VStack(alignment: .leading, spacing: 5) {
        ForEach(Array(request.batchItems.enumerated()), id: \.offset) { _, item in
          recipientLine(item)
        }
      }
      .padding(.top, 2)
    } else {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(request.batchItems.enumerated()), id: \.offset) { _, item in
          VStack(alignment: .leading, spacing: 4) {
            if request.isBatch { recipientLine(item) }
            quote(item.message)
          }
        }
      }
    }
  }

  private func recipientLine(_ item: API.ApprovalItem) -> some View {
    HStack(spacing: 6) {
      Avatar(photos: store.photos.of(account), peer: item.chat.id, name: item.chat.title, size: 20)
      Text(item.chat.title).font(.callout.weight(.medium)).lineLimit(1)
      if let username = item.chat.username {
        Text("@\(username)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
      }
      if item.outsideAllowlist { newContactBadge }
    }
  }

  private var newContactBadge: some View {
    Text("New contact").font(.caption2.weight(.medium)).foregroundStyle(.orange)
      .padding(.horizontal, 6).padding(.vertical, 1.5)
      .background(.orange.opacity(0.14), in: .capsule)
  }

  private func quote(_ text: String) -> some View {
    Text(text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 11).padding(.vertical, 8)
      .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 9, style: .continuous))
  }
  private var left: String {
    let minutes = max(1, Int((Double(request.expiresAt) / 1000 - now.timeIntervalSince1970) / 60))
    return "ends in \(minutes) min"
  }
  private func decide(_ allow: Bool) {
    working = true
    Task {
      await store.report { try await store.decide(request, allow: allow) }
      working = false
    }
  }
}

/// One line for the name and one for what the key can do now.
struct ChatKeyRow<Actions: View>: View {
  let key: ChatKey
  let now: Date
  let photos: Album
  /// Its account is not connected here.
  let stray: Bool
  @ViewBuilder let actions: () -> Actions

  var body: some View {
    HStack(spacing: 12) {
      if let chat = key.chats?.first {
        Avatar(photos: photos, peer: chat.id, name: chat.title, size: 32)
      } else {
        Image(systemName: "key.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
          .frame(width: 32, height: 32).background(Color(nsColor: AppIdentity.blue).gradient, in: .circle).accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(key.name).fontWeight(.medium)
        // A narrow window drops the use first. The reach, the writing and the end stay readable.
        ViewThatFits(in: .horizontal) {
          facts([key.reach, key.writing.facts, key.lastUse(now: now), key.end(now: now)])
          facts([key.reach, key.writing.facts, key.end(now: now)])
        }
        .font(.caption).foregroundStyle(key.isForgotten(at: now) ? .orange : .secondary)
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      actions()
    }
    .padding(.vertical, 1)
    .help(key.chats?.map(\.title).joined(separator: "\n") ?? "Every chat of the account")
  }
  private func facts(_ parts: [String]) -> some View { Text(((stray ? ["account not connected"] : []) + parts).joined(separator: " · ")) }
}
