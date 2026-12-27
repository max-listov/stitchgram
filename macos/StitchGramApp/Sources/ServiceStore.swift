import AppKit
import Observation

/// The live state of one service. The service pushes every change, so the app never polls.
@MainActor @Observable
final class ServiceStore {
  private(set) var profiles: [Profile] = []
  private(set) var profile: Profile?
  private(set) var overview: Overview?
  private(set) var recent: [Entry] = []
  private(set) var cleared: StitchCleared?
  /// A problem that arrived after the last Clear. It stays when newer calls push its record out of the feed.
  private(set) var hasNewProblem = false
  private(set) var problem: ServiceProblem?
  private(set) var connected = false
  private(set) var access: Access?
  /// The account whose keys and people `access` has.
  private(set) var account = mainAccount
  /// Writes that wait for the owner. The service sends their number at once and their text on request.
  private(set) var requests: [Approval] = []
  /// Why the page could not be loaded. The next successful load removes it.
  private(set) var accessProblem: ServiceProblem?
  /// Why the last change was refused. It stays until the owner starts another one or closes it.
  private(set) var changeProblem: ServiceProblem?
  /// The system window that asks for the owner is open. There is one at a time.
  private(set) var asksOwner = false

  @ObservationIgnored private var managed: (program: StitchProgram, service: StitchService)?
  @ObservationIgnored let notifier = Notifier()
  @ObservationIgnored let photos = Photos()
  @ObservationIgnored var onChange: (() -> Void)?
  @ObservationIgnored var onProfile: (() -> Void)?
  @ObservationIgnored var openSignIn: ((SignIn.Purpose) -> Void)?
  @ObservationIgnored private(set) var chosen = mainAccount
  @ObservationIgnored private(set) lazy var feed = StitchFeed(lost: { [weak self] in self?.lose(ServiceProblem($0)) }) { [weak self] in
    try await self?.follow()
  }
  @ObservationIgnored let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.waitsForConnectivity = false
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration)
  }()
  static let mainAccount = "main"
  private static let choice = "profile"
  private static func cleared(_ profile: Profile) -> String { "panel.cleared.\(profile.name)" }
  @ObservationIgnored private let settings: UserDefaults
  @ObservationIgnored private let ownerPasses: (String) async throws -> Bool

  var telegramConnected: Bool { connected && overview?.connection.connected == true }
  var hasSeveralAccounts: Bool { (overview?.accounts.count ?? 0) > 1 }
  /// This Mac has the command line tool and no service yet.
  var needsSetup: Bool {
    guard Tool.program != nil, !LocalService.isInstalled else { return false }
    return problem == .noProfile || (problem == .unreachable && profile?.isLocal == true)
  }
  /// The accounts, the key and the port of the service on this Mac can change from here.
  var managesAccounts: Bool { managesLocalService && Tool.program != nil }
  var managesLocalService: Bool {
    LocalService.isInstalled && LocalService.owns(profile: profile, serviceHost: overview?.host)
  }
  /// The service that launchd runs here. An update or an uninstall can change its program.
  var localService: StitchService? {
    guard let program = Tool.program else { return nil }
    if managed?.program != program {
      managed = (program, StitchService(label: LocalService.label, program: program, arguments: LocalService.arguments))
    }
    return managed?.service
  }
  /// The owner stopped the service here, removed it or is changing it, so its silence is not a problem.
  var isSilenceExpected: Bool {
    managed.map { $0.service.isSilenceExpected || $0.service.condition == .notInstalled } ?? false
  }
  /// On a Mac the service accepts a decision only from the installed app. Elsewhere the owner key is enough.
  var decides: Bool { managesPeople || overview.map { $0.platform != "darwin" } == true }
  /// The service accepts changes of the people list only from the installed app on its own Mac.
  var managesPeople: Bool { LocalService.owns(profile: profile, serviceHost: overview?.host) }
  /// The records that the panel still shows.
  var news: [Entry] { recent.filter { cleared?.hides($0) != true } }
  var running: [Entry] { recent.filter { $0.outcome == .running } }

  init(settings: UserDefaults = .standard, ownerPasses: @escaping (String) async throws -> Bool = StitchOwnerCheck.pass) {
    self.settings = settings
    self.ownerPasses = ownerPasses
    photos.read = { [weak self] account, peer in
      guard let self else { return nil }
      return try await self.client(for: account).activity.photo(input: .init(peer: peer)).image.flatMap { Data(base64Encoded: $0) }
    }
  }

  /// Nothing is followed or announced any more. A change that was sent still gets its answer.
  func stop() {
    onChange = nil
    onProfile = nil
    feed.stop()
    notifier.notifications.stop()
  }

  func select(_ name: String) {
    settings.set(name, forKey: Self.choice)
    overview = nil
    recent = []
    access = nil
    (chosen, account) = (Self.mainAccount, Self.mainAccount)
    requests = []
    photos.clear()
    feed.start()
  }

  /// One line. It begins with the saved profile, because the service can write its first one, or a new key, while the app
  /// is open.
  private func follow() async throws {
    guard let profile = reloadProfile() else { throw ServiceProblem.noProfile }
    let client = StitchClient(transport: profile.transport(session))
    // The client opens a broken line again on its own, and it knows only the address and the key that it began with.
    for try await live in client.live.followWatch(apply: { $0 = $1 }) {
      guard !Task.isCancelled else { return }
      switch live {
      case .current(let snapshot): receive(snapshot.overview, StitchRecords.merge(snapshot.entries, into: snapshot.changes))
      case .stale:
        lose(.unreachable)
        // Another service answers at once. The pause of the feed is for one that does not.
        if reloadProfile() != profile { return feed.start() }
      }
    }
  }

  private func reloadProfile() -> Profile? {
    let found = Profile.load()
    if found != profiles { profiles = found }
    let wanted = settings.string(forKey: Self.choice)
    let next = found.first { $0.name == wanted } ?? found.first
    if next != profile {
      if next?.name != profile?.name {
        cleared = next.flatMap { StitchCleared(from: settings, key: Self.cleared($0)) }
        hasNewProblem = false
      }
      profile = next
      onProfile?()
    }
    return next
  }

  func receive(_ overview: Overview, _ entries: [Entry]) {
    self.overview = overview
    recent = entries
    if news.contains(where: \.isProblem) || (cleared == nil && overview.day.problems > 0) { hasNewProblem = true }
    problem = nil
    // Somebody has started it again in another way.
    if !connected, isSilenceExpected { Task { await managed?.service.refresh() } }
    connected = true
    onChange?()
    // Every new request and every decision brings a new record, so this also sees a replaced one.
    // The journal does not record this read. A recorded one would bring the next snapshot, and so on.
    if overview.waitingApprovals > 0 || !requests.isEmpty || (access != nil && account != reachable) { Task { await loadAccess() } }
  }

  /// Empties the list in the panel. Nothing is deleted from the journal.
  func clearNews() {
    guard let profile, let next = StitchCleared(recent) else { return }
    next.save(to: settings, key: Self.cleared(profile))
    cleared = next
    hasNewProblem = false
  }

  func lose(_ problem: ServiceProblem) {
    connected = false
    self.problem = problem
    onChange?()
  }

  func client(for account: String = mainAccount) throws -> StitchClient {
    guard let profile else { throw ServiceProblem.noProfile }
    return StitchClient(transport: profile.transport(session, account: account == Self.mainAccount ? nil : account))
  }

  // MARK: Accounts

  /// Shows the keys and the people of another account, as soon as it answers.
  func choose(_ account: String) {
    chosen = account
    Task { await loadAccess() }
  }
  /// An account that does not answer has no list to show. The main one stands in for it.
  private var reachable: String {
    overview?.accounts.contains { $0.account == chosen && $0.state == .ready } == true ? chosen : Self.mainAccount
  }
  /// The name of the account that a key belongs to. `nil`: that account is not connected here.
  func name(of telegramID: String) -> String? { overview?.accounts.first { $0.profile?.id == telegramID }?.account }
  /// A key without a connected account is still a key, so the main account shows it.
  func shows(_ telegramID: String, in account: String) -> Bool { (name(of: telegramID) ?? Self.mainAccount) == account }

  /// The service answers with the keys and the requests of every account, and with the people of one.
  func loadAccess() async {
    let (source, account) = (profile?.name, reachable)
    do {
      let loaded = try await client(for: account).activity.access()
      guard source == profile?.name, account == reachable else { return }
      access = loaded
      self.account = account
      requests = loaded.approvals
      notifier.review(requests)
      accessProblem = nil
    } catch {
      if !Task.isCancelled { accessProblem = ServiceProblem(error) }
    }
  }

  // MARK: Changes of access

  static let operatorName = "StitchGram app"

  /// Throws `CancellationError` when the owner cancels, so nothing changes and no error is shown.
  func requireOwner(to reason: String) async throws {
    guard try await ownerAgrees(to: reason) else { throw CancellationError() }
  }
  /// One question at a time: a second one ends with an error and opens nothing.
  func ownerAgrees(to reason: String) async throws -> Bool {
    guard !asksOwner else { throw CancellationError() }
    asksOwner = true
    defer { asksOwner = false }
    return try await ownerPasses(reason)
  }

  func peers(_ search: String, kinds: [API.ActivityPeersInputKind]? = nil, lookUp: Bool = false, of account: String) async throws -> [Peer] {
    let text = String(search.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    return try await client(for: account).activity.peers(input: .init(search: text, kinds: kinds, lookUp: lookUp)).peers
  }
  /// Returns the key. The service does not show it again.
  func issue(_ input: API.GrantsIssueInput, for account: String) async throws -> String {
    try await changeAccess(["BOT_ALREADY_LEASED": "This bot already has an active key. Revoke it first."]) {
      try await self.client(for: account).grants.issue(input: input).token
    }
  }
  func update(_ input: API.GrantsUpdateInput) async throws {
    _ = try await changeAccess(Self.ended) { try await self.client().grants.update(input: input) }
  }
  func revoke(_ grant: Grant) async throws {
    _ = try await changeAccess { try await self.client().grants.revoke(input: .init(id: grant.id, operator: Self.operatorName)) }
  }
  /// Returns the key. The service does not show it again.
  func issue(_ input: API.KeysIssueInput, for account: String) async throws -> String {
    if input.writing == .allow { try await requireOwner(to: "let “\(input.name)” write without asking") }
    return try await changeAccess(Self.explained) { try await self.client(for: account).keys.issue(input: input).token }
  }
  func update(_ input: API.KeysUpdateInput) async throws {
    let current = access?.keys.first { $0.id == input.id }
    if input.freesWriting(of: current) {
      try await requireOwner(to: "let “\(input.name ?? current?.name ?? "this key")” write without asking")
    }
    let account = current.flatMap { name(of: $0.account) } ?? Self.mainAccount
    _ = try await changeAccess(Self.explained) { try await self.client(for: account).keys.update(input: input) }
  }
  func revoke(_ key: ChatKey) async throws {
    _ = try await changeAccess { try await self.client().keys.revoke(input: .init(id: key.id)) }
  }
  /// The service sends an allowed write itself, so its result comes with the answer.
  func decide(_ request: Approval, allow: Bool) async throws {
    if allow { try await requireOwner(to: request.question) }
    let decided = try await changeAccess(Self.explained) { try await self.client().keys.decide(input: .init(id: request.id, allow: allow)) }
    guard allow, decided.state != .succeeded else { return }
    let sent = decided.state == .unknown ? "Telegram did not confirm it. Check the chat." : "It was not sent."
    throw AccessRefusal(reason: "\(request.title) · \(request.recipientSummary): \(decided.code.flatMap(Entry.explain) ?? sent)")
  }
  private static let explained: [StitchServerError.Code: String] = {
    var reasons: [StitchServerError.Code: String] = [:]
    for code in ["KEY_CHAT_CLOSED", "KEY_EXPIRED", "KEY_REVOKED", "CHAT_UNKNOWN", "APPROVAL_CLOSED"] {
      reasons[.init(rawValue: code)] = Entry.explain(code)
    }
    return reasons
  }()
  private static let ended: [StitchServerError.Code: String] = [
    "GRANT_REVOKED": "This key was revoked. Create a new one.", "GRANT_EXPIRED": "This key has already ended. Create a new one.",
  ]
  private static let people: [StitchServerError.Code: String] = ["RECIPIENT_UNKNOWN": "The account does not know this person."]
  func add(_ person: Peer, note: String, to account: String) async throws {
    // Direct messages leave in the owner's name.
    try await requireOwner(to: "allow direct messages to \(person.title)")
    _ = try await changeAccess(Self.people) { try await self.client(for: account).recipients.add(input: .init(id: person.id, note: note)) }
  }
  func setNote(_ note: String, for person: Person, of account: String) async throws {
    _ = try await changeAccess(Self.people) { try await self.client(for: account).recipients.note(input: .init(id: person.id, note: note)) }
  }
  func remove(_ person: Person, from account: String) async throws {
    _ = try await changeAccess(Self.people) { try await self.client(for: account).recipients.remove(input: .init(id: person.id)) }
  }
  private func changeAccess<Value>(_ reasons: [StitchServerError.Code: String] = [:], _ work: () async throws -> Value) async throws -> Value {
    do {
      let value = try await work()
      await loadAccess()
      return value
    } catch StitchClientError.server(let refusal) {
      // Only the service knows what is wrong with the signatures, so its own words are shown.
      guard let reason = refusal.code == "OWNER_APP_REQUIRED" ? refusal.message : reasons[refusal.code] else { throw StitchClientError.server(refusal) }
      throw AccessRefusal(reason: reason)
    }
  }
  func closeChangeProblem() { changeProblem = nil }
  /// For a change that has no sheet to show its error.
  func report(_ work: () async throws -> Void) async {
    changeProblem = nil
    do { try await work() } catch is CancellationError {} catch {
      changeProblem = (error as? AccessRefusal).map { .other($0.reason) } ?? ServiceProblem(error)
    }
  }
}

struct AccessRefusal: Error { let reason: String }
