import ServiceManagement
import SwiftUI

struct ServiceView: View {
  let store: ServiceStore
  @State private var opensAtLogin = SMAppService.mainApp.status == .enabled
  @State private var loginFailure: String?

  var body: some View {
    Form {
      SwiftUI.Section {
        LabeledContent("State") { StateLine(store: store) }
        if let problem = store.problem { Text(problem.advice).foregroundStyle(.secondary) }
        if store.needsSetup, let problem = store.problem { ProblemActions(problem: problem, store: store) }
        if let overview = store.overview {
          LabeledContent("Account") {
            HStack(spacing: 8) {
              Text(overview.account.username.map { "\(overview.account.name) (@\($0))" } ?? overview.account.name)
              Avatar(photos: store.photos, peer: overview.account.id, name: overview.account.name, size: 26)
            }
          }
          LabeledContent("User ID") { Text(overview.account.id).monospacedDigit().textSelection(.enabled) }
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

      if store.hasSeveralAccounts, let others = store.overview?.accounts.dropFirst() {
        SwiftUI.Section {
          ForEach(others, id: \.account) { other in
            LabeledContent {
              HStack(spacing: 5) {
                Circle().fill(other.isConnected ? .green : other.state == .failed ? .red : .orange).frame(width: 6, height: 6)
                Text(other.status).foregroundStyle(.secondary)
                if other.state == .failed, store.signsIn { Button("Sign In…") { store.openSignIn?(.again(account: other.account)) } }
              }
            } label: {
              Text(other.account)
              if let profile = other.profile { Text(profile.username.map { "\(profile.name) (@\($0))" } ?? profile.name) }
            }
          }
        } header: { Text("Other accounts") } footer: {
          Text("Programs choose one of these accounts by its name. Without a name, they use the account above.")
        }
      }

      SwiftUI.Section {
        if store.profiles.count > 1 {
          Picker("Connection", selection: Binding(get: { store.profile?.name ?? "" }, set: { store.select($0) })) {
            ForEach(store.profiles) { Text($0.name).tag($0.name) }
          }
        }
        if let profile = store.profile {
          LabeledContent("Address", value: profile.url.absoluteString)
        }
      } header: { Text("Connection") } footer: {
        Text("Connections come from the StitchGram command line. A service on another computer works the same way.")
      }

      if store.managesLocalService {
        SwiftUI.Section {
          HStack {
            if store.problem == .unreachable {
              ProblemActions(problem: .unreachable, store: store)
            } else {
              LocalServiceButton(action: .restart, store: store)
              LocalServiceButton(action: .stop, store: store)
            }
            Spacer()
            Button("Open Log") { NSWorkspace.shared.open(LocalService.log) }
          }
        } header: { Text("This Mac") } footer: {
          Text("The service works without this app. Quitting the app does not stop it.")
        }
      }

      SwiftUI.Section {
        Toggle("Open at login", isOn: Binding(get: { opensAtLogin }, set: setLogin))
        if let loginFailure { Text(loginFailure).font(.caption).foregroundStyle(.red) }
        Toggle("Notify about problems", isOn: Binding(get: { store.notifier.isOn }, set: { store.notifier.set($0) }))
        if store.notifier.isOn, store.notifier.isBlocked {
          LabeledContent {
            Button("Open Settings") { Notifier.openSettings() }
          } label: { Text("macOS does not show notifications of this app").foregroundStyle(.orange) }
        }
      } header: { Text("App") } footer: {
        Text("A refused call, a message without confirmation, or a lost connection. Ordinary calls stay silent.")
      }
    }
    .formStyle(.grouped)
    .onAppear { store.notifier.refresh() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in store.notifier.refresh() }
  }

  private func setLogin(_ on: Bool) {
    do {
      if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
      loginFailure = nil
    } catch { loginFailure = error.localizedDescription }
    opensAtLogin = SMAppService.mainApp.status == .enabled
  }
}

extension API.ActivityOverviewAccount {
  var isConnected: Bool { state == .ready && connection?.connected == true }
  var status: String {
    switch state {
    case .ready: isConnected ? "Connected" : "Reconnecting to Telegram"
    case .failed: "Not connected. The service log has the reason."
    default: "Connecting to Telegram"
    }
  }
}
