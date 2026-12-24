import AppKit
import ServiceManagement
import SwiftUI

/// Checks without a test framework, so a build needs only the Swift compiler.
@main
enum Checks {
  nonisolated(unsafe) static var failures = 0
  static func expect(_ condition: Bool, _ message: String, line: Int = #line) {
    guard !condition else { return }
    failures += 1
    print("FAIL line \(line): \(message)")
  }

  static func entry(_ id: Int, _ over: [String: Any] = [:]) throws -> Entry {
    var value: [String: Any] = [
      "account": "main", "id": id, "at": 1_700_000_000_000 + id, "durationMs": 5, "service": "account", "operation": "iterMessages",
      "action": NSNull(), "kind": "read", "outcome": "succeeded", "code": NSNull(), "caller": "desk:runner",
      "origin": "Workstation:/work/shop", "transport": "http", "principal": "operator", "grant": NSNull(), "key": NSNull(),
      "target": "a", "targetTitle": NSNull(), "items": NSNull(), "client": NSNull(), "process": NSNull(),
      "mcpClient": NSNull(), "address": NSNull(),
    ]
    value.merge(over) { $1 }
    return try JSONDecoder().decode(Entry.self, from: JSONSerialization.data(withJSONObject: value))
  }

  /// Stands for the person at the Mac. No check opens the system window.
  @MainActor final class Owner {
    var present = true
    private(set) var asked: [String] = []
    /// Runs while the window would be open.
    var meanwhile: (() async -> Void)?
    func pass(_ reason: String) async -> Bool {
      asked.append(reason)
      let work = meanwhile
      meanwhile = nil
      await work?()
      return present
    }
  }

  @MainActor static func main() async throws {
    // A run that is stopped from outside still shows what it has found.
    setvbuf(stdout, nil, _IOLBF, 0)
    try text()
    try lists()
    try clearing()
    try profiles()
    problems()
    try notices()
    try requests()
    try access()
    try freedom()
    links()
    panel()
    try login()
    agents()
    await photos()
    try await tool()
    try await service()
    await signIn()
    print(failures == 0 ? "All app checks passed" : "\(failures) app checks failed")
    exit(failures == 0 ? 0 : 1)
  }

  static func text() throws {
    let sent = ["operation": "sendMessage", "kind": "effect"]
    expect(try entry(1, sent).title == "Sent message", "a finished change is in the past tense")
    let refused = try entry(1, sent.merging(["outcome": "refused", "code": "WRITES_DISABLED"]) { $1 })
    expect(refused.title == "Send message", "a refused change did not happen")
    expect(refused.problem != nil && refused.outcome.isProblem, "a refusal has a reason")
    let busy = try entry(1, ["outcome": "refused", "code": "APPLICATION_NOT_ACCEPTING"])
    expect(busy.status == "Busy" && busy.problem != nil && refused.status == "Refused", "a busy service does not look like missing access")
    expect(try entry(1, ["operation": "someNewCall"]).title == "Some new call", "an unknown operation is readable")
    let click = try entry(1, ["service": "test", "operation": "run", "action": "click", "kind": "effect"])
    expect(click.title == "Pressed bot button", "a scoped action has its own name")
    expect(try entry(1).source == "Workstation · shop", "the source has a host and a folder")
    expect(Entry.shortPath("/work/shop") == "shop", "a local path has no host")
    expect(Entry.shortPath("192.0.2.4") == "192.0.2.4", "an address stays whole")
    expect(try entry(1, ["origin": NSNull(), "address": "127.0.0.1"]).source == "This computer", "loopback has a name")
    for operation in Verb.known.keys { expect(NSImage(systemSymbolName: Verb.known[operation]!.symbol, accessibilityDescription: nil) != nil, "missing symbol for \(operation)") }
    let now = Date(timeIntervalSince1970: 100_000)
    expect(Clock.ago(now, now: now) == "now" && Clock.ago(now - 119, now: now) == "1m" && Clock.ago(now - 7300, now: now) == "2h", "relative time")
  }

