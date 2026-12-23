import Foundation

typealias Access = API.ActivityAccessOutput
typealias Grant = API.ActivityAccessOutputGrant
typealias Person = API.ActivityAccessOutputRecipient
typealias Peer = API.ActivityPeersOutputPeer

enum Words {
  static func count(_ value: Int64, _ name: String) -> String {
    "\(value.formatted()) \(name)\(value == 1 ? "" : "s")"
  }
}

extension Person {
  /// The name in Telegram. An ID stands in for a person whose chat the account does not have.
  var name: String { title ?? id }
  var facts: String { peerFacts(username: username, id: title == nil ? nil : id) }
}

extension Peer {
  /// The name and the number that a person can compare with Telegram.
  var facts: String { peerFacts(username: username, id: id) }
}

private func peerFacts(username: String?, id: String?) -> String {
  [username.map { "@\($0)" }, id].compactMap { $0 }.joined(separator: " · ")
}

extension Grant: Lasting {
  var life: KeyLife { KeyLife(created: createdAt, lastUsed: lastUsedAt.map(Double.init), expires: expiresAt, revoked: revokedAt) }
  /// "example/shop" becomes "shop".
  var shortProject: String { project.split(separator: "/").last.map(String.init) ?? project }
}

/// A term or a limit in a menu. `keep` leaves the value of an existing key as it is.
enum Bound: Hashable {
  case keep, unlimited, value(Int64)

  static let terms: [(Bound, String)] = [
    (.value(60), "1 hour"), (.value(1_440), "1 day"), (.value(7 * 1_440), "7 days"), (.value(30 * 1_440), "30 days"),
    (.value(90 * 1_440), "90 days"), (.value(365 * 1_440), "1 year"), (.unlimited, "Until revoked"),
  ]
  static func limits(_ values: [Int64], more: Bool = false) -> [(Bound, String)] {
    values.map { (.value($0), more ? "\($0.formatted()) more" : $0.formatted()) } + [(.unlimited, "No limit")]
  }
  /// The generated request has two levels: a missing field, and a field with `null`.
  func field(adding used: Double = 0) -> Int64?? {
    switch self {
    case .keep: nil
    case .unlimited: .some(nil)
    case .value(let value): .some(Int64(used) + value)
    }
  }
}
