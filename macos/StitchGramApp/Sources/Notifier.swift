import Foundation

extension StitchNotice {
  init(id: String, title: String, body: String, section: Section = .activity, entry: Int64? = nil) {
    self.init(id: id, title: title, body: body, place: ["section": section.rawValue, "entry": entry.map(String.init)].compactMapValues { $0 })
  }
}

/// Tells the owner about each new write that waits. One key has one notice, so a busy agent does not fill the screen.
struct RequestWatch {
  private var seen: Set<String> = []

  /// `ended` names the notices of keys that no longer wait.
  mutating func take(_ requests: [Approval]) -> (new: [StitchNotice], ended: [String]) {
    let waiting = Dictionary(grouping: requests, by: \.key.id)
    let known = Dictionary(grouping: seen) { String($0.split(separator: "|")[0]) }
    let new = waiting.values.compactMap { requests -> StitchNotice? in
      guard requests.contains(where: { !seen.contains(Self.mark($0)) }), let first = requests.first else { return nil }
      let body = requests.count == 1
        ? "\(first.title) · \(first.recipientSummary)"
        : "\(requests.count) writes wait for your decision"
      return StitchNotice(id: Self.notice(first.key.id), title: "\(first.callerSummary) asks to write", body: body, section: .access)
    }
    seen = Set(requests.map(Self.mark))
    return (new.sorted { $0.id < $1.id }, known.keys.filter { waiting[$0] == nil }.map(Self.notice).sorted())
  }
  private static func mark(_ request: Approval) -> String { "\(request.key.id)|\(request.id)" }
  private static func notice(_ key: String) -> String { "request|\(key)" }
}

/// Finds the records that the owner must see. Ordinary calls stay silent.
struct ProblemWatch {
  private var seen: Set<Int64>?
  private var shown: [String: (at: Date, missed: Int)] = [:]
  /// A script that repeats a refused call must not send a notification for each one.
  private static let pause: TimeInterval = 60

  /// No caller is left out by its own description: any program can say that it is the app.
  private static func matters(_ entry: Entry) -> Bool {
    (entry.outcome == .refused && !entry.asked) || (entry.outcome == .unknown && entry.changes)
  }

  mutating func take(_ entries: [Entry], now: Date = .now) -> [StitchNotice] {
    let problems = entries.filter(Self.matters).sorted { $0.id < $1.id }
    // Problems from before the app started are already in the journal.
    guard let known = seen else {
      seen = Set(problems.map(\.id))
      return []
    }
    seen = known.union(problems.map(\.id))
    var notices: [String: (entry: Int64, notice: StitchNotice)] = [:]
    for entry in problems where !known.contains(entry.id) {
      let key = [entry.caller, entry.outcome.rawValue, entry.code ?? ""].joined(separator: "|")
      var state = shown[key] ?? (at: .distantPast, missed: 0)
      state.missed += 1
      if notices[key] != nil || now.timeIntervalSince(state.at) >= Self.pause {
        notices[key] = (entry.id, Self.notice(entry, key: key, count: state.missed))
        state.at = now
      }
      shown[key] = state
    }
    for key in notices.keys { shown[key]?.missed = 0 }
    return notices.values.sorted { $0.entry < $1.entry }.map(\.notice)
  }

  private static func notice(_ entry: Entry, key: String, count: Int) -> StitchNotice {
    let action = [entry.title, entry.place].compactMap { $0 }.joined(separator: " · ")
    let repeated = count > 1 ? " (\(count) times)" : ""
    let title = entry.outcome == .refused ? "\(entry.caller) was refused\(repeated)" : "Not confirmed: \(action)\(repeated)"
    let first = entry.outcome == .refused ? action : entry.caller
    return StitchNotice(id: key, title: title, body: [first, entry.problem].compactMap { $0 }.joined(separator: "\n"), entry: entry.id)
  }
}

/// Decides what the owner is told about the service.
@MainActor
final class Notifier {
  private static let connection = "connection"

  let notifications = StitchNotifications()
  private var watch = ProblemWatch()
  private var requests = RequestWatch()
  private var profile: String?
  private var wasConnected = false

  func follow(_ store: ServiceStore) {
    if store.profile?.name != profile {
      profile = store.profile?.name
      watch = ProblemWatch()
      review([])
      wasConnected = false
      notifications.withdraw([Self.connection])
    }
    if store.connected { watch.take(store.recent).forEach(notifications.post) }
    if store.telegramConnected {
      wasConnected = true
      notifications.withdraw([Self.connection])
    } else if wasConnected, !store.isSilenceExpected {
      notifications.post(Self.connection, after: .seconds(30)) { [weak store] in
        guard let store, !store.telegramConnected, !store.isSilenceExpected else { return nil }
        let problem = store.problem
        return StitchNotice(id: Self.connection, title: problem?.title ?? "Telegram is not connected",
                            body: problem?.advice ?? "The service keeps trying. Agents cannot read or send messages now.", section: .service)
      }
    }
  }
  func review(_ waiting: [Approval]) {
    let (new, ended) = requests.take(waiting)
    notifications.withdraw(ended)
    new.forEach(notifications.post)
  }
}
