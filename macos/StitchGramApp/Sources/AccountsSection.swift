import SwiftUI

/// The Telegram accounts of the service, and the way to add one.
struct AccountsSection: View {
  let store: ServiceStore
  let accounts: [ServiceAccount]
  let openAccess: (String) -> Void
  @State private var leaving: String?
  @State private var action = SheetAction()

  var body: some View {
    SwiftUI.Section {
      ForEach(accounts, id: \.account) { account in
        AccountRow(store: store, account: account, openAccess: openAccess) { leaving = account.account }
          .disabled(action.working)
      }
      if store.managesAccounts {
        HStack(spacing: 8) {
          Button("Add Account…") { store.openSignIn?(.add(taken: accounts.map(\.account))) }.disabled(action.working)
          if action.working { ProgressView().controlSize(.small) }
        }
      }
      if let failure = action.failure { FailureLine(text: failure) }
    } header: { Text("Accounts") } footer: { Text(footer) }
    .confirmationDialog("Sign “\(leaving ?? "")” out of Telegram?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
                        presenting: leaving) { name in
      Button("Sign Out", role: .destructive) { action.run({ try await store.signOut(name) }, then: {}) }
    } message: { name in
      Text(name == ServiceStore.mainAccount
        ? "The session ends in Telegram. The service cannot run without this account, so it is removed from this Mac. Activity and keys stay."
        : "The session ends in Telegram, and programs can no longer use this account. Activity and keys stay.")
    }
  }

  private var footer: String {
    let names = accounts.count > 1 ? "Programs choose an account by its short name. Without a name, they use “\(ServiceStore.mainAccount)”. " : ""
    if store.managesAccounts { return names + (accounts.count > 1 ? "" : "The service can hold several Telegram accounts at once.") }
    if store.managesLocalService { return names + "An older version set up this service. Update StitchGram to manage accounts here." }
    return names + "Accounts are added and removed on \(store.overview?.host ?? "the service’s own computer")."
  }
}

private struct AccountRow: View {
  let store: ServiceStore
  let account: ServiceAccount
  let openAccess: (String) -> Void
  let leave: () -> Void

  var body: some View {
    let name = account.profile?.name ?? account.account
    HStack(spacing: 12) {
      Avatar(photos: store.photos.of(account.account), peer: account.profile?.id ?? account.account, name: name, size: 32)
      VStack(alignment: .leading, spacing: 2) {
        Text(name).fontWeight(.medium)
        if let profile = account.profile {
          Text([profile.username.map { "@\($0)" }, account.account].compactMap { $0 }.joined(separator: " · "))
            .font(.caption).foregroundStyle(.secondary)
        }
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      HStack(spacing: 5) {
        Circle().fill(color).frame(width: 6, height: 6)
        Text(status).foregroundStyle(.secondary).font(.callout).multilineTextAlignment(.trailing)
      }
      .accessibilityElement(children: .combine)
      if account.needsSignIn, store.managesAccounts { Button("Sign In…", action: signIn) }
      Menu {
        if account.state == .ready { Button("Keys and People") { openAccess(account.account) } }
        if let id = account.profile?.id { Button("Copy User ID") { Clipboard.copy(id) } }
        Button("Copy Short Name") { Clipboard.copy(account.account) }
        if store.managesAccounts {
          Divider()
          Button("Sign In Again…", action: signIn)
          Button("Sign Out…", role: .destructive, action: leave)
        }
      } label: { Image(systemName: "ellipsis") }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("More for \(name)")
    }
    .padding(.vertical, 1)
    .help(account.profile.map { "User ID \($0.id)" } ?? status)
  }

  private var status: String { store.connected ? account.status : "Service is not running" }
  private var color: Color {
    guard store.connected else { return .secondary }
    return account.isConnected ? .green : account.state == .failed ? .red : .orange
  }
  private func signIn() { store.openSignIn?(.again(account: account.account)) }
}
