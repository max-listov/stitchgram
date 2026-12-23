import SwiftUI

/// The background service that launchd runs here: its state, its version, its key and its port.
struct ThisMacSection: View {
  let store: ServiceStore
  @State private var update: ServiceStore.Update?
  @State private var updating = SheetAction()
  @State private var replacing = false
  @State private var rekeying = SheetAction()
  @State private var notice: String?
  @State private var sheet: Sheet?
  private enum Sheet: String, Identifiable {
    case port, uninstall
    var id: String { rawValue }
  }

  var body: some View {
    let place = Tool.place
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
      if let place {
        updates(place)
        LabeledContent("Owner key") {
          HStack(spacing: 8) {
            if rekeying.working { ProgressView().controlSize(.small) }
            Button("Replace…") { replacing = true }.disabled(rekeying.working)
          }
        }
        if let failure = rekeying.failure { FailureLine(text: failure) }
        if let port = store.profile?.url.port {
          LabeledContent("Port") {
            HStack(spacing: 8) {
              Text(String(port)).monospacedDigit()
              Button("Change…") { sheet = .port }
            }
          }
        }
        if let notice {
          HStack(alignment: .top) {
            Label(notice, systemImage: "info.circle").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Close", systemImage: "xmark") { self.notice = nil }.labelStyle(.iconOnly).buttonStyle(.borderless)
          }
        }
        if !place.isSource { Button("Uninstall StitchGram…", role: .destructive) { sheet = .uninstall } }
      }
    } header: { Text("This Mac") } footer: {
      Text("The service works without this app. Quitting the app does not stop it." + (place == nil
        ? " An older version set up this service. Run the installer again to update it, replace its key and change its port here."
        : place?.isSource == true ? " It runs from its source folder, so Git updates it, and that folder removes it." : ""))
    }
    .confirmationDialog("Replace the owner key?", isPresented: $replacing) {
      Button("Replace Key", role: .destructive) {
        rekeying.run({ notice = Self.notice("The key is replaced.", try await store.replaceOwnerKey(), "key") }, then: {})
      }
    } message: {
      Text("Every program with the current key loses access at once. This Mac gets the new key by itself. Keys for chats and bots stay.")
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .port: PortSheet(store: store) { notice = Self.notice("The service moved to the port \($1).", $0, "port") }
      case .uninstall: UninstallSheet(store: store)
      }
    }
  }

  static func notice(_ done: String, _ others: [String], _ what: String) -> String {
    others.isEmpty ? done : "\(done) These connections still have the previous \(what): \(others.joined(separator: ", "))."
  }

  @ViewBuilder private func updates(_ place: Tool.Place) -> some View {
    LabeledContent("Updates") {
      HStack(spacing: 8) {
        if updating.working { ProgressView().controlSize(.small) }
        if place.isSource {
          Text("From the source folder").foregroundStyle(.secondary)
        } else if let update, update.action == "available" {
          Button("Install \(update.latest)…") { updating.run({ self.update = try await store.installUpdate() }, then: {}) }.disabled(updating.working)
        } else {
          if let update { Text(update.action == "updated" ? "Updated to \(update.version)" : "This is the newest version").foregroundStyle(.secondary) }
          Button("Check Now") { updating.run({ update = try await store.checkForUpdate() }, then: {}) }.disabled(updating.working)
        }
      }
    }
    if let failure = updating.failure { FailureLine(text: failure) }
  }
}

struct PortSheet: View {
  let store: ServiceStore
  /// Gets the connections with the previous port, and the new port.
  let done: ([String], Int) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var action = SheetAction()

  private var port: Int? {
    text.wholeMatch(of: /[0-9]{4,5}/).flatMap { Int($0.0) }.flatMap { (1_024...65_535).contains($0) && $0 != store.profile?.url.port ? $0 : nil }
  }

  var body: some View {
    SheetFrame(action: action) {
      VStack(alignment: .leading, spacing: 2) {
        Text("Change the Port").font(.title3.weight(.semibold))
        Text("The service restarts on the new port.").font(.callout).foregroundStyle(.secondary)
      }
    } content: {
      SwiftUI.Section {
        TextField("Port", text: $text, prompt: Text(store.profile?.url.port.map(String.init) ?? "3033"))
      } footer: {
        Text("From 1024 to 65535. Programs with a saved address need the new one. If the service does not start, the previous port comes back.")
      }
    } buttons: {
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Change Port") {
        guard let port else { return }
        action.run({ done(try await store.changePort(to: port), port) }, then: { dismiss() })
      }
      .keyboardShortcut(.defaultAction).disabled(action.working || port == nil)
    }
  }
}

struct UninstallSheet: View {
  let store: ServiceStore
  @Environment(\.dismiss) private var dismiss
  @State private var signOut = true
  @State private var action = SheetAction()

  var body: some View {
    SheetFrame(action: action) {
      VStack(alignment: .leading, spacing: 2) {
        Text("Uninstall StitchGram").font(.title3.weight(.semibold))
        Text("Removes the service, this app and the command line program.").font(.callout).foregroundStyle(.secondary)
      }
    } content: {
      SwiftUI.Section {
        Toggle("Sign out of Telegram", isOn: $signOut)
      } footer: {
        Text((signOut ? "Every account signs out first. If one fails, nothing is removed."
          : "The saved sessions keep working. End them on your phone in Settings → Devices.") + " Keys, activity and archives stay on this Mac.")
      }
    } buttons: {
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(action.working)
      Button("Uninstall", role: .destructive) { action.run({ try await store.uninstall(signingOut: signOut) }, then: { dismiss() }) }
        .disabled(action.working)
    }
  }
}
