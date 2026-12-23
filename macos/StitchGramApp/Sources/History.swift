import Foundation
import Observation

enum HistoryFilter: Int, CaseIterable {
  case all, changes, problems
  var title: String {
    switch self {
    case .all: "All"
    case .changes: "Changes"
    case .problems: "Problems"
    }
  }
}

/// The journal of one caller or one chat.
struct JournalScope: Equatable {
  let title: String
  var caller: String?
  var chat: String?
  static func caller(_ name: String) -> JournalScope { JournalScope(title: name, caller: name) }
  static func chat(_ target: String, _ name: String?) -> JournalScope { JournalScope(title: name ?? target, chat: target) }
}

/// Pages of the journal for the window. The live feed keeps the newest page current.
@MainActor @Observable
final class History {
  private(set) var entries: [Entry] = []
  private(set) var total: Int64 = 0
  private(set) var loading = false
  private(set) var problem: ServiceProblem?
  var filter = HistoryFilter.all { didSet { if filter != oldValue { reload() } } }
  var search = "" { didSet { if search != oldValue { reload(after: .milliseconds(200)) } } }
  private(set) var scope: JournalScope?
  var selection: Int64?

  @ObservationIgnored private let store: ServiceStore
  @ObservationIgnored private var next: Int64?
  @ObservationIgnored private var task: Task<Void, Never>?
  @ObservationIgnored private var refresh: Task<Void, Never>?
  @ObservationIgnored private var wanted: Int64?
  static let page: Int64 = 100
  private static let reach = 50

  init(store: ServiceStore) { self.store = store }

  func show(_ scope: JournalScope?) {
    self.scope = scope
    filter = .all
    search = ""
    reload()
  }
  /// Selects a record that a link names. It can be hidden by a filter or be on an older page.
  func reveal(_ id: Int64?) {
    selection = id
    guard let id, !entries.contains(where: { $0.id == id }) else { return }
    wanted = id
    show(nil)
  }

  var selected: Entry? { selection.flatMap { id in entries.first { $0.id == id } } }
  var complete: Bool { next == nil }

  private func query(before: Int64? = nil) -> API.ActivityListInput {
    let text = search.trimmingCharacters(in: .whitespacesAndNewlines)
    return API.ActivityListInput(
      limit: Self.page, before: before, changesOnly: filter == .changes, problemsOnly: filter == .problems,
      caller: scope?.caller, chat: scope?.chat, search: text.isEmpty ? nil : String(text.prefix(200)))
  }

  func reload(after delay: Duration = .zero) {
    task?.cancel()
    refresh?.cancel()
    refresh = nil
    loading = true
    task = Task {
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled else { return }
      do {
        let page = try await store.client().activity.list(input: query())
        guard !Task.isCancelled else { return }
        entries = page.entries
        total = page.total
        next = page.nextBefore
        problem = nil
        try await reachWanted()
        guard !Task.isCancelled else { return }
        if let selection, !entries.contains(where: { $0.id == selection }) { self.selection = nil }
      } catch {
        guard !Task.isCancelled else { return }
        problem = ServiceProblem(error)
      }
      loading = false
    }
  }

  private func reachWanted() async throws {
    guard let wanted else { return }
    self.wanted = nil
    for _ in 0..<Self.reach {
      guard let before = next, let oldest = entries.last?.id, oldest > wanted else { return }
      let page = try await store.client().activity.list(input: query(before: before))
      guard !Task.isCancelled else { return }
      entries = Self.merge(page.entries, into: entries)
      next = page.nextBefore
    }
  }

  func loadMore() {
    guard !loading, let next else { return }
    loading = true
    task = Task {
      do {
        let page = try await store.client().activity.list(input: query(before: next))
        guard !Task.isCancelled else { return }
        entries = Self.merge(page.entries, into: entries)
        self.next = page.nextBefore
      } catch {
        guard !Task.isCancelled else { return }
        problem = ServiceProblem(error)
      }
      loading = false
    }
  }

  /// Asks for the newest page after a pushed change. The filter stays on the server.
  func follow() {
    // A steady stream of calls must not postpone the refresh forever.
    guard !loading, refresh == nil else { return }
    refresh = Task {
      try? await Task.sleep(for: .milliseconds(120))
      defer { refresh = nil }
      guard !Task.isCancelled, let page = try? await store.client().activity.list(input: query()),
            !Task.isCancelled else { return }
      // More new entries than one page: a merge would leave a gap.
      if let oldest = page.entries.last, let newest = entries.first, oldest.id > newest.id {
        entries = page.entries
        next = page.nextBefore
      } else {
        entries = Self.merge(page.entries, into: entries)
        if entries.count <= page.entries.count { next = page.nextBefore }
      }
      total = page.total
      problem = nil
    }
  }

  /// Both lists are ordered from new to old. A newer copy of an entry replaces the old one.
  nonisolated static func merge(_ page: [Entry], into entries: [Entry]) -> [Entry] {
    let fresh = Dictionary(uniqueKeysWithValues: page.map { ($0.id, $0) })
    return (page + entries.filter { fresh[$0.id] == nil }).sorted { $0.id > $1.id }
  }

  func clear() {
    task?.cancel()
    refresh?.cancel()
    entries = []
    selection = nil
    scope = nil
    next = nil
    loading = false
  }
}
