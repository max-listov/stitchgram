import AppKit

/// Links that open a chat in the Telegram app.
enum TelegramLink {
  /// "@name", "name" and "https://t.me/name/5" give "name".
  static func username(_ target: String) -> String? {
    let name = target.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacing(/^(https?:\/\/)?(www\.)?t\.me\//.ignoresCase(), with: "").replacing(/^@/, with: "")
      .split(separator: "/", omittingEmptySubsequences: false).first.map(String.init) ?? ""
    return name.wholeMatch(of: /[A-Za-z][A-Za-z0-9_]{3,31}/) == nil ? nil : name
  }
  static func opens(_ target: String) -> Bool { target == "me" || url(target, username: nil) != nil }

  /// Telegram has no link to a small group, and a private channel opens at its last message.
  static func url(_ target: String, username known: String?) -> URL? {
    if let name = known ?? username(target) { return URL(string: "tg://resolve?domain=\(name)") }
    if target.wholeMatch(of: /[1-9][0-9]*/) != nil { return URL(string: "tg://openmessage?user_id=\(target)") }
    if let channel = target.wholeMatch(of: /-100([0-9]+)/)?.1 {
      return URL(string: "tg://privatepost?channel=\(channel)&post=999999999")
    }
    return nil
  }
}

extension ServiceStore {
  /// `account` is the service's name for the account whose chat it is.
  func openChat(_ target: String, account name: String? = nil) {
    Task {
      let account = overview?.accounts.first { $0.account == name ?? Self.mainAccount }?.profile
      let id = target == "me" ? account?.id ?? target : target
      var username = id == account?.id ? account?.username : nil
      if username == nil, TelegramLink.username(id) == nil {
        username = try? await peers(id, of: name ?? Self.mainAccount).first { $0.id == id }?.username
      }
      guard let link = TelegramLink.url(id, username: username) else { return NSSound.beep() }
      if NSWorkspace.shared.urlForApplication(toOpen: link) != nil {
        NSWorkspace.shared.open(link)
      } else if let name = username ?? TelegramLink.username(id), let page = URL(string: "https://t.me/\(name)") {
        NSWorkspace.shared.open(page)
      } else {
        NSSound.beep()
      }
    }
  }
}
