import SwiftUI

/// Saved addresses with their keys. The app shows one service at a time.
struct ConnectionsSection: View {
  private enum Sheet: Identifiable {
    case new, key(Profile)
    var id: String { if case .key(let profile) = self { profile.name } else { "" } }
  }
  let store: ServiceStore
  @State private var sheet: Sheet?
  @State private var removing: Profile?
  @State private var action = SheetAction()

  var body: some View {
    SwiftUI.Section {
      ForEach(store.profiles) { profile in
        HStack(spacing: 10) {
          Button { if profile != store.profile { store.select(profile.name) } } label: {
            HStack(spacing: 10) {
              Image(systemName: "checkmark").fontWeight(.semibold).opacity(profile == store.profile ? 1 : 0).foregroundStyle(Color(nsColor: AppIdentity.blue))
              VStack(alignment: .leading, spacing: 2) {
                Text(profile.name)
                Text(profile.url.absoluteString).font(.caption).foregroundStyle(.secondary).truncationMode(.middle)
              }
              .lineLimit(1)
              Spacer(minLength: 8)
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(profile == store.profile ? .isSelected : [])
          Menu {
            Button("Copy Address") { Clipboard.copy(profile.url.absoluteString) }
            if Tool.place != nil {
              Button("Replace Key…") { sheet = .key(profile) }
              // The service on this Mac writes its own connection.
              if !(profile.name == "local" && LocalService.isInstalled) {
                Divider()
                Button("Remove…", role: .destructive) { removing = profile }
              }
            }
          } label: { Image(systemName: "ellipsis") }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("More for \(profile.name)")
        }
      }
      if Tool.place != nil { Button("Add Connection…") { sheet = .new } }
      if let failure = action.failure { FailureLine(text: failure) }
    } header: { Text("Connections") } footer: {
      Text(Tool.place == nil
        ? "The StitchGram program saves connections, and it is not on this Mac."
        : "A service on another computer works the same way. You need its address and its owner key.")
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .new: ConnectionSheet(store: store)
      case .key(let profile): ConnectionSheet(store: store, current: profile)
      }
    }
    .confirmationDialog("Remove the connection “\(removing?.name ?? "")”?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                        presenting: removing) { profile in
      Button("Remove Connection", role: .destructive) { action.run({ try await store.forget(profile) }, then: {}) }
    } message: { _ in Text("The service continues to work. Programs on this Mac that use this connection lose it.") }
  }
}

struct ConnectionSheet: View {
  let store: ServiceStore
  let current: Profile?
  @Environment(\.dismiss) private var dismiss
  @State private var name: String
  @State private var address: String
  @State private var key = ""
  @State private var action = SheetAction()

  init(store: ServiceStore, current: Profile? = nil, name: String = "", address: String = "") {
    self.store = store
    self.current = current
    _name = State(initialValue: current?.name ?? name)
    _address = State(initialValue: current?.url.absoluteString ?? address)
  }

  private var url: URL? { Self.url(address) }
  private var cleanKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var taken: Bool { current == nil && store.profiles.contains { $0.name == name } }

  var body: some View {
    SheetFrame(action: action) {
      VStack(alignment: .leading, spacing: 2) {
        Text(current == nil ? "New Connection" : "Replace the Key").font(.title3.weight(.semibold))
        Text("The app checks the connection before it saves it.").font(.callout).foregroundStyle(.secondary)
      }
    } content: {
      SwiftUI.Section {
        TextField("Name", text: $name, prompt: Text("server")).disabled(current != nil)
        TextField("Address", text: $address, prompt: Text("https://stitchgram.example.com"))
        SecureField("Owner key", text: $key, prompt: Text("API_AUTH_TOKEN of that service"))
      } footer: {
        if taken { Text("“\(name)” is already saved. Choose another name.").foregroundStyle(.red) }
        else if let url, Self.isOpen(url) {
          Label("This address is not encrypted. Everyone in the network can read the key and your messages.", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
        }
      }
    } buttons: {
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Connect") {
        guard let url else { return }
        action.run({ try await store.save(name, url: url, token: cleanKey) }, then: { dismiss() })
      }
      .keyboardShortcut(.defaultAction).disabled(action.working || taken || !ServiceAccount.isName(name) && current == nil || url == nil || cleanKey.isEmpty)
    }
  }

  nonisolated static func url(_ text: String) -> URL? {
    guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), ["http", "https"].contains(url.scheme?.lowercased()),
          url.host()?.isEmpty == false, url.user() == nil, url.query() == nil, url.fragment() == nil else { return nil }
    return url
  }
  /// Plain HTTP is private only inside this Mac.
  nonisolated static func isOpen(_ url: URL) -> Bool { url.scheme?.lowercased() == "http" && !Profile(name: "", url: url, token: "").isLocal }
}
