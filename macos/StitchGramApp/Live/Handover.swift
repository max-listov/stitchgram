import AppKit

/// By this name the host of StitchKit finds the app in a library.
@_cdecl("stitch_live_app")
public func stitchLiveApp() -> UnsafeMutableRawPointer { StitchLiveBuild.make { LiveGram() } }

/// How one build of the app hands its place to the next one in the same process. Only plain values and objects of
/// macOS go across, because the two builds share no type. Only live builds and the checks compile this file.
@MainActor
final class LiveGram: StitchLiveApp {
  let gram: GramApp
  private let life: StitchApp

  init(_ gram: GramApp = GramApp()) {
    self.gram = gram
    life = StitchApp { gram.start($0) }
  }

  var delegate: any NSApplicationDelegate { life }
  /// What the owner looks at now.
  var place: [String: Any] { gram.window.place.merging(["account": gram.store.chosen]) { $1 } }
  /// Only this build can finish a sign-in or a question to the owner, and it has the open panel.
  var isBusy: Bool { gram.store.asksOwner || gram.signIn.isOpen || gram.status?.item?.isOpen == true }

  /// Reads what will be shown while the former build is still on screen.
  func warm(for place: [String: Any]) async {
    let store = gram.store
    // What waits already was announced by the former build. Without Notification Center this one only takes note.
    store.onChange = { store.notifier.follow(store) }
    store.feed.start()
    await stitchSettle { store.connected || store.problem != nil }
    if let account = place["account"] as? String { store.choose(account) }
    await store.loadAccess()
    await gram.window.warm(for: place)
  }

  func leave() -> [String: Any] {
    var left = place.merging(gram.window.leave()) { $1 }
    left["item"] = gram.status?.leave()
    gram.disconnect()
    return left
  }

  func begin(after left: [String: Any]) {
    gram.connect(life, item: left["item"] as? NSStatusItem)
    gram.window.take(left)
  }
}

extension MainWindow {
  var place: [String: Any] {
    guard frame.isOpen else { return [:] }
    var place: [String: Any] = [
      "section": navigation.section.rawValue, "filter": history.filter.rawValue, "search": history.search,
      "hasDetails": split?.showsDetails == true, "detailsClosed": choice.detailsStayClosed,
    ]
    if let scope = history.scope {
      place["scope"] = ["title": scope.title, "caller": scope.caller, "chat": scope.chat].compactMapValues { $0 }
    }
    place["selection"] = history.list.selection
    if navigation.section == .activity {
      place["reading"] = activity.flatMap { activity in
        activity.list.table.stitchReading { activity.list.rows.indices.contains($0) ? activity.list.rows[$0].id : nil }
      }
    }
    return place
  }

  func warm(for place: [String: Any]) async {
    guard !place.isEmpty else { return }
    apply(place)
    if !history.list.isLoading { history.list.reload() }
    await stitchSettle { !history.list.isLoading }
    // The record that is read, or the selected one, can be on an older page.
    let reading = (place["reading"] as? [String: Any])?["row"] as? Int64
    let needed = [reading, place["selection"] as? Int64].compactMap { $0 }.min()
    if let needed { await history.list.load(through: needed) }
  }

  private func apply(_ place: [String: Any]) {
    navigation.section = (place["section"] as? String).flatMap(Section.init(rawValue:)) ?? .activity
    let scope = (place["scope"] as? [String: String]).map {
      JournalScope(title: $0["title"] ?? "", caller: $0["caller"], chat: $0["chat"])
    }
    if history.scope != scope { history.show(scope) }
    history.filter = (place["filter"] as? Int).flatMap(HistoryFilter.init(rawValue:)) ?? .all
    history.search = place["search"] as? String ?? ""
  }

  func leave() -> [String: Any] {
    var left = place
    left["window"] = frame.leave()
    return left
  }

  func take(_ left: [String: Any]) {
    guard let window = left["window"] as? NSWindow else { return }
    apply(left)
    history.list.selection = left["selection"] as? Int64
    frame.take(window)
    choice.detailsStayClosed = left["detailsClosed"] as? Bool ?? false
    split?.setDetails(open: left["hasDetails"] as? Bool == true)
    window.layoutIfNeeded()
    if navigation.section == .activity, let list = activity?.list {
      list.table.stitchResume(left["reading"] as? [String: Any]) { (id: Int64) in list.rows.firstIndex { $0.id == id } }
    }
  }
}