  @MainActor static func photos() async {
    final class Log { var reads: [String] = []; var fail = false }
    let log = Log()
    let png = NSImage(size: NSSize(width: 2, height: 2), flipped: false) { NSColor.red.setFill(); $0.fill(); return true }.tiffRepresentation
    let photos = Photos()
    photos.read = { _, peer in
      log.reads.append(peer)
      if log.fail { throw ServiceProblem.unreachable }
      return peer == "none" ? nil : png
    }
    let settle = { try? await Task.sleep(for: .milliseconds(30)) }
    let start = Date.now
    photos.want(.init(account: "main", peer: "a")); photos.want(.init(account: "main", peer: "a")); photos.want(.init(account: "main", peer: "none"))
    _ = await settle()
    expect(log.reads == ["a", "none"] && photos.images.keys.map(\.peer).sorted() == ["a"], "each peer is asked once")
    log.fail = true
    photos.want(.init(account: "main", peer: "a"), now: start + 7 * 3600)
    _ = await settle()
    expect(log.reads.count == 3 && photos.of(nil).image("a") != nil && photos.of("work").image("a") == nil, "a failure keeps the old photo")
    log.fail = false
    photos.want(.init(account: "main", peer: "late"))
    photos.clear()
    _ = await settle()
    expect(photos.images.isEmpty, "a photo from the previous connection is dropped")
    expect(Monogram(peer: "1", name: "@max").letter == "M" && Monogram(peer: "1", name: "…").letter == "?", "a peer without a photo has a letter")
    expect(Monogram(peer: "512", name: "a") == Monogram(peer: "512", name: "a"), "the colour is stable")
  }

