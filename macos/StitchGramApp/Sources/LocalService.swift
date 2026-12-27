import AppKit
import SwiftUI

/// The background service on this Mac. launchd owns it: closing or removing the app does not stop it.
enum LocalService {
  static let label = "com.stitchgram.service"
  static let agent = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/LaunchAgents/\(label).plist")
  static let log = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: ".local/state/stitchgram/service.log")
  /// Invented data has an invented service. It is there as soon as its own connection is.
  static var isInstalled: Bool {
    if Tool.invented != nil { return FileManager.default.fileExists(atPath: Profile.folder.appending(path: "local.json").path) }
    return !AppIdentity.isDevelopment && FileManager.default.fileExists(atPath: agent.path)
  }

  /// `start` also installs and finishes an installation, so the program has no other word for that.
  static func arguments(_ action: StitchService.Action?) -> [String] {
    switch action {
    case nil: ["service", "status"]
    case .install: ["service", "start"]
    case .uninstall: ["uninstall"]
    case .some(let other): ["service", other.rawValue]
    }
  }

  /// A loopback address can be a tunnel to another computer. Its service must not be
  /// mistaken for the one that launchd runs here.
  static func owns(profile: Profile?, serviceHost: String?, thisHost: String = Profile.thisHost) -> Bool {
    guard profile?.isLocal != false else { return false }
    return serviceHost.map { $0 == thisHost } ?? true
  }
}

struct LocalServiceButton: View {
  let action: StitchService.Action
  let store: ServiceStore
  @State private var work = StitchWork()
  @State private var asking = false

  private var title: String { "\(action.rawValue.capitalized) Service" }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Button(title) { if action == .start { perform() } else { asking = true } }.disabled(work.isRunning)
        if work.isRunning { ProgressView().controlSize(.small) }
      }
      if let failure = work.failure { Text(failure).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
    }
    .confirmationDialog("\(title)?", isPresented: $asking) {
      Button(title, role: action == .stop ? .destructive : nil, action: perform)
    } message: {
      Text(store.running.isEmpty
        ? "The command line, agents and this app lose the connection until the service runs again."
        : "\(store.running.count) operation(s) are running and can be interrupted.")
    }
  }

  private func perform() {
    work.run({ try await store.change(action) }, then: { store.feed.start() })
  }
}
