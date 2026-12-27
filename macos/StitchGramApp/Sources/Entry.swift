import Foundation

typealias Entry = API.ActivityEntry
typealias Overview = API.ActivityOverview
typealias Outcome = API.Outcome

extension Entry: StitchRecord {
  nonisolated var isRunning: Bool { outcome == .running }
}

extension Outcome {
  var isProblem: Bool { self == .refused || self == .failed || self == .unknown }
  var title: String {
    switch self {
    case .running: "Running"
    case .succeeded: "Done"
    case .refused: "Refused"
    case .failed: "Failed"
    case .unknown: "Unconfirmed"
    // A newer service can report a result that this version of the app does not know.
    case .unrecognized(let value): value.capitalized
    }
  }
}

/// How an operation reads in a list: what happened, or what was attempted.
struct Verb {
  let done: String
  let attempt: String
  let symbol: String

  init(_ done: String, _ attempt: String, _ symbol: String) {
    self.done = done
    self.attempt = attempt
    self.symbol = symbol
  }

  static let known: [String: Verb] = [
    "sendMessage": Verb("Sent message", "Send message", "paperplane.fill"),
    "sendMessages": Verb("Sent messages", "Send messages", "paperplane.fill"),
    "editMessage": Verb("Edited message", "Edit message", "pencil"),
    "deleteMessages": Verb("Deleted messages", "Delete messages", "trash.fill"),
    "forwardMessages": Verb("Forwarded messages", "Forward messages", "arrowshape.turn.up.right.fill"),
    "pinMessage": Verb("Pinned message", "Pin message", "pin.fill"),
    "clickButton": Verb("Pressed button", "Press button", "hand.tap.fill"),
    "sendFile": Verb("Sent file", "Send file", "doc.fill"),
    "sendAlbum": Verb("Sent album", "Send album", "photo.on.rectangle.angled"),
    "sendFolder": Verb("Sent folder", "Send folder", "folder.fill"),
    "editFolder": Verb("Edited folder", "Edit folder", "folder.badge.gearshape"),
    "savePost": Verb("Saved post", "Save post", "square.and.arrow.down.fill"),
    "copyChannel": Verb("Copied channel", "Copy channel", "doc.on.doc.fill"),
    "sendPoll": Verb("Sent poll", "Send poll", "chart.bar.fill"),
    "saveDraft": Verb("Saved draft", "Save draft", "square.and.pencil"),
    "deleteScheduled": Verb("Cancelled scheduled messages", "Cancel scheduled messages", "calendar.badge.minus"),
    "react": Verb("Changed reaction", "Change reaction", "face.smiling.inverse"),
    "createChat": Verb("Created chat", "Create chat", "plus.bubble.fill"),
    "updateChat": Verb("Changed chat", "Change chat", "character.cursor.ibeam"),
    "updateDialog": Verb("Changed chat list", "Change chat list", "tray.full.fill"),
    "joinChat": Verb("Joined chat", "Join chat", "person.badge.plus"),
    "leaveChat": Verb("Left chat", "Leave chat", "rectangle.portrait.and.arrow.right"),
    "setMember": Verb("Changed member", "Change member", "person.2.badge.gearshape.fill"),
    "setMember.add": Verb("Added member", "Add member", "person.badge.plus"),
    "setMember.remove": Verb("Removed member", "Remove member", "person.badge.minus"),
    "setMember.ban": Verb("Banned member", "Ban member", "person.slash.fill"),
    "setMember.unban": Verb("Unbanned member", "Unban member", "person.fill.checkmark"),
    "setMember.promote": Verb("Promoted member", "Promote member", "person.badge.shield.checkmark.fill"),
    "setMember.demote": Verb("Demoted member", "Demote member", "person.fill"),
    "createInviteLink": Verb("Created invite link", "Create invite link", "link.badge.plus"),
    "callApi": Verb("Called Telegram API", "Call Telegram API", "terminal.fill"),
    "setChatPhoto": Verb("Changed chat photo", "Change chat photo", "photo.fill"),
    "markRead": Verb("Marked as read", "Mark as read", "envelope.open.fill"),
    "getMessages": Verb("Read messages", "Read messages", "text.bubble"),
    "iterMessages": Verb("Read history", "Read history", "text.bubble"),
    "searchGlobal": Verb("Searched Telegram", "Search Telegram", "magnifyingglass"),
    "iterDialogs": Verb("Listed chats", "List chats", "list.bullet"),
    "unreadDialogs": Verb("Checked unread chats", "Check unread chats", "envelope.badge"),
    "waitForMessage": Verb("Waited for message", "Wait for message", "hourglass"),
    "listScheduled": Verb("Read scheduled messages", "Read scheduled messages", "calendar"),
    "getMe": Verb("Checked account", "Check account", "person.crop.circle"),
    "getChat": Verb("Read chat details", "Read chat details", "info.circle"),
    "findChats": Verb("Searched for chats", "Search for chats", "magnifyingglass"),
    "listContacts": Verb("Listed contacts", "List contacts", "person.2"),
    "listMembers": Verb("Listed members", "List members", "person.3"),
    "listTopics": Verb("Listed topics", "List topics", "number"),
    "readApi": Verb("Read from Telegram API", "Read from Telegram API", "terminal"),
    "getButtons": Verb("Read buttons", "Read buttons", "rectangle.grid.1x2"),
    "saveHistory": Verb("Saved history", "Save history", "tray.and.arrow.down.fill"),
    "transcribeMessages": Verb("Transcribed messages", "Transcribe messages", "waveform"),
    "downloadMedia": Verb("Downloaded media", "Download media", "arrow.down.circle.fill"),
    "downloadProfilePhoto": Verb("Downloaded profile photo", "Download profile photo", "person.crop.circle"),
    "archiveChannel": Verb("Archived channel", "Archive channel", "archivebox.fill"),
    "archiveComments": Verb("Archived comments", "Archive comments", "archivebox.fill"),
    "transcribeArchive": Verb("Transcribed archive", "Transcribe archive", "waveform"),
    "refreshArchive": Verb("Updated archive", "Update archive", "arrow.triangle.2.circlepath"),
    "verifyArchive": Verb("Verified archive", "Verify archive", "checkmark.seal"),
    "scrapeChannel": Verb("Collected channel", "Collect channel", "tray.and.arrow.down.fill"),
    "syncMeta": Verb("Synced post data", "Sync post data", "arrow.triangle.2.circlepath"),
    "eventsStatus": Verb("Checked event delivery", "Check event delivery", "bell"),
    "eventsFlush": Verb("Delivered events", "Deliver events", "bell.fill"),
    "testAdmin.issue": Verb("Granted bot access", "Grant bot access", "key.fill"),
    "testAdmin.update": Verb("Changed bot access", "Change bot access", "key.horizontal.fill"),
    "testAdmin.revoke": Verb("Revoked bot access", "Revoke bot access", "key.slash"),
    "testAdmin.grants": Verb("Listed bot access", "List bot access", "key"),
    "testAdmin.audit": Verb("Reviewed bot access", "Review bot access", "key"),
    "keys.issue": Verb("Created a key for chats", "Create a key for chats", "key.fill"),
    "keys.update": Verb("Changed a key for chats", "Change a key for chats", "key.horizontal.fill"),
    "keys.revoke": Verb("Revoked a key for chats", "Revoke a key for chats", "key.slash"),
    "keys.decide": Verb("Decided about a write", "Decide about a write", "hand.raised.fill"),
    "keys.list": Verb("Listed keys for chats", "List keys for chats", "key"),
    "keys.approvals": Verb("Listed waiting writes", "List waiting writes", "hand.raised"),
    "key.status": Verb("Checked own access", "Check own access", "key"),
    "key.withdraw": Verb("Took back a waiting write", "Take back a waiting write", "arrow.uturn.backward"),
    "key.approval": Verb("Waited for your decision", "Wait for your decision", "hourglass"),
    "recipients.add": Verb("Allowed direct messages", "Allow direct messages", "person.badge.plus"),
    "recipients.note": Verb("Changed a note", "Change a note", "square.and.pencil"),
    "recipients.remove": Verb("Stopped direct messages", "Stop direct messages", "person.badge.minus"),
    "test.status": Verb("Checked own access", "Check own access", "key"),
    "test.receipt": Verb("Checked action result", "Check action result", "checklist"),
    "test.run.history": Verb("Read bot chat", "Read bot chat", "text.bubble"),
    "test.run.message": Verb("Read bot message", "Read bot message", "text.bubble"),
    "test.run.media": Verb("Downloaded bot media", "Download bot media", "arrow.down.circle.fill"),
    "test.run.send": Verb("Wrote to bot", "Write to bot", "paperplane.fill"),
    "test.run.click": Verb("Pressed bot button", "Press bot button", "hand.tap.fill"),
    "test.run.upload": Verb("Uploaded to bot", "Upload to bot", "arrow.up.circle.fill"),
  ]