  /// The share of the square that a picture covers. A mark that was not drawn is empty.
  @MainActor static func filled(_ image: NSImage) -> Double {
    guard let picture = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return 0 }
    let bitmap = NSBitmapImageRep(cgImage: picture)
    var covered = 0
    for x in 0..<bitmap.pixelsWide {
      for y in 0..<bitmap.pixelsHigh where bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0 > 0.5 { covered += 1 }
    }
    return Double(covered) / Double(bitmap.pixelsWide * bitmap.pixelsHigh)
  }

  @MainActor static func agents() {
    for (name, mark) in ["Claude Code": "claude", "claude-ai": "claude", "Codex": "codex", "codex-mcp-client": "codex",
                         "Gemini CLI": "gemini", "OpenCode": "opencode", "Cursor": "cursor", "Antigravity": "antigravity"] {
      expect(AgentIcon.mark(name) == mark, "\(name) has its mark")
    }
    expect(AgentIcon.mark("my-claude-wrapper") == nil && AgentIcon.mark("") == nil, "an unknown agent has no mark")
    for name in AgentMarks.all.keys {
      expect(AgentIcon.image(name, size: 24).map(filled) ?? 0 > 0.15, "the \(name) mark is drawn in full")
    }
  }

  static func lists() throws {
    let write: [String: Any] = ["operation": "sendMessage", "kind": "effect"]
    let groups = EntryGroup.collapse([try entry(6), try entry(5), try entry(4, write), try entry(3, write), try entry(2), try entry(1, ["caller": "other"])])
    expect(groups.map(\.count) == [2, 1, 1, 1, 1], "only equal reads are joined")
    let running = try entry(3, ["outcome": "running"])
    let merged = History.merge([try entry(4), try entry(3)], into: [running, try entry(2)])
    expect(merged.map(\.id) == [4, 3, 2], "a merge keeps order and has no duplicates")
    expect(merged[1].outcome == .succeeded, "the newer copy wins")
  }

  static func clearing() throws {
    let refused: [String: Any] = ["outcome": "refused"]
    let running = try entry(3, ["outcome": "running"])
    guard let cleared = Cleared([running, try entry(2, refused), try entry(1)]) else { return expect(false, "a list can be cleared") }
    expect(try cleared.hides(entry(2, refused)) && cleared.hides(entry(1)), "seen records leave the panel")
    expect(try !cleared.hides(running) && !cleared.hides(entry(3, refused)), "a call that ran during Clear still shows its result")
    expect(try !cleared.hides(entry(4)), "a newer record appears")
    expect(try !cleared.hides(entry(1, ["at": 1_800_000_000_000])), "a new journal starts its numbers again and is not hidden")
    expect(Cleared([]) == nil, "an empty list has nothing to clear")
    let name = "StitchGram-Checks"
    guard let defaults = UserDefaults(suiteName: name) else { return expect(false, "settings open") }
    defer { defaults.removePersistentDomain(forName: name) }
    cleared.save("local", to: defaults)
    expect(Cleared.load("local", from: defaults) == cleared && Cleared.load("other", from: defaults) == nil, "each connection has its own Clear")
  }

  static func profiles() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "stitchgram-checks-\(getpid())")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    func write(_ name: String, _ text: String) throws { try Data(text.utf8).write(to: folder.appending(path: name)) }
    try write("alpha.json", #"{"url":"https://service.test","token":"a","timeoutMs":1}"#)
    try write("local.json", #"{"url":"http://127.0.0.1:3033","token":"b","timeoutMs":1}"#)
    try write("runner.json", #"{"url":"http://127.0.0.1:3033","token":"tgt_x","timeoutMs":1}"#)
    try write("reader.json", #"{"url":"http://127.0.0.1:3033","token":"tgk_x","timeoutMs":1}"#)
    try write("broken.json", "{")
    let found = Profile.load(from: folder)
    expect(found.map(\.name) == ["local", "alpha"], "local is first, scoped and broken profiles are skipped")
    expect(found.map(\.isLocal) == [true, false], "only loopback is this Mac")
    func owns(_ profile: Profile?, _ host: String?) -> Bool { LocalService.owns(profile: profile, serviceHost: host, thisHost: "desk") }
    expect(owns(found[0], "desk") && owns(found[0], nil) && owns(nil, nil), "the local service can be managed, also while it is stopped")
    expect(!owns(found[0], "server"), "a tunnel to another computer is not the local service")
    expect(!owns(found[1], "desk") && !owns(found[1], nil), "a remote address is not the local service")
    expect(Profile.load(from: folder.appending(path: "absent")).isEmpty, "a missing folder has no profiles")
  }

  static func problems() {
    expect(ServiceProblem(StitchClientError.http(status: 401)) == .denied, "401 is a key problem")
    expect(ServiceProblem(StitchClientError.http(status: 404)) == .outdated, "404 is an old service")
    expect(ServiceProblem(StitchClientError.interrupted("closed")) == .unreachable, "a closed feed is a stopped service")
    expect(ServiceProblem(URLError(.cannotConnectToHost)) == .unreachable, "a refused connection is a stopped service")
  }

  static func notices() throws {
    let refused: [String: Any] = ["operation": "sendMessage", "kind": "effect", "outcome": "refused", "code": "TELEGRAM_WRITE_REFUSED"]
    let start = Date(timeIntervalSince1970: 1_000)
    var watch = ProblemWatch()
    expect(watch.take([try entry(1, refused)], now: start).isEmpty, "old problems stay silent at the start")
    let calls = [try entry(4), try entry(3, ["outcome": "running"]), try entry(2, ["operation": "sendMessage", "kind": "effect"]), try entry(1, refused)]
    expect(watch.take(calls, now: start).isEmpty, "ordinary calls and known problems stay silent")
    let first = watch.take([try entry(5, refused)] + calls, now: start)
    expect(first.count == 1 && first[0].entry == 5 && first[0].title == "desk:runner was refused", "a refusal is shown once")
    expect(watch.take([try entry(5, refused)] + calls, now: start).isEmpty, "the same record is not shown again")
    expect(watch.take([try entry(7, refused), try entry(6, refused)], now: start + 30).isEmpty, "a repeated refusal waits")
    let later = watch.take([try entry(8, refused)], now: start + 61)
    expect(later.count == 1 && later[0].title.contains("(3 times)") && later[0].id == first[0].id, "the next notice replaces the first and has the count")
    let lost = watch.take([try entry(9, ["operation": "sendFile", "kind": "effect", "outcome": "unknown", "code": "TELEGRAM_WRITE_OUTCOME_UNKNOWN"])], now: start + 62)
    expect(lost.count == 1 && lost[0].title.hasPrefix("Not confirmed"), "an unconfirmed message has its own notice")
    let client: [String: Any] = ["app": "StitchGram", "via": "app", "version": NSNull(), "host": NSNull(), "user": NSNull(), "harness": NSNull(), "session": NSNull(), "cwd": NSNull()]
    expect(watch.take([try entry(10, refused.merging(["client": client, "caller": "app"]) { $1 })], now: start + 63).count == 1, "a caller cannot stay silent by calling itself the app")
    expect(watch.take([try entry(11, ["outcome": "failed", "caller": "x"])], now: start + 64).isEmpty, "a failed read stays silent")
  }

  static func requests() throws {
    func request(_ id: String, key: String = "k", _ over: [String: Any] = [:]) throws -> Approval {
      var value: [String: Any] = [
        "id": id, "key": ["id": key, "name": "Support"], "operation": "sendMessage", "chat": ["id": "5", "title": "Nina", "username": NSNull()],
        "fields": [["name": "message", "value": "Hello"], ["name": "silent", "value": "true"]], "messages": [], "createdAt": 0, "expiresAt": 1, "state": "waiting", "code": NSNull(),
      ]
      value.merge(over) { $1 }
      return try JSONDecoder().decode(Approval.self, from: JSONSerialization.data(withJSONObject: value))
    }
    var watch = RequestWatch()
    let first = watch.take([try request("a")])
    expect(first.new.map(\.title) == ["Support asks to write"] && first.new[0].body == "Send message · Nina" && first.new[0].section == .access, "a new write asks the owner")
    expect(watch.take([try request("a")]).new.isEmpty, "the same write asks once")
    let second = watch.take([try request("a"), try request("b"), try request("c", key: "m")])
    expect(second.new.count == 2 && second.new[0].id == first.new[0].id && second.new[0].body.hasPrefix("2 writes"), "one key has one notice")
    expect(watch.take([try request("c", key: "m")]).ended == [first.new[0].id], "a decided write takes its notice away")
    let sent = try request("a")
    expect(sent.text == "Hello" && sent.details.map(\.name) == ["silent"], "the text and the other fields are both visible")
    let unpin = try request("a", ["operation": "pinMessage", "fields": [["name": "pinned", "value": "false"]]])
    expect(unpin.title == "Unpin message" && unpin.details.map(Approval.value) == ["No"], "a field that is off is visible")
    expect(try request("a", ["operation": "pinMessage", "fields": []]).title == "Pin message", "pinning is named as such")
    let ids: [String: Any] = ["operation": "deleteMessages", "fields": [["name": "messageIds", "value": "[1,2]"]]]
    expect(try request("d", ids.merging(["messages": [["id": 1, "text": "x"]]]) { $1 }).details.count == 1, "an ID without its text stays visible")
    expect(try request("d", ids.merging(["messages": [["id": 1, "text": "x"], ["id": 2, "text": "y"]]]) { $1 }).details.isEmpty, "shown messages need no IDs")
    let asked = try entry(1, ["operation": "sendMessage", "kind": "effect", "outcome": "refused", "code": "APPROVAL_REQUIRED"])
    var problems = ProblemWatch()
    _ = problems.take([])
    expect(!asked.isProblem && asked.status == "Asked you" && problems.take([asked]).isEmpty, "a waiting write is not a problem")
  }

  static func access() throws {
    func grant(_ over: [String: Any]) throws -> Grant {
      var value: [String: Any] = [
        "issuedBy": "owner", "revokedBy": NSNull(), "id": "g", "account": "1", "peer": "2", "botName": "bot", "subject": "s",
        "project": "example/shop", "task": "t", "createdAt": 0, "expiresAt": NSNull(), "revokedAt": NSNull(), "minMessageId": 0,
        "maxReads": NSNull(), "maxWrites": 20, "reads": 3, "writes": 5, "allowWrites": true, "allowMedia": false, "lastUsedAt": NSNull(),
      ]
      value.merge(over) { $1 }
      return try JSONDecoder().decode(Grant.self, from: JSONSerialization.data(withJSONObject: value))
    }
    let day = 86_400.0
    let now = Date(timeIntervalSince1970: 15 * day)
    expect(try grant([:]).isForgotten(at: now), "a key that was never used is forgotten after two weeks")
    expect(try !grant(["lastUsedAt": 14 * day * 1000]).isForgotten(at: now), "a used key is not forgotten")
    expect(try !grant(["revokedAt": 1000]).isForgotten(at: now), "a revoked key needs no attention")
    expect(try !grant(["expiresAt": day * 1000]).isActive(at: now) && grant(["expiresAt": 16 * day * 1000]).isActive(at: now), "a key ends at its date")
    expect(try grant([:]).shortProject == "shop" && grant(["lastUsedAt": 13 * day * 1000]).lastUse(now: now) == "used 2d ago", "a row is short")
    func json(_ term: Bound, _ writes: Bound) throws -> [String: Any] {
      let input = API.GrantsUpdateInput(id: "g", durationMinutes: term.field(), maxWrites: writes.field(adding: 5), effectsAcknowledged: true)
      return try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any] ?? [:]
    }
    let kept = try json(.keep, .value(100))
    expect(kept["durationMinutes"] == nil && kept["maxWrites"] as? Int == 105, "an untouched field is not sent, and a limit adds to the use")
    expect(try json(.unlimited, .keep)["durationMinutes"] is NSNull, "no end date is sent as null")
  }

  /// More room to write without asking needs the owner. Less room, reading and asking do not.
  static func freedom() throws {
    func key(_ writing: String, chats: Any = [["id": "1", "title": "A", "username": NSNull()], ["id": "2", "title": "B", "username": NSNull()]], end: Any = 600_000, writes: Any = 50) throws -> ChatKey {
      let value: [String: Any] = [
        "id": "k", "name": "Key", "account": "1", "chats": chats, "writing": writing, "createdAt": 0, "expiresAt": end, "revokedAt": NSNull(),
        "lastUsedAt": NSNull(), "maxReads": 10, "maxWrites": writes, "reads": 0, "writes": 0,
      ]
      return try JSONDecoder().decode(ChatKey.self, from: JSONSerialization.data(withJSONObject: value))
    }
    let free = try key("allow"), asks = try key("ask"), reads = try key("deny"), boundless = try key("allow", chats: NSNull(), end: NSNull(), writes: NSNull())
    func frees(_ key: ChatKey?, _ input: API.KeysUpdateInput) -> Bool { input.freesWriting(of: key, now: Date(timeIntervalSince1970: 0)) }
    let more: [(String, API.KeysUpdateInput)] = [
      ("another chat", .init(id: "k", chats: [.string("1"), .string("3")])), ("every chat", .init(id: "k", chats: .some(nil))),
      ("a later end", .init(id: "k", durationMinutes: 11)), ("no end", .init(id: "k", durationMinutes: .some(nil))),
      ("more writes", .init(id: "k", maxWrites: 51)), ("no limit of writes", .init(id: "k", maxWrites: .some(nil))),
    ]
    for (what, input) in more {
      expect(frees(free, input), "\(what) needs the owner")
      expect(!frees(asks, input) && !frees(reads, input), "\(what) for a key that asks or reads is free")
      expect(!frees(boundless, input), "\(what) adds nothing to a key without bounds")
    }
    expect(frees(asks, .init(id: "k", writing: .allow)) && frees(reads, .init(id: "k", writing: .allow)), "writing without asking needs the owner")
    expect(frees(asks, .init(id: "k", chats: [.string("1")], writing: .allow)), "fewer chats do not hide the new writing")
    let less = API.KeysUpdateInput(id: "k", name: "New", chats: [.string("2")], durationMinutes: 5, maxReads: .some(nil), maxWrites: 10)
    expect(!frees(free, less) && !frees(free, .init(id: "k", chats: .some(nil), writing: .ask)), "less room to write is free")
    expect(frees(nil, .init(id: "k", name: "New")) && !frees(nil, .init(id: "k", writing: .deny)), "an unknown key is not trusted")
  }

  static func links() {
    func link(_ target: String, _ username: String? = nil) -> String? { TelegramLink.url(target, username: username)?.absoluteString }
    expect(link("@Some_name") == "tg://resolve?domain=Some_name" && link("https://t.me/some_name/5") == "tg://resolve?domain=some_name", "a username opens")
    expect(link("512") == "tg://openmessage?user_id=512" && link("512", "nina") == "tg://resolve?domain=nina", "a username is better than an ID")
    expect(link("-100777") == "tg://privatepost?channel=777&post=999999999", "a private channel opens")
    expect(link("-777") == nil && link("two words") == nil && link("x&y=1") == nil && !TelegramLink.opens("-5") && TelegramLink.opens("me"), "other targets have no link")
  }

  /// The app's own requests against a service with invented data.
  @MainActor static func service() async throws {
    let name = "StitchGram-Checks-Store"
    guard let settings = UserDefaults(suiteName: name) else { return expect(false, "settings open") }
    defer { settings.removePersistentDomain(forName: name) }
    let owner = Owner()
    let store = ServiceStore(settings: settings, ownerPasses: owner.pass)
    store.start()
    for _ in 0..<100 where store.overview == nil { try await Task.sleep(for: .milliseconds(50)) }
    await store.loadAccess()
    try await accounts(store)
    guard let bot = try await store.peers("@booking_demo_bot", kinds: [.bot], of: "main").first else { return expect(false, "a bot is found by username") }
    expect(try await store.peers("ma", kinds: [.person], of: "main").map(\.title).sorted() == ["Leo Marsh", "Maya Chen"], "people are found by name")
    let input = API.GrantsIssueInput(
      peer: bot.id, subject: "runner", project: "example/shop", task: "check", durationMinutes: Bound.unlimited.field(), maxReads: Bound.value(100).field(),
      maxWrites: Bound.value(10).field(), allowWrites: true, allowMedia: false, effectsAcknowledged: true, operator: ServiceStore.operatorName, botUsername: bot.username)
    expect(try await store.issue(input, for: "main").hasPrefix("tgt_"), "a new key is returned")
    func grant() -> Grant? { store.access?.grants.first { $0.peer == bot.id } }
    expect(grant()?.expiresAt == nil && grant()?.maxWrites == 10 && grant()?.issuedBy == ServiceStore.operatorName, "the list has the new key at once")
    do { _ = try await store.issue(input, for: "main"); expect(false, "a second key for the same bot is refused") } catch { expect(error is AccessRefusal, "the refusal has a reason") }
    guard let issued = grant() else { return expect(false, "the key is in the list") }
    try await store.update(API.GrantsUpdateInput(id: issued.id, durationMinutes: Bound.value(60).field(), maxWrites: Bound.unlimited.field(), effectsAcknowledged: true))
    expect(grant()?.expiresAt != nil && grant()?.maxWrites == nil && grant()?.maxReads == 100, "only the changed limits change")
    try await store.revoke(issued)
    expect(grant()?.isActive(at: .now) == false, "a revoked key is not active")
    guard let nobody = try await store.peers("Leo", of: "main").first else { return expect(false, "a person is found by name") }
    let token = try await store.issue(API.KeysIssueInput(name: "Reader", chats: [.string(nobody.id)], writing: .deny, durationMinutes: Bound.value(60).field()), for: "main")
    func chatKey() -> ChatKey? { store.access?.keys.first { $0.name == "Reader" } }
    expect(token.hasPrefix("tgk_") && chatKey()?.reach == nobody.title && chatKey()?.maxReads == 1_000, "a key for one chat is made")
    guard let made = chatKey() else { return expect(false, "the key for chats is in the list") }
    try await store.update(API.KeysUpdateInput(id: made.id, chats: .some(nil), writing: .ask))
    expect(chatKey()?.chats == nil && chatKey()?.writing == .ask && chatKey()?.expiresAt == made.expiresAt, "only the changed settings change")
    expect(owner.asked.isEmpty, "a key that reads or asks needs no owner")
    owner.present = false
    let freed = API.KeysUpdateInput(id: made.id, writing: .allow)
    expect(await cancelled { try await store.update(freed) } && chatKey()?.writing == .ask, "without the owner the key still asks")
    let free = API.KeysIssueInput(name: "Writer", chats: [.string(nobody.id)], writing: .allow)
    expect(await cancelled { _ = try await store.issue(free, for: "main") } && store.access?.keys.contains { $0.name == "Writer" } == false, "without the owner no key writes freely")
    owner.present = true
    try await store.update(freed)
    expect(chatKey()?.writing == .allow, "the owner lets the key write")
    expect(try await store.issue(free, for: "main").hasPrefix("tgk_"), "the owner makes a key that writes")
    expect(owner.asked.count == 4 && owner.asked.first == "let “Reader” write without asking", "each of the four names its key")
    try await store.update(API.KeysUpdateInput(id: made.id, chats: [.string(nobody.id)]))
    try await store.revoke(made)
    expect(chatKey()?.isActive(at: .now) == false, "a revoked key for chats is not active")
    expect(owner.asked.count == 4, "fewer chats and a revocation need no owner")
    for _ in 0..<100 where store.requests.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
    expect(store.requests.count == 1 && store.overview?.waitingApprovals == 1, "a write that waits is loaded")
    if let request = store.requests.first {
      let asked = owner.asked.count
      func decisions() async throws -> Int {
        try await store.client().activity.list(input: .init(limit: 100, changesOnly: false, problemsOnly: false)).entries.count { $0.operation == "decide" }
      }
      owner.present = false
      owner.meanwhile = {
        expect(store.asksOwner, "the other Allow buttons wait")
        expect(await cancelled { try await store.decide(request, allow: true) }, "a second window does not open")
      }
      await store.report { try await store.decide(request, allow: true) }
      expect(store.changeProblem == nil && !store.asksOwner, "a cancelled Allow shows no error")
      expect(owner.asked.count == asked + 1 && owner.asked.last == "allow “Send message” in Product News", "Allow asks for the owner once and says what for")
      await store.loadAccess()
      expect(store.requests.map(\.id) == [request.id], "a cancelled Allow leaves the request")
      expect(try await decisions() == 0, "the service heard nothing of a cancelled Allow")
      await store.report { try await store.decide(request, allow: false) }
      expect(try await decisions() == 1, "Deny goes to the service")
      expect(owner.asked.count == asked + 1, "Deny needs no owner")
      owner.present = true
      do {
        try await store.decide(request, allow: true)
        expect(false, "a program that is not the installed app cannot decide")
      } catch { expect((error as? AccessRefusal)?.reason.contains("install") == true, "the app says why the decision was refused") }
      expect(store.requests.count == 1, "the refused decision changed nothing")
      await store.report { try await store.decide(request, allow: true) }
      await store.loadAccess()
      expect(store.changeProblem?.advice.contains("install") == true && store.accessProblem == nil, "the reason stays after the page loads again")
      store.closeChangeProblem()
      expect(store.changeProblem == nil, "the owner can close the reason")
    }
    try await Task.sleep(for: .milliseconds(400))
    let quiet = store.recent.first?.id
    try await Task.sleep(for: .milliseconds(600))
    expect(store.recent.first?.id == quiet, "loading the waiting writes makes no records of its own")
    let people = store.access?.recipients.count
    let maya = store.access?.recipients.first
    expect(maya?.name == "Maya Chen" && maya?.facts == "@mayachen_demo · 512000111" && maya?.note.hasPrefix("Design") == true, "the name comes from Telegram, not from the note")
    let unknown = Person(id: "5", title: nil, username: nil, note: "Somebody")
    expect(unknown.name == "5" && unknown.facts.isEmpty, "a note never looks like a name")
    do {
      try await store.add(bot, note: "x", to: "main")
      expect(false, "a program that is not the installed app cannot add a person")
    } catch { expect((error as? AccessRefusal)?.reason.contains("install") == true, "the app says why it was refused") }
    await store.report { try await store.remove(Person(id: "512000111", title: nil, username: nil, note: ""), from: "main") }
    await store.loadAccess()
    expect(people == 2 && store.access?.recipients.count == 2, "the people list did not change")

    let before = owner.asked.count
    owner.present = false
    expect(await cancelled { try await store.add(bot, note: "x", to: "main") } && owner.asked.count == before + 1, "a new person needs the owner")

    // The feed brings the records of the calls above a moment later.
    for _ in 0..<100 where store.recent.first?.operation != "remove" { try await Task.sleep(for: .milliseconds(50)) }
    let records = store.recent.map(\.id)
    expect(!store.news.isEmpty && store.hasNewProblem, "the panel starts with the latest calls")
    store.clearNews()
    expect(store.news.allSatisfy { $0.outcome == .running } && !store.hasNewProblem, "Clear empties the panel and its warning")
    expect(store.recent.map(\.id) == records, "Clear keeps the records")
    let reopened = ServiceStore(settings: settings)
    reopened.start()
    for _ in 0..<100 where reopened.overview == nil { try await Task.sleep(for: .milliseconds(50)) }
    expect(!reopened.recent.isEmpty && reopened.news.allSatisfy { $0.outcome == .running } && !reopened.hasNewProblem, "Clear stays after a restart of the app")

    let history = History(store: store)
    history.show(.chat("@support_demo_bot", nil))
    for _ in 0..<40 where history.loading { try await Task.sleep(for: .milliseconds(50)) }
    expect(!history.entries.isEmpty && history.entries.allSatisfy { $0.target == "512000222" }, "a chat scope finds the other name of the chat")
    history.reveal(1)
    for _ in 0..<40 where history.loading { try await Task.sleep(for: .milliseconds(50)) }
    expect(history.scope == nil && history.selected?.id == 1, "a link shows its record outside the current filter")
    try await reconnecting(settings)
    try await window(store)
    quitting(store)
    try await management(store, owner)
  }

  /// The service can get another port or another key while it is away. The app finds it without a restart.
  @MainActor static func reconnecting(_ settings: UserDefaults) async throws {
    let file = Profile.folder.appending(path: "local.json")
    let saved = try Data(contentsOf: file)
    defer { try? saved.write(to: file) }
    let wrong: [(String, String, ServiceProblem)] = [("url", "http://127.0.0.1:1", .unreachable), ("token", "old-key", .denied)]
    for (field, value, problem) in wrong {
      var fields = try JSONSerialization.jsonObject(with: saved) as? [String: Any] ?? [:]
      fields[field] = value
      try JSONSerialization.data(withJSONObject: fields).write(to: file)
      let store = ServiceStore(settings: settings)
      store.start()
      for _ in 0..<100 where store.problem != problem { try await Task.sleep(for: .milliseconds(50)) }
      expect(store.problem == problem && !store.connected, "a wrong \(field) is explained")
      try saved.write(to: file)
      for _ in 0..<120 where !store.connected { try await Task.sleep(for: .milliseconds(50)) }
      expect(store.connected && store.problem == nil, "the app connects after the \(field) is corrected")
    }
  }

  /// The owner said no, and nobody has to hear about it.
  @MainActor static func cancelled(_ work: () async throws -> Void) async -> Bool {
    do { try await work() } catch { return error is CancellationError }
    return false
  }

  /// No section may decide the width of the window. The user does.
  @MainActor static func window(_ store: ServiceStore) async throws {
    let main = MainWindow(store: store)
    let window = main.prepare()
    func resizes(_ name: String) async throws {
      for width in [1300.0, 700, 1300] {
        window.setContentSize(NSSize(width: width, height: 700))
        try await Task.sleep(for: .milliseconds(60))
        window.layoutIfNeeded()
        let actual = window.contentLayoutRect.width
        expect(actual == width, "\(name) is \(actual) wide, not \(width)")
      }
    }
    for section in Section.allCases + [.activity] {
      main.select(section)
      try await resizes(section.title)
    }
    main.narrow(to: .caller("a caller with a rather long name"))
    try await resizes("Activity with a filter")
    window.close()
  }

  /// The user's Quit closes the window and keeps the menu bar item. Every other request ends the app.
  @MainActor static func quitting(_ store: ServiceStore) {
    let main = MainWindow(store: store)
    let app = StitchApp { _ in }
    app.leave = { main.close() }
    for request in [StitchApp.QuitRequest.menu, .event(sender: "com.apple.dock")] {
      let window = main.prepare()
      window.beginSheet(NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: .titled, backing: .buffered, defer: true))
      expect(app.reply(to: request) == .terminateCancel, "\(request) keeps the app")
      expect(main.window == nil && window.sheets.isEmpty, "\(request) closes the window and its sheet")
      expect(app.reply(to: request) == .terminateCancel, "\(request) without a window keeps the app")
    }
    for sender in ["com.apple.loginwindow", "com.apple.osascript", nil] {
      expect(app.reply(to: .event(sender: sender)) == .terminateNow, "a request from \(sender ?? "nobody") ends the app")
    }
    let item = app.quitItems(windowIsOpen: false).first?.submenu?.items.first
    expect(item?.title == "Quit Completely" && item?.target === app, "Quit Completely is in the options")
  }

  /// The start turns the login item on once. After that only the person decides, also after an update.
  @MainActor static func login() throws {
    let suite = "StitchGramChecks.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    var status = SMAppService.Status.notRegistered
    var relaunches = true
    var system = StitchLoginItem.System(
      status: { status }, register: { status = .enabled }, unregister: { status = .notRegistered },
      disableRelaunch: { relaunches = false },
      bundle: URL.applicationDirectory.appending(path: "StitchGram.app"), defaults: defaults)
    let first = StitchLoginItem(system: system)
    first.startQuietly()
    expect(first.state == .on && !relaunches, "the first start turns the login item on, and macOS does not reopen the window")
    try first.set(false)
    let updated = StitchLoginItem(system: system)
    updated.startQuietly()
    expect(updated.state == .off, "an update leaves the login item off")
    try updated.set(true)
    expect(StitchLoginItem(system: system).state == .on, "the person can turn it on again")
    system.bundle = URL(filePath: "/Volumes/Build/StitchGram.app")
    expect(StitchLoginItem(system: system).state == .notInstalled, "a build outside Applications has no login item")
  }

  static func panel() {
    let screen = CGRect(x: 0, y: 0, width: 1440, height: 870)
    let layout = StitchMenuPanelLayout(width: PanelView.width)
    let frame = layout.frame(contentHeight: 2000, anchor: CGRect(x: 1400, y: 875, width: 24, height: 24), visibleFrame: screen)
    expect(frame.maxX <= screen.maxX - layout.sideMargin, "the panel stays on the screen")
    expect(frame.minY >= screen.minY + layout.bottomMargin, "a tall panel stays above the bottom edge")
  }
}
