import Observation
import SwiftUI

/// One request of a sheet: its progress and its error.
@MainActor @Observable
final class SheetAction {
  private(set) var working = false
  private(set) var failure: String?

  func run(_ work: @escaping @MainActor () async throws -> Void, then done: @escaping @MainActor () -> Void) {
    guard !working else { return }
    working = true
    failure = nil
    Task {
      do {
        try await work()
        working = false
        done()
      } catch {
        working = false
        if !(error is CancellationError) { failure = (error as? AccessRefusal)?.reason ?? ServiceProblem(error).advice }
      }
    }
  }
}

struct SheetFrame<Title: View, Content: View, Buttons: View>: View {
  let action: SheetAction
  @ViewBuilder let title: () -> Title
  @ViewBuilder let content: () -> Content
  @ViewBuilder let buttons: () -> Buttons

  var body: some View {
    VStack(spacing: 0) {
      title().frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.top, 20)
      Form { content() }.formStyle(.grouped).fixedSize(horizontal: false, vertical: true)
      if let failure = action.failure {
        Label(failure, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.red)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.bottom, 12)
      }
      HStack(spacing: 10) {
        buttons()
        if action.working { ProgressView().controlSize(.small) }
      }
      .padding(.horizontal, 20).padding(.bottom, 20)
    }
    .frame(width: 460)
  }
}

struct PeerTitle: View {
  let photos: Album
  let id: String
  let name: String
  let detail: String
  var body: some View {
    HStack(spacing: 14) {
      Avatar(photos: photos, peer: id, name: name, size: 48)
      VStack(alignment: .leading, spacing: 2) {
        Text(name).font(.title3.weight(.semibold)).lineLimit(1)
        Text(detail).font(.callout).foregroundStyle(.secondary).monospacedDigit().textSelection(.enabled)
      }
    }
  }
}

/// Finds a person or a bot in the account's chats. Telegram is asked only when the user says so.
struct PeerPicker: View {
  let store: ServiceStore
  let account: String
  let title: String
  let prompt: String
  let kinds: [API.ActivityPeersInputKind]
  let taken: Set<String>
  let takenNote: String
  /// Goes back to the sheet that asked. Without it, Cancel closes the sheet.
  var back: (() -> Void)?
  let choose: (Peer) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var found: [Peer]?
  @State private var failure: String?
  @State private var lookingUp = false
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(title).font(.title3.weight(.semibold))
      TextField(prompt, text: $text).textFieldStyle(.roundedBorder).focused($focused)
      results.frame(maxWidth: .infinity, maxHeight: .infinity)
      HStack {
        if let failure { Text(failure).font(.callout).foregroundStyle(.red).lineLimit(2) }
        Spacer()
        Button(back == nil ? "Cancel" : "Back", role: .cancel) { if let back { back() } else { dismiss() } }.keyboardShortcut(.cancelAction)
      }
    }
    .padding(20).frame(width: 460, height: 440)
    .onAppear { focused = true }
    .task(id: text) {
      if found != nil { try? await Task.sleep(for: .milliseconds(150)) }
      if !Task.isCancelled { await search(lookUp: false) }
    }
  }

  @ViewBuilder private var results: some View {
    if let found, found.isEmpty {
      ContentUnavailableView {
        Label("Nothing found", systemImage: "magnifyingglass")
      } description: {
        Text(TelegramLink.username(text) == nil ? "Enter the exact @username to search all of Telegram." : "This account has no such chat.")
      } actions: {
        if let username = TelegramLink.username(text) {
          Button("Find @\(username) in Telegram") { Task { await search(lookUp: true) } }.disabled(lookingUp)
        }
      }
    } else if let found {
      List(found, id: \.id) { peer in
        let isTaken = taken.contains(peer.id)
        Button { choose(peer) } label: {
          HStack(spacing: 10) {
            Avatar(photos: store.photos.of(account), peer: peer.id, name: peer.title, size: 30)
            VStack(alignment: .leading, spacing: 1) {
              Text(peer.title).lineLimit(1)
              Text(peer.facts).font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(1)
            }
            Spacer(minLength: 8)
            if isTaken { Text(takenNote).font(.caption).foregroundStyle(.secondary) }
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(isTaken)
      }
      .listStyle(.bordered)
    } else {
      ProgressView()
    }
  }

  private func search(lookUp: Bool) async {
    lookingUp = lookUp
    defer { lookingUp = false }
    do {
      let peers = try await store.peers(text, kinds: kinds, lookUp: lookUp, of: account)
      guard !Task.isCancelled else { return }
      found = peers
      failure = nil
    } catch {
      guard !Task.isCancelled else { return }
      found = found ?? []
      failure = ServiceProblem(error).advice
    }
  }
}