  /// A service newer than the app can report an operation that the app does not know.
  static func named(_ operation: String) -> Verb {
    var words = ""
    for character in operation {
      if character.isUppercase { words += " " }
      words += character.lowercased()
    }
    let title = words.prefix(1).uppercased() + words.dropFirst()
    return Verb(title, title, "circle.grid.2x1")
  }
}

extension Entry {
  var changes: Bool { kind != .read }
  /// The chat whose photo stands for the record. Without an account nobody knows who "me" is.
  var pictured: String? { target == "me" && account == nil ? nil : target }
  var date: Date { Date(timeIntervalSince1970: Double(at) / 1000) }

  var verb: Verb {
    guard service == .account else {
      let key = ([service.rawValue, operation] + (action.map { [$0] } ?? [])).joined(separator: ".")
      return Verb.known[key] ?? Verb.named(action ?? operation)
    }
    let verb = Verb.known[operation] ?? Verb.named(operation)
    guard let action else { return verb }
    // A direct API call is named by its method, such as messages.SendVote.
    return Verb.known["\(operation).\(action)"] ?? Verb("Called \(action)", "Call \(action)", verb.symbol)
  }
  var title: String { outcome == .succeeded ? verb.done : verb.attempt }
  /// The service refused the call for now and asked the owner. Nothing is wrong with it.
  var asked: Bool { outcome == .refused && code == "APPROVAL_REQUIRED" }
  var isProblem: Bool { outcome.isProblem && !asked }
  /// The service had no free place for the call. This says nothing about access.
  var busy: Bool { outcome == .refused && code == "APPLICATION_NOT_ACCEPTING" }
  var status: String { asked ? "Asked you" : busy ? "Busy" : outcome.title }
  var place: String? { targetTitle ?? target }

