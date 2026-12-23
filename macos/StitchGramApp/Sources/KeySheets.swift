import AppKit
import SwiftUI

struct BoundPicker: View {
  let title: String
  @Binding var choice: Bound
  let options: [(Bound, String)]
  var current: String?
  var body: some View {
    Picker(title, selection: $choice) {
      if let current {
        Text(current).tag(Bound.keep)
        Divider()
      }
      ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
    }
  }
}

/// Everything about one key, and the settings that can change while it works.
struct GrantSheet: View {
  let store: ServiceStore
  let grant: Grant
  @Environment(\.dismiss) private var dismiss
  @State private var term = Bound.keep
  @State private var reads = Bound.keep
  @State private var writes = Bound.keep
  @State private var allowWrites: Bool
  @State private var allowMedia: Bool
  @State private var revoking = false
  @State private var action = SheetAction()

  init(store: ServiceStore, grant: Grant) {
    self.store = store
    self.grant = grant
    _allowWrites = State(initialValue: grant.allowWrites)
    _allowMedia = State(initialValue: grant.allowMedia)
  }

  private var changed: Bool {
    [term, reads, writes].contains { $0 != .keep } || allowWrites != grant.allowWrites || allowMedia != grant.allowMedia
  }

  var body: some View {
    let now = Date.now
    let active = grant.isActive(at: now)
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos.of(store.name(of: grant.account)), id: grant.peer, name: grant.botName, detail: "\(grant.lastUse(now: now)) · \(grant.end(now: now))")
    } content: {
      if active {
        SwiftUI.Section("Limits") {
          BoundPicker(title: "Ends", choice: $term, options: Bound.terms, current: grant.expiresAt == nil ? "No end date" : Clock.stamp(Date(timeIntervalSince1970: grant.expiresAt! / 1000)))
          BoundPicker(title: "Reads", choice: $reads, options: Bound.limits([100, 1_000, 10_000], more: true), current: Usage.text(grant.reads, of: grant.maxReads))
          Toggle("Can write and press buttons", isOn: $allowWrites)
          if allowWrites {
            BoundPicker(title: "Writes", choice: $writes, options: Bound.limits([10, 100, 1_000], more: true), current: Usage.text(grant.writes, of: grant.maxWrites))
          }
          Toggle("Can open and send files", isOn: $allowMedia)
        }
      }
      SwiftUI.Section("Details") {
        LabeledContent("Holder", value: grant.subject)
        LabeledContent("Project", value: grant.project)
        LabeledContent("Task", value: grant.task)
        if !active {
          LabeledContent("Reads", value: Usage.text(grant.reads, of: grant.maxReads))
          LabeledContent("Writes", value: grant.allowWrites ? Usage.text(grant.writes, of: grant.maxWrites) : "Not allowed")
        }
        LabeledContent("Issued", value: "\(Clock.exact(Date(timeIntervalSince1970: grant.createdAt / 1000))), \(grant.issuedBy)")
        if let revokedBy = grant.revokedBy { LabeledContent("Revoked by", value: revokedBy) }
      }
      .textSelection(.enabled)
    } buttons: {
      if active {
        Button("Revoke Access…", role: .destructive) { revoking = true }
        Spacer()
        Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
        Button("Save") { action.run({ try await store.update(change) }, then: { dismiss() }) }
          .keyboardShortcut(.defaultAction).disabled(!changed || action.working)
      } else {
        Spacer()
        Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
      }
    }
    .confirmationDialog("Revoke access to \(grant.botName)?", isPresented: $revoking) {
      Button("Revoke Access", role: .destructive) { action.run({ try await store.revoke(grant) }, then: { dismiss() }) }
    } message: { Text("\(grant.subject) loses access at once. A new grant needs a new key.") }
  }

  private var change: API.GrantsUpdateInput {
    API.GrantsUpdateInput(
      id: grant.id, operator: ServiceStore.operatorName, durationMinutes: term.field(),
      maxReads: reads.field(adding: grant.reads), maxWrites: writes.field(adding: grant.writes),
      allowWrites: allowWrites == grant.allowWrites ? nil : allowWrites,
      allowMedia: allowMedia == grant.allowMedia ? nil : allowMedia, effectsAcknowledged: true)
  }
}

