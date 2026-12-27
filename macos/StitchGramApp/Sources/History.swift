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

/// What the window asks the journal for. `list` has the records that came.
@MainActor @Observable
final class History {
  var filter = HistoryFilter.all { didSet { if filter != oldValue { list.reload() } } }
  var search = "" { didSet { if search != oldValue { list.reload(after: .milliseconds(200)) } } }
  private(set) var scope: JournalScope?
  @ObservationIgnored private(set) lazy var list = StitchRecords<Entry> { [weak self] before in
    guard let self else { throw CancellationError() }
    return try await page(before: before)
  }
  @ObservationIgnored private let store: ServiceStore

  init(store: ServiceStore) { self.store = store }

  var problem: ServiceProblem? { list.failure.map(ServiceProblem.init) }

  func show(_ scope: JournalScope?) {
    self.scope = scope
    filter = .all
    search = ""
    list.reload()
  }

  /// Selects a record that a link names. It can be hidden by a filter or be on an older page.
  func reveal(_ id: Int64?) { list.reveal(id) { show(nil) } }

  private func page(before: Int64?) async throws -> StitchRecords<Entry>.Page {
    let text = search.trimmingCharacters(in: .whitespacesAndNewlines)
    let page = try await store.client().activity.list(input: .init(
      limit: 100, before: before, changesOnly: filter == .changes, problemsOnly: filter == .problems,
      caller: scope?.caller, chat: scope?.chat, search: text.isEmpty ? nil : String(text.prefix(200))))
    return .init(records: page.entries, total: page.total, next: page.nextBefore)
  }

  func clear() {
    list.clear()
    scope = nil
  }
}
