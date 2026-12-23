import AppKit
import SwiftUI

/// The background service on this Mac. launchd owns it: closing or removing the app does not stop it.
enum LocalService {
  enum Action: String {
    case start = "Start Service", stop = "Stop Service", restart = "Restart Service"
  }
  static let label = "com.stitchgram.service"
  static let agent = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/LaunchAgents/\(label).plist")
  static let log = FileManager.default.homeDirectoryForCurrentUser
    .appending(path: "Library/Logs/stitchgram-service.log")
  /// Invented data has an invented service. It is there as soon as its own connection is.
  static var isInstalled: Bool {
    if Tool.invented != nil { return FileManager.default.fileExists(atPath: Profile.folder.appending(path: "local.json").path) }
    return !AppIdentity.isDevelopment && FileManager.default.fileExists(atPath: agent.path)
  }

  /// A loopback address can be a tunnel to another computer. Its service must not be
  /// mistaken for the one that launchd runs here.
  static func owns(profile: Profile?, serviceHost: String?, thisHost: String = Profile.thisHost) -> Bool {
    guard profile?.isLocal != false else { return false }
    return serviceHost.map { $0 == thisHost } ?? true
  }

  private static var domain: String { "gui/\(getuid())" }
  struct Refusal: LocalizedError {
    let errorDescription: String?
  }

  static func perform(_ action: Action) async throws {
    guard Tool.invented == nil else { throw Refusal(errorDescription: "This service is invented, so nothing can stop it.") }
    if action != .start {
      // launchd sends SIGTERM and waits, so the service can finish open operations.
      let result = await launchctl("bootout", "\(domain)/\(label)")
      let deadline = ContinuousClock.now + .seconds(30)
      while await isLoaded() {
        guard ContinuousClock.now < deadline else {
          throw Refusal(errorDescription: result.isEmpty ? "The service did not stop in time." : result)
        }
        try await Task.sleep(for: .milliseconds(200))
      }
    }
    if action != .stop {
      if await isLoaded() {
        _ = await launchctl("kickstart", "\(domain)/\(label)")
        return
      }
      let result = await launchctl("bootstrap", domain, agent.path)
      guard await isLoaded() else {
        throw Refusal(errorDescription: result.isEmpty ? "launchd did not start the service." : result)
      }
    }
  }

  static func isLoaded() async -> Bool {
    await run("print", "\(domain)/\(label)").status == 0
  }
  private static func launchctl(_ arguments: String...) async -> String {
    await run(arguments).output
  }
  private static func run(_ arguments: String...) async -> (status: Int32, output: String) { await run(arguments) }
  private static func run(_ arguments: [String]) async -> (status: Int32, output: String) {
    await withCheckedContinuation { continuation in
      let process = Process()
      let pipe = Pipe()
      process.executableURL = URL(filePath: "/bin/launchctl")
      process.arguments = arguments
      process.standardOutput = FileHandle.nullDevice
      process.standardError = pipe
      process.terminationHandler = { process in
        let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        continuation.resume(returning: (process.terminationStatus, text.trimmingCharacters(in: .whitespacesAndNewlines)))
      }
      do { try process.run() } catch {
        process.terminationHandler = nil
        continuation.resume(returning: (-1, error.localizedDescription))
      }
    }
  }
}

struct LocalServiceButton: View {
  let action: LocalService.Action
  let store: ServiceStore
  @State private var working = false
  @State private var asking = false
  @State private var failure: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Button(action.rawValue) { if action == .start { perform() } else { asking = true } }.disabled(working)
        if working { ProgressView().controlSize(.small) }
      }
      if let failure { Text(failure).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
    }
    .confirmationDialog("\(action.rawValue)?", isPresented: $asking) {
      Button(action.rawValue, role: action == .stop ? .destructive : nil, action: perform)
    } message: {
      Text(store.running.isEmpty
        ? "The command line, agents and this app lose the connection until the service runs again."
        : "\(store.running.count) operation(s) are running and can be interrupted.")
    }
  }

  private func perform() {
    working = true
    failure = nil
    store.stoppedByOwner = action == .stop
    Task {
      do {
        try await LocalService.perform(action)
        store.connect()
      } catch { failure = error.localizedDescription }
      working = false
    }
  }
}