/// Choose a bot, set the limits, take the key. The service shows a key only once.
struct NewKeySheet: View {
  let store: ServiceStore
  let account: String
  @Environment(\.dismiss) private var dismiss
  @State private var bot: Peer?
  @State private var key: String?
  @State private var holder = ""
  @State private var project = ""
  @State private var task = ""
  @State private var term = Bound.value(7 * 1_440)
  @State private var reads = Bound.value(1_000)
  @State private var writes = Bound.value(100)
  @State private var allowWrites = true
  @State private var allowMedia = false
  @State private var action = SheetAction()

  init(store: ServiceStore, account: String, bot: Peer? = nil, key: String? = nil) {
    self.store = store
    self.account = account
    _bot = State(initialValue: bot)
    _key = State(initialValue: key)
  }

  var body: some View {
    if let bot {
      if let key {
        KeyReady(key: key) { PeerTitle(photos: store.photos.of(account), id: bot.id, name: bot.title, detail: "The key is ready") }
      } else {
        settings(bot)
      }
    } else {
      PeerPicker(store: store, account: account, title: "New Key for a Bot", prompt: "Bot name or @username", kinds: [.bot], taken: taken, takenNote: "Has a key") { bot = $0 }
    }
  }
  private var taken: Set<String> {
    Set((store.access?.grants ?? []).filter { $0.isActive(at: .now) && store.shows($0.account, in: account) }.map(\.peer))
  }
  private var fields: [String] { [holder, project, task].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } }

  private func settings(_ bot: Peer) -> some View {
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos.of(account), id: bot.id, name: bot.title, detail: bot.facts)
    } content: {
      SwiftUI.Section {
        TextField("Holder", text: $holder, prompt: Text("Agent or person"))
        TextField("Project", text: $project, prompt: Text("Project name"))
        TextField("Task", text: $task, prompt: Text("What the key is for"))
      }
      SwiftUI.Section("Limits") {
        BoundPicker(title: "Ends", choice: $term, options: Bound.terms)
        BoundPicker(title: "Reads", choice: $reads, options: Bound.limits([100, 1_000]))
        Toggle("Can write and press buttons", isOn: $allowWrites)
        if allowWrites {
          BoundPicker(title: "Writes", choice: $writes, options: Bound.limits([10, 100]))
        }
        Toggle("Can open and send files", isOn: $allowMedia)
      }
    } buttons: {
      Button("Back") { self.bot = nil }
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Create Key") {
        action.run({ key = try await store.issue(input(bot), for: account) }, then: {})
      }
      .keyboardShortcut(.defaultAction).disabled(action.working || fields.contains(""))
    }
  }

  private func input(_ bot: Peer) -> API.GrantsIssueInput {
    API.GrantsIssueInput(
      peer: bot.id, subject: String(fields[0].prefix(200)), project: String(fields[1].prefix(200)), task: String(fields[2].prefix(300)),
      durationMinutes: term.field(), maxReads: reads.field(), maxWrites: writes.field(),
      allowWrites: allowWrites, allowMedia: allowMedia, effectsAcknowledged: true,
      operator: ServiceStore.operatorName, botUsername: bot.username)
  }
}

/// The only moment when the key is visible.
struct KeyReady<Title: View>: View {
  let key: String
  @ViewBuilder let title: () -> Title
  @Environment(\.dismiss) private var dismiss
  @State private var copied = false

  var body: some View {
    SheetFrame(action: SheetAction()) {
      title()
    } content: {
      SwiftUI.Section {
        HStack {
          Text(key).font(.callout.monospaced()).textSelection(.enabled).lineLimit(2).truncationMode(.middle)
          Spacer(minLength: 8)
          Button(copied ? "Copied" : "Copy") {
            Clipboard.copySecret(key)
            copied = true
          }
        }
      } footer: {
        Text("Give this key to its holder now. It is not shown again. If it is lost, revoke it and create another one.")
      }
    } buttons: {
      Spacer()
      Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
    }
  }
}

enum Clipboard {
  static func copy(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }
  /// Clipboard managers that follow this mark do not keep the value.
  static func copySecret(_ text: String) {
    let board = NSPasteboard.general
    board.clearContents()
    board.setString(text, forType: .string)
    board.setString("", forType: .init("org.nspasteboard.ConcealedType"))
  }
}
