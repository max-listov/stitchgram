import AppKit
import Observation
import UserNotifications

struct Notice: Equatable {
  let id: String
  let title: String
  let body: String
  var section = Section.activity
  var entry: Int64?
}

/// Tells the owner about each new write that waits. One key has one notice, so a busy agent does not fill the screen.
struct RequestWatch {
  private var seen: Set<String> = []

  /// `ended` names the notices of keys that no longer wait.
  mutating func take(_ requests: [Approval]) -> (new: [Notice], ended: [String]) {
    let waiting = Dictionary(grouping: requests, by: \.key.id)
    let known = Dictionary(grouping: seen) { String($0.split(separator: "|")[0]) }
    let new = waiting.values.compactMap { requests -> Notice? in
      guard requests.contains(where: { !seen.contains(Self.mark($0)) }), let first = requests.first else { return nil }
      let body = requests.count == 1 ? "\(first.title) · \(first.chat.title)" : "\(requests.count) writes wait for your decision"
      return Notice(id: Self.notice(first.key.id), title: "\(first.key.name) asks to write", body: body, section: .access)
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

  mutating func take(_ entries: [Entry], now: Date = .now) -> [Notice] {
    let problems = entries.filter(Self.matters).sorted { $0.id < $1.id }
    // Problems from before the app started are already in the journal.
    guard let known = seen else {
      seen = Set(problems.map(\.id))
      return []
    }
    seen = known.union(problems.map(\.id))
    var notices: [String: Notice] = [:]
    for entry in problems where !known.contains(entry.id) {
      let key = [entry.caller, entry.outcome.rawValue, entry.code ?? ""].joined(separator: "|")
      var state = shown[key] ?? (at: .distantPast, missed: 0)
      state.missed += 1
      if notices[key] != nil || now.timeIntervalSince(state.at) >= Self.pause {
        notices[key] = Self.notice(entry, key: key, count: state.missed)
        state.at = now
      }
      shown[key] = state
    }
    for key in notices.keys { shown[key]?.missed = 0 }
    return notices.values.sorted { ($0.entry ?? 0) < ($1.entry ?? 0) }
  }

  private static func notice(_ entry: Entry, key: String, count: Int) -> Notice {
    let action = [entry.title, entry.place].compactMap { $0 }.joined(separator: " · ")
    let repeated = count > 1 ? " (\(count) times)" : ""
    let title = entry.outcome == .refused ? "\(entry.caller) was refused\(repeated)" : "Not confirmed: \(action)\(repeated)"
    let first = entry.outcome == .refused ? action : entry.caller
    return Notice(id: key, title: title, body: [first, entry.problem].compactMap { $0 }.joined(separator: "\n"), entry: entry.id)
  }
}

/// Sends problems to Notification Center.
@MainActor @Observable
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
  private static let setting = "notifications"
  private static let connection = "connection"
  private static let patience: Duration = .seconds(30)

  private(set) var isOn = UserDefaults.standard.object(forKey: setting) as? Bool ?? true
  /// macOS has its own switch for each app.
  private(set) var isBlocked = false
  @ObservationIgnored private var center: UNUserNotificationCenter?
  @ObservationIgnored private var open: ((Section, Int64?) -> Void)?
  @ObservationIgnored private var watch = ProblemWatch()
  @ObservationIgnored private var requests = RequestWatch()
  @ObservationIgnored private var profile: String?
  @ObservationIgnored private var wasConnected = false
  @ObservationIgnored private var waiting: Task<Void, Never>?

  /// Only a real app bundle can use Notification Center.
  func start(open: @escaping (Section, Int64?) -> Void) {
    self.open = open
    center = .current()
    center?.delegate = self
    if isOn { ask() }
  }
  func set(_ on: Bool) {
    isOn = on
    UserDefaults.standard.set(on, forKey: Self.setting)
    if on { ask() } else { center?.removeAllDeliveredNotifications() }
  }
  func refresh() {
    guard let center else { return }
    Task { isBlocked = await center.notificationSettings().authorizationStatus == .denied }
  }
  private func ask() {
    guard let center else { return }
    Task {
      _ = try? await center.requestAuthorization(options: [.alert, .sound])
      refresh()
    }
  }
  static func openSettings() {
    let id = Bundle.main.bundleIdentifier ?? ""
    URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)").map { _ = NSWorkspace.shared.open($0) }
  }

  func follow(_ store: ServiceStore) {
    if store.profile?.name != profile {
      profile = store.profile?.name
      watch = ProblemWatch()
      review([])
      wasConnected = false
      settle()
    }
    if store.connected { watch.take(store.recent).forEach(post) }
    if store.telegramConnected {
      wasConnected = true
      settle()
    } else if wasConnected, waiting == nil, !store.stoppedByOwner {
      // A short break and a restart repair themselves. The pause does not run while the Mac sleeps.
      waiting = Task {
        try? await Task.sleep(for: Self.patience, clock: .suspending)
        guard !Task.isCancelled, !store.telegramConnected, !store.stoppedByOwner else { return }
        let problem = store.problem
        post(Notice(id: Self.connection, title: problem?.title ?? "Telegram is not connected",
                    body: problem?.advice ?? "The service keeps trying. Agents cannot read or send messages now.", section: .service))
      }
    }
  }
  func review(_ waiting: [Approval]) {
    let (new, ended) = requests.take(waiting)
    center?.removeDeliveredNotifications(withIdentifiers: ended)
    new.forEach(post)
  }
  private func settle() {
    waiting?.cancel()
    waiting = nil
    center?.removeDeliveredNotifications(withIdentifiers: [Self.connection])
  }

  private func post(_ notice: Notice) {
    guard isOn, let center else { return }
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.sound = .default
    content.userInfo = ["section": notice.section.rawValue]
    if let entry = notice.entry { content.userInfo["entry"] = NSNumber(value: entry) }
    center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
    -> UNNotificationPresentationOptions { [.banner, .list, .sound] }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let info = response.notification.request.content.userInfo
    let entry = (info["entry"] as? NSNumber)?.int64Value
    let section = (info["section"] as? String).flatMap(Section.init(rawValue:)) ?? .activity
    await MainActor.run { open?(section, entry) }
  }
}
