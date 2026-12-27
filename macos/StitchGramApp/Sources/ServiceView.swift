import SwiftUI

struct ServiceView: View {
  let store: ServiceStore
  /// Opens Access with the keys of this account.
  let openAccess: (String) -> Void
  @State private var login = StitchLoginItem()
  @State private var loginFailure: String?

  var body: some View {
    Form {
      if let accounts = store.overview?.accounts, !store.needsSetup {
        AccountsSection(store: store, accounts: accounts, openAccess: openAccess)
      }
      SwiftUI.Section {
        LabeledContent("State") { StateLine(store: store) }
        if let problem = store.problem { Text(problem.advice).foregroundStyle(.secondary) }
        if store.needsSetup, let problem = store.problem { ProblemActions(problem: problem, store: store) }
        if let overview = store.overview {
          LabeledContent("Computer", value: "\(overview.host) · \(overview.platform == "darwin" ? "macOS" : overview.platform.capitalized)")
          if store.connected {
            LabeledContent("Running since", value: Clock.stamp(Date(timeIntervalSince1970: Double(overview.startedAt) / 1000)))
            LabeledContent("Process", value: String(overview.pid))
          }
          LabeledContent("Version", value: overview.version)
          if let since = overview.recordedSince {
            LabeledContent("Journal starts", value: Clock.stamp(Date(timeIntervalSince1970: Double(since) / 1000)))
          }
        }
      } header: { Text("Service") }
      if store.managesLocalService { ThisMacSection(store: store) }
      ConnectionsSection(store: store)
      SwiftUI.Section {
        LabeledContent("Version", value: AppIdentity.versionText())
        Toggle("Open at login", isOn: Binding(get: { login.state == .on }, set: setLogin))
          .disabled(login.state == .notInstalled)
        if login.state == .needsApproval {
          LabeledContent {
            Button("Open Settings") { StitchLoginItem.openSettings() }
          } label: { Text("macOS does not open this app at login").foregroundStyle(.orange) }
        }
        if let loginFailure { FailureLine(text: loginFailure) }
        Toggle("Notify about problems", isOn: Binding(get: { store.notifier.notifications.isOn }, set: { store.notifier.notifications.set($0) }))
        if store.notifier.notifications.isOn, store.notifier.notifications.isBlocked {
          LabeledContent {
            Button("Open Settings") { StitchNotifications.openSettings() }
          } label: { Text("macOS does not show notifications of this app").foregroundStyle(.orange) }
        }
      } header: { Text("App") } footer: {
        Text("A refused call, a message without confirmation, or a lost connection. Ordinary calls stay silent.")
      }
    }
    .formStyle(.grouped)
    .onAppear(perform: refresh)
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in refresh() }
  }

  /// Both switches can also change in System Settings.
  private func refresh() {
    login.refresh()
    store.notifier.notifications.refresh()
  }

  private func setLogin(_ on: Bool) {
    do {
      try login.set(on)
      loginFailure = nil
    } catch { loginFailure = error.localizedDescription }
  }
}

struct FailureLine: View {
  let text: String
  var body: some View {
    Label(text, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.red)
      .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
  }
}
