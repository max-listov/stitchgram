import Foundation
import SystemConfiguration

/// A saved connection. The app reads these files, and the StitchGram program writes them.
struct Profile: Equatable, Identifiable, Sendable {
  let name: String
  let url: URL
  let token: String
  var id: String { name }
  var isLocal: Bool { ["127.0.0.1", "localhost", "::1", "[::1]"].contains(url.host() ?? "") }

  private struct File: Decodable {
    let url: URL
    let token: String
  }

  static let folder: URL = {
    if let path = ProcessInfo.processInfo.environment["STITCHGRAM_PROFILES"] { return URL(filePath: path) }
    return FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config/stitchgram/profiles")
  }()

  static func load(from folder: URL = folder) -> [Profile] {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    return files.filter { $0.pathExtension == "json" }.compactMap { file in
      guard let data = try? Data(contentsOf: file), let value = try? JSONDecoder().decode(File.self, from: data)
      else { return nil }
      // A bot key and a key for chosen chats cannot open the journal.
      guard !["tgt_", "tgk_"].contains(where: value.token.hasPrefix) else { return nil }
      return Profile(name: file.deletingPathExtension().lastPathComponent, url: value.url, token: value.token)
    }
    .sorted { $0.name == "local" || ($1.name != "local" && $0.name < $1.name) }
  }
}

enum ServiceProblem: Error, Equatable {
  case noProfile, unreachable, denied, outdated, other(String)

  init(_ error: any Error) {
    switch error {
    case let problem as ServiceProblem: self = problem
    case StitchClientError.server(let refusal):
      if let status = refusal.status { self.init(status: status, message: refusal.message) } else { self = .other(refusal.message) }
    case StitchClientError.http(let status): self.init(status: status)
    case StitchClientError.undecodable: self = .outdated
    case StitchClientError.unreachable, StitchClientError.interrupted, StitchClientError.timedOut, is URLError: self = .unreachable
    default: self = .other(error.localizedDescription)
    }
  }
  private init(status: Int, message: String? = nil) {
    switch status {
    case 401, 403: self = .denied
    case 404: self = .outdated
    default: self = .other(message ?? "The service answered with HTTP \(status).")
    }
  }

  /// Why something that the person started did not happen.
  static func words(_ error: any Error) -> String {
    (error as? AccessRefusal)?.reason ?? (error as? StitchProgram.Refusal)?.reason ?? ServiceProblem(error).advice
  }

  var title: String {
    switch self {
    case .noProfile: "No connection yet"
    case .unreachable: "Service is not running"
    case .denied: "Key was refused"
    case .outdated: "Versions do not match"
    case .other: "Something went wrong"
    }
  }
  var advice: String {
    switch self {
    case .noProfile: "Start the StitchGram service on this computer, or add a connection in Service."
    case .unreachable: "Nothing answers at the saved address. The app connects as soon as the service is back."
    case .denied: "The saved key no longer opens this service. Replace the key of the connection in Service."
    case .outdated: "Update the service and the app to the same version."
    case .other(let text): text
    }
  }
}

extension Profile {
  static let thisHost: String = {
    #if CHECKS
    if let invented = ProcessInfo.processInfo.environment["FIXTURE_HOST"] { return invented }
    #endif
    return SCDynamicStoreCopyLocalHostName(nil) as String? ?? ProcessInfo.processInfo.hostName
  }()

  /// The service records this header as the caller's own description.
  private static let origin: String = {
    let value = ["app": "StitchGram", "via": "app", "version": AppIdentity.version,
                 "host": thisHost, "user": ProcessInfo.processInfo.userName]
    let data = (try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)) ?? Data()
    return String(decoding: data, as: UTF8.self)
      .addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
  }()

  /// Carries both the calls and the live feed. A call without an account goes to the main one.
  func transport(_ session: URLSession, account: String? = nil) -> StitchURLSessionTransport {
    let token = token
    return StitchURLSessionTransport(baseURL: url, session: session, authorize: { request in
      var request = request
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      request.setValue(Self.origin, forHTTPHeaderField: "X-StitchGram-Client")
      if let account { request.setValue(account, forHTTPHeaderField: "X-StitchGram-Account") }
      return request
    })
  }
}
