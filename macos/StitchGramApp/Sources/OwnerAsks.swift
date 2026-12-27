import Foundation

/// Asks the owner about a decision that a person made in another program, such as StitchMux. The service of this Mac
/// brings the question on its socket, whichever connection the window shows, and it makes the decision itself.
/// No window of this app opens for it.
@MainActor
final class OwnerAsks {
  /// `nil`: a development build has invented data, and the service of this Mac is not its own.
  private static let socket = AppIdentity.isDevelopment || Tool.invented != nil
    ? nil : FileManager.default.homeDirectoryForCurrentUser.appending(path: ".local/state/stitchgram/owner.sock").path

  private var asks: StitchOwnerAsks?
  private var feed: StitchFeed?

  init(store: ServiceStore, socket: String? = socket) {
    guard let socket else { return }
    let owner = StitchClient(transport: StitchUnixSocketTransport(path: socket)).owner
    let asks = StitchOwnerAsks { ask in
      try await store.ownerAgrees(to: ask.reason)
    } tell: { ask, answer in
      _ = try await owner.answer(input: .init(id: ask.id, answer: .init(rawValue: answer.rawValue)))
    }
    self.asks = asks
    feed = StitchFeed {
      for try await live in owner.followAsks(apply: { $0 = $1 }) {
        // Without the line nobody knows whether the question still stands.
        guard case .current(let state) = live else { continue }
        asks.receive(state.ask.map { .init(id: $0.id, reason: $0.reason) })
      }
    }
  }

  func start() { feed?.start() }
  func stop() {
    feed?.stop()
    asks?.stop()
  }
}
