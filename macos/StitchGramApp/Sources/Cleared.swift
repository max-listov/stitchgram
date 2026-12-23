import Foundation

/// What the owner has already looked at in the panel. The journal keeps every record.
struct Cleared: Codable, Equatable {
  private let through: Int64
  private let at: Int64
  /// Calls that ran at that moment. Their result is still news.
  private let running: Set<Int64>

  init?(_ entries: [Entry]) {
    guard let newest = entries.max(by: { $0.id < $1.id }) else { return nil }
    through = newest.id
    at = entries.map(\.at).max() ?? newest.at
    running = Set(entries.filter { $0.outcome == .running }.map(\.id))
  }

  /// A new journal starts its numbers again, so a number alone does not prove that a record is old.
  func hides(_ entry: Entry) -> Bool {
    entry.id <= through && entry.at <= at && !running.contains(entry.id)
  }

  private static func key(_ profile: String) -> String { "panel.cleared.\(profile)" }
  static func load(_ profile: String, from defaults: UserDefaults) -> Cleared? {
    defaults.data(forKey: key(profile)).flatMap { try? JSONDecoder().decode(Cleared.self, from: $0) }
  }
  func save(_ profile: String, to defaults: UserDefaults) {
    defaults.set(try? JSONEncoder().encode(self), forKey: Self.key(profile))
  }
}
