import AppKit

/// Places that somebody asks for from outside: an agent with `stitchgram show`, or a person who looks at a waiting write
/// in another program.
extension MainWindow {
  func answers() -> StitchFeed {
    let show = StitchShow<API.WindowPlace>(
      window: { [weak self] _ in self?.frame.window },
      open: { [weak self] in self?.open($0, as: $1) },
      current: { [weak self] _ in self?.shownPlace },
      isReady: { [store] in store.connected })
    return StitchFeed { [store] in
      let client = try store.client()
      for try await ask in client.window.asks(silence: 3_600) {
        let told = await show.answer(ask.place, front: ask.front)
        _ = try? await client.window.tell(input: .init(
          request: ask.request, stands: .init(rawValue: told.stands.rawValue), place: told.place, busy: told.isBusy))
      }
    }
  }

  func open(_ place: API.WindowPlace?, as arrival: StitchArrival) {
    frame.prepare()
    if let place { go(to: place) }
    frame.show(as: arrival)
  }

  func go(to place: API.WindowPlace) {
    guard let section = Section(rawValue: place.screen.rawValue) else { return }
    if let caller = place.caller { return narrow(to: .caller(caller)) }
    // The records of one caller cannot have the one that is asked for.
    if section == .activity, history.scope != nil {
      history.clear()
      history.show(nil)
    }
    select(section)
    switch section {
    case .activity: reveal(place.entry)
    case .access: navigation.request = place.request
    case .service: break
    }
  }

  /// What is open now, as far as it is really there.
  var shownPlace: API.WindowPlace? {
    guard frame.isOpen else { return nil }
    var place = API.WindowPlace(screen: .init(rawValue: navigation.section.rawValue), entry: nil, caller: nil, request: nil)
    switch navigation.section {
    case .activity:
      place.entry = history.list.selected?.id
      place.caller = history.list.isLoading ? nil : history.scope?.caller
    case .access: place.request = store.requests.first { $0.id == navigation.request }?.id
    case .service: break
    }
    return place
  }
}
