import Foundation

typealias ChatKey = API.ChatKey
typealias Approval = API.Approval

/// A key of either kind: when it was used, and until when it works.
protocol Lasting { var life: KeyLife { get } }
struct KeyLife {
  let created: Double
  let lastUsed: Double?
  let expires: Double?
  let revoked: Double?
}

extension Lasting {
  func isActive(at now: Date) -> Bool {
    life.revoked == nil && life.expires.map { $0 / 1000 > now.timeIntervalSince1970 } != false
  }
  private static var forgottenAfter: TimeInterval { 14 * 86_400 }
  /// An active key that nobody has used for two weeks is a candidate for revocation.
  func isForgotten(at now: Date) -> Bool {
    let last = Date(timeIntervalSince1970: (life.lastUsed ?? life.created) / 1000)
    return isActive(at: now) && now.timeIntervalSince(last) > Self.forgottenAfter
  }
  func lastUse(now: Date) -> String {
    guard let lastUsed = life.lastUsed else { return "never used" }
    let ago = Clock.ago(Date(timeIntervalSince1970: lastUsed / 1000), now: now)
    return ago == "now" ? "used just now" : "used \(ago) ago"
  }
  func end(now: Date) -> String {
    func date(_ value: Double) -> String { Clock.stamp(Date(timeIntervalSince1970: value / 1000)) }
    if let revoked = life.revoked { return "revoked \(date(revoked))" }
    guard let expires = life.expires else { return "no end date" }
    return "\(isActive(at: now) ? "until" : "ended") \(date(expires))"
  }
}

enum Usage {
  static func text(_ used: Double, of limit: Double?) -> String {
    limit.map { "\(Int(used).formatted()) of \(Int($0).formatted())" } ?? "\(Int(used).formatted()), no limit"
  }
}

extension ChatKey: Lasting {
  var life: KeyLife {
    KeyLife(created: Double(createdAt), lastUsed: lastUsedAt.map(Double.init), expires: expiresAt.map(Double.init), revoked: revokedAt.map(Double.init))
  }
  /// One chat by its name, several by their number.
  var reach: String {
    guard let chats else { return "all chats" }
    return chats.count == 1 ? chats[0].title : Words.count(Int64(chats.count), "chat")
  }
}

extension API.KeysUpdateInput {
  /// Whether the key can write more without asking after this change: by its setting, in more chats, longer or more times.
  /// A key that the app does not know counts as one that gets more.
  func freesWriting(of key: ChatKey?, now: Date = .now) -> Bool {
    guard let key else { return writing != .deny && writing != .ask }
    guard (writing ?? key.writing) == .allow else { return false }
    return key.writing != .allow || opensMore(than: key.chats) || Self.raises(maxWrites, over: key.maxWrites)
      || Self.raises(durationMinutes.map { $0.map { Int64(now.timeIntervalSince1970 * 1000) + $0 * 60_000 } }, over: key.expiresAt)
  }
  private func opensMore(than opened: [API.ChatKeyChat]?) -> Bool {
    guard let chats, let opened else { return false }
    guard let chats else { return true }
    let ids = Set(opened.map(\.id))
    return !chats.allSatisfy { if case .string(let id) = $0 { ids.contains(id) } else { false } }
  }
  /// `nil` inside is no limit.
  private static func raises(_ next: Int64??, over current: Int64?) -> Bool {
    guard let next, let current else { return false }
    return next.map { $0 > current } ?? true
  }
}

extension API.Writing {
  static let choices: [(API.Writing, String)] = [(.deny, "Not allowed"), (.ask, "Ask me each time"), (.allow, "Allowed")]
  var facts: String {
    switch self {
    case .deny: "reads only"
    case .ask: "asks before writing"
    case .allow: "writes without asking"
    case .unrecognized(let value): value
    }
  }
}

extension Approval {
  var batchItems: [API.ApprovalItem] { items ?? [] }
  var isBatch: Bool { batchItems.count > 1 }
  var sharedBatchText: String? {
    guard batchItems.count > 1, let first = batchItems.first?.message else { return nil }
    return batchItems.allSatisfy { $0.message == first } ? first : nil
  }
  var hasNewContacts: Bool {
    outsideAllowlist == true || batchItems.contains { $0.outsideAllowlist }
  }
  var recipientSummary: String {
    guard isBatch else { return chat.title }
    let shown = batchItems.prefix(2).map(\.chat.title)
    let more = batchItems.count - shown.count
    return more > 0 ? "\(shown.joined(separator: ", ")), +\(more) more" : shown.joined(separator: ", ")
  }
  var callerSummary: String {
    if let caller {
      let parts = [caller.agent, caller.project, caller.session].compactMap { $0 }.filter { !$0.isEmpty }
      if !parts.isEmpty { return parts.joined(separator: " · ") }
    }
    return key.name
  }
  var purposeText: String? { fields.first { $0.name == "purpose" }?.value }
  var title: String {
    if operation == "sendMessages", !batchItems.isEmpty {
      return batchItems.count == 1 ? "Send message" : "Send \(batchItems.count) messages"
    }
    if operation == "pinMessage", fields.contains(where: { $0.name == "pinned" && $0.value == "false" }) { return "Unpin message" }
    return (Verb.known[operation] ?? Verb.named(operation)).attempt
  }
  private static let texts: Set<String> = ["message", "text", "question"]
  /// What people in the chat will read.
  var text: String? { fields.first { Self.texts.contains($0.name) }?.value }
  /// What the system asks the owner. The text is in it, because a program outside can bring this question too.
  var question: String {
    if isBatch {
      if let shared = sharedBatchText {
        let words = shared.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let part = words.count > 120 ? words.prefix(120) + "…" : words[...]
        return "allow sending to \(batchItems.count) chats (\(recipientSummary)): \(part)"
      }
      return "allow sending \(batchItems.count) messages (\(recipientSummary))"
    }
    let told = batchItems.first?.message ?? text ?? messages.first?.text ?? ""
    let words = told.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let part = words.count > 120 ? words.prefix(120) + "…" : words[...]
    return "allow “\(title)” in \(chat.title)" + (part.isEmpty ? "" : ": \(part)")
  }
  /// Everything else that the call has, so the owner allows nothing unseen.
  var details: [API.ApprovalField] {
    fields.filter {
      $0.name != "purpose" && (!Self.texts.contains($0.name) && $0.name != "messageIds" && $0.name != "messageId" || hidden($0))
    }
  }
  /// The IDs of messages without a preview must stay visible.
  private func hidden(_ field: API.ApprovalField) -> Bool {
    guard field.name.hasPrefix("messageId") else { return false }
    let ids = field.value.split { !$0.isNumber }.compactMap { Int64($0) }
    return !Set(ids).isSubset(of: messages.map(\.id))
  }
  static func value(_ field: API.ApprovalField) -> String { ["true": "Yes", "false": "No"][field.value] ?? field.value }
  static func label(_ field: String) -> String {
    let words = Verb.named(field).done
    return words == "Parse mode" ? "Format" : words
  }
}