  /// Where the call came from, without the machine's own address.
  var source: String {
    if let origin { return Self.shortPath(origin) }
    if let mcpClient { return mcpClient }
    return address.map { $0 == "127.0.0.1" || $0 == "::1" ? "This computer" : $0 } ?? "—"
  }
  /// The agent runtime that the caller named.
  var agent: String? { client?.harness ?? mcpClient }

  /// "Host:/work/shop" becomes "Host · shop".
  static func shortPath(_ origin: String) -> String {
    guard let slash = origin.firstIndex(of: "/") else { return origin }
    let host = origin[..<slash].split(separator: ":").joined(separator: ":")
    let folder = origin[slash...].split(separator: "/").last.map(String.init) ?? "/"
    return host.isEmpty ? folder : "\(host) · \(folder)"
  }

  var problem: String? {
    outcome.isProblem ? code.flatMap(Self.explain) : nil
  }
  static func explain(_ code: String) -> String? {
    let known: [String: String] = [
      "APPROVAL_REQUIRED": "This key asks before it writes. The request is in Access while it waits for you.",
      "APPLICATION_NOT_ACCEPTING": "The service was busy with other calls or was stopping. Nothing was sent to Telegram, so the call can be repeated.",
      "TELEGRAM_UNAVAILABLE": "There was no connection to Telegram. Nothing was sent.",
      "TELEGRAM_RETRY_AFTER": "Telegram asked to wait before the next call of this kind.",
      "REQUEST_ABORTED": "The caller stopped waiting for the answer.",
      "REQUEST_TIMEOUT": "The answer took too long.",
      "BUTTON_CHANGED": "The button changed after the caller had read it.",
      "APPROVALS_FULL": "Too many writes of this key already wait for you.",
      "APPROVAL_CLOSED": "This request was already decided or has ended.",
      "KEY_CHAT_CLOSED": "The key does not open this chat.",
      "KEY_OPERATION_CLOSED": "Keys for chosen chats cannot use this operation.",
      "KEY_FIELD_CLOSED": "Keys for chosen chats cannot use one of the options in this call.",
      "KEY_READ_ONLY": "The key allows reading only.",
      "KEY_LIMIT_REACHED": "The key has no calls of this kind left.",
      "KEY_EXPIRED": "The key has reached its end date.",
      "KEY_REVOKED": "The key was revoked.",
      "SERVICE_CHAT_CLOSED": "This is Telegram’s chat with sign-in codes. Read it in Telegram itself.",
      "CHAT_UNKNOWN": "The account cannot find one of the chats.",
      "MESSAGE_NOT_FOUND": "The message is not in this chat.",
      "UNAUTHORIZED": "The key was missing or wrong.",
      "FORBIDDEN": "This key does not allow the operation.",
      "VALIDATION_ERROR": "The request had invalid fields.",
      "TELEGRAM_WRITE_REFUSED": "Telegram refused this change.",
      "TELEGRAM_READ_REFUSED": "Telegram does not show this to the account.",
      "RECIPIENT_NOT_ALLOWED": "This person is not in the list of people who can get messages.",
      "REQUEST_REFUSED": "The service does not make this request.",
      "TELEGRAM_WRITE_OUTCOME_UNKNOWN": "Telegram did not confirm the change. Check the chat before you repeat it.",
      "PROCESS_INTERRUPTED": "The service stopped during this call. Check the chat before you repeat it.",
      "WRITES_DISABLED": "The key allows reading only.",
      "QUOTA_EXHAUSTED": "The key has no calls of this kind left.",
      "GRANT_EXPIRED": "The key has reached its end date.",
      "GRANT_REVOKED": "The key was revoked.",
      "BOT_ALREADY_LEASED": "This bot already has an active key.",
      "OWNER_APP_REQUIRED": "Only the installed app on the service’s Mac can do this.",
      "RECIPIENT_UNKNOWN": "The account does not know this person.",
      "INTERNAL_ERROR": "The service failed. The cause is in its log.",
    ]
    return known[code]
  }
}

