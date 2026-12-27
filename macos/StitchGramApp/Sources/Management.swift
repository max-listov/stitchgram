import Foundation

typealias ServiceAccount = API.ActivityOverviewAccount

extension ServiceAccount {
  var isConnected: Bool { state == .ready && connection?.connected == true }
  var status: String {
    if let problem {
      switch problem {
      case .sessionMissing: return "Not signed in"
      case .sessionSignedOut: return "Signed out by Telegram"
      case .sessionLocked: return "The login keychain is locked"
      case .sessionNotPrivate: return "Other users can read its session file"
      case .sessionDuplicate: return "The same Telegram account is already here"
      case .unrecognized: return "Not connected"
      }
    }
    return switch state {
    case .ready: isConnected ? "Connected" : "Reconnecting to Telegram"
    case .failed: "Not connected. The service tries again"
    default: "Connecting to Telegram"
    }
  }
  /// Only a new sign-in helps.
  var needsSignIn: Bool { problem == .sessionMissing || problem == .sessionSignedOut }

  nonisolated static func isName(_ text: String) -> Bool { text.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,31}/) != nil }
  /// A name that is still free.
  static func suggestion(taken: [String]) -> String {
    (["work", "personal"] + (2...taken.count + 2).map { "account-\($0)" }).first { !taken.contains($0) } ?? ""
  }
}

/// What the owner does with the service on this Mac. The StitchGram program does the work, and each change needs the owner.
extension ServiceStore {
  struct Update: Decodable { let action, version, latest: String }
  private struct Others: Decodable { let otherProfiles: [String] }

  /// The service pauses during these commands, so its silence is expected.
  private func manage(_ arguments: [String]) async throws -> Data {
    guard let service = localService else { throw Tool.missing }
    defer { feed.start() }
    return try await service.expectSilence { try await Tool.run(arguments) }
  }
  /// Starts, stops or restarts the service.
  func change(_ action: StitchService.Action) async throws {
    guard Tool.invented == nil else { throw AccessRefusal(reason: "This service is invented, so nothing can stop it.") }
    guard let service = localService else { throw Tool.missing }
    try await service.perform(action)
  }

  func signOut(_ account: String) async throws {
    try await requireOwner(to: "sign “\(account)” out of Telegram")
    _ = try await manage(["logout", "--name", account, "--confirm"])
  }
  /// Returns the other saved connections that still have the previous key.
  func replaceOwnerKey() async throws -> [String] {
    try await requireOwner(to: "replace the owner key")
    return try JSONDecoder().decode(Others.self, from: await manage(["rotate_key", "--confirm"])).otherProfiles
  }
  /// Returns the other saved connections that still have the previous port.
  func changePort(to port: Int) async throws -> [String] {
    try await requireOwner(to: "move the service to the port \(port)")
    return try JSONDecoder().decode(Others.self, from: await manage(["change_port", "--port", String(port), "--confirm"])).otherProfiles
  }
  func checkForUpdate() async throws -> Update {
    try JSONDecoder().decode(Update.self, from: await Tool.run(["update", "--check"]))
  }
  /// The installer closes this app and opens the new one.
  func installUpdate() async throws -> Update {
    try await requireOwner(to: "update StitchGram")
    return try JSONDecoder().decode(Update.self, from: await manage(["update"]))
  }
  /// The program removes the app too, so this ends with the app.
  func uninstall(signingOut: Bool) async throws {
    try await requireOwner(to: "uninstall StitchGram")
    _ = try await manage(["uninstall"] + (signingOut ? ["--signOut"] : []))
  }

  // MARK: Connections

  /// Asks the service first, so a wrong address or key is never saved.
  func save(_ name: String, url: URL, token: String) async throws {
    do {
      _ = try await StitchClient(transport: Profile(name: name, url: url, token: token).transport(session)).activity.access()
    } catch {
      throw switch ServiceProblem(error) {
      case .denied: AccessRefusal(reason: "The service at this address did not accept the key. The app needs the owner key.")
      case .unreachable: AccessRefusal(reason: "Nothing answers at this address."
        + (ConnectionSheet.isOpen(url) ? " macOS allows plain HTTP only inside the local network. Use HTTPS outside it." : ""))
      case .outdated: AccessRefusal(reason: "This address does not belong to a StitchGram service of this version.")
      case let problem: AccessRefusal(reason: problem.advice)
      }
    }
    let file = try JSONEncoder().encode(["url": url.absoluteString, "token": token])
    _ = try await Tool.run(["configure", "--name", name, "--file", "-"], input: file)
    select(name)
  }
  func forget(_ profile: Profile) async throws {
    _ = try await Tool.run(["remove_profile", "--name", profile.name, "--confirm"])
    if profile == self.profile { select("local") } else { feed.start() }
  }
}
