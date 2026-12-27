import AppKit

extension Checks {
  /// A newer build of the app takes the window over in the same process, and the owner goes on where they were.
  @MainActor static func handover() async throws {
    let name = "StitchGram-Checks-Handover"
    guard let settings = UserDefaults(suiteName: name) else { return expect(false, "settings open") }
    defer { settings.removePersistentDomain(forName: name) }
    func build() -> LiveGram { LiveGram(GramApp(store: ServiceStore(settings: settings, ownerPasses: { _ in true }))) }
    func wait(_ what: String, _ isDone: () -> Bool) async throws {
      for _ in 0..<250 where !isDone() { try await Task.sleep(for: .milliseconds(20)) }
      expect(isDone(), what)
    }
    /// As the host does it. No check has a place in the menu bar or a Dock icon.
    func pass(_ old: LiveGram, to new: LiveGram) async {
      await new.warm(for: old.place)
      let left = old.gram.window.leave()
      old.gram.store.stop()
      new.gram.window.take(left)
    }

    let old = build()
    old.gram.store.feed.start()
    try await wait("the service answers") { old.gram.store.connected }
    let main = old.gram.window
    let window = main.frame.prepare()
    try await wait("the journal loads") { !main.history.list.isLoading && !main.history.list.records.isEmpty }
    window.setFrame(NSRect(x: 90, y: 110, width: 980, height: 420), display: false)
    window.layoutIfNeeded()
    let frame = window.frame
    guard let table = main.activity?.list.table, let clip = table.enclosingScrollView?.contentView else { return expect(false, "the window has a list") }
    try await wait("the list has its rows") { table.numberOfRows == main.history.list.records.count }
    expect(old.place["reading"] == nil, "a list at its top follows what is new")
    let row = min(5, table.numberOfRows - 2)
    clip.scroll(to: NSPoint(x: 0, y: table.rect(ofRow: row).minY + 7 - clip.contentInsets.top))
    let read = (old.place["reading"] as? [String: Any])?["row"] as? Int64
    expect(read == main.history.list.records[row].id, "the record at the upper edge is the one that is read")
    main.history.list.selection = main.history.list.records[row + 1].id
    main.split?.setDetails(open: true)
    let selected = main.history.list.selection
    expect(!old.isBusy, "an open window alone does not hold the next build up")

    let new = build(), next = new.gram.window
    await pass(old, to: new)
    expect(!main.frame.isOpen && window.contentViewController != nil, "the window is never empty")
    expect(next.frame.window === window && window.delegate === next.frame && window.frame == frame, "the newer build has the same window at the same place")
    expect(window.stitchToolbar?.items.count == 6, "and its toolbar")
    expect(next.history.list.selection == selected && next.split?.showsDetails == true, "with the selected record and its details")
    let place = next.place["reading"] as? [String: Any]
    expect(place?["row"] as? Int64 == read && place?["offset"] as? Double == 7, "at the record that was read, not \(place ?? [:])")

    // The records of one caller, a filter, a search and another page go across too.
    guard let caller = next.history.list.records.first?.caller else { return expect(false, "a record has a caller") }
    next.history.show(.caller(caller))
    next.history.filter = .changes
    next.history.search = "a"
    next.select(.access)
    let last = build()
    await pass(new, to: last)
    let shown = last.gram.window
    expect(shown.navigation.section == .access && shown.history.scope == .caller(caller) && shown.history.filter == .changes && shown.history.search == "a",
           "the page, the caller, the filter and the search stay")

    shown.select(.activity)
    shown.split?.setDetails(open: false)
    let plain = build()
    await pass(last, to: plain)
    expect(plain.gram.window.split?.showsDetails == false, "closed details stay closed")

    // The list keeps its place whether the selected record is in sight or not.
    var from = plain
    from.gram.window.history.show(nil)
    from.gram.window.history.filter = .all
    from.gram.window.history.search = ""
    let all = from.gram.window.history.list
    try await wait("the whole journal is back") { !all.isLoading && all.records.count > 14 }
    for (top, chosen) in [(0, 1), (0, 14), (5, 6), (5, 0), (3, 14)] {
      let shown = from.gram.window, next = build()
      guard let table = shown.activity?.list.table, let clip = table.enclosingScrollView?.contentView else { return expect(false, "the window has a list") }
      try await wait("the list has its rows") { table.numberOfRows == shown.history.list.records.count }
      shown.history.list.selection = shown.history.list.records[chosen].id
      try await wait("the record is selected") { table.selectedRow == chosen }
      clip.scroll(to: NSPoint(x: 0, y: (top == 0 ? 0 : table.rect(ofRow: top).minY + 7) - clip.contentInsets.top))
      let before = clip.bounds.minY
      await pass(from, to: next)
      let atOnce = next.gram.window.activity?.list.table.enclosingScrollView?.contentView.bounds.minY
      try await Task.sleep(for: .milliseconds(400))
      let later = next.gram.window.activity?.list.table
      expect(atOnce == before && later?.enclosingScrollView?.contentView.bounds.minY == before,
             "row \(top) stays at the top with row \(chosen) selected: \(before), not \(atOnce ?? -1), then \(later?.enclosingScrollView?.contentView.bounds.minY ?? -1)")
      expect(later?.selectedRow == chosen, "and row \(chosen) stays selected")
      from = next
    }

    let closed = build()
    from.gram.window.frame.close()
    await pass(from, to: closed)
    expect(!closed.gram.window.frame.isOpen && !window.isVisible, "a closed window stays closed")
    closed.gram.store.stop()
  }
}