enum Clock {
  private static let time: DateFormatter = formatter("jmm")
  private static let day: DateFormatter = formatter("dMMMjmm")
  private static let full: DateFormatter = {
    let value = DateFormatter()
    value.dateStyle = .long
    value.timeStyle = .medium
    return value
  }()
  private static func formatter(_ template: String) -> DateFormatter {
    let value = DateFormatter()
    value.setLocalizedDateFormatFromTemplate(template)
    return value
  }

  static func stamp(_ date: Date, calendar: Calendar = .current) -> String {
    calendar.isDateInToday(date) ? time.string(from: date) : day.string(from: date)
  }
  static func exact(_ date: Date) -> String { full.string(from: date) }

  static func ago(_ date: Date, now: Date) -> String {
    let seconds = max(0, now.timeIntervalSince(date))
    if seconds < 60 { return "now" }
    if seconds < 3600 { return "\(Int(seconds / 60))m" }
    if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
    return "\(Int(seconds / 86_400))d"
  }
  static func duration(_ milliseconds: Int64) -> String {
    milliseconds < 1000 ? "\(milliseconds) ms"
      : String(format: "%.1f s", locale: .current, Double(milliseconds) / 1000)
  }
}

/// Repeated reads take one line in the panel. A change always has its own line.
struct EntryGroup: Identifiable {
  let entry: Entry
  var count = 1
  var id: Int64 { entry.id }

  static func collapse(_ entries: [Entry]) -> [EntryGroup] {
    var groups: [EntryGroup] = []
    for entry in entries {
      if let last = groups.last?.entry, !entry.changes, !last.changes, last.caller == entry.caller, last.account == entry.account,
         last.operation == entry.operation, last.action == entry.action, last.target == entry.target,
         last.outcome == entry.outcome {
        groups[groups.count - 1].count += 1
      } else {
        groups.append(EntryGroup(entry: entry))
      }
    }
    return groups
  }
}
